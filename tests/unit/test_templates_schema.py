"""An empty templates.db left by settings startup must be repaired.

2026-11-29: a fresh install created templates.db through
settings_service._open_templates_db() (which only makes global_settings),
then TemplatesDatabase._ensure_exists saw the path and skipped the schema.
Admin → Templates answered 500 "no such table: templates".
"""
import sqlite3

import app.database.connection as connection


def test_empty_templates_db_gets_its_schema(tmp_path, monkeypatch):
    db = tmp_path / 'templates.db'
    sqlite3.connect(db).close()  # exists but zero tables
    monkeypatch.setattr(connection, 'TEMPLATES_DB', str(db))
    monkeypatch.setattr(connection, '_templates_schema_ready', False)

    with connection.TemplatesDatabase() as conn:
        rows = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    names = {row['name'] for row in rows}
    assert 'templates' in names
    assert 'template_settings' in names
