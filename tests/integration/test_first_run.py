"""First-run setup: create the one party with chosen PINs (B4, 2026-11-29)."""
import sqlite3

import pytest

import app.services.party_service as party_service
from app.database.connection import _get_party_db_path
from app.services.auth_service import verify_pin


def test_first_party_sets_both_pins_and_operator_name(monkeypatch):
    monkeypatch.setattr(party_service, 'list_parties', lambda: [])
    db = party_service.create_first_party(
        'first_run_test', '2468', 'Mario', '9753')
    try:
        conn = sqlite3.connect(_get_party_db_path(db))
        try:
            rows = {r[0]: r[1] for r in conn.execute(
                "SELECT name, pin_hash FROM operators")}
        finally:
            conn.close()
        assert 'Mario' in rows
        assert verify_pin('2468', rows['admin'])
        assert verify_pin('9753', rows['Mario'])
        assert not verify_pin('0000', rows['admin'])
    finally:
        party_service.delete_party(db)


def test_first_party_refuses_when_one_exists(monkeypatch):
    monkeypatch.setattr(party_service, 'list_parties',
                        lambda: [{'name': 'existing'}])
    with pytest.raises(ValueError, match='already exists'):
        party_service.create_first_party('x', '2468', 'Mario', '9753')


def test_first_party_rejects_weak_pins(monkeypatch):
    monkeypatch.setattr(party_service, 'list_parties', lambda: [])
    with pytest.raises(ValueError, match='obvious'):
        party_service.create_first_party('x', '1111', 'Mario', '9753')


def test_first_run_endpoint_is_closed_once_configured(monkeypatch, client):
    """The unauthenticated endpoint cannot mint parties on a live server."""
    import app.api.parties as parties_api

    def refuse(*args, **kwargs):
        raise ValueError('A party already exists — log in instead')

    monkeypatch.setattr(parties_api, 'create_first_party', refuse)
    r = client.post('/api/parties/first-run', json={
        'party_name': 'Sneaky', 'admin_pin': '2468',
        'operator_name': 'Mario', 'operator_pin': '9753'})
    assert r.status_code == 400
    assert 'already exists' in r.get_json()['error']


def test_login_has_the_first_run_panel(client):
    html = client.get('/').get_data(as_text=True)
    assert 'id="first-run-panel"' in html
    assert 'id="first-run-name"' in html
    assert 'id="first-run-admin-pin"' in html
    assert 'id="first-run-operator-pin"' in html
    assert 'id="first-run-template"' in html
    assert "{fallback: false}" in html
