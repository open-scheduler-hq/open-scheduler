"""Migration 0022: an event's `via`, a booking type's `kind` and `prototype`, and a quota's `prototype` (M10 spec
§3.3, §3.6). Existing rows read none of them; at most one prototype of a kind per workspace, and only of a kind; a
downgrade drops them and keeps the rows."""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import BigInteger, Boolean, Column, MetaData, String, Table, Uuid, event, inspect
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from open_scheduler.storage import Database
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import BookingType, Event, Quota
from open_scheduler.storage.types import JSONType, UTCDateTime

from .migration_helpers import old_table, to_revision

NOW = datetime(2026, 12, 1, tzinfo=UTC)
TENANTS = ("acme", "globex")
WORKSPACES = old_table("os_workspace", Column("name", String(200)))
TYPE_COLUMNS = (
    Column("workspace_id", Uuid),
    Column("name", String(200)),
    Column("color", String(7)),
    Column("field_defs", JSONType),
    Column("blocks", String(16)),
    Column("on_conflict", String(16)),
)
BOOKING_TYPES = old_table("os_booking_type", *TYPE_COLUMNS)
NEW_BOOKING_TYPES = old_table(
    "os_booking_type",
    *(Column(c.name, c.type) for c in TYPE_COLUMNS),
    Column("kind", String(40)),
    Column("prototype", Boolean),
)
QUOTAS = old_table(
    "os_quota",
    Column("workspace_id", Uuid),
    Column("name", String(200)),
    Column("booking_type_ids", JSONType),
    Column("unit", String(16)),
    Column("per", String(16)),
    Column("period", String(16)),
    Column("year_start_month", BigInteger),
    Column("on_exceed", String(16)),
)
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
STAMPS: dict[str, Any] = {"metadata": {}, "created_at": NOW, "updated_at": NOW}


def a_type(tenant: str, workspace_id: uuid.UUID, name: str, **extra: object) -> dict[str, object]:
    return {
        "id": uuid.uuid4(),
        "tenant_id": tenant,
        "workspace_id": workspace_id,
        "name": name,
        "color": "#336699",
        "field_defs": [],
        "blocks": "everywhere",
        "on_conflict": "reject",
        **STAMPS,
        **extra,
    }


@pytest.fixture
def old_engine(empty_engine: Engine) -> tuple[Engine, dict[str, uuid.UUID]]:
    """In each of two tenants, a workspace, a booking type, a quota counting it and an event, as 0021 has them."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0021")
    workspaces: dict[str, uuid.UUID] = {}
    with empty_engine.begin() as connection:
        for seq, tenant in enumerate(TENANTS, start=1):
            ws = workspaces[tenant] = uuid.uuid4()
            connection.execute(WORKSPACES.insert(), [{"id": ws, "tenant_id": tenant, "name": "Lab", **STAMPS}])
            type_ = a_type(tenant, ws, "Meeting")
            connection.execute(BOOKING_TYPES.insert(), [type_])
            quota = {"id": uuid.uuid4(), "tenant_id": tenant, "workspace_id": ws, "name": "Q"}
            quota |= {"booking_type_ids": [str(type_["id"])], "unit": "bookings", "per": "workspace"}
            quota |= {"period": "none", "year_start_month": 1, "on_exceed": "reject", **STAMPS}
            connection.execute(QUOTAS.insert(), [quota])
            happened = {"id": uuid.uuid4(), "tenant_id": tenant, "seq": seq, "type": "workspace.created"}
            happened |= {"occurred_at": NOW, "actor": "setup", "subject_kind": "workspace", "subject_id": ws}
            happened |= {"data": {}, "overridden": [], "facts": {}}
            connection.execute(EVENTS.insert(), [happened])
    return empty_engine, workspaces


def test_existing_rows_read_no_kind_no_prototype_and_no_via(old_engine: tuple[Engine, dict[str, uuid.UUID]]) -> None:
    engine, _ = old_engine
    to_revision(engine, "head")  # the models are the head's
    assert schema_diff(engine) == []
    for tenant in TENANTS:
        with Database(engine).session(tenant) as s:
            assert [(t.kind, t.prototype) for t in s.query(BookingType).all()] == [("", False)]
            assert [q.prototype for q in s.query(Quota).all()] == [False]
            assert [e.via for e in s.query(Event).all()] == [None]


def test_one_prototype_per_kind_and_workspace_and_only_of_a_kind(
    old_engine: tuple[Engine, dict[str, uuid.UUID]],
) -> None:
    engine, workspaces = old_engine
    to_revision(engine, "head")
    acme, globex = workspaces["acme"], workspaces["globex"]
    with engine.begin() as connection:  # one in each workspace is fine
        connection.execute(NEW_BOOKING_TYPES.insert(), [a_type("acme", acme, "P1", kind="course", prototype=True)])
        connection.execute(NEW_BOOKING_TYPES.insert(), [a_type("globex", globex, "P1", kind="course", prototype=True)])
        connection.execute(NEW_BOOKING_TYPES.insert(), [a_type("acme", acme, "Plain", kind="course", prototype=False)])
    with pytest.raises(IntegrityError), engine.begin() as connection:
        connection.execute(NEW_BOOKING_TYPES.insert(), [a_type("acme", acme, "P2", kind="course", prototype=True)])
    with pytest.raises(IntegrityError), engine.begin() as connection:
        connection.execute(NEW_BOOKING_TYPES.insert(), [a_type("acme", acme, "P3", kind="", prototype=True)])


def test_a_downgrade_drops_them_and_keeps_the_rows(old_engine: tuple[Engine, dict[str, uuid.UUID]]) -> None:
    engine, _ = old_engine
    to_revision(engine, "head")
    to_revision(engine, "0021", down=True)
    found = inspect(engine)
    assert {"kind", "prototype"}.isdisjoint(c["name"] for c in found.get_columns("os_booking_type"))
    assert "prototype" not in {c["name"] for c in found.get_columns("os_quota")}
    assert "via" not in {c["name"] for c in found.get_columns("os_event")}
    assert "uq_os_booking_type_prototype" not in {i["name"] for i in found.get_indexes("os_booking_type")}
    names = {c["name"] for c in found.get_check_constraints("os_booking_type")}
    assert "ck_os_booking_type_prototype_kind" not in names
    with engine.connect() as connection:
        assert len(connection.execute(BOOKING_TYPES.select()).all()) == 2
        assert len(connection.execute(QUOTAS.select()).all()) == 2
        assert len(connection.execute(EVENTS.select()).all()) == 2
    to_revision(engine, "head")
    assert schema_diff(engine) == []
