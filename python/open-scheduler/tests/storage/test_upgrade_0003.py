"""Migration 0003 on a database that already holds M2 part A data (M2 spec §5.1, §6.6): booking statuses and their
history, approval on booking types, and the quota tables.

Like 0002's test, this runs SQLite with foreign keys on, since the upgrade rebuilds tables that other rows point at.
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import Column, Integer, String, Uuid, event, inspect, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from open_scheduler.storage import Database, migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import (
    Booking,
    BookingStatusChange,
    BookingType,
    Quota,
    QuotaAllowance,
    QuotaGrant,
    QuotaUsage,
)
from open_scheduler.storage.types import JSONType, UTCDateTime

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 11, 2, 8, tzinfo=UTC)
WORKSPACE, BOOKING_TYPE = uuid.UUID(int=1), uuid.UUID(int=2)
BOOKINGS = {uuid.UUID(int=3): "alice", uuid.UUID(int=4): None}  # id: created_by
NEW_TABLES = {"os_booking_status_change", "os_quota", "os_quota_allowance", "os_quota_grant", "os_quota_usage"}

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
BOOKING_ROWS = old_table(
    "os_booking",
    Column("workspace_id", Uuid),
    Column("booking_type_id", Uuid),
    Column("start_at", UTCDateTime),
    Column("end_at", UTCDateTime),
    Column("fields", JSONType),
    Column("created_by", String(255)),
    Column("version", Integer),
)


@pytest.fixture
def part_a_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0002 with a workspace, a booking type and two bookings; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0002")
    common = {"tenant_id": TENANT, "metadata": {}, "created_at": CREATED, "updated_at": CREATED}
    with empty_engine.begin() as connection:
        connection.execute(WORKSPACES.insert(), [common | {"id": WORKSPACE, "name": "Team"}])
        connection.execute(
            BOOKING_TYPES.insert(),
            [
                common
                | {"id": BOOKING_TYPE, "workspace_id": WORKSPACE, "name": "Vacation", "color": "#336699"}
                | {"field_defs": [], "blocks": "everywhere", "on_conflict": "reject"}
            ],
        )
        connection.execute(
            BOOKING_ROWS.insert(),
            [
                common
                | {"id": booking_id, "workspace_id": WORKSPACE, "booking_type_id": BOOKING_TYPE, "version": 1}
                | {"start_at": CREATED + timedelta(days=7), "end_at": CREATED + timedelta(days=8), "fields": {}}
                | {"created_by": creator, "created_at": CREATED + timedelta(hours=index)}
                for index, (booking_id, creator) in enumerate(BOOKINGS.items())
            ],
        )
    return empty_engine


def test_upgrade_confirms_every_booking_with_one_history_entry(part_a_engine: Engine) -> None:
    migrate(part_a_engine)
    assert schema_diff(part_a_engine) == []
    with Database(part_a_engine).session(TENANT) as s:
        bookings = {booking.id: booking for booking in s.scalars(select(Booking))}
        assert {booking.status for booking in bookings.values()} == {"confirmed"}
        entries = s.scalars(select(BookingStatusChange).order_by(BookingStatusChange.created_at)).all()
        assert [(e.booking_id, e.status, e.comment, e.user_id) for e in entries] == [
            (booking_id, "confirmed", None, creator) for booking_id, creator in BOOKINGS.items()
        ]
        assert [e.created_at for e in entries] == [bookings[e.booking_id].created_at for e in entries]
        assert all(e.id.version == 7 for e in entries)
        booking_type = s.get(BookingType, BOOKING_TYPE)
        assert booking_type is not None and booking_type.approval == "none"


@pytest.fixture
def quota_rows(part_a_engine: Engine) -> Engine:
    """The upgraded database with a quota, an allowance, a grant and a usage row."""
    migrate(part_a_engine)
    booking_id = next(iter(BOOKINGS))
    with Database(part_a_engine).session(TENANT) as s:
        quota = Quota(
            workspace_id=WORKSPACE,
            name="Annual leave",
            booking_type_ids=[str(BOOKING_TYPE)],
            unit="days",
            per="resource",
            period="year",
            year_start_month=1,
            allowance=Decimal(25),
            on_exceed="reject",
        )
        s.add(quota)
        s.flush()
        s.add_all(
            [
                QuotaAllowance(quota_id=quota.id, subject="r1", amount=Decimal(15), valid_from=date(2027, 1, 1)),
                QuotaGrant(
                    quota_id=quota.id,
                    subject="r1",
                    amount=Decimal(3),
                    valid_from=date(2027, 1, 1),
                    valid_until=date(2027, 3, 31),
                    note="Carried over",
                ),
                QuotaUsage(
                    quota_id=quota.id, subject="r1", booking_id=booking_id, date=date(2027, 1, 4), amount=Decimal(1)
                ),
            ]
        )
        s.commit()
    return part_a_engine


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE os_booking SET status = 'maybe'",
        "UPDATE os_booking_type SET approval = 'sometimes'",
        "UPDATE os_booking_status_change SET status = 'maybe'",
        "UPDATE os_booking_status_change SET booking_id = :missing",
        "UPDATE os_booking SET end_at = start_at",  # part A's check, kept when SQLite rebuilds the table
        "UPDATE os_booking_type SET minute_step = 0",  # the same
        "UPDATE os_quota SET unit = 'weeks'",
        "UPDATE os_quota SET per = 'team'",
        "UPDATE os_quota SET period = 'decade'",
        "UPDATE os_quota SET year_start_month = 0",
        "UPDATE os_quota SET year_start_month = 13",
        "UPDATE os_quota SET on_exceed = 'ignore'",
        "UPDATE os_quota SET workspace_id = :missing",
        "UPDATE os_quota_allowance SET quota_id = :missing",
        "UPDATE os_quota_grant SET valid_until = :before",  # before valid_from
        "UPDATE os_quota_usage SET booking_id = :missing",
        "UPDATE os_quota_usage SET quota_id = :missing",
        "INSERT INTO os_quota_allowance (id, tenant_id, quota_id, subject, amount, valid_from, created_at, updated_at)"
        " SELECT :new_id, tenant_id, quota_id, subject, amount, valid_from, created_at, updated_at"
        " FROM os_quota_allowance",
    ],
)
def test_upgraded_tables_keep_and_gain_their_constraints(quota_rows: Engine, statement: str) -> None:
    sqlite = quota_rows.dialect.name == "sqlite"
    missing, new_id = uuid.uuid4(), uuid.uuid4()
    values: dict[str, object] = {
        "missing": missing.hex if sqlite else missing,
        "new_id": new_id.hex if sqlite else new_id,
        "before": "2026-12-31" if sqlite else date(2026, 12, 31),
    }
    params = {name: value for name, value in values.items() if f":{name}" in statement}
    with pytest.raises(IntegrityError), quota_rows.begin() as connection:
        connection.execute(text(statement), params)


def test_downgrade_to_0002_and_upgrade_again(quota_rows: Engine) -> None:
    to_revision(quota_rows, "0002", down=True)
    assert not NEW_TABLES & set(inspect(quota_rows).get_table_names())
    assert "status" not in {c["name"] for c in inspect(quota_rows).get_columns("os_booking")}
    assert "approval" not in {c["name"] for c in inspect(quota_rows).get_columns("os_booking_type")}
    migrate(quota_rows)
    assert schema_diff(quota_rows) == []
    with Database(quota_rows).session(TENANT) as s:
        assert len(s.scalars(select(BookingStatusChange)).all()) == 2
        assert {booking.status for booking in s.scalars(select(Booking))} == {"confirmed"}
