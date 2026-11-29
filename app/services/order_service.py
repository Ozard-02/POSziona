"""
Order service for Posziona.
Handles cart management, checkout, orders, and payments.
"""

import sqlite3
import csv
import io
import math

from app.database.connection import PartyDatabase
from app.utils.logger import get_logger

logger = get_logger('services.orders')


# ============================================================
# ORDER CREATION & CHECKOUT
# ============================================================

def discount_for_subtotal(subtotal, discount):
    """Discount amount for the CURRENT subtotal.

    `discount` is the session's {'type', 'value'}. Percentages are capped
    at 100% and fixed amounts at the subtotal, so a total can never go
    negative. Mirrors the POS screen's own computation (pos.js).
    """
    if not discount:
        return 0.0
    try:
        value = float(discount.get('value', 0))
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(value) or value <= 0:
        return 0.0
    if discount.get('type') == 'percentage':
        return subtotal * (min(value, 100) / 100)
    if discount.get('type') == 'fixed':
        return min(value, subtotal)
    return 0.0


def _parse_tendered(tendered):
    """Validate the cash handed over (None = not given). Raises ValueError."""
    if tendered is None:
        return None
    if isinstance(tendered, bool):
        raise ValueError('Tendered amount must be a number')
    try:
        value = float(tendered)
    except (TypeError, ValueError):
        raise ValueError('Tendered amount must be a number')
    if not math.isfinite(value) or value < 0:
        raise ValueError('Tendered amount must be non-negative')
    return value


def _money(value):
    """Round an amount to the 2 decimals a receipt can show.

    Money is stored in REAL columns: without this a 3 x 1.10 sale stored
    `3.3000000000000003`, the recap CSV printed that noise verbatim and
    SUM() over a party accumulated it. Rounding at the write boundary
    keeps every stored/reported amount identical to the printed one.
    """
    return round(float(value) + 0.0, 2)


def checkout_order(db_name, cart_items, payment_method, operator_id,
                   discount_amount=0.0, discount_type=None,
                   tendered=None, idempotency_key=None, guest_name=None):
    """
    Atomic, retry-safe checkout.

    Order + order_items + stock decrement + payment are written in a
    SINGLE transaction: either the whole sale lands or nothing does.
    A mid-checkout crash or error can therefore never leave a partial
    order behind, and a client retry can never duplicate the sale.

    Retry safety comes from `idempotency_key` (one UUID per sale,
    generated client-side): if the key was already used, the original
    order is returned unchanged (replayed=True) instead of creating
    a second order.

    Returns (order_id, total, updated_stocks, replayed).
    Raises ValueError for client errors (empty cart, bad tendered).
    """
    if not cart_items:
        raise ValueError('Cart is empty')
    tendered = _parse_tendered(tendered)

    with PartyDatabase(db_name) as conn:
        if idempotency_key:
            row = conn.execute(
                """SELECT o.id, o.total FROM idempotency_keys k
                   JOIN orders o ON o.id = k.order_id
                   WHERE k.key = ?""",
                (idempotency_key,)
            ).fetchone()
            if row:
                logger.info(f"Checkout replayed: key={idempotency_key}, order={row['id']}")
                return row['id'], row['total'], {}, True

        # Calculate totals server-side (single source of truth — the
        # payment record must match the order, never the session cart)
        subtotal = _money(sum(item['quantity'] * item['unit_price']
                              for item in cart_items))
        # Clamp discount to subtotal to prevent negative totals from
        # direct API calls that bypass the frontend's Math.min guard
        discount_amount = _money(min(discount_amount, subtotal))
        total = _money(subtotal - discount_amount)

        # Validate tendered before writing anything
        change_due = None
        if tendered is not None and payment_method == 'cash':
            # Compare in cents: the POS sends its own float total as the
            # "exact amount" (e.g. 0.1 + 0.2), which must not be refused
            # for a rounding hair below the server's float.
            if round(tendered, 2) < round(total, 2):
                raise ValueError('Tendered amount must be at least the total due')
            change_due = _money(max(0.0, tendered - total))

        # Create order
        conn.execute(
            """INSERT INTO orders (subtotal, discount_amount, discount_type, total,
               payment_method, operator_id, guest_name)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (subtotal, discount_amount, discount_type, total, payment_method,
             operator_id, guest_name)
        )
        order_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]

        # Create order items and decrement stock
        for item in cart_items:
            conn.execute(
                """INSERT INTO order_items (order_id, product_id, quantity, unit_price)
                   VALUES (?, ?, ?, ?)""",
                (order_id, item['product_id'], item['quantity'],
                 _money(item['unit_price']))
            )

            # Guarded atomic decrement: never oversell the last unit.
            # Unlimited stock (NULL) always succeeds; limited stock
            # requires stock_count >= quantity on the latest committed
            # row, so a concurrent checkout that already sold the last
            # unit makes this rowcount 0 and the whole sale is refused
            # (R13 audit 2026-10-25).
            cur = conn.execute(
                """UPDATE products
                   SET stock_count = stock_count - ?
                   WHERE id = ?
                     AND (stock_count IS NULL OR stock_count >= ?)""",
                (item['quantity'], item['product_id'], item['quantity'])
            )
            if cur.rowcount == 0:
                conn.rollback()
                label = item.get('name') or f"product {item['product_id']}"
                raise ValueError(
                    f'Not enough stock for "{label}" — sale not recorded. '
                    'Reduce the quantity and retry.')

        # Record payment in the SAME transaction (an order must never
        # exist without its payment, or vice versa)
        if payment_method != 'tab':
            # Every paid sale gets a payment row, not only cash-with-tender:
            # card/wallet sales and API cash sales without a tendered amount
            # were invisible to the payment report and the Z report.
            paid_tendered = tendered if tendered is not None else total
            paid_change = change_due if change_due is not None else 0.0
            conn.execute(
                """INSERT INTO payments (order_id, method, amount, tendered, change_due)
                   VALUES (?, ?, ?, ?, ?)""",
                (order_id, payment_method, total, paid_tendered, paid_change)
            )

        # Remember the idempotency key only after everything succeeded.
        # A concurrent retry may have committed the same key first —
        # treat the duplicate-key error as a replay, not a failure.
        if idempotency_key:
            try:
                conn.execute(
                    "INSERT INTO idempotency_keys (key, order_id) VALUES (?, ?)",
                    (idempotency_key, order_id)
                )
            except sqlite3.IntegrityError:
                conn.rollback()
                row = conn.execute(
                    """SELECT o.id, o.total FROM idempotency_keys k
                       JOIN orders o ON o.id = k.order_id
                       WHERE k.key = ?""",
                    (idempotency_key,)
                ).fetchone()
                if row:
                    logger.info(f"Checkout raced, replaying: key={idempotency_key}")
                    return row['id'], row['total'], {}, True
                raise

        # Fetch updated stock counts for broadcast
        updated_stocks = {}
        for item in cart_items:
            row = conn.execute(
                "SELECT stock_count FROM products WHERE id = ?", (item['product_id'],)
            ).fetchone()
            if row:
                updated_stocks[item['product_id']] = row['stock_count']

        conn.commit()
        logger.info(f"Order created: id={order_id}, total={total}, items={len(cart_items)}")
        return order_id, total, updated_stocks, False


# ============================================================
# REPORTING QUERIES
# ============================================================

# Date filters (?date=YYYY-MM-DD) are the venue's local calendar day:
# timestamps are stored in UTC (CURRENT_TIMESTAMP), so a plain DATE()
# would move every sale made after local midnight to the previous day,
# exactly when a late-night party is busiest.

def get_sales_summary(db_name, date_filter=None):
    """Get basic sales summary for the session."""
    with PartyDatabase(db_name) as conn:
        return _sales_summary(conn, date_filter)


def _sales_summary(conn, date_filter=None):
    """Sales summary on an EXISTING connection (shared snapshot, R18)."""
    where_clause = "WHERE status = 'completed'"
    params = []
    if date_filter:
        where_clause += " AND DATE(timestamp, 'localtime') = ?"
        params.append(date_filter)

    result = conn.execute(
        f"""SELECT
              COUNT(*) as total_orders,
              COALESCE(SUM(total), 0) as total_revenue,
              COALESCE(SUM(discount_amount), 0) as total_discounts
            FROM orders {where_clause}""",
        params
    ).fetchone()

    if not result:
        return {
            'total_orders': 0,
            'total_revenue': 0.0,
            'total_discounts': 0.0
        }
    summary = dict(result)
    # SUM() over REAL columns carries float noise into the CSV/dashboard.
    summary['total_revenue'] = _money(summary['total_revenue'])
    summary['total_discounts'] = _money(summary['total_discounts'])

    # Payment split for the Z report. Payments are keyed by orders so the
    # same ?date= window applies (cash counted at close must match this).
    pay_where = "WHERE o.status = 'completed'"
    pay_params = []
    if date_filter:
        pay_where += " AND DATE(o.timestamp, 'localtime') = ?"
        pay_params.append(date_filter)
    payment_rows = conn.execute(
        f"""SELECT p.method, COUNT(*) AS count,
                   COALESCE(SUM(p.amount), 0) AS total
            FROM payments p
            JOIN orders o ON o.id = p.order_id
            {pay_where}
            GROUP BY p.method
            ORDER BY p.method""",
        pay_params
    ).fetchall()
    summary['payments'] = [
        {'method': row['method'], 'count': row['count'],
         'total': _money(row['total'])}
        for row in payment_rows
    ]
    return summary


def get_items_sold_summary(db_name, date_filter=None):
    """Get a recap of all items sold with quantities and totals.
    Optionally filter by a specific date (YYYY-MM-DD).
    """
    with PartyDatabase(db_name) as conn:
        return _items_sold_summary(conn, date_filter)


def _items_sold_summary(conn, date_filter=None):
    """Items-sold rows on an EXISTING connection (shared snapshot, R18)."""
    date_clause = "WHERE o.status = 'completed'"
    params = []
    if date_filter:
        date_clause += " AND DATE(o.timestamp, 'localtime') = ?"
        params.append(date_filter)

    rows = conn.execute(
        f"""
        SELECT
            p.id as product_id,
            p.name as product_name,
            p.sku,
            s.name as section,
            ss.name as subsection,
            SUM(oi.quantity) as total_quantity,
            SUM(oi.quantity * oi.unit_price) as total_amount,
            p.price as current_price,
            p.stock_count,
            p.is_active
        FROM order_items oi
        JOIN orders o ON oi.order_id = o.id
        JOIN products p ON oi.product_id = p.id
        JOIN sections s ON p.section_id = s.id
        JOIN subsections ss ON p.subsection_id = ss.id
        {date_clause}
        GROUP BY p.id
        ORDER BY total_amount DESC
        """,
        params
    ).fetchall()

    items = [dict(row) for row in rows]
    # Rounded here (not only in the UI): the recap CSV prints these raw.
    for item in items:
        item['total_amount'] = _money(item.get('total_amount') or 0)
        item['current_price'] = _money(item.get('current_price') or 0)
    return items


def get_recent_orders(db_name, limit=50, date_filter=None):
    """Get recent orders for admin review. Optionally filter by date."""
    with PartyDatabase(db_name) as conn:
        return _recent_orders(conn, limit, date_filter)


def _recent_orders(conn, limit=50, date_filter=None):
    """Recent orders on an EXISTING connection (shared snapshot, R18)."""
    date_clause = "WHERE DATE(o.timestamp, 'localtime') = ?" if date_filter else ""
    date_param = [date_filter] if date_filter else []

    rows = conn.execute(
        f"""
        SELECT
            o.id, o.timestamp, o.total, o.payment_method,
            o.subtotal, o.discount_amount, o.guest_name, o.status,
            op.name as operator_name
        FROM orders o
        LEFT JOIN operators op ON o.operator_id = op.id
        {date_clause}
        ORDER BY o.timestamp DESC
        LIMIT ?
        """,
        date_param + [limit]
    ).fetchall()
    return [dict(row) for row in rows]


def get_order_details(db_name, order_id):
    """Get full details of a single order."""
    with PartyDatabase(db_name) as conn:
        order = conn.execute(
            "SELECT * FROM orders WHERE id = ?", (order_id,)
        ).fetchone()

        if not order:
            return None

        items = conn.execute(
            """
            SELECT oi.*, p.name as product_name
            FROM order_items oi
            JOIN products p ON oi.product_id = p.id
            WHERE oi.order_id = ?
            """,
            (order_id,)
        ).fetchall()

        payments = conn.execute(
            "SELECT * FROM payments WHERE order_id = ?", (order_id,)
        ).fetchall()

        return {
            'order': dict(order),
            'items': [dict(item) for item in items],
            'payments': [dict(p) for p in payments]
        }


# ============================================================
# ORDER MANAGEMENT
# ============================================================

PAYMENT_METHODS = ('cash', 'card', 'wallet', 'tab')
# What a tab can be settled with (another tab would never be paid).
SETTLE_METHODS = ('cash', 'card', 'wallet')


def list_open_tabs(db_name):
    """Tabs that were charged to a guest and not paid yet.

    A tab is an order whose payment_method is still 'tab': settling it
    (below) records the payment and flips the method, so this list is
    simply "what the venue has not collected".
    """
    with PartyDatabase(db_name) as conn:
        rows = conn.execute(
            """SELECT o.id, o.timestamp, o.total, o.guest_name,
                      op.name AS operator_name
               FROM orders o
               LEFT JOIN operators op ON o.operator_id = op.id
               WHERE o.payment_method = 'tab' AND o.status = 'completed'
               ORDER BY o.timestamp, o.id"""
        ).fetchall()
        return [dict(row) for row in rows]


def settle_tab(db_name, order_id, payment_method, tendered=None,
               operator_id=None):
    """Close an open tab: record the payment and make it a real sale.

    One BEGIN IMMEDIATE: the order is read, checked and flipped under the
    same write lock, so a double tap (or two operators) cannot settle the
    same tab twice or leave it with two payments. Returns the settled
    amounts (the dashboard shows the change due).

    Raises ValueError for client errors (unknown order, not a tab, bad
    tendered). Full settlement only — partial payments are not a feature
    of a party till.
    """
    if payment_method not in SETTLE_METHODS:
        raise ValueError(
            'Payment method must be one of: ' + ', '.join(SETTLE_METHODS))
    tendered = _parse_tendered(tendered)

    with PartyDatabase(db_name) as conn:
        try:
            conn.execute('BEGIN IMMEDIATE')
            row = conn.execute(
                "SELECT * FROM orders WHERE id = ?", (order_id,)
            ).fetchone()
            if not row:
                raise ValueError(f'Order {order_id} not found')
            if row['payment_method'] != 'tab':
                raise ValueError(
                    f'Order {order_id} is not an open tab '
                    f'(already settled as {row["payment_method"]})')

            total = _money(row['total'])
            change_due = None
            if payment_method == 'cash' and tendered is not None:
                if round(tendered, 2) < round(total, 2):
                    raise ValueError(
                        'Tendered amount must be at least the total due')
                change_due = _money(max(0.0, tendered - total))

            conn.execute(
                """INSERT INTO payments (order_id, method, amount, tendered, change_due)
                   VALUES (?, ?, ?, ?, ?)""",
                (order_id, payment_method, total, tendered, change_due))
            # Flip the method: the sale stops being an open tab and the
            # reports (and the cash expected in the drawer) now say what
            # was actually collected.
            conn.execute(
                "UPDATE orders SET payment_method = ? WHERE id = ?",
                (payment_method, order_id))
            conn.commit()
        except Exception:
            conn.rollback()
            raise

        logger.info(f"Tab settled: order={order_id}, total={total}, "
                    f"method={payment_method}, by operator={operator_id}")
        return {
            'order_id': order_id,
            'total': total,
            'payment_method': payment_method,
            'tendered': tendered,
            'change_due': change_due,
            'guest_name': row['guest_name'],
        }


def delete_order_by_id(db_name, order_id):
    """Delete or revoke an order.
    Restores stock for products that have a stock count.
    Returns True if the order was found and deleted, False otherwise.
    """
    with PartyDatabase(db_name) as conn:
        # Check if order exists
        order = conn.execute(
            "SELECT * FROM orders WHERE id = ?", (order_id,)
        ).fetchone()

        if not order:
            return False
        if order['status'] == 'refunded':
            raise ValueError(
                f'Order {order_id} is already refunded — it cannot be voided')

        # Restore stock for products with stock_count. SUM() per product:
        # a legacy/API-crafted order may hold the same product on several
        # lines — a scalar subquery would restore only the first one
        # (R19 audit 2026-10-25).
        conn.execute(
            """
            UPDATE products
            SET stock_count = CASE
                WHEN stock_count IS NOT NULL THEN stock_count + (
                    SELECT SUM(oi.quantity)
                    FROM order_items oi
                    WHERE oi.product_id = products.id
                      AND oi.order_id = ?
                )
                ELSE NULL
            END
            WHERE id IN (
                SELECT product_id FROM order_items WHERE order_id = ?
            )
            """,
            (order_id, order_id)
        )

        # Delete related records first (payments, order_items), then the order
        conn.execute("DELETE FROM payments WHERE order_id = ?", (order_id,))
        conn.execute("DELETE FROM order_items WHERE order_id = ?", (order_id,))
        conn.execute("DELETE FROM orders WHERE id = ?", (order_id,))

        conn.commit()
        logger.info(f"Order deleted: id={order_id}")
        return True


def refund_order(db_name, order_id, reason, operator_id=None):
    """Keep the sale as history but mark it refunded and restore stock.

    Unlike a void (which deletes the order), a refund leaves the receipt,
    payment and audit trail intact; reports exclude status='refunded' so
    the money is out of the totals without erasing what happened.
    """
    reason = (reason or '').strip()
    if not reason:
        raise ValueError('A reason is required to refund an order')

    with PartyDatabase(db_name) as conn:
        try:
            conn.execute('BEGIN IMMEDIATE')
            order = conn.execute(
                "SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
            if not order:
                raise ValueError(f'Order {order_id} not found')
            if order['status'] == 'refunded':
                raise ValueError(f'Order {order_id} is already refunded')
            if order['payment_method'] == 'tab':
                raise ValueError(
                    'A tab has no payment to refund — settle or void it instead')

            # Same SUM()-per-product restore as a void (R19).
            conn.execute(
                """
                UPDATE products
                SET stock_count = CASE
                    WHEN stock_count IS NOT NULL THEN stock_count + (
                        SELECT SUM(oi.quantity)
                        FROM order_items oi
                        WHERE oi.product_id = products.id
                          AND oi.order_id = ?
                    )
                    ELSE NULL
                END
                WHERE id IN (
                    SELECT product_id FROM order_items WHERE order_id = ?
                )
                """,
                (order_id, order_id)
            )
            conn.execute(
                "UPDATE orders SET status = 'refunded' WHERE id = ?",
                (order_id,))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    logger.info(f"Order refunded: id={order_id}, reason={reason!r}")
    return {'id': order_id, 'total': _money(order['total']), 'reason': reason}


# ============================================================
# RECAP CSV EXPORT (shared by /orders/report/export-csv and /parties/<db>/recap)
# ============================================================
def build_recap_csv(db_name, date_filter=None):
    """Build the 3-section sales recap CSV text (summary / items / recent).

    All three sections read the SAME connection inside ONE read
    transaction: with a connection per section (old behaviour) a sale
    landing between the queries made the totals disagree with each other
    (R18 audit 2026-10-25).
    """
    with PartyDatabase(db_name) as conn:
        conn.execute('BEGIN')  # one WAL read snapshot for all sections
        try:
            summary = _sales_summary(conn, date_filter)
            items = _items_sold_summary(conn, date_filter)
            recent = _recent_orders(conn, 50, date_filter)
        finally:
            conn.rollback()  # read-only transaction: just release it

    output = io.StringIO()
    writer = csv.writer(output)

    # Section 1: Sales Summary
    writer.writerow(['=== Sales Summary ==='])
    writer.writerow(['Metric', 'Value'])
    writer.writerow(['Total Orders', summary.get('total_orders', 0)])
    writer.writerow(['Total Revenue', summary.get('total_revenue', 0.0)])
    writer.writerow(['Total Discounts', summary.get('total_discounts', 0.0)])
    writer.writerow([])

    # Section 2: Items Sold
    writer.writerow(['=== Items Sold ==='])
    writer.writerow([
        'Product Name', 'SKU', 'Section', 'Subsection',
        'Quantity Sold', 'Total Amount', 'Current Price',
        'Current Stock', 'Active'
    ])
    for item in items:
        stock = item.get('stock_count')
        writer.writerow([
            item.get('product_name', ''),
            item.get('sku', '') or '',
            item.get('section', ''),
            item.get('subsection', ''),
            item.get('total_quantity', 0),
            item.get('total_amount', 0.0),
            item.get('current_price', 0.0),
            stock if stock is not None else 'Unlimited',
            'Yes' if item.get('is_active') else 'No'
        ])
    writer.writerow([])

    # Section 3: Recent Orders
    writer.writerow(['=== Recent Orders ==='])
    writer.writerow(['Order ID', 'Timestamp', 'Operator', 'Guest',
                     'Total', 'Discount', 'Payment Method', 'Status'])
    for order in recent:
        writer.writerow([
            order.get('id', ''),
            order.get('timestamp', ''),
            order.get('operator_name', '') or 'N/A',
            order.get('guest_name', '') or '',
            order.get('total', 0.0),
            order.get('discount_amount', 0.0),
            order.get('payment_method', ''),
            order.get('status', 'completed')
        ])

    return output.getvalue()


# ============================================================
# CASH COUNTS (till reconciliation)
# ============================================================
def expected_cash_total(db_name, date_filter=None):
    """Cash sales total: SUM of cash payments (change already excluded —
    payments store the sale amount, tendered/change separately)."""
    with PartyDatabase(db_name) as conn:
        where = "AND DATE(o.timestamp, 'localtime') = ?" if date_filter else ""
        params = [date_filter] if date_filter else []
        row = conn.execute(
            f"""SELECT COALESCE(SUM(p.amount), 0)
                FROM payments p JOIN orders o ON o.id = p.order_id
                WHERE p.method = 'cash' AND o.status = 'completed' {where}""",
            params
        ).fetchone()
        return _money(row[0]) if row else 0.0


def record_cash_count(db_name, counted_cash, operator_id, note=None,
                      date_filter=None):
    """Record a till count. Returns the row (expected/counted/difference).

    The cash SUM and the INSERT share ONE BEGIN IMMEDIATE transaction on
    one connection: a checkout landing between read and insert must not
    change the cash the row claims to represent (R9 audit 2026-10-25).
    """
    try:
        counted = float(counted_cash)
    except (TypeError, ValueError):
        raise ValueError('Counted cash must be a valid number')
    if not math.isfinite(counted):
        raise ValueError('Counted cash must be a valid number')
    if counted < 0:
        raise ValueError('Counted cash must be non-negative')
    counted = _money(counted)

    with PartyDatabase(db_name) as conn:
        try:
            # RESERVED lock first: no other writer can commit a payment
            # until our SUM+INSERT are both done.
            conn.execute('BEGIN IMMEDIATE')
            where = "AND DATE(o.timestamp, 'localtime') = ?" if date_filter else ""
            params = [date_filter] if date_filter else []
            row = conn.execute(
                f"""SELECT COALESCE(SUM(p.amount), 0)
                    FROM payments p JOIN orders o ON o.id = p.order_id
                    WHERE p.method = 'cash' AND o.status = 'completed' {where}""",
                params
            ).fetchone()
            expected = _money(row[0] if row else 0.0)
            difference = _money(counted - expected)

            cur = conn.execute(
                """INSERT INTO cash_counts
                   (expected_cash, counted_cash, difference, operator_id, note)
                   VALUES (?, ?, ?, ?, ?)""",
                (expected, counted, difference, operator_id, note)
            )
            saved = conn.execute(
                """SELECT cc.*, o.name AS operator_name FROM cash_counts cc
                   LEFT JOIN operators o ON o.id = cc.operator_id
                   WHERE cc.id = ?""",
                (cur.lastrowid,)
            ).fetchone()
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        logger.info(f"Cash count: expected={expected}, counted={counted}")
        return dict(saved)


def list_cash_counts(db_name, limit=50):
    """Past till counts, newest first."""
    with PartyDatabase(db_name) as conn:
        rows = conn.execute(
            """SELECT cc.*, o.name AS operator_name FROM cash_counts cc
               LEFT JOIN operators o ON o.id = cc.operator_id
               ORDER BY cc.id DESC LIMIT ?""",
            (limit,)
        ).fetchall()
        return [dict(row) for row in rows]
