# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller onefile spec — headless server binary.

Produces `posziona-server` (Linux) / `posziona-server.exe` (Windows):
a console process with the Flask server, no pywebview, no window, no
browser. It is the intended way to leave the main till running.
"""
import os
from PyInstaller.utils.hooks import collect_submodules

base = os.path.abspath('.')

hiddenimports = collect_submodules('app')
hiddenimports += ['segno']

datas = []
for subdir in ['app/ui/templates', 'app/ui/static']:
    src = os.path.join(base, subdir)
    if os.path.exists(src):
        datas.append((src, subdir))

a = Analysis(
    [os.path.join(base, 'scripts', 'entry_point_server.py')],
    pathex=[base],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    exclude_binaries=True,
    noarchive=False,
    # A server must not carry the GUI stack: app.main imports webview
    # lazily, but PyInstaller follows that import and would pull the
    # whole bundled Qt WebEngine into the server binary.
    excludes=['webview', 'qtpy', 'PySide6', 'PyQt5', 'PyQt6', 'PySide2',
              'cefpython3'],
)

pyz = PYZ(a.pure, a.zipped_data)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='posziona-server',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_dir=None,
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
