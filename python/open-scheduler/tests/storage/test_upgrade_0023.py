"""Migration 0023: a resource's `active_until` (M10 spec §3.15) and a booking type's `resource_type_ids` (§3.6).
Existing rows read no end date and any resource type; a downgrade drops them and keeps the rows."""

import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import Column, String, Uuid, inspect
from sqlalchemy.engine import Engine

from open_scheduler.storage import Database
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import BookingType, Resource
from open_scheduler.storage.types import DecimalType, JSONType

from .migration_helpers import old_table, to_revision

NOW = datetime(2026, 12, 1, tzinfo=UTC)
TENANTS = ("acme", "globex")
STAMPS: dict[str, Any] = {"metadata": {}, "created_at": NOW, "updated_at": NOW}
WORKSPACES = old_table("os_workspace", Column("name", String(200)))
RESOURCE_TYPES = old_table(
    "os_resource_type",
    Column("name", String(200)),
    Column("capacity_unit", String(40)),
    Column("default_capacity", DecimalType),
    Column("field_defs", JSONType),
)
RESOURCES = old_table(
    "os_resource",
    Column("resource_type_id", Uuid),
    Column("name", String(200)),
    Column("capacity", DecimalType),
    Column("fields", JSONType),
)
BOOKING_TYPES = old_table(
    "os_booking_type",
    Column("workspace_id", Uuid),
    Column("name", String(200)),
    Column("color", String(7)),
    Column("field_defs", JSONType),
    Column("blocks", String(16)),
    Column("on_conflict", String(16)),
)


@pytest.fixture
def old_engine(empty_engine: Engine) -> Engine:
    """In each of two tenants, a resource and a booking type, as 0022 has them."""
    to_revision(empty_engine, "0022")
    with empty_engine.begin() as connection:
        for tenant in TENANTS:
            ws, kind = uuid.uuid4(), uuid.uuid4()
            connection.execute(WORKSPACES.insert(), [{"id": ws, "tenant_id": tenant, "name": "Lab", **STAMPS}])
            connection.execute(
                RESOURCE_TYPES.insert(),
                [
                    {"id": kind, "tenant_id": tenant, "name": "Device", "capacity_unit": "units"}
                    | {"default_capacity": Decimal(1), "field_defs": [], **STAMPS}
                ],
            )
            connection.execute(
                RESOURCES.insert(),
                [
                    {"id": uuid.uuid4(), "tenant_id": tenant, "resource_type_id": kind, "name": "Probe"}
                    | {"capacity": Decimal(1), "fields": {}, **STAMPS}
                ],
            )
            connection.execute(
                BOOKING_TYPES.insert(),
                [
                    {"id": uuid.uuid4(), "tenant_id": tenant, "workspace_id": ws, "name": "Use", "color": "#336699"}
                    | {"field_defs": [], "blocks": "everywhere", "on_conflict": "reject", **STAMPS}
                ],
            )
    return empty_engine


def test_existing_rows_read_no_end_and_any_resource_type(old_engine: Engine) -> None:
    to_revision(old_engine, "head")  # the models are the head's
    assert schema_diff(old_engine) == []
    for tenant in TENANTS:
        with Database(old_engine).session(tenant) as s:
            assert [r.active_until for r in s.query(Resource).all()] == [None]
            assert [t.resource_type_ids for t in s.query(BookingType).all()] == [[]]


def test_a_downgrade_drops_them_and_keeps_the_rows(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    to_revision(old_engine, "0022", down=True)
    found = inspect(old_engine)
    assert "active_until" not in {c["name"] for c in found.get_columns("os_resource")}
    assert "resource_type_ids" not in {c["name"] for c in found.get_columns("os_booking_type")}
    with old_engine.connect() as connection:
        assert len(connection.execute(RESOURCES.select()).all()) == 2
        assert len(connection.execute(BOOKING_TYPES.select()).all()) == 2
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
