"""Admin diagnostics snapshot (B5b, 2026-11-29)."""


def test_diagnostics_is_admin_only(clean_db, client):
    db = clean_db
    assert client.get(f'/api/parties/diagnostics?db={db}').status_code == 403
    assert client.post(f'/api/auth/login?db={db}', json={'pin': '1234'}).status_code == 200
    assert client.get(f'/api/parties/diagnostics?db={db}').status_code == 403


def test_diagnostics_shape(clean_db, client):
    db = clean_db
    assert client.post(f'/api/auth/login/admin?db={db}',
                       json={'pin': '0000'}).status_code == 200
    r = client.get(f'/api/parties/diagnostics?db={db}')
    assert r.status_code == 200
    data = r.get_json()
    for key in ('version', 'data_dir', 'disk_free_mb', 'parties',
                'snapshots', 'connected_screens', 'db_writable'):
        assert key in data
    assert data['version']


def test_admin_has_the_diagnostics_block(client):
    html = client.get('/admin').get_data(as_text=True)
    assert 'id="diagnostics-box"' in html
    assert 'id="diagnostics-refresh-btn"' in html
    js = open('app/ui/static/js/admin.js').read()
    assert 'parties/diagnostics' in js
