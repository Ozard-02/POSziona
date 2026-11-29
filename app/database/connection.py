"""
Database connection management for Posziona.
"""

import sqlite3
import os
import threading
import time

from app.utils.config import PARTY_DB_DIR, TEMPLATES_DB
from app.utils.logger import get_logger
from app.database.schema import PARTY_SCHEMA, TEMPLATES_SCHEMA

logger = get_logger('database')

# Tracks party DB paths already integrity-checked in this process, so the
# (expensive) check runs once per DB per process lifetime, not per request.
_checked_paths = set()
_checked_paths_lock = threading.Lock()

# Party DB paths whose schema/migration replay already ran in this process,
# so _run_migrations is not repeated on every open (it sweeps the entire
# schema and two concurrent opens would race the check-then-ALTER pattern).
_migrated_paths = set()  # guarded by _checked_paths_lock

# Best-effort count of currently open connections per party DB path.
# delete_party() refuses to remove a DB with live connections instead of
# pulling the file out from under running requests mid-party.
_open_counts = {}
_open_counts_lock = threading.Lock()

# DB paths currently being deleted. PartyDatabase refuses to open these,
# closing the check-then-unlink race for this process. Cross-process races
# are impossible: the instance lock guarantees a single server.
_deleting = set()
_deleting_lock = threading.Lock()

# Serializes party lifecycle file operations (create/duplicate/delete/
# restore) against each other so two admins can't interleave file
# copies/removals of the same database.
_lifecycle_lock = threading.RLock()


def open_count(db_path):
    """Number of currently open connections to a party DB file."""
    with _open_counts_lock:
        return _open_counts.get(db_path, 0)


def mark_deleting(db_path, active=True):
    """Flag/unflag a DB path as being deleted (see _deleting)."""
    with _deleting_lock:
        if active:
            _deleting.add(db_path)
        else:
            _deleting.discard(db_path)


def is_deleting(db_path):
    """True when a delete is in progress for this DB file."""
    with _deleting_lock:
        return db_path in _deleting


class PartyNotFoundError(ValueError):
    """The requested party database does not exist.

    Parties are never created implicitly from a request: `?db=` is
    client-supplied, so auto-creating let any device on the LAN mint
    fully seeded databases (one file + two PBKDF2 hashes each) with a
    single GET, until the disk filled. Only the documented `default`
    fallback is created on demand, so a brand-new install still has a
    database to log into.
    """


def validate_db_name(db_name):
    """Reject database names that could escape the party directory.

    Raises ValueError on absolute paths, parent-directory references,
    path separators, null bytes, or empty/overlong names. All ?db=
    values and party file operations funnel through here.
    """
    if not isinstance(db_name, str) or not db_name.strip():
        raise ValueError('Invalid database name')
    name = db_name.strip()
    if len(name) > 100:
        raise ValueError('Database name too long')
    if os.path.isabs(name) or '..' in name or '/' in name or '\\' in name or '\x00' in name:
        raise ValueError(f'Invalid database name: {db_name!r}')
    return name


def _get_party_db_path(db_name):
    """Get the full path for a party database file."""
    db_name = validate_db_name(db_name)
    if not db_name.endswith('.db'):
        db_name = f"{db_name}.db"
    return os.path.join(PARTY_DB_DIR, db_name)


def _ensure_party_db_exists(db_name):
    """Ensure a party database exists, creating it from schema if not."""
    db_path = _get_party_db_path(db_name)
    os.makedirs(os.path.dirname(db_path), exist_ok=True)

    if not os.path.exists(db_path):
        logger.info(f"Creating new party database: {db_path}")
        conn = sqlite3.connect(db_path)
        conn.executescript(PARTY_SCHEMA)
        conn.commit()
        conn.close()
        _enable_wal(db_path)
        # Initialize default operators (admin + operator)
        _init_default_operators(db_path)
        # Seed default products/sections so the POS UI has visible content
        _init_default_products(db_path)
        # Set a default party name
        party_label = db_name.rsplit('.db', 1)[0] if db_name.endswith('.db') else db_name
        conn = sqlite3.connect(db_path)
        conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", ('party_name', party_label))
        conn.commit()
        conn.close()
    else:
        # Existing DB: verify integrity once per process, run migrations
        _verify_integrity_once(db_path)
        with _checked_paths_lock:
            already_migrated = db_path in _migrated_paths
        if not already_migrated:
            _run_migrations(db_path)
            with _checked_paths_lock:
                _migrated_paths.add(db_path)

    return db_path


def _verify_integrity_once(db_path):
    """Run PRAGMA integrity_check once per process for a party DB.

    On corruption the file is quarantined aside (.corrupt-<timestamp>)
    for forensics/restore, and a FRESH database is created so the party
    can keep selling. Before wiping, the handler looks for a usable
    snapshot and attempts an emergency salvage copy; afterwards it
    broadcasts a database_corruption event so kiosk screens show an
    unmissable banner. A corrupt DB fails every query anyway — refusing to
    start would halt all sales with no benefit.
    """
    with _checked_paths_lock:
        if db_path in _checked_paths:
            return
        _checked_paths.add(db_path)

    try:
        conn = sqlite3.connect(db_path)
        try:
            row = conn.execute("PRAGMA integrity_check").fetchone()
            if row and row[0] == 'ok':
                return
            detail = row[0] if row else 'unknown'
        finally:
            conn.close()
    except Exception as e:
        detail = f'{type(e).__name__}: {e}'

    logger.critical(f"Database corruption detected in {db_path}: {detail}")

    # Before wiping anything: is there a snapshot to restore from?
    # A corruption before the first snapshot is otherwise total loss.
    db_filename = os.path.basename(db_path)
    latest_snapshot = None
    try:
        from app.services.backup_service import list_snapshots
        for snap in list_snapshots():
            if db_filename in snap.get('files', []):
                latest_snapshot = snap['name']
                break
    except Exception as e:
        logger.warning(f"Could not list snapshots during corruption handling: {e}")

    # Best-effort salvage of the corrupt file via the online backup API
    # (copies what it can; may fail on severe corruption — never fatal).
    salvage_path = f"{db_path}.salvage-{time.strftime('%Y%m%d-%H%M%S')}"
    salvaged = False
    try:
        src = sqlite3.connect(db_path)
        try:
            dst = sqlite3.connect(salvage_path)
            try:
                src.backup(dst)
                salvaged = True
            finally:
                dst.close()
        finally:
            src.close()
        if salvaged:
            logger.critical(f"Salvaged what could be read to {salvage_path}")
    except Exception as e:
        logger.warning(f"Emergency salvage failed for {db_path}: {e}")
        try:
            if os.path.exists(salvage_path):
                os.remove(salvage_path)
        except OSError:
            pass
        salvaged = False

    quarantine = f"{db_path}.corrupt-{time.strftime('%Y%m%d-%H%M%S')}"
    try:
        os.rename(db_path, quarantine)
        for ext in ['-wal', '-shm', '-journal']:
            p = db_path + ext
            if os.path.exists(p):
                os.rename(p, quarantine + ext)
    except OSError as e:
        logger.critical(f"Could not quarantine corrupt DB {db_path}: {e}")
        raise RuntimeError(f'Database file is corrupt and cannot be opened: {db_path}')

    logger.critical(f"Quarantined corrupt DB to {quarantine}; recreating fresh database")
    with _checked_paths_lock:
        _checked_paths.discard(db_path)
    # Recreate from scratch via the normal creation path
    _ensure_party_db_exists(os.path.basename(db_path).rsplit('.db', 1)[0])

    # Unmissable operator signal: a CRITICAL log line is invisible on a
    # kiosk. Broadcast to all connected clients (persistent banner UI).
    try:
        from app.utils.events import broadcast
        broadcast('database_corruption', {
            'db': db_filename[:-3] if db_filename.endswith('.db') else db_filename,
            'quarantine': os.path.basename(quarantine),
            'salvage': os.path.basename(salvage_path) if salvaged else None,
            'snapshot': latest_snapshot,
        })
    except Exception as e:
        logger.warning(f"Could not broadcast corruption alert: {e}")


def _ensure_schema_columns(conn):
    """Add columns present in PARTY_SCHEMA but missing from this DB.

    Compares the live database against a fresh in-memory one built from
    the schema, so new columns never need hand-written migrations.
    Failures are logged, never fatal (a kiosk must stay up).
    Returns the list of (table, column) pairs that were added.
    """
    added = []
    ref = sqlite3.connect(':memory:')
    try:
        ref.executescript(PARTY_SCHEMA)
        tables = [r[0] for r in ref.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        for table in tables:
            ref_cols = {r[1]: r for r in ref.execute(f'PRAGMA table_info("{table}")')}
            try:
                live_cols = {r[1] for r in conn.execute(f'PRAGMA table_info("{table}")')}
            except sqlite3.Error:
                continue
            for name, col in ref_cols.items():
                if name in live_cols:
                    continue
                coldef = f'"{name}" {col[2]}'
                if col[4] is not None:
                    coldef += f' DEFAULT {col[4]}'
                try:
                    conn.execute(f'ALTER TABLE "{table}" ADD COLUMN {coldef}')
                    logger.info(f"Schema drift fix: added column {table}.{name}")
                    added.append((table, name))
                except sqlite3.Error as e:
                    logger.warning(f"Could not add column {table}.{name}: {e}")
        conn.commit()
    finally:
        ref.close()
    return added


def _run_migrations(db_path):
    """Bring existing party databases up to the current schema.

    - Re-applies PARTY_SCHEMA (all statements are IF NOT EXISTS, so new
      tables/indexes appear automatically).
    - Adds missing columns via _ensure_schema_columns.
    - Backfills sections.sort_order the one time it is introduced.
    """
    conn = sqlite3.connect(db_path)
    try:
        conn.executescript(PARTY_SCHEMA)
        conn.commit()
        added = _ensure_schema_columns(conn)

        if ('sections', 'sort_order') in added:
            # Freshly added columns default to 0 — set initial order by id
            rows = conn.execute("SELECT id FROM sections ORDER BY id").fetchall()
            for idx, (sid,) in enumerate(rows):
                conn.execute("UPDATE sections SET sort_order = ? WHERE id = ?", (idx, sid))
            conn.commit()
            logger.info(f"Migration: backfilled sort_order in {db_path}")
    finally:
        conn.close()


def _init_default_operators(db_path):
    """Initialize default operators for a new party DB."""
    from app.services.auth_service import hash_pin
    admin_hash = hash_pin('0000')
    op_hash = hash_pin('1234')

    conn = sqlite3.connect(db_path)
    try:
        conn.execute(
            "INSERT OR IGNORE INTO operators (name, pin_hash, role, is_active) VALUES (?, ?, ?, 1)",
            ('admin', admin_hash, 'admin')
        )
        conn.execute(
            "INSERT OR IGNORE INTO operators (name, pin_hash, role, is_active) VALUES (?, ?, ?, 1)",
            ('operator', op_hash, 'operator')
        )
        conn.commit()
        logger.info(f"Initialized default operators for {db_path}")
    finally:
        conn.close()


def _init_default_products(db_path):
    """Initialize default products and sections for a new party DB.

    This ensures the POS interface has visible content on first launch
    instead of rendering an empty product grid.
    """
    conn = sqlite3.connect(db_path)
    try:
        # Check if any products exist — skip if DB already has data
        count = conn.execute("SELECT COUNT(*) FROM products").fetchone()[0]
        if count > 0:
            return

        # Default section: Drinks
        conn.execute("INSERT INTO sections (name) VALUES (?)", ('Drinks',))
        section_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]

        # Subsections under Drinks
        subs = ['Hot Drinks', 'Cold Drinks', 'Soft Drinks']
        sub_ids = {}
        for sub_name in subs:
            conn.execute(
                "INSERT INTO subsections (name, section_id) VALUES (?, ?)",
                (sub_name, section_id)
            )
            sub_ids[sub_name] = conn.execute("SELECT last_insert_rowid()").fetchone()[0]

        # Default tags — visible on POS product buttons
        default_tags = [
            ('Hot', '#e74c3c', '#fff3cd', '#721c24'),
            ('Alcohol', '#6f42c1', '#e8d8f7', '#38006b'),
            ('Popular', '#28a745', '#d4edda', '#152e15'),
            ('Seasonal', '#fd7e14', '#fff3cd', '#721c24'),
        ]
        tag_ids = {}
        for name, color, bg_color, text_color in default_tags:
            conn.execute(
                "INSERT INTO tags (name, color, bg_color, text_color) VALUES (?, ?, ?, ?)",
                (name, color, bg_color, text_color)
            )
            tag_ids[name] = conn.execute("SELECT last_insert_rowid()").fetchone()[0]

        # Default products for each subsection
        products = [
            # Hot Drinks (Hot tag)
            ('Small Coffee', 1.50, sub_ids['Hot Drinks'], 'Hot'),
            ('Large Coffee', 2.00, sub_ids['Hot Drinks'], 'Hot'),
            ('Tea', 1.20, sub_ids['Hot Drinks'], 'Hot'),
            ('Hot Chocolate', 2.50, sub_ids['Hot Drinks'], 'Hot'),
            # Cold Drinks
            ('Bottle Water', 1.00, sub_ids['Cold Drinks'], None),
            ('Soda Can', 1.50, sub_ids['Cold Drinks'], None),
            ('Iced Tea', 1.80, sub_ids['Cold Drinks'], None),
            # Soft Drinks
            ('Orange Juice', 2.00, sub_ids['Soft Drinks'], None),
            ('Lemonade', 1.80, sub_ids['Soft Drinks'], None),
        ]

        for name, price, sub_id, tag_name in products:
            conn.execute(
                "INSERT INTO products (name, price, sku, section_id, subsection_id) VALUES (?, ?, ?, ?, ?)",
                (name, price, None, section_id, sub_id)
            )
            pid = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
            if tag_name and tag_name in tag_ids:
                conn.execute(
                    "INSERT OR IGNORE INTO product_tags (product_id, tag_id) VALUES (?, ?)",
                    (pid, tag_ids[tag_name])
                )

        # Default section: Snacks
        conn.execute("INSERT INTO sections (name) VALUES (?)", ('Snacks',))
        snack_section_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]

        conn.execute(
            "INSERT INTO subsections (name, section_id) VALUES (?, ?)",
            ('Savory', snack_section_id)
        )
        savory_sub_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]

        conn.execute(
            "INSERT INTO subsections (name, section_id) VALUES (?, ?)",
            ('Sweet', snack_section_id)
        )
        sweet_sub_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]

        snack_products = [
            ('Chips', 1.50, savory_sub_id),
            ('Pretzels', 1.20, savory_sub_id),
            ('Cookie', 1.00, sweet_sub_id),
            ('Brownie', 1.80, sweet_sub_id),
        ]

        for name, price, sub_id in snack_products:
            conn.execute(
                "INSERT INTO products (name, price, sku, section_id, subsection_id) VALUES (?, ?, ?, ?, ?)",
                (name, price, None, snack_section_id, sub_id)
            )

        conn.commit()
        logger.info(f"Initialized default products for {db_path}")
    finally:
        conn.close()


def _enable_wal(db_path):
    """Enable WAL mode on an existing database."""
    conn = sqlite3.connect(db_path)
    try:
        conn.execute('PRAGMA journal_mode=WAL')
        conn.execute('PRAGMA wal_autocheckpoint=1000')
        conn.commit()
    finally:
        conn.close()


class PartyDatabase:
    """Context manager for party database connections.

    `create=True` is for callers that own a brand-new database (party
    creation, tests that exercise the first-open path). Everywhere else
    an unknown name raises PartyNotFoundError instead of silently
    creating a seeded party DB.
    """

    def __init__(self, db_name, create=False):
        self.db_name = db_name
        self.create = create
        self.db_path = None
        self.conn = None

    def __enter__(self):
        self.db_path = _get_party_db_path(self.db_name)
        base = self.db_name[:-3] if str(self.db_name).endswith('.db') else self.db_name
        # Create/verify + connect + count all under the lifecycle lock, so
        # a delete/restore (which holds the same lock) can never remove the
        # file between our ensure and our open, and a concurrent open can
        # never seed the file twice (R6 audit 2026-10-25).
        with _lifecycle_lock:
            if is_deleting(self.db_path):
                raise RuntimeError(
                    f'Party database is being deleted: {self.db_name}')
            if not self.create and base != 'default' \
                    and not os.path.exists(self.db_path):
                raise PartyNotFoundError(
                    f'Party "{self.db_name}" does not exist. '
                    'Create it in Admin → Parties, then select it.')
            self.conn = sqlite3.connect(
                _ensure_party_db_exists(self.db_name), check_same_thread=False)
            self.conn.row_factory = sqlite3.Row
            self.conn.execute('PRAGMA foreign_keys = ON')
            self.conn.execute('PRAGMA busy_timeout = 10000')  # Wait up to 10s for locks
            self.conn.execute('PRAGMA journal_mode = WAL')
            self.conn.execute('PRAGMA synchronous = NORMAL')  # Faster WAL writes
            with _open_counts_lock:
                _open_counts[self.db_path] = _open_counts.get(self.db_path, 0) + 1
        return self.conn

    def __exit__(self, exc_type, exc_val, exc_tb):
        if self.conn:
            try:
                if exc_type is not None:
                    # An exception is propagating — roll back the pending
                    # transaction explicitly so a failed unit of work never
                    # leaves partial writes behind. Do not mask the original
                    # exception.
                    self.conn.rollback()
            finally:
                self.conn.close()
                with _open_counts_lock:
                    _open_counts[self.db_path] = max(
                        0, _open_counts.get(self.db_path, 1) - 1)


_templates_schema_ready = False


class TemplatesDatabase:
    """Context manager for the shared templates database."""

    def __init__(self):
        self.db_path = TEMPLATES_DB
        self.conn = None
        self._ensure_exists()

    def _ensure_exists(self):
        """Ensure templates database exists with its schema.

        The file can already exist but be EMPTY: settings_service opens
        `templates.db` for `global_settings` at startup, which used to
        create a zero-schema file. `_ensure_exists` only checked whether
        the path existed, so the first Admin → Templates call answered
        500 (no such table). Check for the table itself and repair.
        """
        global _templates_schema_ready
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)

        need_schema = not os.path.exists(self.db_path)
        if not need_schema and not _templates_schema_ready:
            try:
                conn = sqlite3.connect(self.db_path)
                try:
                    conn.execute('SELECT 1 FROM templates LIMIT 1')
                finally:
                    conn.close()
            except sqlite3.OperationalError:
                need_schema = True

        if need_schema:
            logger.info(f"Creating templates database: {self.db_path}")
            conn = sqlite3.connect(self.db_path)
            conn.executescript(TEMPLATES_SCHEMA)
            conn.commit()
            conn.close()
            _enable_wal(self.db_path)
        _templates_schema_ready = True

    def __enter__(self):
        self.conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute('PRAGMA foreign_keys = ON')
        self.conn.execute('PRAGMA busy_timeout = 10000')
        self.conn.execute('PRAGMA journal_mode = WAL')
        self.conn.execute('PRAGMA synchronous = NORMAL')
        return self.conn

    def __exit__(self, exc_type, exc_val, exc_tb):
        if self.conn:
            try:
                if exc_type is not None:
                    # An exception is propagating — roll back the pending
                    # transaction explicitly so a failed unit of work never
                    # leaves partial writes behind. Do not mask the original
                    # exception.
                    self.conn.rollback()
            finally:
                self.conn.close()
