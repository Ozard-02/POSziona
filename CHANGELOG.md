# Changelog

All notable changes to Posziona. Versions follow `vMAJOR.MINOR.PATCH`
tags; the app version is shown in the login status line and `/api/status`.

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
