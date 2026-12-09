"""Migration 0014 (M8 spec §3): booking types gain `approval_stages` (empty), bookings `approval_stage` (`approval`, the
implicit stage's key, for requests only), the history `stage` and `on_behalf_of`, and `os_approval_substitute` is made.
Like the earlier upgrade tests, this runs SQLite with foreign keys on, since the upgrade rebuilds tables."""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import Column, Integer, String, Uuid, event, inspect, text
from sqlalchemy.engine import Engine

from open_scheduler.storage import migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.types import JSONType, UTCDateTime

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 12, 9, 8, tzinfo=UTC)
WORKSPACE, BOOKING_TYPE, REQUESTED, CONFIRMED = (uuid.UUID(int=n) for n in range(1, 5))

WORKSPACES = old_table("os_workspace", Column("name", String(200)))
BOOKING_TYPES = old_table(
    "os_booking_type",
    Column("workspace_id", Uuid),
    Column("name", String(200)),
    Column("color", String(7)),
    Column("field_defs", JSONType),
    Column("blocks", String(16)),
    Column("on_conflict", String(16)),
    Column("approval", String(16)),
)
BOOKINGS = old_table(
    "os_booking",
    Column("workspace_id", Uuid),
    Column("booking_type_id", Uuid),
    Column("start_at", UTCDateTime),
    Column("end_at", UTCDateTime),
    Column("fields", JSONType),
    Column("version", Integer),
    Column("status", String(16)),
)


@pytest.fixture
def m7_engine(empty_engine: Engine) -> Engine:
    """At revision 0013 with a requested and a confirmed booking; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0013")
    common = {"tenant_id": TENANT, "metadata": {}, "created_at": CREATED, "updated_at": CREATED}
    with empty_engine.begin() as connection:
        connection.execute(WORKSPACES.insert(), [common | {"id": WORKSPACE, "name": "Team"}])
        connection.execute(
            BOOKING_TYPES.insert(),
            [
                common
                | {"id": BOOKING_TYPE, "workspace_id": WORKSPACE, "name": "Vacation", "color": "#336699"}
                | {"field_defs": [], "blocks": "everywhere", "on_conflict": "reject", "approval": "required"}
            ],
        )
        times = {"start_at": CREATED, "end_at": datetime(2026, 12, 10, tzinfo=UTC), "fields": {}, "version": 1}
        connection.execute(
            BOOKINGS.insert(),
            [
                common | times | {"id": id, "workspace_id": WORKSPACE, "booking_type_id": BOOKING_TYPE, "status": st}
                for id, st in ((REQUESTED, "requested"), (CONFIRMED, "confirmed"))
            ],
        )
    return empty_engine


def test_upgrade_puts_every_request_at_the_implicit_stage(m7_engine: Engine) -> None:
    migrate(m7_engine)
    assert schema_diff(m7_engine) == []
    with m7_engine.connect() as connection:
        stages = dict(connection.execute(text("SELECT id, approval_stage FROM os_booking")).all())
        types = connection.execute(text("SELECT approval_stages FROM os_booking_type")).scalar_one()
    assert {uuid.UUID(str(k)) if not isinstance(k, uuid.UUID) else k: v for k, v in stages.items()} == {
        REQUESTED: "approval",
        CONFIRMED: None,
    }
    assert types in ([], "[]")
    assert "os_approval_substitute" in inspect(m7_engine).get_table_names()


def test_downgrade_drops_them(m7_engine: Engine) -> None:
    migrate(m7_engine)
    to_revision(m7_engine, "0013", down=True)
    inspector = inspect(m7_engine)
    assert "os_approval_substitute" not in inspector.get_table_names()
    assert "approval_stage" not in {c["name"] for c in inspector.get_columns("os_booking")}
    assert "stage" not in {c["name"] for c in inspector.get_columns("os_booking_status_change")}
