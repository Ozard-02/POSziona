# Posziona System

A lightweight, offline Point of Sale application for parties/events.

Current release: **v0.5.0** — see [CHANGELOG.md](CHANGELOG.md).

## Quick Start

```bash
# Setup (one-time)
cd posziona
python -m venv venv
source venv/bin/activate  # Linux/Mac
# or venv\Scripts\activate  # Windows
pip install -r requirements.txt

# Run
python scripts/run_pos.py
```

## Tech Stack

- **Backend**: Python + Flask
- **UI**: pywebview (native desktop window wrapping Flask app)
- **Database**: SQLite (one file per party + one shared templates DB)
- **Frontend**: HTML/CSS/JS served by Flask

## Binaries

- `posziona` / `posziona.exe` — the app window. On Linux it bundles Qt
  WebEngine, so it does **not** need system GTK/WebKit or a browser.
- `posziona-server` / `posziona-server.exe` — headless till: a console
  process with logs and Ctrl-C. Use this on the main till.
- Normal launches never open the system browser. `--allow-browser` is the
  explicit one-off emergency fallback.

## Linux notes

- Data lives in `~/.posziona/` (`POSZIONA_DATA_DIR` overrides).
- From source, `pip install -r requirements.txt` installs PySide6 on Linux
  (the bundled Qt WebEngine window). GTK is used when available; Qt is the
  fallback.
- Clients find servers on the same Wi-Fi automatically (UDP beacon,
  opt out: `POSZIONA_NO_BEACON=1`).
- Same machine: run server in one terminal, client in another — localhost
  is detected automatically, one shared `~/.posziona/`.
- Wi-Fi / hotspot: the server prints `Other devices on this network:
  http://<lan-ip>:5000/`. If the client finds nothing (some hotspots and
  guest networks block discovery broadcasts — iPhone hotspots isolate
  clients entirely), type that URL in manually when asked.

## Structure

See `STRUCTURE.md` for full project layout.

## License

MIT — see [LICENSE](LICENSE).
