"""Refunds: history stays, stock returns, totals exclude the sale (B2b)."""
import sqlite3

from app.database.connection import _get_party_db_path
from app.services.order_service import expected_cash_total


def _sale(client, db):
    client.post(f'/api/products/sections?db={db}', json={'name': 'Drinks'})
    client.post(f'/api/products/subsections?db={db}',
                json={'section_id': 1, 'name': 'Coffee'})
    client.post(f'/api/products/products?db={db}', json={
        'name': 'Coffee', 'price': 2.50, 'section_id': 1, 'subsection_id': 1,
        'stock': 10})
    client.post(f'/api/cart/add?db={db}', json={'product_id': 1, 'quantity': 2})
    r = client.post(f'/api/orders/checkout?db={db}', json={'payment_method': 'cash'})
    assert r.status_code == 201
    return r.get_json()['order_id']


def test_refund_keeps_history_excludes_totals_and_restores_stock(clean_db, client):
    db = clean_db
    client.post(f'/api/auth/login/admin?db={db}', json={'pin': '0000'})
    order_id = _sale(client, db)

    r = client.post(f'/api/orders/{order_id}/refund?db={db}',
                    json={'reason': 'customer changed mind'})
    assert r.status_code == 200, r.get_data(as_text=True)
    assert r.get_json()['total'] == 5.0

    recent = client.get(f'/api/orders/recent?db={db}').get_json()
    assert recent[0]['id'] == order_id
    assert recent[0]['status'] == 'refunded'

    summary = client.get(f'/api/orders/report/summary?db={db}').get_json()
    assert summary['total_orders'] == 0
    assert summary['total_revenue'] == 0.0
    assert summary['payments'] == []
    assert expected_cash_total(db) == 0.0

    conn = sqlite3.connect(_get_party_db_path(db))
    try:
        stock = conn.execute("SELECT stock_count FROM products WHERE id = 1").fetchone()[0]
        audit = conn.execute(
            "SELECT details FROM audit_log WHERE action='order_refunded'").fetchone()
        status = conn.execute("SELECT status FROM orders WHERE id = ?",
                              (order_id,)).fetchone()[0]
    finally:
        conn.close()
    assert stock == 10
    assert status == 'refunded'
    assert 'customer changed mind' in audit[0]

    # A second refund is refused; so is voiding the refunded sale.
    assert client.post(f'/api/orders/{order_id}/refund?db={db}',
                       json={'reason': 'again'}).status_code == 400
    assert client.delete(f'/api/orders/{order_id}?db={db}',
                         json={'reason': 'again'}).status_code == 400


def test_refund_requires_reason_and_operator_is_forbidden(clean_db, client):
    db = clean_db
    client.post(f'/api/auth/login/admin?db={db}', json={'pin': '0000'})
    order_id = _sale(client, db)
    r = client.post(f'/api/orders/{order_id}/refund?db={db}', json={})
    assert r.status_code == 400
    assert r.get_json()['code'] == 'refund_reason_required'

    client.post(f'/api/auth/logout?db={db}')
    client.post(f'/api/auth/login?db={db}', json={'pin': '1234'})
    r = client.post(f'/api/orders/{order_id}/refund?db={db}',
                    json={'reason': 'no'})
    assert r.status_code == 403


def test_tab_cannot_be_refunded(clean_db, client):
    db = clean_db
    client.post(f'/api/auth/login/admin?db={db}', json={'pin': '0000'})
    client.post(f'/api/products/sections?db={db}', json={'name': 'Drinks'})
    client.post(f'/api/products/subsections?db={db}',
                json={'section_id': 1, 'name': 'Coffee'})
    client.post(f'/api/products/products?db={db}', json={
        'name': 'Coffee', 'price': 2.50, 'section_id': 1, 'subsection_id': 1})
    client.post(f'/api/cart/add?db={db}', json={'product_id': 1, 'quantity': 1})
    r = client.post(f'/api/orders/checkout?db={db}',
                    json={'payment_method': 'tab', 'guest_name': 'Tavolo 1'})
    order_id = r.get_json()['order_id']
    r = client.post(f'/api/orders/{order_id}/refund?db={db}',
                    json={'reason': 'unpaid'})
    assert r.status_code == 400
