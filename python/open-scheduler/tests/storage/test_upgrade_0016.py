"""Migration 0016 (M8 spec §5; part D plan decisions 1, 2, 14, 20): booking types gain `handover` (`none`); bookings
the handover columns (null) and the partial index on loans that are out; history entries `handover` (null);
workspaces `views` (`{}`). Like the earlier upgrade tests, this runs SQLite with foreign keys on, since the upgrade
rebuilds tables."""

import json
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
WORKSPACE, TYPE, BOOKING, CHANGE = (uuid.UUID(int=n) for n in range(1, 5))

WORKSPACES = old_table("os_workspace", Column("name", String(200)))
TYPES = old_table(
    "os_booking_type",
    Column("workspace_id", Uuid),
    Column("name", String(200)),
    Column("color", String(7)),
    Column("field_defs", JSONType),
    Column("blocks", String(16)),
    Column("on_conflict", String(16)),
)
BOOKINGS = old_table(
    "os_booking",
    Column("workspace_id", Uuid),
    Column("booking_type_id", Uuid),
    Column("start_at", UTCDateTime),
    Column("end_at", UTCDateTime),
    Column("fields", JSONType),
    Column("version", Integer),
)
CHANGES = old_table("os_booking_status_change", Column("booking_id", Uuid), Column("status", String(16)), main=False)


@pytest.fixture
def m8c_engine(empty_engine: Engine) -> Engine:
    """At revision 0015 with a workspace, a booking type, a booking and its history entry."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0015")
    common = {"tenant_id": TENANT, "metadata": {}, "created_at": CREATED, "updated_at": CREATED}
    with empty_engine.begin() as connection:
        connection.execute(WORKSPACES.insert(), [common | {"id": WORKSPACE, "name": "Lab"}])
        connection.execute(
            TYPES.insert(),
            [
                common
                | {"id": TYPE, "workspace_id": WORKSPACE, "name": "Loan", "color": "#123456", "field_defs": []}
                | {"blocks": "shared", "on_conflict": "reject"}
            ],
        )
        connection.execute(
            BOOKINGS.insert(),
            [
                common
                | {"id": BOOKING, "workspace_id": WORKSPACE, "booking_type_id": TYPE, "fields": {}, "version": 1}
                | {"start_at": datetime(2027, 1, 4, 8, tzinfo=UTC), "end_at": datetime(2027, 1, 4, 16, tzinfo=UTC)}
            ],
        )
        bare = {"tenant_id": TENANT, "created_at": CREATED, "updated_at": CREATED}
        connection.execute(CHANGES.insert(), [bare | {"id": CHANGE, "booking_id": BOOKING, "status": "confirmed"}])
    return empty_engine


def test_upgrade_keeps_the_rows_with_the_defaults(m8c_engine: Engine) -> None:
    migrate(m8c_engine)
    assert schema_diff(m8c_engine) == []
    with m8c_engine.connect() as connection:
        views = connection.execute(text("SELECT views FROM os_workspace")).scalar_one()
        handover = connection.execute(text("SELECT handover FROM os_booking_type")).scalar_one()
        booking = connection.execute(
            text("SELECT checked_out_at, checked_out_by, returned_at, returned_by, overdue_at FROM os_booking")
        ).one()
        entry = connection.execute(text("SELECT handover FROM os_booking_status_change")).scalar_one()
    assert (json.loads(views) if isinstance(views, str) else views) == {}
    assert handover == "none"
    assert tuple(booking) == (None,) * 5
    assert entry is None
    assert "ix_os_booking_out" in {index["name"] for index in inspect(m8c_engine).get_indexes("os_booking")}


def test_downgrade_drops_them(m8c_engine: Engine) -> None:
    migrate(m8c_engine)
    to_revision(m8c_engine, "0015", down=True)
    inspector = inspect(m8c_engine)
    assert "views" not in {c["name"] for c in inspector.get_columns("os_workspace")}
    assert "handover" not in {c["name"] for c in inspector.get_columns("os_booking_type")}
    assert "handover" not in {c["name"] for c in inspector.get_columns("os_booking_status_change")}
    assert {"checked_out_at", "checked_out_by", "returned_at", "returned_by", "overdue_at"}.isdisjoint(
        c["name"] for c in inspector.get_columns("os_booking")
    )
    assert "ix_os_booking_out" not in {index["name"] for index in inspector.get_indexes("os_booking")}
