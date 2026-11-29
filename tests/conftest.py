"""
Pytest configuration and fixtures for Posziona tests.
"""
import atexit
import os
import sys
import shutil
import sqlite3
import tempfile

# Hermetic run: every party DB, snapshot, secret key and lock file for the
# whole session goes to a throwaway directory. Without this the suite writes
# into <repo>/app/data, and a party DB left behind by an earlier run can
# make a test pass locally while the same test fails on a fresh checkout
# (CI) — the false positive AGENTS.md explicitly bans. Must happen BEFORE
# importing app.*, because config reads the override at import time.
# An explicit POSZIONA_DATA_DIR in the environment still wins (debugging).
if not os.environ.get('POSZIONA_DATA_DIR'):
    _SESSION_DATA_DIR = tempfile.mkdtemp(prefix='posziona-tests-')
    os.environ['POSZIONA_DATA_DIR'] = _SESSION_DATA_DIR
    atexit.register(shutil.rmtree, _SESSION_DATA_DIR, True)

import pytest  # noqa: E402

# Add project root to path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import create_app
from app.database.connection import PartyDatabase, TEMPLATES_DB, PARTY_DB_DIR, _init_default_operators
from app.database.schema import PARTY_SCHEMA, TEMPLATES_SCHEMA


TEST_PARTY_NAME = 'test_party'

# One seeded DB is created per session and copied per test. Building the
# schema + two PBKDF2 hashes on every clean_db cost ~0.2s x ~100 tests.
_party_template_path = None
_templates_schema_ready = False


def _party_template():
    global _party_template_path
    if _party_template_path is None:
        path = os.path.join(os.path.dirname(PARTY_DB_DIR),
                            '_party_template.db')
        conn = sqlite3.connect(path)
        conn.executescript(PARTY_SCHEMA)
        conn.execute('PRAGMA journal_mode=WAL')
        conn.commit()
        conn.close()
        _init_default_operators(path)
        conn = sqlite3.connect(path)
        conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        conn.close()
        _party_template_path = path
    return _party_template_path


@pytest.fixture
def app():
    """Create a test Flask application."""
    app = create_app()
    app.config['TESTING'] = True
    app.config['SECRET_KEY'] = 'test-secret-key'
    return app


@pytest.fixture
def client(app):
    """Create a test client."""
    return app.test_client()


@pytest.fixture
def db_path():
    """Path to the test database."""
    return f"{TEST_PARTY_NAME}.db"


@pytest.fixture
def clean_db():
    """Ensure a clean test database before and after tests."""
    # Clean up before
    _cleanup_test_db()
    _cleanup_test_templates()
    
    # Copy the once-per-session seeded DB (schema + default operators).
    db_full_path = os.path.join(PARTY_DB_DIR, f"{TEST_PARTY_NAME}.db")
    os.makedirs(PARTY_DB_DIR, exist_ok=True)
    shutil.copyfile(_party_template(), db_full_path)
    
    yield TEST_PARTY_NAME
    
    # Clean up after
    _cleanup_test_db()
    _cleanup_test_templates()


def _cleanup_test_db():
    """Remove test database files."""
    db_path = os.path.join(PARTY_DB_DIR, f"{TEST_PARTY_NAME}.db")
    for ext in ['', '-wal', '-shm']:
        path = db_path + ext
        if os.path.exists(path):
            os.remove(path)


def _cleanup_test_templates():
    """Remove all templates from the shared templates database.

    This ensures tests that create templates with fixed names
    don't fail due to UNIQUE constraint violations from previous runs.
    Also clears device-level settings (global across parties).
    """
    global _templates_schema_ready
    if os.path.exists(TEMPLATES_DB):
        conn = sqlite3.connect(TEMPLATES_DB)
        try:
            # The schema is idempotent but expensive to re-apply on every
            # test; create it once per session.
            if not _templates_schema_ready:
                conn.executescript(TEMPLATES_SCHEMA)
                _templates_schema_ready = True
            conn.execute('DELETE FROM templates')
            conn.execute('DELETE FROM template_sections')
            conn.execute('DELETE FROM template_subsections')
            conn.execute('DELETE FROM template_products')
            conn.execute('DELETE FROM template_settings')
            conn.execute('DELETE FROM template_tags')
            conn.execute('DELETE FROM template_product_tags')
            conn.commit()
        finally:
            conn.close()
    try:
        conn = sqlite3.connect(TEMPLATES_DB)
        try:
            conn.execute(
                "CREATE TABLE IF NOT EXISTS global_settings "
                "(key TEXT PRIMARY KEY, value TEXT)"
            )
            conn.execute('DELETE FROM global_settings')
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass
    # The device-settings cache must not outlive the wipe above: a
    # printer_path set by an earlier test leaks into the next one.
    try:
        from app.services import settings_service as _ss
        with _ss._device_cache_lock:
            _ss._device_cache['data'] = None
            _ss._device_cache['at'] = 0.0
    except Exception:
        pass
    # Same for the per-(party, operator) cart truth of the session locks:
    # a previous test's in-flight cart would re-center into this one.
    try:
        from app.utils import session_lock as _sl
        with _sl._truth_guard:
            _sl._cart_truth.clear()
        with _sl._locks_guard:
            _sl._locks.clear()
    except Exception:
        pass
    # Login throttle counters are process-global too: one test spending
    # the budget must not lock the next test's login out (or hide a bug
    # behind a 429 that has nothing to do with the test).
    try:
        from app.utils import rate_limit as _rl
        _rl.reset()
    except Exception:
        pass
    # Backup scheduler state: a cached interval / last-snapshot stamp from
    # a previous test would decide this test's schedule.
    try:
        from app.services import backup_service as _bs
        with _bs._scheduler_lock:
            _bs._interval_cache.clear()
            _bs._last_snapshot.clear()
        _bs._last_prune = 0.0
    except Exception:
        pass
