"""Migration 0027: quotas per group (M8 spec §14.9). The quotas kept stay as they are and name no group; a downgrade
keeps them, and refuses, changing nothing, while a quota counts per group."""

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import JSON, Column, Date, String, Uuid, inspect, select
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from open_scheduler.storage import Database, OSSession
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Quota, QuotaGrant
from open_scheduler.storage.types import DecimalType

from .migration_helpers import old_table, to_revision

NOW = datetime(2026, 12, 1, tzinfo=UTC)
WORKSPACE, QUOTA, GRANT = uuid.UUID(int=1), uuid.UUID(int=2), uuid.UUID(int=3)
STAMPS: dict[str, Any] = {"tenant_id": "acme", "created_at": NOW, "updated_at": NOW}
WORKSPACES = old_table(
    "os_workspace", Column("name", String(200)), Column("time_zone", String(64)), Column("settings", JSON)
)
QUOTAS = old_table(
    "os_quota",
    Column("workspace_id", Uuid),
    Column("name", String(200)),
    Column("booking_type_ids", JSON),
    Column("unit", String(16)),
    Column("per", String(16)),
    Column("period", String(16)),
    Column("year_start_month", DecimalType),
    Column("on_exceed", String(16)),
)
GRANTS = old_table(
    "os_quota_grant",
    Column("quota_id", Uuid),
    Column("subject", String(255)),
    Column("amount", DecimalType),
    Column("valid_from", Date),
)


@pytest.fixture
def old_engine(empty_engine: Engine) -> Engine:
    """A quota per person with a grant, as 0026 keeps them."""
    to_revision(empty_engine, "0026")
    columns = {c["name"] for c in inspect(empty_engine).get_columns("os_workspace")}
    workspace = {"id": WORKSPACE, "name": "Lab", "time_zone": "UTC", "metadata": {}, **STAMPS}
    quota = {
        "id": QUOTA,
        "workspace_id": WORKSPACE,
        "name": "Hours",
        "booking_type_ids": [],
        "unit": "hours",
        "per": "user",
        "period": "week",
        "year_start_month": 1,
        "on_exceed": "reject",
        "metadata": {},
        **STAMPS,
    }
    grant = {
        "id": GRANT,
        "quota_id": QUOTA,
        "subject": "alice",
        "amount": Decimal(2),
        "valid_from": date(2027, 1, 1),
        "metadata": {},
        **STAMPS,
    }
    with empty_engine.begin() as connection:
        connection.execute(WORKSPACES.insert(), [{k: v for k, v in workspace.items() if k in columns}])
        connection.execute(QUOTAS.insert(), [quota])
        connection.execute(GRANTS.insert(), [grant])
    return empty_engine


def quota_of(s: OSSession, quota_id: uuid.UUID) -> Quota:
    found = s.get(Quota, quota_id)  # SQLAlchemy has `get_one` only since 2.0.22
    assert found is not None
    return found


def add_group_quota(engine: Engine) -> uuid.UUID:
    with Database(engine).session("acme") as s:
        quota = Quota(
            workspace_id=WORKSPACE,
            name="Hours per group",
            unit="hours",
            per="group",
            group_ids=["lab-a", "lab-b"],
            period="week",
            on_exceed="reject",
            meta={},
        )
        s.add(quota)
        s.commit()
        return quota.id


def test_the_quotas_kept_name_no_group_and_a_quota_may_count_per_group(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
    made = add_group_quota(old_engine)
    with Database(old_engine).session("acme") as s:
        kept = quota_of(s, QUOTA)
        assert (kept.name, kept.per, kept.group_ids) == ("Hours", "user", [])
        assert s.scalars(select(QuotaGrant.subject).where(QuotaGrant.quota_id == QUOTA)).all() == ["alice"]
        assert quota_of(s, made).group_ids == ["lab-a", "lab-b"]


@pytest.mark.parametrize("wrong", [{"per": "team"}, {"unit": "weeks"}, {"weight": "half"}])
def test_the_checks_on_a_quota_still_hold(old_engine: Engine, wrong: dict[str, str]) -> None:
    to_revision(old_engine, "head")
    with Database(old_engine).session("acme") as s:
        quota = quota_of(s, QUOTA)
        for name, value in wrong.items():
            setattr(quota, name, value)
        with pytest.raises(IntegrityError):
            s.flush()


def test_a_downgrade_keeps_the_other_quotas_and_refuses_while_one_counts_per_group(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    made = add_group_quota(old_engine)
    with pytest.raises(RuntimeError, match="per group"):
        to_revision(old_engine, "0026", down=True)
    with Database(old_engine).session("acme") as s:
        assert quota_of(s, made).group_ids == ["lab-a", "lab-b"]
        s.delete(quota_of(s, made))
        s.commit()
    to_revision(old_engine, "0026", down=True)
    assert "group_ids" not in {c["name"] for c in inspect(old_engine).get_columns("os_quota")}
    with old_engine.connect() as connection:
        assert connection.execute(select(QUOTAS.c.name, QUOTAS.c.per)).one() == ("Hours", "user")
        assert connection.execute(select(GRANTS.c.subject)).scalar_one() == "alice"
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
