"""Migration 0006 on a database that already holds part A data (M3 spec §4.1): every booking type becomes public, with
no label, and field definitions stored without `private` read as not private.

Like the earlier upgrade tests, this runs SQLite with foreign keys on, since the upgrade rebuilds tables.
"""

import uuid
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from sqlalchemy import Column, String, Uuid, event, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from open_scheduler.service.convert import booking_type_out, resource_type_out
from open_scheduler.storage import Database, migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import BookingType, ResourceType
from open_scheduler.storage.types import DecimalType, JSONType

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 12, 3, 8, tzinfo=UTC)
WORKSPACE, BOOKING_TYPE, RESOURCE_TYPE = (uuid.UUID(int=n) for n in range(1, 4))
NOTE = {"key": "note", "label": "Note", "type": "text"}

WORKSPACES = old_table("os_workspace", Column("name", String(200)))
BOOKING_TYPES = old_table(
    "os_booking_type",
    Column("workspace_id", Uuid),
    Column("name", String(200)),
    Column("color", String(7)),
    Column("field_defs", JSONType),
    Column("blocks", String(16)),
    Column("on_conflict", String(16)),
)
RESOURCE_TYPES = old_table(
    "os_resource_type",
    Column("name", String(200)),
    Column("capacity_unit", String(20)),
    Column("default_capacity", DecimalType),
    Column("field_defs", JSONType),
)


@pytest.fixture
def part_a_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0005 with a workspace, a booking type and a resource type, each with a field; on SQLite
    with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0005")
    common = {"tenant_id": TENANT, "metadata": {}, "created_at": CREATED, "updated_at": CREATED}
    defs = [NOTE]
    with empty_engine.begin() as connection:
        connection.execute(WORKSPACES.insert(), [common | {"id": WORKSPACE, "name": "Team"}])
        connection.execute(
            BOOKING_TYPES.insert(),
            [
                common
                | {"id": BOOKING_TYPE, "workspace_id": WORKSPACE, "name": "Sick leave", "color": "#336699"}
                | {"field_defs": defs, "blocks": "everywhere", "on_conflict": "reject"}
            ],
        )
        connection.execute(
            RESOURCE_TYPES.insert(),
            [
                common
                | {"id": RESOURCE_TYPE, "name": "Person", "capacity_unit": "units", "default_capacity": Decimal(1)}
                | {"field_defs": defs}
            ],
        )
    return empty_engine


def test_upgrade_makes_every_type_public_without_a_label(part_a_engine: Engine) -> None:
    migrate(part_a_engine)
    assert schema_diff(part_a_engine) == []
    with Database(part_a_engine).session(TENANT) as s:
        booking_type = s.get(BookingType, BOOKING_TYPE)
        assert booking_type is not None
        assert (booking_type.privacy, booking_type.private_label) == ("public", "")
        assert booking_type.field_defs == [NOTE]  # stored as it was
        shown = booking_type_out(booking_type)
        assert (shown.privacy, shown.private_label) == ("public", "")
        assert [(d.key, d.private) for d in shown.field_defs] == [("note", False)]
        resource_type = s.get(ResourceType, RESOURCE_TYPE)
        assert resource_type is not None
        assert [(d.key, d.private) for d in resource_type_out(resource_type).field_defs] == [("note", False)]


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE os_booking_type SET privacy = 'secret'",
        "UPDATE os_booking_type SET privacy = NULL",
        "UPDATE os_booking_type SET private_label = NULL",
    ],
)
def test_privacy_is_public_or_private_and_the_label_is_never_null(part_a_engine: Engine, statement: str) -> None:
    migrate(part_a_engine)
    with pytest.raises(IntegrityError), part_a_engine.begin() as connection:
        connection.execute(text(statement))


def test_downgrade_to_0005_keeps_every_type_and_upgrade_again(part_a_engine: Engine) -> None:
    """Part A's code refuses a field definition with a key it doesn't know, so the downgrade takes `private` out of
    every stored definition, as it takes the columns away."""
    migrate(part_a_engine)
    private_note = {**NOTE, "private": True}
    with Database(part_a_engine).session(TENANT) as s:
        booking_type = s.get(BookingType, BOOKING_TYPE)
        resource_type = s.get(ResourceType, RESOURCE_TYPE)
        assert booking_type is not None and resource_type is not None
        booking_type.privacy, booking_type.private_label = "private", "Absent"
        booking_type.field_defs = [private_note, {**NOTE, "key": "plain", "private": False}]
        resource_type.field_defs = [private_note]
        s.commit()
    to_revision(part_a_engine, "0005", down=True)
    columns = {c["name"] for c in inspect(part_a_engine).get_columns("os_booking_type")}
    assert not {"privacy", "private_label"} & columns
    with part_a_engine.connect() as connection:
        rows = connection.execute(BOOKING_TYPES.select()).all()
        assert [(row.name, row.field_defs) for row in rows] == [("Sick leave", [NOTE, {**NOTE, "key": "plain"}])]
        assert [row.field_defs for row in connection.execute(RESOURCE_TYPES.select())] == [[NOTE]]
    migrate(part_a_engine)
    assert schema_diff(part_a_engine) == []
    with Database(part_a_engine).session(TENANT) as s:
        booking_type = s.get(BookingType, BOOKING_TYPE)
        assert booking_type is not None
        assert (booking_type.privacy, booking_type.private_label) == ("public", "")  # a downgrade forgets it
