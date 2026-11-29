"""UI dialogs and JS translation keys (2026-11-29 polish).

The app had two dialog systems and 17 native prompt()/confirm() calls:
they broke the kiosk look, could not be translated or styled, and scared
operators. One shared dialog in app.js now serves POS, reports and admin.
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
JS = os.path.join(ROOT, 'app', 'ui', 'static', 'js')


def _read(name):
    with open(os.path.join(JS, name)) as f:
        return f.read()


def test_no_native_prompt_or_confirm_left():
    """Normal use must not fall back to browser chrome."""
    for name in ('admin.js', 'pos.js', 'dashboard.js'):
        source = _read(name)
        assert not re.search(r'(?<![.\w])prompt\s*\(', source), name
        assert not re.search(r'(?<![.\w])confirm\s*\(', source), name


def test_shared_dialog_is_keyboard_first():
    app_js = _read('app.js')
    assert 'function showDialog(' in app_js
    assert 'function confirmDialog(' in app_js
    assert 'function promptDialog(' in app_js
    assert "e.key === 'Escape'" in app_js
    assert "e.key !== 'Tab'" in app_js
    assert 'previousFocus' in app_js
    assert "setAttribute('role', 'dialog')" in app_js
    assert "setAttribute('aria-modal', 'true')" in app_js
    # Enter confirms from any field; the textarea exception keeps notes.
    assert "e.target.tagName !== 'TEXTAREA'" in app_js


def test_every_js_translation_key_exists_in_both_locales():
    used = set()
    for name in ('admin.js', 'app.js', 'dashboard.js', 'pos.js'):
        used |= set(re.findall(r"\bt\('([^']+)'\)", _read(name)))
    translations = _read('translations.js')
    en_part, it_part = translations.split('    it: {', 1)
    en = set(re.findall(r'^\s{8}([a-z0-9_]+):', en_part, re.M))
    it = set(re.findall(r'^\s{8}([a-z0-9_]+):', 'x' + it_part, re.M))
    assert used, 'no t() calls parsed'
    assert not (used - en), 'missing en keys: %s' % sorted(used - en)
    assert not (used - it), 'missing it keys: %s' % sorted(used - it)
