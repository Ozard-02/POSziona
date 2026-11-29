"""Console-only entry point for PyInstaller server builds.

`posziona-server` / `posziona-server.exe` starts Flask and stays a normal
process: visible console, LAN URL, Ctrl-C to stop. No pywebview import,
no window, no browser.
"""
import os
import sys

if getattr(sys, 'frozen', False):
    _bundle_dir = os.path.dirname(sys.executable)
    if hasattr(sys, '_MEIPASS'):  # type: ignore[attr-defined]
        _bundle_dir = sys._MEIPASS  # type: ignore[attr-defined]
    sys.path.insert(0, _bundle_dir)
else:
    _bundle_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    sys.path.insert(0, _bundle_dir)

from app.main import main

if __name__ == '__main__':
    main(mode='server')
