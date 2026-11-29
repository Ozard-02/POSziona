"""
Login page: remote-connect must not loop on the mode screen.

Regression test for the 2026-10-12 report ("browser keeps looping"):
the Connect button reloaded the server root, which renders the mode
selection again — typing the very IP you were already on looped forever.
"""
import re


def test_login_shell_markers(client):
    """Login shell renders on / and /?mode=local, with connect + reconnect hooks."""
    for path in ('/', '/?mode=local'):
        r = client.get(path)
        assert r.status_code == 200, path
        html = r.get_data(as_text=True)
        assert 'startup-screen' in html
        assert 'login-form-container' in html
    # Connect: same-origin shows login, hop carries ?mode=local (no mode loop).
    # The page no longer needs to parse it: sign-in is the default screen.
    assert "?mode=local" in html
    assert "origin === window.location.origin" in html  # own IP retyped: no hop
    assert "origin + '/?mode=local'" in html  # probe-then-hop, no blind navigate
    # One-tap reconnect: localStorage recent list.
    assert 'id="recent-servers"' in html
    assert 'id="recent-list"' in html
    assert 'posServers' in html
    assert 'recent-title' in html  # label text comes from translations.js
    # Connect probes before hopping (no dead pages), errors inline (no alert).
    assert 'probeThenGo' in html
    assert 'normalizeServerInput' in html  # bare host gains :5000, like terminal
    assert "'/api/status'" in html or '"/api/status"' in html
    assert 'connected_screens' in html
    assert 'id="remote-error"' in html
    assert 'id="login-error"' in html
    assert 'alert(' not in html


def test_login_starts_on_sign_in(client):
    """The PIN screen is the default; server/mode choice is a detour.

    2026-11-29 polish: a non-technical operator opening the till should
    not have to answer "this till or another one" before signing in.
    """
    html = client.get('/').get_data(as_text=True)
    assert 'id="startup-screen" class="auth-panel hidden"' in html
    assert 'id="login-form-container" class="login-form-container auth-panel"' in html
    assert 'id="switch-till"' in html
    assert 'id="back-to-sign-in"' in html
    assert "switchTillBtn.addEventListener('click', showStartup)" in html
    assert "backToSignInBtn.addEventListener('click', showLoginForm)" in html
    # Status is shared by both panels and has a reserved height.
    assert 'id="server-status"' in html
    assert 'id="server-identity"' in html
    assert "setServerStatus('offline'" in html


def test_remote_panel_lives_outside_hidden_parent(client):
    """'Connect to Remote' must reveal the IP input (2026-10-12: dead button).

    The #remote-connect panel used to sit inside #startup-screen while its
    handler hid that parent — the input stayed invisible forever.
    """
    html = client.get('/').get_data(as_text=True)
    assert 'id="mode-options"' in html
    assert "modeOptions.classList.add('hidden')" in html
    assert "modeOptions.classList.remove('hidden')" in html
    # Only the two top-level screens (sign-in + first-run) may hide the
    # whole startup panel; the mode/remote handlers must not.
    assert html.count("startupScreen.classList.add('hidden')") == 2


def test_inline_login_js_parses():
    """Syntax smoke for the inline <script> (node --check when available)."""
    import shutil
    import subprocess
    import tempfile
    import os

    root = os.path.dirname(os.path.dirname(os.path.dirname(
        os.path.abspath(__file__))))
    html_path = os.path.join(root, 'app', 'ui', 'templates', 'login.html')
    with open(html_path) as f:
        html = f.read()
    scripts = re.findall(r'<script>(.*?)</script>', html, re.DOTALL)
    assert scripts, 'no inline script found in login.html'
    if shutil.which('node') is None:
        return
    for i, src in enumerate(scripts):
        with tempfile.NamedTemporaryFile('w', suffix='.js',
                                         delete=False) as f:
            f.write(src)
            tmp = f.name
        try:
            subprocess.run(['node', '--check', tmp], check=True,
                           capture_output=True, timeout=30)
        finally:
            os.unlink(tmp)


def test_login_asks_for_the_operator(client):
    """The identity is chosen, not guessed from the PIN (one PIN shared by
    two operators used to bill the first one alphabetically)."""
    html = client.get('/').get_data(as_text=True)
    assert 'id="operator-select"' in html
    assert 'id="no-operators"' in html
    assert 'loadOperatorOptions' in html      # roster fetch, shared helper
    assert 'focusFirstField' in html
    assert 'operator_id' in html              # sent in the login body
    assert 'admin-login-btn' not in html      # one login; role decides access
    assert 'aria-label="PIN"' in html
    # Single active operator → the picker hides and the PIN is focused:
    # the keyboard flow keeps today's 4 keys + Enter.
    assert 'options.length > 1' in html
    assert "classList.toggle('hidden', roster.length <= 1)" in html


def test_operator_name_is_visible_after_login():
    """The header used to show only the party: on a shared till nobody
    could tell who was selling."""
    import os
    root = os.path.dirname(os.path.dirname(os.path.dirname(
        os.path.abspath(__file__))))
    for page in ('pos.html', 'admin.html', 'dashboard.html'):
        with open(os.path.join(root, 'app', 'ui', 'templates', page)) as f:
            assert 'data-operator-identity' in f.read(), page
    with open(os.path.join(root, 'app', 'ui', 'static', 'js', 'app.js')) as f:
        app_js = f.read()
    assert 'function renderOperatorIdentity()' in app_js
    assert "auth/operators/roster" in app_js


def test_login_defaults_to_italian(client, clean_db):
    """Fresh installs and the first paint use the Italian default."""
    html = client.get('/').get_data(as_text=True)
    assert '<html lang="it"' in html
    assert 'window.POSZIONA_UI_LANG = "it";' in html


def test_login_follows_configured_language(client, clean_db):
    """The home follows the device language (it was always 'en' before)."""
    from app.services.settings_service import update_device_setting

    update_device_setting('language', 'en')
    html = client.get('/').get_data(as_text=True)
    assert '<html lang="en"' in html
    assert 'window.POSZIONA_UI_LANG = "en";' in html
