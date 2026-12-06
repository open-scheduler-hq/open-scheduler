"""Migration 0012 (M7 spec §2.2, §2.6): the tables `os_notice` and `os_notice_recipient`, empty, unique per (event,
kind) and per (notice, user). Downgrading drops them and keeps the rest."""

import pytest
from sqlalchemy import event, inspect
from sqlalchemy.engine import Engine

from open_scheduler.storage import migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff

from .migration_helpers import to_revision


@pytest.fixture
def m7_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0011; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0011")
    return empty_engine


def test_upgrade_adds_the_notice_tables(m7_engine: Engine) -> None:
    migrate(m7_engine)
    assert schema_diff(m7_engine) == []
    found = inspect(m7_engine)
    notice_keys = {tuple(u["column_names"]) for u in found.get_unique_constraints("os_notice")}
    assert ("tenant_id", "event_id", "kind") in notice_keys
    recipient_keys = {tuple(u["column_names"]) for u in found.get_unique_constraints("os_notice_recipient")}
    assert ("tenant_id", "notice_id", "user_id") in recipient_keys


def test_downgrade_drops_them(m7_engine: Engine) -> None:
    migrate(m7_engine)
    to_revision(m7_engine, "0011", down=True)
    names = inspect(m7_engine).get_table_names()
    assert "os_notice" not in names and "os_notice_recipient" not in names
    assert "os_event" in names
