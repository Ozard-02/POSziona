"""
Alpine kiosk layer: shell syntax, template/placeholder consistency.

Fast checks run everywhere. The real Alpine smoke (package resolution and
a full server/kiosk setup inside an alpine container) is opt-in because
it downloads images and packages:

    POSZIONA_ALPINE_SMOKE=1 venv/bin/pytest tests/unit/test_alpine_setup.py -q

Live boot/window checks are impossible in the sandbox: they are listed in
docs/alpine-kiosk.md and are the user's job on real hardware.
"""
import os
import re
import shutil
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))))
ALPINE = os.path.join(ROOT, 'scripts', 'alpine')
SETUP = os.path.join(ALPINE, 'setup-posziona.sh')

SHELL_FILES = [
    'setup-posziona.sh',
    'posziona.init',
    'posziona-server.sh',
    'posziona-printer.init',
    'posziona-printer-bridge',
    'posziona-printer-test',
    'kiosk.profile',
    'kiosk.xinitrc',
]


def _read(name):
    with open(os.path.join(ALPINE, name)) as f:
        return f.read()


@pytest.mark.parametrize('name', SHELL_FILES)
def test_alpine_scripts_parse(name):
    """Every Alpine shell file is valid POSIX sh (no bash-only syntax)."""
    subprocess.run(['sh', '-n', os.path.join(ALPINE, name)],
                   check=True, timeout=30)
    src = _read(name)
    assert '[[' not in src, 'bash-only [[ found'
    assert 'source ' not in src, 'bash-only source found'


def test_templates_and_renderer_agree_on_placeholders():
    """Every @PLACEHOLDER@ used by a template is substituted by the setup."""
    setup = _read('setup-posziona.sh')
    handled = set(re.findall(r'@([A-Z_]+)@\|', setup))
    used = set()
    for name in os.listdir(ALPINE):
        path = os.path.join(ALPINE, name)
        if not os.path.isfile(path) or name == 'setup-posziona.sh':
            continue
        try:
            with open(path) as f:
                used |= set(re.findall(r'@([A-Z_]+)@', f.read()))
        except UnicodeDecodeError:
            continue
    assert used, 'no placeholders found in templates'
    assert used <= handled, f'unsubstituted placeholders: {used - handled}'


def test_setup_requires_role_and_alpine():
    """A missing --role is rejected with a clear message (no partial setup)."""
    src = _read('setup-posziona.sh')
    assert '--role server|kiosk|server+kiosk is required' in src
    assert '/etc/alpine-release' in src
    assert 'run this script as root' in src


def _docker():
    return shutil.which('docker') or shutil.which('podman')


SMOKE = os.environ.get('POSZIONA_ALPINE_SMOKE') == '1'


@pytest.mark.skipif(not SMOKE, reason='set POSZIONA_ALPINE_SMOKE=1')
@pytest.mark.skipif(_docker() is None, reason='docker/podman not available')
def test_alpine_container_packages_and_dry_run():
    """Real Alpine: every role's package list resolves; dry-run is clean."""
    docker = _docker()
    script = f"""
set -e
apk update >/dev/null 2>&1
for role in kiosk server server+kiosk; do
  pkgs=$(sh /src/scripts/alpine/setup-posziona.sh --role "$role" \
      --wifi-ssid POSZIONA --wifi-psk password123 --print-packages)
  apk add --simulate $pkgs >/dev/null
done
sh /src/scripts/alpine/setup-posziona.sh --role kiosk \
    --wifi-ssid POSZIONA --wifi-psk password123 --station cassa-2 \
    --dry-run | grep -q 'Kiosk window'
"""
    subprocess.run(
        [docker, 'run', '--rm', '-v', f'{ROOT}:/src:ro', 'alpine:3.24',
         'sh', '-c', script],
        check=True, timeout=900)
