"""Voiding a sale requires a reason and leaves it in the audit trail."""
import sqlite3

from app.database.connection import _get_party_db_path


def _sale(client, db):
    client.post(f'/api/products/sections?db={db}', json={'name': 'Drinks'})
    client.post(f'/api/products/subsections?db={db}',
                json={'section_id': 1, 'name': 'Coffee'})
    client.post(f'/api/products/products?db={db}', json={
        'name': 'Coffee', 'price': 2.50, 'section_id': 1, 'subsection_id': 1,
        'stock': 10})
    client.post(f'/api/cart/add?db={db}', json={'product_id': 1, 'quantity': 1})
    r = client.post(f'/api/orders/checkout?db={db}', json={'payment_method': 'cash'})
    assert r.status_code == 201
    return r.get_json()['order_id']


def test_void_requires_a_reason(clean_db, client):
    db = clean_db
    client.post(f'/api/auth/login/admin?db={db}', json={'pin': '0000'})
    order_id = _sale(client, db)

    r = client.delete(f'/api/orders/{order_id}?db={db}')
    assert r.status_code == 400
    assert r.get_json()['code'] == 'void_reason_required'

    r = client.delete(f'/api/orders/{order_id}?db={db}', json={'reason': '   '})
    assert r.status_code == 400

    r = client.delete(f'/api/orders/{order_id}?db={db}',
                      json={'reason': 'customer left'})
    assert r.status_code == 200

    conn = sqlite3.connect(_get_party_db_path(db))
    try:
        details = [row[0] for row in conn.execute(
            "SELECT details FROM audit_log WHERE action = 'order_voided'")]
        stock = conn.execute("SELECT stock_count FROM products WHERE id = 1").fetchone()[0]
    finally:
        conn.close()
    assert details and 'customer left' in details[-1]
    assert stock == 10  # the sale had decremented it to 9


def test_operator_cannot_void(clean_db, client):
    db = clean_db
    client.post(f'/api/auth/login/admin?db={db}', json={'pin': '0000'})
    order_id = _sale(client, db)
    client.post(f'/api/auth/logout?db={db}')
    client.post(f'/api/auth/login?db={db}', json={'pin': '1234'})
    r = client.delete(f'/api/orders/{order_id}?db={db}',
                      json={'reason': 'not allowed'})
    assert r.status_code == 403
