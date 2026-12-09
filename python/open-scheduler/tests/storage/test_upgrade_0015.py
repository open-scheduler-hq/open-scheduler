"""Migration 0015 (M8 spec §4; plan decisions 2, 9, 15, 21, 22): jobs gain `key`; quotas `carry_over`, `pro_rate`
(both null), `weight` (`time`) and `balances` (`everyone`); allowances `pro_rate`, false for the rows that exist
(they were entered as final amounts) and true by default for new ones; grants `carried_from` (null) with its unique
constraint. Like the earlier upgrade tests, this runs SQLite with foreign keys on, since the upgrade rebuilds tables."""

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import Column, Date, Integer, MetaData, String, Table, Uuid, event, inspect, text
from sqlalchemy.engine import Engine

from open_scheduler.storage import migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.types import DecimalType, JSONType, UTCDateTime

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 12, 9, 8, tzinfo=UTC)
WORKSPACE, QUOTA, ALLOWANCE, GRANT = (uuid.UUID(int=n) for n in range(1, 5))

WORKSPACES = old_table("os_workspace", Column("name", String(200)))
QUOTAS = old_table(
    "os_quota",
    Column("workspace_id", Uuid),
    Column("name", String(200)),
    Column("booking_type_ids", JSONType),
    Column("unit", String(16)),
    Column("per", String(16)),
    Column("period", String(16)),
    Column("year_start_month", Integer),
    Column("allowance", DecimalType),
    Column("on_exceed", String(16)),
)
ALLOWANCES = old_table(
    "os_quota_allowance",
    Column("quota_id", Uuid),
    Column("subject", String(255)),
    Column("amount", DecimalType),
    Column("valid_from", Date),
    main=False,
)
GRANTS = old_table(
    "os_quota_grant",
    Column("quota_id", Uuid),
    Column("subject", String(255)),
    Column("amount", DecimalType),
    Column("valid_from", Date),
)
JOBS = Table(
    "os_job",
    MetaData(),
    Column("id", Uuid, primary_key=True),
    Column("tenant_id", String(64)),
    Column("kind", String(64)),
    Column("payload", JSONType),
    Column("run_at", UTCDateTime),
    Column("attempts", Integer),
    Column("status", String(16)),
    Column("created_at", UTCDateTime),
)


@pytest.fixture
def m8b_engine(empty_engine: Engine) -> Engine:
    """At revision 0014 with a quota, an allowance row, a grant and a job; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0014")
    common = {"tenant_id": TENANT, "metadata": {}, "created_at": CREATED, "updated_at": CREATED}
    with empty_engine.begin() as connection:
        connection.execute(WORKSPACES.insert(), [common | {"id": WORKSPACE, "name": "Team"}])
        connection.execute(
            QUOTAS.insert(),
            [
                common
                | {"id": QUOTA, "workspace_id": WORKSPACE, "name": "Leave", "booking_type_ids": []}
                | {"unit": "days", "per": "resource", "period": "year", "year_start_month": 1}
                | {"allowance": Decimal(25), "on_exceed": "reject"}
            ],
        )
        bare = {"tenant_id": TENANT, "created_at": CREATED, "updated_at": CREATED}
        row = {"quota_id": QUOTA, "subject": "r1", "amount": Decimal(15), "valid_from": date(2026, 1, 1)}
        connection.execute(ALLOWANCES.insert(), [bare | row | {"id": ALLOWANCE}])
        connection.execute(GRANTS.insert(), [common | row | {"id": GRANT, "amount": Decimal(2)}])
        connection.execute(
            JOBS.insert(),
            [
                bare
                | {"id": uuid.uuid4(), "kind": "x", "payload": {}, "run_at": CREATED, "attempts": 0, "status": "done"}
            ],
        )
    return empty_engine


def test_upgrade_keeps_the_rows_with_the_defaults(m8b_engine: Engine) -> None:
    migrate(m8b_engine)
    assert schema_diff(m8b_engine) == []
    with m8b_engine.connect() as connection:
        quota = connection.execute(text("SELECT carry_over, pro_rate, weight, balances FROM os_quota")).one()
        allowance = connection.execute(text("SELECT amount, pro_rate FROM os_quota_allowance")).one()
        grant = connection.execute(text("SELECT amount, carried_from FROM os_quota_grant")).one()
        key = connection.execute(text("SELECT key FROM os_job")).scalar_one()
    assert tuple(quota) == (None, None, "time", "everyone")
    assert (Decimal(str(allowance[0])), bool(allowance[1])) == (Decimal(15), False)  # final amounts, as entered
    assert (Decimal(str(grant[0])), grant[1]) == (Decimal(2), None)
    assert key is None


def test_new_allowance_rows_are_pro_rated_by_default(m8b_engine: Engine) -> None:
    migrate(m8b_engine)
    bare = {"tenant_id": TENANT, "created_at": CREATED, "updated_at": CREATED}
    row = {
        "id": uuid.uuid4(),
        "quota_id": QUOTA,
        "subject": "r2",
        "amount": Decimal(10),
        "valid_from": date(2027, 1, 1),
    }
    with m8b_engine.begin() as connection:
        connection.execute(ALLOWANCES.insert(), [bare | row])  # without pro_rate: the server's default
        pro_rated = connection.execute(text("SELECT pro_rate FROM os_quota_allowance WHERE subject = 'r2'")).scalar()
    assert bool(pro_rated) is True


def test_downgrade_drops_them(m8b_engine: Engine) -> None:
    migrate(m8b_engine)
    to_revision(m8b_engine, "0014", down=True)
    inspector = inspect(m8b_engine)
    assert {"carry_over", "pro_rate", "weight", "balances"}.isdisjoint(
        c["name"] for c in inspector.get_columns("os_quota")
    )
    assert "pro_rate" not in {c["name"] for c in inspector.get_columns("os_quota_allowance")}
    assert "carried_from" not in {c["name"] for c in inspector.get_columns("os_quota_grant")}
    assert "key" not in {c["name"] for c in inspector.get_columns("os_job")}
    assert not any("carried_from" in u["column_names"] for u in inspector.get_unique_constraints("os_quota_grant"))
