"""Idle logout wiring (2026-11-29, B1b).

auto_logout_minutes was a dead setting: it existed in DEFAULT_SETTINGS but
nothing read it. The shared till now returns to the PIN screen after idle.
"""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
JS = os.path.join(ROOT, 'app', 'ui', 'static', 'js')


def _read(*parts):
    with open(os.path.join(*parts)) as f:
        return f.read()


def test_auto_logout_is_wired_on_every_app_screen():
    app_js = _read(JS, 'app.js')
    assert 'function initAutoLogout(' in app_js
    assert "fetch('/api/auth/logout?db='" in app_js
    assert "window.location.href = '/?mode=local'" in app_js
    assert 'clearTimeout(_autoLogoutTimer)' in app_js

    for name in ('pos.js', 'admin.js', 'dashboard.js'):
        assert 'initAutoLogout(' in _read(JS, name), name


def test_auto_logout_setting_is_editable():
    html = _read(ROOT, 'app', 'ui', 'templates', 'admin.html')
    assert 'name="auto_logout_minutes"' in html
    translations = _read(JS, 'translations.js')
    assert translations.count('auto_logout_label:') == 2
