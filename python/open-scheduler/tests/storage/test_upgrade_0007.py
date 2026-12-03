"""Migration 0007 on a database that already holds part B data (M3 spec §5.1): the event log and each tenant's
counter, both empty. Downgrading drops them.

Like the earlier upgrade tests, this runs SQLite with foreign keys on, since earlier upgrades rebuild tables.
"""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import Column, String, event, inspect, select
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from open_scheduler.storage import Database, migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Event, EventCounter, Workspace

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 12, 3, 8, tzinfo=UTC)
WORKSPACE = uuid.UUID(int=1)
NEW_TABLES = {"os_event", "os_event_counter"}

WORKSPACES = old_table("os_workspace", Column("name", String(200)))


@pytest.fixture
def part_b_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0006 with a workspace; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0006")
    with empty_engine.begin() as connection:
        row = {"id": WORKSPACE, "tenant_id": TENANT, "name": "Team", "metadata": {}}
        connection.execute(WORKSPACES.insert(), [row | {"created_at": CREATED, "updated_at": CREATED}])
    return empty_engine


def event_row(seq: int, **values: object) -> Event:
    row = Event(
        seq=seq,
        type="workspace.updated",
        occurred_at=CREATED,
        actor="alice",
        workspace_id=WORKSPACE,
        subject_kind="workspace",
        subject_id=WORKSPACE,
        data={"name": "Team"},
    )
    for name, value in values.items():
        setattr(row, name, value)
    return row


def test_upgrade_adds_an_empty_log_and_counter(part_b_engine: Engine) -> None:
    migrate(part_b_engine)
    assert schema_diff(part_b_engine) == []
    assert set(inspect(part_b_engine).get_table_names()) >= NEW_TABLES
    with Database(part_b_engine).session(TENANT) as s:
        assert s.scalars(select(Event)).all() == []
        assert s.scalars(select(EventCounter)).all() == []
        assert [w.name for w in s.scalars(select(Workspace))] == ["Team"]
        s.add_all([event_row(1), event_row(2, changes={"name": "Old"}, comment="why", overridden=["booking.notice"])])
        s.add(EventCounter(tenant_id=TENANT, last_seq=2))
        s.commit()
        stored = s.scalars(select(Event).order_by(Event.seq)).all()
        assert [(e.seq, e.changes, e.comment, e.overridden, e.facts) for e in stored] == [
            (1, None, None, [], {}),
            (2, {"name": "Old"}, "why", ["booking.notice"], {}),
        ]
        counter = s.get(EventCounter, TENANT)
        assert counter is not None
        assert (counter.last_seq, counter.pruned_through) == (2, 0)


def test_a_seq_is_unique_in_its_tenant(part_b_engine: Engine) -> None:
    migrate(part_b_engine)
    db = Database(part_b_engine)
    with db.session("other") as s:
        s.add(event_row(1))  # another tenant's log starts at 1 too
        s.commit()
    with db.session(TENANT) as s:
        s.add(event_row(1))
        s.commit()
        s.add(event_row(1))
        with pytest.raises(IntegrityError):
            s.commit()


def test_downgrade_to_0006_drops_the_log_and_upgrade_again(part_b_engine: Engine) -> None:
    migrate(part_b_engine)
    with Database(part_b_engine).session(TENANT) as s:
        s.add(event_row(1))
        s.commit()
    to_revision(part_b_engine, "0006", down=True)
    assert not NEW_TABLES & set(inspect(part_b_engine).get_table_names())
    migrate(part_b_engine)
    assert schema_diff(part_b_engine) == []
    with Database(part_b_engine).session(TENANT) as s:
        assert s.scalars(select(Event)).all() == []
