"""Audit trail API: admin-only reading side of audit_log (2026-11-29)."""


def _admin(client, db):
    r = client.post(f'/api/auth/login/admin?db={db}', json={'pin': '0000'})
    assert r.status_code == 200


def test_audit_is_admin_only(clean_db, client):
    db = clean_db
    assert client.get(f'/api/audit/?db={db}').status_code == 403
    assert client.get(f'/api/audit/export?db={db}').status_code == 403

    _admin(client, db)
    assert client.get(f'/api/audit/?db={db}').status_code == 200


def test_audit_lists_newest_first_and_filters(clean_db, client):
    db = clean_db
    _admin(client, db)
    client.post(f'/api/auth/operators?db={db}',
                json={'name': 'Mario', 'pin': '2468'})

    r = client.get(f'/api/audit/?db={db}')
    assert r.status_code == 200
    rows = r.get_json()
    assert rows and rows[0]['action'] == 'operator_created'
    assert rows[0]['operator_name'] == 'admin'
    assert 'Mario' in rows[0]['details']
    ids = [row['id'] for row in rows]
    assert ids == sorted(ids, reverse=True)

    r = client.get(f'/api/audit/?db={db}&action=admin_login')
    assert r.status_code == 200
    assert {row['action'] for row in r.get_json()} == {'admin_login'}

    r = client.get(f'/api/audit/?db={db}&limit=1')
    assert len(r.get_json()) == 1


def test_audit_csv_export(clean_db, client):
    db = clean_db
    _admin(client, db)
    r = client.get(f'/api/audit/export?db={db}')
    assert r.status_code == 200
    assert r.mimetype == 'text/csv'
    text = r.get_data(as_text=True)
    assert text.splitlines()[0] == 'timestamp,operator,action,details'
    assert 'admin_login' in text


def test_operator_cannot_read_audit(clean_db, client):
    db = clean_db
    r = client.post(f'/api/auth/login?db={db}', json={'pin': '1234'})
    assert r.status_code == 200
    assert client.get(f'/api/audit/?db={db}').status_code == 403
