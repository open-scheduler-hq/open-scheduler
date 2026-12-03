"""Migration 0004 on a database that already holds M2 part B data (M2 spec §7.1, §8.3): series of bookings.

Like the earlier upgrade tests, this runs SQLite with foreign keys on, since the upgrade rebuilds the bookings table.
"""

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import Column, Integer, String, Uuid, event, inspect, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from open_scheduler.storage import Database, migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Booking, BookingResource, BookingSeries, BookingSeriesResource
from open_scheduler.storage.types import DecimalType, JSONType, UTCDateTime

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 12, 1, 8, tzinfo=UTC)
WORKSPACE, BOOKING_TYPE, RESOURCE_TYPE, RESOURCE = (uuid.UUID(int=n) for n in range(1, 5))
BOOKINGS = {uuid.UUID(int=10): "confirmed", uuid.UUID(int=11): "cancelled"}
NEW_TABLES = {"os_booking_series", "os_booking_series_resource"}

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
RESOURCES = old_table(
    "os_resource",
    Column("resource_type_id", Uuid),
    Column("name", String(200)),
    Column("capacity", DecimalType),
    Column("fields", JSONType),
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
    Column("status", String(16)),
)


@pytest.fixture
def part_b_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0003 with a workspace, a booking type, a resource and two bookings; on SQLite with
    foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0003")
    common = {"tenant_id": TENANT, "metadata": {}, "created_at": CREATED, "updated_at": CREATED}
    with empty_engine.begin() as connection:
        connection.execute(WORKSPACES.insert(), [common | {"id": WORKSPACE, "name": "Lab"}])
        connection.execute(
            BOOKING_TYPES.insert(),
            [
                common
                | {"id": BOOKING_TYPE, "workspace_id": WORKSPACE, "name": "Session", "color": "#336699"}
                | {"field_defs": [], "blocks": "everywhere", "on_conflict": "reject"}
            ],
        )
        connection.execute(
            RESOURCE_TYPES.insert(),
            [
                common
                | {"id": RESOURCE_TYPE, "name": "Device", "capacity_unit": "units", "default_capacity": Decimal(1)}
                | {"field_defs": []}
            ],
        )
        connection.execute(
            RESOURCES.insert(),
            [
                common
                | {"id": RESOURCE, "resource_type_id": RESOURCE_TYPE, "name": "Microscope", "capacity": Decimal(1)}
                | {"fields": {}}
            ],
        )
        connection.execute(
            BOOKING_ROWS.insert(),
            [
                common
                | {"id": booking_id, "workspace_id": WORKSPACE, "booking_type_id": BOOKING_TYPE, "version": 1}
                | {"start_at": CREATED + timedelta(days=index), "end_at": CREATED + timedelta(days=index, hours=1)}
                | {"fields": {}, "created_by": "alice", "status": status}
                for index, (booking_id, status) in enumerate(BOOKINGS.items())
            ],
        )
    return empty_engine


def test_upgrade_leaves_every_booking_outside_any_series(part_b_engine: Engine) -> None:
    migrate(part_b_engine)
    assert schema_diff(part_b_engine) == []
    with Database(part_b_engine).session(TENANT) as s:
        bookings = s.scalars(select(Booking).order_by(Booking.id)).all()
        assert [(b.id, b.status, b.series_id, b.recurrence_id) for b in bookings] == [
            (booking_id, status, None, None) for booking_id, status in BOOKINGS.items()
        ]


@pytest.fixture
def series_rows(part_b_engine: Engine) -> Engine:
    """The upgraded database with a weekly series on the microscope and its two occurrences."""
    migrate(part_b_engine)
    with Database(part_b_engine).session(TENANT) as s:
        series = BookingSeries(
            workspace_id=WORKSPACE,
            booking_type_id=BOOKING_TYPE,
            rule="FREQ=WEEKLY;COUNT=2",
            time_zone="Europe/Berlin",
            start_at=CREATED + timedelta(days=7),
            end_at=CREATED + timedelta(days=7, hours=1),
            created_by="alice",
        )
        series.allocations.append(BookingSeriesResource(resource_id=RESOURCE, amount=None))
        s.add(series)
        s.flush()
        for week in (1, 2):
            start = CREATED + timedelta(weeks=week)
            booking = Booking(
                workspace_id=WORKSPACE,
                booking_type_id=BOOKING_TYPE,
                start_at=start,
                end_at=start + timedelta(hours=1),
                series_id=series.id,
                recurrence_id=start,
            )
            booking.allocations.append(BookingResource(resource_id=RESOURCE))
            s.add(booking)
        s.commit()
        loaded = s.get(BookingSeries, series.id)
        assert loaded is not None and (loaded.version, loaded.excluded, loaded.fields) == (1, [], {})
    return part_b_engine


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE os_booking_series SET end_at = start_at",
        "UPDATE os_booking_series SET workspace_id = :missing",
        "UPDATE os_booking_series SET booking_type_id = :missing",
        "UPDATE os_booking_series_resource SET series_id = :missing",
        "UPDATE os_booking_series_resource SET resource_id = :missing",
        "INSERT INTO os_booking_series_resource (id, tenant_id, series_id, resource_id, amount, created_at, updated_at)"
        " SELECT :new_id, tenant_id, series_id, resource_id, amount, created_at, updated_at"
        " FROM os_booking_series_resource",
        "UPDATE os_booking SET series_id = :missing WHERE series_id IS NOT NULL",
        "UPDATE os_booking SET series_id = NULL WHERE series_id IS NOT NULL",  # an occurrence id without a series
        "UPDATE os_booking SET recurrence_id = NULL WHERE series_id IS NOT NULL",  # a series without an occurrence id
        "UPDATE os_booking SET recurrence_id = (SELECT MIN(b.recurrence_id) FROM os_booking b)"
        " WHERE series_id IS NOT NULL",  # one occurrence twice
        "UPDATE os_booking SET status = 'maybe'",  # part B's check, kept when SQLite rebuilds the table
        "UPDATE os_booking SET end_at = start_at",  # part A's check, the same
        "DELETE FROM os_booking_series",  # its occurrences still point at it
    ],
)
def test_series_tables_and_occurrences_have_their_constraints(series_rows: Engine, statement: str) -> None:
    sqlite = series_rows.dialect.name == "sqlite"
    missing, new_id = uuid.uuid4(), uuid.uuid4()
    values: dict[str, object] = {
        "missing": missing.hex if sqlite else missing,
        "new_id": new_id.hex if sqlite else new_id,
    }
    params = {name: value for name, value in values.items() if f":{name}" in statement}
    with pytest.raises(IntegrityError), series_rows.begin() as connection:
        connection.execute(text(statement), params)


def test_downgrade_to_0003_keeps_every_booking_and_upgrade_again(series_rows: Engine) -> None:
    to_revision(series_rows, "0003", down=True)
    assert not NEW_TABLES & set(inspect(series_rows).get_table_names())
    assert {"series_id", "recurrence_id"}.isdisjoint(c["name"] for c in inspect(series_rows).get_columns("os_booking"))
    with series_rows.connect() as connection:
        assert connection.execute(text("SELECT COUNT(*) FROM os_booking")).scalar_one() == 4
    migrate(series_rows)
    assert schema_diff(series_rows) == []
    with Database(series_rows).session(TENANT) as s:
        bookings = s.scalars(select(Booking)).all()
        assert len(bookings) == 4 and all(b.series_id is None and b.recurrence_id is None for b in bookings)
