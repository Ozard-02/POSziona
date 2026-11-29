"""
Snapshot backups for Posziona.

Implements the `snapshot_interval_minutes` setting (previously shown in
the admin UI but never wired up): a background scheduler snapshots every
party database plus the shared templates database, keeps a bounded number
of snapshots, and offers restore for disaster recovery.

Snapshots use SQLite `VACUUM INTO`, which produces a consistent,
defragmented copy even while the live database is being written to.
Only stdlib is used (sqlite3, shutil, threading).
"""

import os
import shutil
import sqlite3
import threading
import time

from app.utils.config import DATA_DIR, PARTY_DB_DIR, TEMPLATES_DB
from app.utils.logger import get_logger

logger = get_logger('services.backups')

BACKUP_DIR = os.path.join(DATA_DIR, 'backups')
DEFAULT_KEEP_COUNT = 12

# One snapshot writer at a time per process: manual requests and the
# scheduler share .tmp naming, prune and the final rename. RLock because
# run_snapshots() prunes its own debris while still holding it (R11).
_snapshot_lock = threading.RLock()
# Prune never touches .tmp dirs younger than this: they may be a snapshot
# that is still being written (defense in depth — same-process runs are
# already serialized by _snapshot_lock).
_TMP_STALE_SECONDS = 300


def _snapshot_name():
    """Snapshot directory name (filesystem-safe UTC timestamp)."""
    return time.strftime('%Y%m%d-%H%M%S', time.gmtime())


def validate_snapshot_name(name):
    """Snapshot names are server-generated timestamps — reject anything else."""
    import re
    if not isinstance(name, str) or not re.fullmatch(r'\d{8}-\d{6}', name):
        raise ValueError(f'Invalid snapshot name: {name!r}')
    return name


def checkpoint_all():
    """Best-effort WAL checkpoint of every live DB (shutdown path).

    Folds -wal/-shm sidecars back into the main files so a restart (or
    a file copy) starts from a single self-contained DB. Never raises:
    the worst case is an un-checkpointed WAL, which SQLite replays
    on next open anyway.
    """
    targets = []
    if os.path.exists(TEMPLATES_DB):
        targets.append(TEMPLATES_DB)
    if os.path.isdir(PARTY_DB_DIR):
        for filename in sorted(os.listdir(PARTY_DB_DIR)):
            if filename.endswith('.db'):
                targets.append(os.path.join(PARTY_DB_DIR, filename))
    for path in targets:
        try:
            conn = sqlite3.connect(path, timeout=5)
            try:
                conn.execute('PRAGMA busy_timeout = 5000')
                conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            finally:
                conn.close()
        except Exception as e:
            logger.warning(f"Checkpoint failed for {path}: {e}")
    logger.info(f"Checkpointed {len(targets)} database(s)")


def _vacuum_into(src_path, dst_path):
    """Copy a live SQLite DB to dst_path via VACUUM INTO (consistent copy)."""
    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    # Path is server-generated; quote single quotes defensively.
    safe_dst = dst_path.replace("'", "''")
    conn = sqlite3.connect(f'file:{src_path}?mode=ro', uri=True)
    try:
        conn.execute(f"VACUUM INTO '{safe_dst}'")
    finally:
        conn.close()
    # Verify the snapshot itself is readable. `quick_check` (not the full
    # `integrity_check`): the file was just written by SQLite's own VACUUM,
    # so the question is "did the bytes land intact", not "is every index
    # consistent with every row" — and the full check re-reads the whole
    # database a second time, which on a low-end box doubles the cost of
    # every snapshot (every 5 minutes, by default).
    check = sqlite3.connect(dst_path)
    try:
        row = check.execute("PRAGMA quick_check").fetchone()
        if not row or row[0] != 'ok':
            raise RuntimeError(f'Snapshot failed integrity check: {dst_path}')
    finally:
        check.close()


def run_snapshots(keep=DEFAULT_KEEP_COUNT, only=None):
    """Snapshot party DBs + templates DB into a timestamped directory.

    `only` limits the copy to those database filenames (the scheduler
    snapshots just the parties whose interval elapsed; the shared
    templates DB is tiny and always rides along). `only=None` copies
    everything, for manual/admin snapshots where a full set is wanted.

    Returns the snapshot name. Prunes older snapshots beyond `keep`.

    Crash-safe: files land in `<name>.tmp` and the directory is renamed
    into place only when complete — a kill mid-snapshot never leaves a
    half-filled snapshot that restore could pick up. Runs are serialized
    (_snapshot_lock): two overlapping snapshots would share .tmp names,
    prune each other's work and race the final rename (R11).
    """
    with _snapshot_lock:
        os.makedirs(PARTY_DB_DIR, exist_ok=True)
        os.makedirs(BACKUP_DIR, exist_ok=True)
        name = _snapshot_name()
        # Manual + scheduled runs can start inside the same second; the
        # timestamp name must stay strict (\d{8}-\d{6} for validation),
        # so wait for the next second instead of suffixing.
        deadline = time.time() + 1.5
        while os.path.exists(os.path.join(BACKUP_DIR, name)):
            if time.time() > deadline:
                raise RuntimeError(
                    'Snapshot name collision — retry in a second')
            time.sleep(0.05)
            name = _snapshot_name()
        dest_dir = os.path.join(BACKUP_DIR, name)
        tmp_dir = dest_dir + '.tmp'

        if os.path.isdir(tmp_dir):
            shutil.rmtree(tmp_dir, ignore_errors=True)

        def _wanted(filename):
            return only is None or filename in only or filename == 'templates.db'

        sources = []
        if os.path.exists(TEMPLATES_DB) and _wanted('templates.db'):
            sources.append((TEMPLATES_DB, 'templates.db'))
        for filename in sorted(os.listdir(PARTY_DB_DIR)):
            src = os.path.join(PARTY_DB_DIR, filename)
            if filename.endswith('.db') and os.path.isfile(src) \
                    and _wanted(filename):
                sources.append((src, filename))

        # One unreadable DB (e.g. an old, corrupt party nobody opens any
        # more) must not stop every other party from being backed up:
        # skip it loudly and keep going.
        copied = []
        for src, filename in sources:
            dst = os.path.join(tmp_dir, filename)
            try:
                _vacuum_into(src, dst)
                copied.append(filename)
            except Exception as e:
                logger.error(f"Snapshot {name}: skipped {filename}: {e}")
                try:
                    os.remove(dst)
                except OSError:
                    pass
        if not copied:
            shutil.rmtree(tmp_dir, ignore_errors=True)
            raise RuntimeError('Snapshot failed: no database could be copied')

        os.rename(tmp_dir, dest_dir)

        prune_snapshots(keep)
        logger.info(f"Snapshot {name}: backed up {len(copied)} database(s)")
        return name


def _is_tmp_snapshot(name):
    return name.endswith('.tmp')


def prune_snapshots(keep=DEFAULT_KEEP_COUNT):
    """Delete oldest snapshots, keeping the newest `keep`."""
    if not os.path.isdir(BACKUP_DIR):
        return
    with _snapshot_lock:
        for name in os.listdir(BACKUP_DIR):
            # Debris from a kill mid-snapshot: never a restore candidate.
            # Fresh .tmp dirs are left alone — they may still be written.
            if _is_tmp_snapshot(name):
                path = os.path.join(BACKUP_DIR, name)
                try:
                    age = time.time() - os.path.getmtime(path)
                except OSError:
                    continue
                if age < _TMP_STALE_SECONDS:
                    continue
                shutil.rmtree(path, ignore_errors=True)
                logger.info(f"Removed incomplete snapshot: {name}")
        names = sorted(
            n for n in os.listdir(BACKUP_DIR)
            if os.path.isdir(os.path.join(BACKUP_DIR, n))
            and not _is_tmp_snapshot(n)
        )
        for stale in names[:max(0, len(names) - keep)]:
            shutil.rmtree(os.path.join(BACKUP_DIR, stale), ignore_errors=True)
            logger.info(f"Pruned old snapshot: {stale}")


def _prune_idempotency_keys():
    """Drop idempotency keys older than 7 days across all party DBs."""
    if not os.path.isdir(PARTY_DB_DIR):
        return
    for filename in os.listdir(PARTY_DB_DIR):
        if not filename.endswith('.db'):
            continue
        path = os.path.join(PARTY_DB_DIR, filename)
        if not os.path.isfile(path):
            continue
        try:
            conn = sqlite3.connect(path, timeout=10)
            try:
                conn.execute(
                    "DELETE FROM idempotency_keys "
                    "WHERE created_at < datetime('now', '-7 days')"
                )
                conn.commit()
            finally:
                conn.close()
        except sqlite3.OperationalError as e:
            # Pre-upgrade DBs without the table heal on next open; stay quiet
            if 'no such table' not in str(e):
                logger.warning(f"Key prune failed for {filename}: {e}")
        except Exception as e:
            logger.warning(f"Key prune failed for {filename}: {e}")


def list_snapshots():
    """List snapshots newest-first with file counts and sizes."""
    if not os.path.isdir(BACKUP_DIR):
        return []
    result = []
    for name in sorted(os.listdir(BACKUP_DIR), reverse=True):
        if _is_tmp_snapshot(name):
            continue  # incomplete (kill mid-snapshot), not restorable
        path = os.path.join(BACKUP_DIR, name)
        if not os.path.isdir(path):
            continue
        files = sorted(os.listdir(path))
        size = sum(
            os.path.getsize(os.path.join(path, f))
            for f in files if os.path.isfile(os.path.join(path, f))
        )
        result.append({'name': name, 'files': files, 'size': size})
    return result


def restore_party_db(db_name, snapshot):
    """Restore one party DB from a snapshot (admin-initiated disaster recovery).

    The live WAL is checkpointed first, then the snapshot copy replaces the
    live file and stale WAL/SHM sidecars are removed. Raises ValueError for
    bad names, FileNotFoundError for missing snapshots, RuntimeError when
    the party is still in use (live connections) — replacing the file
    under open connections would silently lose WAL-committed sales.
    """
    from app.database.connection import (
        validate_db_name, _get_party_db_path, _lifecycle_lock,
        open_count, mark_deleting)
    validate_db_name(db_name)
    validate_snapshot_name(snapshot)

    base = db_name[:-3] if db_name.endswith('.db') else db_name
    src = os.path.join(BACKUP_DIR, snapshot, f"{base}.db")
    if not os.path.isfile(src):
        raise FileNotFoundError(f"Snapshot '{snapshot}' has no backup of '{db_name}'")

    dst = _get_party_db_path(db_name)

    with _lifecycle_lock:
        # Same guard as delete_party: no open connections on the file that
        # is about to be replaced. copyfile under live fds + unlinking the
        # WAL/SHM would drop every transaction not yet checkpointed.
        live = open_count(dst)
        if live > 0:
            raise RuntimeError(
                f'Party "{db_name}" is in use ({live} open connections) — '
                'close POS screens on this party, then retry the restore')
        # Refuse new opens for the whole swap window.
        mark_deleting(dst, True)
        try:
            # Checkpoint the live DB so no committed data lingers only in the WAL
            if os.path.exists(dst):
                conn = sqlite3.connect(dst)
                try:
                    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                finally:
                    conn.close()

            shutil.copyfile(src, dst)
            from app.services.party_service import _remove_sidecars
            _remove_sidecars(dst)
        finally:
            mark_deleting(dst, False)

    # Force a fresh integrity verification and migration replay on next
    # open: the snapshot may predate columns added since it was taken.
    from app.database import connection as _conn_mod
    with _conn_mod._checked_paths_lock:
        _conn_mod._checked_paths.discard(dst)
        _conn_mod._migrated_paths.discard(dst)

    logger.info(f"Restored party '{db_name}' from snapshot '{snapshot}'")
    return db_name


# ============================================================
# Background scheduler
# ============================================================

_scheduler_thread = None
_scheduler_stop = threading.Event()
_last_snapshot = {}  # db filename -> epoch of last snapshot
_scheduler_lock = threading.Lock()

# Keys/old snapshots are pruned once an hour, not on every 60 s tick:
# _prune_idempotency_keys opens every party DB and runs a DELETE, which
# on a low-end box (SD card) was a constant write wake-up for nothing.
_PRUNE_INTERVAL = 3600
_last_prune = 0.0  # guarded by _scheduler_lock

# snapshot_interval_minutes lives in each party DB: reading it opened a
# connection per party per tick. A short cache keeps the schedule honest
# (a change applies within minutes) without the churn.
_INTERVAL_TTL = 300
_interval_cache = {}  # db_name -> (epoch, minutes)


def _interval_minutes(db_name):
    """Per-party snapshot interval (0/None/invalid = disabled)."""
    now = time.time()
    with _scheduler_lock:
        cached = _interval_cache.get(db_name)
        if cached and now - cached[0] < _INTERVAL_TTL:
            return cached[1]
    try:
        from app.services.party_service import get_party_settings
        raw = get_party_settings(db_name).get('snapshot_interval_minutes', 5)
        minutes = float(raw)
        minutes = minutes if minutes > 0 else 0
    except Exception:
        return 0
    with _scheduler_lock:
        _interval_cache[db_name] = (now, minutes)
    return minutes


def _keep_count():
    """How many snapshots to retain (bounded, low-end friendly).

    Device-global setting — retention applies to the whole box, not to
    whatever the 'default' party happens to configure.
    """
    try:
        from app.services.settings_service import get_device_settings, DEFAULT_SETTINGS
        raw = get_device_settings().get(
            'snapshot_keep_count', DEFAULT_SETTINGS['snapshot_keep_count'])
        return max(1, int(float(raw)))
    except Exception:
        return DEFAULT_KEEP_COUNT


def scheduler_tick(now=None):
    """One scheduler pass: prune old snapshots/keys, snapshot due party DBs.

    Always includes templates.db when anything is due. Called every minute
    by the background thread; also directly callable in tests.
    """
    global _last_prune
    now = now if now is not None else time.time()
    # Prune here (not in the checkout hot path): keeps latency variance
    # out of sales and the tables tiny on low-end machines. Hourly — every
    # tick opened every party DB for nothing.
    if _last_prune == 0.0 or now - _last_prune >= _PRUNE_INTERVAL:
        try:
            prune_snapshots(_keep_count())
            _prune_idempotency_keys()
        except Exception as e:
            logger.warning(f"Scheduler prune failed: {e}")
        _last_prune = now

    if not os.path.isdir(PARTY_DB_DIR):
        return None

    due = []
    for filename in sorted(os.listdir(PARTY_DB_DIR)):
        if not filename.endswith('.db') or not os.path.isfile(os.path.join(PARTY_DB_DIR, filename)):
            continue
        last = _last_snapshot.get(filename, 0)
        interval = _interval_minutes(filename[:-3]) * 60
        if interval and now - last >= interval:
            due.append(filename)

    if not due:
        return None

    # Copy ONLY the parties that are due (plus templates.db): snapshotting
    # every party because one interval elapsed rewrote the whole data dir
    # over and over on boxes with several old parties.
    name = run_snapshots(keep=_keep_count(), only=due)
    with _scheduler_lock:
        for filename in due:
            _last_snapshot[filename] = now
    return name


def _scheduler_loop(poll_seconds=60):
    logger.info('Backup scheduler started')
    while not _scheduler_stop.wait(poll_seconds):
        try:
            scheduler_tick()
        except Exception as e:
            # The scheduler must never take down the server
            logger.error(f"Backup scheduler tick failed: {e}")


def start_backup_scheduler():
    """Start the daemon snapshot thread (idempotent). Called by start_server()."""
    global _scheduler_thread
    with _scheduler_lock:
        if _scheduler_thread and _scheduler_thread.is_alive():
            return
        _scheduler_stop.clear()
        _scheduler_thread = threading.Thread(
            target=_scheduler_loop, name='backup-scheduler', daemon=True
        )
        _scheduler_thread.start()


# ============================================================
# PORTABLE ZIP BACKUP (one file for a new laptop/USB stick)
# ============================================================

_ARCHIVE_MAX_BYTES = 200 * 1024 * 1024


def _party_db_names():
    if not os.path.isdir(PARTY_DB_DIR):
        return []
    return sorted(f[:-3] for f in os.listdir(PARTY_DB_DIR)
                  if f.endswith('.db') and not f.startswith('.'))


def export_archive_bytes():
    """ZIP with every party DB + templates DB + manifest.

    Uses VACUUM INTO (a consistent copy even while the till is selling),
    then zips the copies. Raises on a failed copy instead of producing a
    silently incomplete backup.
    """
    import datetime
    import io
    import json
    import tempfile
    import zipfile

    from app.utils.config import APP_VERSION

    parties = _party_db_names()
    buf = io.BytesIO()
    with tempfile.TemporaryDirectory(dir=DATA_DIR, prefix='export-') as tmp:
        copies = []
        for name in parties:
            src = os.path.join(PARTY_DB_DIR, f'{name}.db')
            dst = os.path.join(tmp, f'{name}.db')
            _vacuum_into(src, dst)
            copies.append((name, dst))

        templates_copy = None
        if os.path.isfile(TEMPLATES_DB):
            templates_copy = os.path.join(tmp, 'templates.db')
            _vacuum_into(TEMPLATES_DB, templates_copy)

        manifest = {
            'app': 'posziona',
            'version': APP_VERSION,
            'created_at': datetime.datetime.now(datetime.timezone.utc)
                                 .replace(microsecond=0).isoformat(),
            'parties': [name for name, _ in copies],
            'templates': templates_copy is not None,
        }
        with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
            z.writestr('manifest.json', json.dumps(manifest, indent=2))
            for name, path in copies:
                z.write(path, f'parties/{name}.db')
            if templates_copy:
                z.write(templates_copy, 'templates.db')
    return buf.getvalue()


def _restore_sidecars(path):
    for suffix in ('-wal', '-shm', '-journal'):
        try:
            os.remove(path + suffix)
        except FileNotFoundError:
            pass


def restore_archive_bytes(data):
    """Replace every party DB + templates DB from a backup ZIP.

    Safety: refuses while screens are connected or a party has live
    connections, snapshots the current state first, validates every DB
    with quick_check and only then swaps files under the lifecycle lock.
    Returns {'parties': [...], 'templates': bool}.
    """
    import io
    import json
    import tempfile
    import zipfile

    from app.database.connection import (
        _get_party_db_path, _lifecycle_lock, mark_deleting, open_count,
        validate_db_name)

    if not data:
        raise ValueError('Empty backup file')
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise ValueError('That is not a valid backup ZIP')

    infos = {info.filename: info for info in z.infolist()}
    if 'manifest.json' not in infos:
        raise ValueError('Backup has no manifest.json')
    try:
        manifest = json.loads(z.read('manifest.json').decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        raise ValueError('Backup manifest is not valid JSON')
    if manifest.get('app') != 'posziona':
        raise ValueError('That ZIP is not a Posziona backup')

    total = sum(info.file_size for info in infos.values())
    if total > _ARCHIVE_MAX_BYTES:
        raise ValueError('Backup is too large to restore')

    party_files = {}
    has_templates = False
    for name in infos:
        if name in ('manifest.json', 'templates.db'):
            has_templates = has_templates or name == 'templates.db'
            continue
        if name.startswith('parties/') and name.endswith('.db'):
            party_name = name[len('parties/'):-3]
            validate_db_name(party_name)
            if party_name in party_files:
                raise ValueError(f'Duplicate party in backup: {party_name}')
            party_files[party_name] = name
        else:
            raise ValueError(f'Unexpected file in backup: {name}')

    if not party_files and not has_templates:
        raise ValueError('Backup contains no databases')

    # No screen may be selling while files are swapped. The admin page
    # itself does not open SSE, so 0 listeners means no POS is connected.
    from app.utils.events import listener_count
    if listener_count() > 0:
        raise RuntimeError(
            'Close every POS screen before restoring a backup')

    with tempfile.TemporaryDirectory(dir=DATA_DIR, prefix='restore-') as tmp:
        staged = {}
        for party_name, member in party_files.items():
            dst = os.path.join(tmp, f'{party_name}.db')
            with z.open(member) as src, open(dst, 'wb') as out:
                shutil.copyfileobj(src, out)
            conn = sqlite3.connect(dst)
            try:
                row = conn.execute('PRAGMA quick_check').fetchone()
            finally:
                conn.close()
            if not row or row[0] != 'ok':
                raise ValueError(f'Backup database is corrupt: {party_name}')
            staged[party_name] = dst

        templates_staged = None
        if has_templates:
            templates_staged = os.path.join(tmp, 'templates.db')
            with z.open('templates.db') as src, open(templates_staged, 'wb') as out:
                shutil.copyfileobj(src, out)
            conn = sqlite3.connect(templates_staged)
            try:
                row = conn.execute('PRAGMA quick_check').fetchone()
            finally:
                conn.close()
            if not row or row[0] != 'ok':
                raise ValueError('Backup templates database is corrupt')

        targets = {name: _get_party_db_path(name) for name in staged}
        with _lifecycle_lock:
            live = [name for name, path in targets.items() if open_count(path) > 0]
            if live:
                raise RuntimeError(
                    'Close the POS screens for these parties first: ' +
                    ', '.join(live))
            for path in targets.values():
                mark_deleting(path, True)
            try:
                # Best effort: keep a pre-restore snapshot even if the
                # caller is about to replace everything.
                try:
                    run_snapshots()
                except Exception as e:
                    logger.warning(f'Pre-restore snapshot failed: {e}')
                for name, src in staged.items():
                    dst = targets[name]
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    tmp_dst = dst + '.restore.tmp'
                    shutil.copyfile(src, tmp_dst)
                    _restore_sidecars(dst)
                    os.replace(tmp_dst, dst)
                if templates_staged:
                    try:
                        conn = sqlite3.connect(TEMPLATES_DB)
                        conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
                        conn.close()
                    except sqlite3.Error:
                        pass
                    tmp_dst = TEMPLATES_DB + '.restore.tmp'
                    shutil.copyfile(templates_staged, tmp_dst)
                    _restore_sidecars(TEMPLATES_DB)
                    os.replace(tmp_dst, TEMPLATES_DB)
                    from app.services.settings_service import _invalidate_device_cache
                    _invalidate_device_cache()
            finally:
                for path in targets.values():
                    mark_deleting(path, False)

    logger.info(
        f"Restored backup: {len(staged)} party DB(s), templates={bool(templates_staged)}")
    return {'parties': sorted(staged), 'templates': bool(templates_staged)}
