"""Portable ZIP backup: one file out, one file back (B5a, 2026-11-29)."""
import io
import json
import sqlite3
import zipfile

from app.database.connection import _get_party_db_path


def _admin(client, db):
    assert client.post(f'/api/auth/login/admin?db={db}',
                       json={'pin': '0000'}).status_code == 200


def _export(client, db):
    r = client.get(f'/api/parties/backup.zip?db={db}')
    assert r.status_code == 200, r.get_data(as_text=True)
    assert r.mimetype == 'application/zip'
    return r.get_data()


def _zip_bytes(files):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as z:
        for name, data in files.items():
            z.writestr(name, data)
    return buf.getvalue()


def test_export_contains_manifest_and_party_db(clean_db, client):
    db = clean_db
    _admin(client, db)
    data = _export(client, db)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = set(z.namelist())
        manifest = json.loads(z.read('manifest.json'))
    assert 'parties/test_party.db' in names
    assert manifest['app'] == 'posziona'
    assert 'test_party' in manifest['parties']


def test_restore_round_trip_removes_a_later_sale(clean_db, client):
    db = clean_db
    _admin(client, db)
    data = _export(client, db)

    # A product created after the backup must be gone after restore.
    r = client.post(f'/api/products/sections?db={db}', json={'name': 'After'})
    assert r.status_code == 201
    conn = sqlite3.connect(_get_party_db_path(db))
    assert conn.execute("SELECT COUNT(*) FROM sections WHERE name='After'").fetchone()[0] == 1
    conn.close()

    r = client.post(
        f'/api/parties/backup.zip/restore?db={db}',
        data={'file': (io.BytesIO(data), 'backup.zip')},
        content_type='multipart/form-data')
    assert r.status_code == 200, r.get_data(as_text=True)
    assert r.get_json()['parties'] == ['test_party']

    conn = sqlite3.connect(_get_party_db_path(db))
    try:
        assert conn.execute(
            "SELECT COUNT(*) FROM sections WHERE name='After'").fetchone()[0] == 0
    finally:
        conn.close()


def test_restore_rejects_traversal_and_foreign_files(clean_db, client):
    db = clean_db
    _admin(client, db)
    evil = _zip_bytes({
        'manifest.json': json.dumps({'app': 'posziona'}),
        'parties/../../escape.db': b'not a db',
    })
    r = client.post(
        f'/api/parties/backup.zip/restore?db={db}',
        data={'file': (io.BytesIO(evil), 'evil.zip')},
        content_type='multipart/form-data')
    assert r.status_code == 400

    foreign = _zip_bytes({
        'manifest.json': json.dumps({'app': 'other'}),
    })
    r = client.post(
        f'/api/parties/backup.zip/restore?db={db}',
        data={'file': (io.BytesIO(foreign), 'foreign.zip')},
        content_type='multipart/form-data')
    assert r.status_code == 400


def test_restore_refuses_while_a_screen_is_connected(monkeypatch, clean_db, client):
    db = clean_db
    _admin(client, db)
    data = _export(client, db)
    import app.utils.events as events
    monkeypatch.setattr(events, 'listener_count', lambda: 1)
    r = client.post(
        f'/api/parties/backup.zip/restore?db={db}',
        data={'file': (io.BytesIO(data), 'backup.zip')},
        content_type='multipart/form-data')
    assert r.status_code == 400
    assert 'Close every POS screen' in r.get_json()['error']


def test_admin_backup_buttons_are_wired(client):
    html = client.get('/admin').get_data(as_text=True)
    assert 'id="export-backup-btn"' in html
    assert 'id="restore-backup-btn"' in html
    assert 'id="restore-backup-file"' in html
    assert 'parties/backup.zip' in open('app/ui/static/js/admin.js').read()
