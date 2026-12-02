"""Migration 0002 on a database that already holds M1 data (M2 spec §2.1, §3.1, §3.4, §4.1, §4.4).

SQLite rebuilds a table to add a foreign key or a check, and the rebuilt tables are ones that other rows point at, so
these run with foreign keys on, as the getting-started guide tells SQLite hosts to set them.
"""

import uuid
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from alembic import command
from sqlalchemy import Column, Integer, MetaData, String, Table, Uuid, event, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from open_scheduler.storage import Database, migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import alembic_config, migration_connection, schema_diff
from open_scheduler.storage.models import Booking, BookingType, Resource, ResourceType, Workspace, WorkspaceNode
from open_scheduler.storage.types import DecimalType, JSONType, UTCDateTime

TENANT = "t1"
NOW = datetime(2026, 12, 1, 8, tzinfo=UTC)
IDS = {
    name: uuid.UUID(int=number)
    for number, name in enumerate(
        ("workspace", "resource_type", "resource", "node", "booking_type", "booking", "allocation"), start=1
    )
}


def m1_table(name: str, *columns: Column[Any], main: bool = True) -> Table:
    """An M1 table with the columns this test fills in (every other column is nullable)."""
    return Table(
        name,
        MetaData(),
        Column("id", Uuid, primary_key=True),
        Column("tenant_id", String(64)),
        *columns,
        *([Column("metadata", JSONType)] if main else []),
        Column("created_at", UTCDateTime),
        Column("updated_at", UTCDateTime),
    )


M1_ROWS: list[tuple[Table, Mapping[str, object]]] = [
    (m1_table("os_workspace", Column("name", String(200))), {"id": IDS["workspace"], "name": "Lab"}),
    (
        m1_table(
            "os_resource_type",
            Column("name", String(200)),
            Column("capacity_unit", String(20)),
            Column("default_capacity", DecimalType),
            Column("field_defs", JSONType),
        ),
        {"id": IDS["resource_type"], "name": "Device", "capacity_unit": "units", "default_capacity": Decimal(1)}
        | {"field_defs": []},
    ),
    (
        m1_table(
            "os_resource",
            Column("resource_type_id", Uuid),
            Column("name", String(200)),
            Column("capacity", DecimalType),
            Column("fields", JSONType),
        ),
        {"id": IDS["resource"], "resource_type_id": IDS["resource_type"], "name": "Scope", "capacity": Decimal(1)}
        | {"fields": {}},
    ),
    (
        m1_table(
            "os_workspace_node",
            Column("workspace_id", Uuid),
            Column("resource_id", Uuid),
            Column("position", Integer),
            main=False,
        ),
        {"id": IDS["node"], "workspace_id": IDS["workspace"], "resource_id": IDS["resource"], "position": 0},
    ),
    (
        m1_table(
            "os_booking_type",
            Column("workspace_id", Uuid),
            Column("name", String(200)),
            Column("color", String(7)),
            Column("field_defs", JSONType),
            Column("blocks", String(16)),
            Column("on_conflict", String(16)),
        ),
        {"id": IDS["booking_type"], "workspace_id": IDS["workspace"], "name": "Run", "color": "#336699"}
        | {"field_defs": [], "blocks": "everywhere", "on_conflict": "reject"},
    ),
    (
        m1_table(
            "os_booking",
            Column("workspace_id", Uuid),
            Column("booking_type_id", Uuid),
            Column("start_at", UTCDateTime),
            Column("end_at", UTCDateTime),
            Column("fields", JSONType),
            Column("version", Integer),
        ),
        {"id": IDS["booking"], "workspace_id": IDS["workspace"], "booking_type_id": IDS["booking_type"]}
        | {"start_at": NOW, "end_at": NOW + timedelta(hours=2), "fields": {}, "version": 1},
    ),
    (
        m1_table(
            "os_booking_resource",
            Column("booking_id", Uuid),
            Column("resource_id", Uuid),
            Column("amount", DecimalType),
            main=False,
        ),
        {"id": IDS["allocation"], "booking_id": IDS["booking"], "resource_id": IDS["resource"], "amount": None},
    ),
]


def to_revision(engine: Engine, revision: str, *, down: bool = False) -> None:
    with migration_connection(engine) as connection:
        (command.downgrade if down else command.upgrade)(alembic_config(connection), revision)


@pytest.fixture
def m1_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0001 with one of everything; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0001")
    with empty_engine.begin() as connection:
        for table, values in M1_ROWS:
            main = {"metadata": {}} if "metadata" in table.c else {}
            connection.execute(
                table.insert(), [{"tenant_id": TENANT, "created_at": NOW, "updated_at": NOW, **main, **values}]
            )
    return empty_engine


def assert_m1_data_is_intact(engine: Engine) -> None:
    with Database(engine).session(TENANT) as s:
        booking = s.get(Booking, IDS["booking"])
        assert booking is not None
        assert (booking.start_at, booking.end_at) == (NOW, NOW + timedelta(hours=2))
        assert [a.resource_id for a in booking.allocations] == [IDS["resource"]]
        node = s.get(WorkspaceNode, IDS["node"])
        assert node is not None and node.resource_id == IDS["resource"]


def test_upgrade_keeps_m1_data_and_fills_the_new_columns(m1_engine: Engine) -> None:
    migrate(m1_engine)
    assert schema_diff(m1_engine) == []
    assert_m1_data_is_intact(m1_engine)
    with Database(m1_engine).session(TENANT) as s:
        workspace = s.get(Workspace, IDS["workspace"])
        booking_type = s.get(BookingType, IDS["booking_type"])
        resource_type = s.get(ResourceType, IDS["resource_type"])
        resource = s.get(Resource, IDS["resource"])
        assert workspace is not None and workspace.time_zone == "UTC"
        assert booking_type is not None
        assert (booking_type.granularity, booking_type.minute_step, booking_type.rules) == ("any", 1, [])
        assert resource_type is not None and resource_type.calendar_id is None
        assert resource is not None and resource.calendar_id is None


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE os_booking_type SET granularity = 'weekly'",
        "UPDATE os_booking_type SET minute_step = 0",
        "UPDATE os_booking_type SET minute_step = 1441",
        "UPDATE os_booking_type SET blocks = 'nowhere'",  # an M1 check, kept when SQLite rebuilds the table
        "UPDATE os_resource SET calendar_id = :missing",
        "UPDATE os_resource_type SET calendar_id = :missing",
        "UPDATE os_resource SET resource_type_id = :missing",  # an M1 foreign key, kept the same way
        "UPDATE os_booking_resource SET resource_id = :missing",  # pointing at a rebuilt table
    ],
)
def test_upgraded_tables_keep_and_gain_their_constraints(m1_engine: Engine, statement: str) -> None:
    migrate(m1_engine)
    missing = uuid.uuid4()
    params = (
        {"missing": missing.hex if m1_engine.dialect.name == "sqlite" else missing} if ":missing" in statement else {}
    )
    with pytest.raises(IntegrityError), m1_engine.begin() as connection:
        connection.execute(text(statement), params)


def test_sqlite_foreign_keys_are_on_again_after_the_upgrade(m1_engine: Engine) -> None:
    if m1_engine.dialect.name != "sqlite":
        pytest.skip("SQLite only")
    migrate(m1_engine)
    with m1_engine.connect() as connection:
        assert connection.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1


def test_downgrade_to_0001_and_upgrade_again(m1_engine: Engine) -> None:
    migrate(m1_engine)
    to_revision(m1_engine, "0001", down=True)
    tables = set(inspect(m1_engine).get_table_names())
    assert not {"os_calendar", "os_blocked_period"} & tables
    assert "time_zone" not in {c["name"] for c in inspect(m1_engine).get_columns("os_workspace")}
    migrate(m1_engine)
    assert schema_diff(m1_engine) == []
    assert_m1_data_is_intact(m1_engine)
