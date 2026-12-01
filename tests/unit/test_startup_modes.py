"""
Startup-sequence audit (Phase 7f): mode prompt, no silent servers, identity.
"""
import builtins
import os

import pytest

import app.main as main_mod


@pytest.mark.parametrize('answer,expected', [('2', 'server'), ('', 'all'), ('EOF', 'all')])
def test_select_mode(monkeypatch, answer, expected):
    """Choices map to modes; blank and EOF fall back to 'all'."""
    if answer == 'EOF':
        def boom(*a):
            raise EOFError
        monkeypatch.setattr(builtins, 'input', boom)
    else:
        monkeypatch.setattr(builtins, 'input', lambda *a: answer)
    assert main_mod.select_mode() == expected


def test_main_no_mode_non_tty_defaults_all(monkeypatch, capsys):
    """Double-clicked binary / pipe: no prompt, straight to 'all'."""
    called = []
    monkeypatch.setattr(main_mod, 'run_server_and_client',
                        lambda: called.append(True))
    monkeypatch.setattr(main_mod, '_maybe_auto_setup_window', lambda: False)
    monkeypatch.setattr('sys.stdin.isatty', lambda: False)
    main_mod.main(mode=None)
    assert called == [True]
    assert 'Mode: all' in capsys.readouterr().out


def test_main_no_mode_tty_prompts(monkeypatch):
    """Terminal without flags: the (previously dead) prompt is used."""
    called = []
    monkeypatch.setattr(main_mod, 'run_server_only',
                        lambda: called.append(True))
    monkeypatch.setattr(main_mod, '_maybe_auto_setup_window', lambda: False)
    monkeypatch.setattr('sys.stdin.isatty', lambda: True)
    monkeypatch.setattr(builtins, 'input', lambda *a: '2')
    main_mod.main(mode=None)
    assert called == [True]


def test_client_auto_localhost_names_override(monkeypatch, capsys):
    """Silent localhost attach now tells how to pick another server."""
    class FakeWebview:
        settings = {}

        def create_window(self, **kw):
            return object()

        def start(self, **kw):
            return None

    monkeypatch.setattr(main_mod, 'webview', FakeWebview())
    monkeypatch.setattr(main_mod, 'check_server_ready', lambda *a, **k: True)
    main_mod.run_client_only()
    out = capsys.readouterr().out
    assert 'this machine' in out
    assert '--server-url' in out


def test_login_identity_markers(client):
    """The shared status line shows WHICH server this page comes from."""
    html = client.get('/').get_data(as_text=True)
    assert 'id="server-status"' in html
    assert 'id="server-identity"' in html
    assert "setServerStatus('online'" in html
    assert "setServerStatus('offline'" in html


def test_server_start_warns_about_live_network_server(monkeypatch, capsys):
    """Second box starting up warns (split-brain) instead of silently forking sales."""
    import time as _time
    monkeypatch.setattr('app.utils.discovery.discover', lambda *a, **k: [
        {'name': 'CASSA-1', 'host': '192.168.1.10', 'port': 5000,
         'url': 'http://192.168.1.10:5000/', 'version': '0.1.6'}])
    monkeypatch.setattr(_time, 'sleep', lambda *a: None)

    main_mod._warn_if_other_server_live()

    out = capsys.readouterr().out
    assert 'another POSziona server' in out
    assert 'CASSA-1' in out and 'http://192.168.1.10:5000/' in out
    assert 'two different places' in out


def test_server_start_quiet_when_alone(monkeypatch, capsys):
    """No beacons → no warning, no delay."""
    import time as _time
    calls = []
    monkeypatch.setattr('app.utils.discovery.discover',
                        lambda *a, **k: [])
    monkeypatch.setattr(_time, 'sleep', lambda s: calls.append(s))

    main_mod._warn_if_other_server_live()

    assert capsys.readouterr().out == ''
    assert calls == []


def test_server_check_opt_out(monkeypatch):
    """POSZIONA_NO_SERVER_CHECK=1 skips the listen (scripts, tests)."""
    monkeypatch.setenv('POSZIONA_NO_SERVER_CHECK', '1')
    monkeypatch.setattr('app.utils.discovery.discover',
                        lambda *a, **k: (_ for _ in ()).throw(AssertionError))
    main_mod._warn_if_other_server_live()  # must not raise


def test_port_busy_fails_without_beacon_or_scheduler(monkeypatch, capsys):
    """A port held by another program must not be announced (R14).

    Regression: the beacon + snapshot scheduler started BEFORE app.run,
    so a busy port left clients offering a dead server.
    """
    import socket
    import app.services.backup_service as backups
    import app.utils.discovery as disc
    import app.utils.instance_lock as instance_lock

    held = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    held.bind(('127.0.0.1', 0))
    held.listen(1)
    port = held.getsockname()[1]
    calls = []
    monkeypatch.setattr(main_mod, 'PORT', port)
    monkeypatch.setattr(main_mod, 'BIND_HOST', '127.0.0.1')
    monkeypatch.setattr(instance_lock, 'acquire', lambda: True)
    monkeypatch.setattr(disc, 'start_beacon_loop',
                        lambda *a, **k: calls.append('beacon') or
                        type('S', (), {'set': lambda self: None})())
    monkeypatch.setattr(backups, 'start_backup_scheduler',
                        lambda: calls.append('scheduler'))
    main_mod._server_failed.clear()
    main_mod._server_serving.clear()
    try:
        main_mod.start_server()  # must return immediately, not serve
    finally:
        held.close()

    assert calls == []                       # nothing announced/scheduled
    assert main_mod._server_failed.is_set()
    assert not main_mod._server_serving.is_set()
    assert f'port {port} is already in use' in capsys.readouterr().out


# ============================================================
# Kiosk tills (docs/alpine-kiosk.md): --kiosk + --station
# ============================================================
def test_parse_args_kiosk_and_station_set_env(monkeypatch):
    for var in ('POSZIONA_KIOSK', 'POSZIONA_STATION'):
        monkeypatch.delenv(var, raising=False)
    mode, url = main_mod.parse_args(
        ['--mode', 'client', '--kiosk', '--station', 'Cassa-2'])
    assert mode == 'client'
    assert url is None
    assert os.environ['POSZIONA_KIOSK'] == '1'
    assert os.environ['POSZIONA_STATION'] == 'cassa-2'
    assert main_mod._kiosk_mode() is True
    assert main_mod._station_from_env() == 'cassa-2'


def test_parse_args_rejects_bad_station():
    with pytest.raises(SystemExit) as exc_info:
        main_mod.parse_args(['--station', 'bad name'])
    assert exc_info.value.code == 2


def test_with_station_keeps_existing_query():
    assert main_mod._with_station('http://x:5000/', 'cassa-2') == \
        'http://x:5000/?station=cassa-2'
    assert main_mod._with_station('http://x:5000/?mode=local', 'cassa-2') == \
        'http://x:5000/?mode=local&station=cassa-2'
    assert main_mod._with_station('http://x:5000/', '') == 'http://x:5000/'


def test_window_options_normal_vs_kiosk():
    normal = main_mod._window_options(False)
    assert normal['fullscreen'] is False and normal['resizable'] is True
    kiosk = main_mod._window_options(True)
    assert kiosk['fullscreen'] is True
    assert kiosk['frameless'] is True
    assert kiosk['resizable'] is False


def test_wait_until_reachable_loads_the_station_url(monkeypatch):
    """The wait thread swaps the wait page for the POS when the server is up."""
    loaded = []

    class Window:
        def load_url(self, url):
            loaded.append(url)

    polls = {'n': 0}

    def reachable(url, timeout=1):
        polls['n'] += 1
        return polls['n'] >= 2

    monkeypatch.setattr(main_mod, '_server_reachable', reachable)
    monkeypatch.setattr(main_mod.time, 'sleep', lambda s: None)

    assert main_mod._wait_until_reachable(
        'http://10.42.0.1:5000/', Window(), 'cassa-2') is True
    assert loaded == ['http://10.42.0.1:5000/?station=cassa-2']


class _FakeView:
    def __init__(self):
        self.window_kwargs = None
        self.start_kwargs = None

    def create_window(self, **kw):
        self.window_kwargs = kw
        return object()

    def start(self, **kw):
        self.start_kwargs = kw


def test_kiosk_client_opens_wait_page_then_pos(monkeypatch):
    """Kiosk boot with the server down: friendly wait page + retry thread."""
    fake = _FakeView()
    monkeypatch.setattr(main_mod, '_get_webview', lambda: fake)
    monkeypatch.setattr(main_mod, '_server_reachable', lambda *a, **k: False)
    monkeypatch.setattr(main_mod, '_qt_backend_available', lambda: False)
    monkeypatch.setenv('POSZIONA_KIOSK', '1')
    monkeypatch.setenv('POSZIONA_STATION', 'cassa-2')

    main_mod.run_client_only(server_url='http://10.42.0.1:5000/')

    kw = fake.window_kwargs
    assert kw['fullscreen'] is True and kw['frameless'] is True
    assert kw['resizable'] is False
    assert 'html' in kw and 'Connessione al server' in kw['html']
    assert 'cassa-2' in kw['html']
    assert callable(fake.start_kwargs['func'])


def test_kiosk_client_with_server_up_loads_directly(monkeypatch):
    """Server already reachable at boot: no wait page, station in the URL."""
    fake = _FakeView()
    monkeypatch.setattr(main_mod, '_get_webview', lambda: fake)
    monkeypatch.setattr(main_mod, '_server_reachable', lambda *a, **k: True)
    monkeypatch.setattr(main_mod, '_qt_backend_available', lambda: False)
    monkeypatch.setenv('POSZIONA_KIOSK', '1')
    monkeypatch.setenv('POSZIONA_STATION', 'cassa-2')

    main_mod.run_client_only(server_url='http://10.42.0.1:5000/')

    kw = fake.window_kwargs
    assert 'html' not in kw
    assert kw['url'] == 'http://10.42.0.1:5000/?station=cassa-2'
    assert 'func' not in fake.start_kwargs
