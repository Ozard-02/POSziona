"""QR pairing: the till address is one scan away (B3b, 2026-11-29)."""


def test_status_exposes_the_lan_url(client):
    data = client.get('/api/status').get_json()
    assert data['lan_url'].startswith('http://')
    assert data['lan_url'].endswith(':5000/')


def test_qr_svg_is_served_without_auth(client):
    r = client.get('/api/status/qr.svg')
    assert r.status_code == 200
    assert r.mimetype == 'image/svg+xml'
    svg = r.get_data(as_text=True)
    assert svg.lstrip().startswith('<?xml') or '<svg' in svg
    assert 'xmlns="http://www.w3.org/2000/svg"' in svg
    assert len(svg) > 500
    assert r.headers['Cache-Control'] == 'no-store'


def test_qr_uses_the_current_lan_ip(monkeypatch, client):
    import app.utils.discovery as discovery

    monkeypatch.setattr(discovery, 'get_lan_ip', lambda: '192.168.1.10')
    assert client.get('/api/status').get_json()['lan_url'] == \
        'http://192.168.1.10:5000/'
    r = client.get('/api/status/qr.svg')
    assert r.status_code == 200


def test_admin_has_the_connect_devices_card(client):
    html = client.get('/admin').get_data(as_text=True)
    assert 'data-section="connect"' in html
    assert 'id="admin-connect"' in html
    assert 'id="connect-qr"' in html
    assert 'id="connect-url"' in html
    assert 'id="connect-copy-btn"' in html
