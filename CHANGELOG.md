# Changelog

All notable changes to Posziona. Versions follow `vMAJOR.MINOR.PATCH`
tags; the app version is shown in the login status line and `/api/status`.

## v0.5.0 — 2026-11-29

The native-window release: no external browser in normal use, and a
separate headless server binary.

### Added
- **Linux app window without system packages**: the frozen release
  bundles Qt WebEngine (PySide6) and opens its own window; no
  webkit2gtk/python-gobject install and no system browser.
- **`posziona-server` / `posziona-server.exe`**: a console-only binary
  (about 16 MB) that runs the till headless with visible logs and
  Ctrl-C. This is the intended main-till process.
- `--allow-browser` (or `POSZIONA_ALLOW_BROWSER=1`): one-off emergency
  browser fallback.

### Changed
- Normal launches **never open the system browser** anymore. `all`/client
  keep serving/exit with an actionable message if no window can open.
- Qt is tried first when GTK is unusable (the frozen Linux bundle), so
  there is no slow failing GTK attempt before the real window.
- SIGTERM closes the Qt window too and exits 0 after checkpointing.
- Windowed builds show a native error box when the window cannot open.
- CI builds and publishes four assets: `posziona`, `posziona.exe`,
  `posziona-server`, `posziona-server.exe`.

### Tests
- Pruned 353 → 323 duplicate tests without losing behavior coverage;
  one seeded DB per session is copied per test, templates schema once.
  Warm suite ~43s on an idle machine.

## v0.4.0 — 2026-11-29

Second release of the day: the connection, money, onboarding and backup
work that follows the business roadmap. Existing data is migrated
automatically (`orders.status` is added with default `completed`); no
manual step is needed.

### Added
- **First-run setup**: on a fresh install the login page asks for the
  party name, admin PIN, operator and optional template instead of
  silently creating `default`. Custom PINs are set immediately and weak
  PINs are refused.
- **QR pairing**: Admin → Connect devices shows the LAN URL, a QR code and
  a Copy-link button (clipboard API with a plain-HTTP fallback). Scan from
  a phone/tablet — no typing, no app.
- **Refunds**: a paid sale can be refunded with a reason. The receipt,
  payment and audit row stay in history, stock returns once and every
  total/payment split/cash expectation excludes the refunded sale.
- **Activity log**: Admin → Activity shows logins, voids, refunds, tab
  settlements, cash counts, PIN resets and restores, with action/date
  filters and CSV export.
- **Z report** from Reports: summary, payment split, items sold and the
  latest cash count; prints on the configured thermal printer or browser.
- **Portable backup**: one ZIP with every party DB, templates and a
  manifest (Export backup). Restore validates the archive, refuses while
  a screen is connected, snapshots the current state and swaps files
  atomically.
- **Diagnostics** in Admin → Settings → System: version, data directory,
  free disk, party/snapshot counts, connected screens, writability.
- **Idle auto-logout** (`auto_logout_minutes`, editable in Admin).
- **Client last-server memory** (`~/.posziona/client.json`): `--mode client`
  tries the last reachable till first and accepts `r` to rescan.

### Fixed
- Card/wallet sales and cash API sales without `tendered` wrote no payment
  row, so the payment report, Z report and expected-cash total were short.
  Every non-tab sale now records its payment.
- Voiding a sale requires a reason, and a refunded order can be neither
  refunded nor voided twice.
- A fresh install could leave an empty `templates.db`; Admin → Templates
  answered 500 ("no such table"). The schema is now repaired on open.
- Weak PINs (`0000`, all-same digits, `1234`/`4321`) are rejected when
  creating or resetting a PIN; factory PINs still log in so the guided
  change can run.
- `Admin → Backups` exports and restores the same data the snapshots
  cover; restore refuses to run while POS screens are connected.
- Admin setup dialog labels and the CSV import help are translated (en/it).

### Changed
- Voids and refunds are distinct: Void deletes a mistaken sale; Refund
  keeps the receipt in history.
- QR dependency: `segno>=1.6` (pure Python, no Pillow); included in the
  Linux/Windows builds.

### Tests
- 349 tests green (343 at the start of this batch); first-run, QR, audit,
  refunds, backup ZIP, diagnostics, weak PIN and auto-logout are covered.

## v0.3.0 — 2026-11-29

The first release since v0.2.1. It collects the UI redesign, the login and
tab-settlement work, the security/money hardening pass and the November UI
polish. No database migration is required: existing `~/.posziona` data is
read as-is.

### Added
- **Open tab settlement**: charge-to-tab sales can be closed from Reports
  (method, tendered amount, change, audit row). Before this release the
  money from a tab could never be collected in the app.
- **Operator login picker**: the operator is chosen by name (native select,
  keyboard-friendly) instead of being guessed from the PIN. A PIN shared by
  two operators is an explicit error.
- **Cash close**: counted vs expected cash, history and difference.
- **Backups UI** in Admin (snapshot list, snapshot now, restore active party).
- **Audit events** for logins, voids, tab settlements, cash counts, PIN
  resets and party operations.
- **Factory-PIN warning** on the admin screen.
- **Connected screens** count on the login status line (split-brain alarm).

### Changed
- **New UI** ("banco pulito"): warm canvas, one green accent, one type and
  radius scale across login, POS, reports and admin. Tag colours are kept
  with automatic readable text.
- **Login is the first screen**. "Use another till" opens the old mode /
  remote / recent-servers panel; the status row shows till name, version
  and connected screens (or "server not reachable").
- **Touch is a progressive enhancement**: 44px controls and a PIN keypad
  appear only on coarse pointers; keyboard/mouse remains the primary flow.
- **Italian is the default language** for new installs and the home page;
  explicit `language` settings still win.
- **Dialogs**: one keyboard-first in-app system (Enter confirms, Escape
  cancels, Tab trapped, focus restored). Native `prompt()`/`confirm()` are
  gone from normal use.
- Admin/POS errors and confirmations are translated (en/it).
- Muted text now passes WCAG AA on all surfaces.

### Fixed
- Money is rounded at the write boundary (no more `3.3000000000000003` in
  totals or CSV); non-finite discounts are rejected.
- Login throttling is checked before PIN verification (a 4-digit PIN was
  brute-forceable at PBKDF2 speed).
- A login is bound to the party it authenticated against; cross-party
  requests get a clean 403 instead of wrong attribution or an FK 500.
- Unknown `?db=` no longer mints a seeded party DB; requests get 404.
- Reports recap and settings are no longer readable anonymously.
- A dropped Wi-Fi shows a persistent offline banner and blocks checkout
  instead of silently failing taps.
- SSE listeners are capped; snapshots only run for due parties; scheduler
  pruning is hourly.
- Receipt text is capped before it reaches a thermal printer.
- Duplicate section/subsection names return 400, not 500.
- Second cash sale after a receipt no longer gets blocked.

### Security
- `flask-cors` removed; only `/api/status` answers cross-origin.
- 8 MB request body limit with JSON 413/415 handlers.
- `pin_hash` is never returned by the operator APIs.
- Admin guards on catalog, party, template and report mutations.

### Tests
- 315 tests green (from 254 at v0.2.1); the suite uses a temporary data
  directory so a stale local DB cannot produce a false positive.

## v0.2.1 — 2026-10-28

- Recap CSV keeps the guest name of a tab sale.
- `--gui-check` recognises macOS/Windows native window backends.
- Printer serial detection is admin-only.
- Docs and packaging version sync.
