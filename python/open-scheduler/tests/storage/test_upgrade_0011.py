"""Migration 0011 on a database that already holds events (M7 spec §2.1): `os_event.write_id`, nullable and indexed;
events from before it have none. Downgrading drops the column and keeps the events.

Like the earlier upgrade tests, this runs SQLite with foreign keys on, since earlier upgrades rebuild tables.
"""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import BigInteger, Column, MetaData, String, Table, Uuid, event, inspect, select
from sqlalchemy.engine import Engine

from open_scheduler.storage import migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.types import JSONType, UTCDateTime

from .migration_helpers import to_revision

TENANT = "t1"
AT = datetime(2026, 12, 6, 8, tzinfo=UTC)
EVENT = uuid.UUID(int=5)

EVENTS = Table(
    "os_event",
    MetaData(),
    Column("id", Uuid, primary_key=True),
    Column("tenant_id", String(64)),
    Column("seq", BigInteger),
    Column("type", String(64)),
    Column("occurred_at", UTCDateTime),
    Column("actor", String(255)),
    Column("subject_kind", String(32)),
    Column("subject_id", Uuid),
    Column("data", JSONType),
    Column("overridden", JSONType),
    Column("facts", JSONType),
)


@pytest.fixture
def m6_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0010 with one event; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0010")
    row = {
        "id": EVENT,
        "tenant_id": TENANT,
        "seq": 1,
        "type": "workspace.created",
        "occurred_at": AT,
        "actor": "alice",
        "subject_kind": "workspace",
        "subject_id": uuid.UUID(int=1),
        "data": {"name": "Team"},
        "overridden": [],
        "facts": {},
    }
    with empty_engine.begin() as connection:
        connection.execute(EVENTS.insert(), [row])
    return empty_engine


def test_upgrade_adds_write_id_empty_and_indexed(m6_engine: Engine) -> None:
    migrate(m6_engine)
    assert schema_diff(m6_engine) == []
    found = inspect(m6_engine)
    column = next(c for c in found.get_columns("os_event") if c["name"] == "write_id")
    assert column["nullable"]
    assert ["tenant_id", "write_id"] in [index["column_names"] for index in found.get_indexes("os_event")]
    written = Table("os_event", MetaData(), Column("id", Uuid, primary_key=True), Column("write_id", Uuid))
    with m6_engine.connect() as connection:
        assert connection.execute(select(written.c.id, written.c.write_id)).all() == [(EVENT, None)]


def test_downgrade_drops_it_and_keeps_the_events(m6_engine: Engine) -> None:
    migrate(m6_engine)
    to_revision(m6_engine, "0010", down=True)
    assert "write_id" not in [c["name"] for c in inspect(m6_engine).get_columns("os_event")]
    with m6_engine.connect() as connection:
        assert connection.execute(select(EVENTS.c.id)).scalar_one() == EVENT
