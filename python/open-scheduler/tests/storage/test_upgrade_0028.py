"""Migration 0028: the days a quota counts a booking type on (M2 spec §6.1). The quotas kept count their types always; a
downgrade keeps them, and refuses, changing nothing, while a quota has such days."""

import uuid
from datetime import UTC, date, datetime
from typing import Any

import pytest
from sqlalchemy import JSON, Column, String, Uuid, inspect, select
from sqlalchemy.engine import Engine

from open_scheduler.hooks import User
from open_scheduler.schemas import QuotaPatch
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database, OSSession
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Quota
from open_scheduler.storage.types import DecimalType

from ..service.quota_build import annual_leave, make_office
from .migration_helpers import old_table, to_revision

NOW = datetime(2026, 12, 1, tzinfo=UTC)
WORKSPACE, QUOTA, TYPE = uuid.UUID(int=1), uuid.UUID(int=2), uuid.UUID(int=3)
STAMPS: dict[str, Any] = {"tenant_id": "acme", "created_at": NOW, "updated_at": NOW}
WORKSPACES = old_table(
    "os_workspace", Column("name", String(200)), Column("time_zone", String(64)), Column("settings", JSON)
)
QUOTAS = old_table(
    "os_quota",
    Column("workspace_id", Uuid),
    Column("name", String(200)),
    Column("booking_type_ids", JSON),
    Column("group_ids", JSON),
    Column("unit", String(16)),
    Column("per", String(16)),
    Column("period", String(16)),
    Column("year_start_month", DecimalType),
    Column("on_exceed", String(16)),
)


@pytest.fixture
def old_engine(empty_engine: Engine) -> Engine:
    """A quota per person, as 0027 keeps it."""
    to_revision(empty_engine, "0027")
    columns = {c["name"] for c in inspect(empty_engine).get_columns("os_workspace")}
    workspace = {"id": WORKSPACE, "name": "Team", "time_zone": "UTC", "metadata": {}, **STAMPS}
    quota = {
        "id": QUOTA,
        "workspace_id": WORKSPACE,
        "name": "Annual leave",
        "booking_type_ids": [str(TYPE)],
        "group_ids": [],
        "unit": "days",
        "per": "resource",
        "period": "year",
        "year_start_month": 1,
        "on_exceed": "reject",
        "metadata": {},
        **STAMPS,
    }
    with empty_engine.begin() as connection:
        connection.execute(WORKSPACES.insert(), [{k: v for k, v in workspace.items() if k in columns}])
        connection.execute(QUOTAS.insert(), [quota])
    return empty_engine


def the_quota(s: OSSession) -> Quota:
    found = s.get(Quota, QUOTA)
    assert found is not None
    return found


def test_the_quotas_kept_count_their_types_always(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
    with Database(old_engine).session("acme") as s:
        kept = the_quota(s)
        assert (kept.name, kept.booking_type_ids, kept.counted_days) == ("Annual leave", [str(TYPE)], {})


def test_a_downgrade_keeps_the_quotas_and_refuses_while_one_counts_from_a_day(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    days: dict[str, list[list[str | None]]] = {str(TYPE): [["2027-01-01", None]]}
    with Database(old_engine).session("acme") as s:
        the_quota(s).counted_days = days
        s.commit()
    with pytest.raises(RuntimeError, match="1 quotas count a booking type from or until a day"):
        to_revision(old_engine, "0027", down=True)
    with Database(old_engine).session("acme") as s:
        assert the_quota(s).counted_days == days
        the_quota(s).counted_days = {}
        s.commit()
    to_revision(old_engine, "0027", down=True)
    assert "counted_days" not in {c["name"] for c in inspect(old_engine).get_columns("os_quota")}
    with old_engine.connect() as connection:
        assert connection.execute(select(QUOTAS.c.name, QUOTAS.c.booking_type_ids)).one() == (
            "Annual leave",
            [str(TYPE)],
        )
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []


def test_the_refusal_says_how_to_get_rid_of_the_days_and_a_deleted_type_leaves_none(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    scheduler = Scheduler(Database(old_engine), load_entry_points=False)
    with scheduler.session("acme", User(id="setup")) as s:
        office = make_office(s)
        vacation, training = office.vacation.id, office.training.id
        both, one = QuotaPatch(booking_type_ids=[vacation, training]), QuotaPatch(booking_type_ids=[vacation])
        left, joined, deleted = (annual_leave(s, office, name=name) for name in ("Left", "Joined", "Deleted"))
        for quota in (left, deleted):
            s.quotas.update(quota.id, both)
            s.quotas.update(quota.id, one, counts_from=date(2027, 1, 1))
        s.quotas.update(joined.id, both, counts_from=date(2027, 1, 1))
    said = "For a type the quota counts now, take it out and add it again; for another, add it and take it out again"
    with pytest.raises(RuntimeError, match=f"3 quotas count a booking type from or until a day.*{said}"):
        to_revision(old_engine, "0027", down=True)
    with scheduler.session("acme", User(id="setup")) as s:
        for patch in (one, both):
            s.quotas.update(joined.id, patch)
        for patch in (both, one):
            s.quotas.update(left.id, patch)
    with pytest.raises(RuntimeError, match="1 quotas count"):
        to_revision(old_engine, "0027", down=True)
    with scheduler.session("acme", User(id="setup")) as s:
        s.booking_types.delete(training)
    to_revision(old_engine, "0027", down=True)
    assert "counted_days" not in {c["name"] for c in inspect(old_engine).get_columns("os_quota")}
