"""Migration 0005 on a database that already holds M2 data (M3 spec §2, §3.9): roles, role assignments, the user a
resource is, and who each booking and series is for.

Like the earlier upgrade tests, this runs SQLite with foreign keys on, since the upgrade rebuilds tables.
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
from open_scheduler.storage.models import Booking, BookingSeries, Resource, Role, RoleAssignment
from open_scheduler.storage.types import DecimalType, JSONType, UTCDateTime

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 12, 1, 8, tzinfo=UTC)
WORKSPACE, BOOKING_TYPE, RESOURCE_TYPE, RESOURCE, SERIES = (uuid.UUID(int=n) for n in range(1, 6))
BOOKINGS = {uuid.UUID(int=10): "alice", uuid.UUID(int=11): None}
NEW_TABLES = {"os_role", "os_role_assignment"}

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
SERIES_ROWS = old_table(
    "os_booking_series",
    Column("workspace_id", Uuid),
    Column("booking_type_id", Uuid),
    Column("rule", String(500)),
    Column("time_zone", String(64)),
    Column("start_at", UTCDateTime),
    Column("end_at", UTCDateTime),
    Column("fields", JSONType),
    Column("created_by", String(255)),
    Column("version", Integer),
    Column("excluded", JSONType),
)


@pytest.fixture
def part_c_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0004 with a workspace, a booking type, a resource, two bookings (one without a creator)
    and a series; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0004")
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
                | {"id": RESOURCE_TYPE, "name": "Person", "capacity_unit": "units", "default_capacity": Decimal(1)}
                | {"field_defs": []}
            ],
        )
        connection.execute(
            RESOURCES.insert(),
            [
                common
                | {"id": RESOURCE, "resource_type_id": RESOURCE_TYPE, "name": "Bob", "capacity": Decimal(1)}
                | {"fields": {}}
            ],
        )
        connection.execute(
            BOOKING_ROWS.insert(),
            [
                common
                | {"id": booking_id, "workspace_id": WORKSPACE, "booking_type_id": BOOKING_TYPE, "version": 1}
                | {"start_at": CREATED + timedelta(days=index), "end_at": CREATED + timedelta(days=index, hours=1)}
                | {"fields": {}, "created_by": creator, "status": "confirmed"}
                for index, (booking_id, creator) in enumerate(BOOKINGS.items())
            ],
        )
        connection.execute(
            SERIES_ROWS.insert(),
            [
                common
                | {"id": SERIES, "workspace_id": WORKSPACE, "booking_type_id": BOOKING_TYPE, "version": 1}
                | {"rule": "FREQ=WEEKLY;COUNT=2", "time_zone": "Europe/Berlin", "fields": {}, "excluded": []}
                | {"start_at": CREATED + timedelta(days=7), "end_at": CREATED + timedelta(days=7, hours=1)}
                | {"created_by": "bob"}
            ],
        )
    return empty_engine


def test_upgrade_books_every_booking_and_series_for_its_creator(part_c_engine: Engine) -> None:
    migrate(part_c_engine)
    assert schema_diff(part_c_engine) == []
    with Database(part_c_engine).session(TENANT) as s:
        bookings = s.scalars(select(Booking).order_by(Booking.id)).all()
        assert [(b.id, b.booked_for) for b in bookings] == list(BOOKINGS.items())
        series = s.get(BookingSeries, SERIES)
        assert series is not None and series.booked_for == "bob"
        resource = s.get(Resource, RESOURCE)
        assert resource is not None and resource.user_id is None


@pytest.fixture
def permission_rows(part_c_engine: Engine) -> Engine:
    """The upgraded database with a second resource, a role and two assignments: Bob's in the workspace and the
    tenant-wide one of everyone."""
    migrate(part_c_engine)
    with Database(part_c_engine).session(TENANT) as s:
        resource = s.get(Resource, RESOURCE)
        assert resource is not None
        resource.user_id = "bob"
        s.add(Resource(resource_type_id=RESOURCE_TYPE, name="Microscope", capacity=Decimal(1), fields={}))
        role = Role(name="Member", permissions=["workspace.view", "booking.book_own"], preset="member")
        s.add(role)
        s.flush()
        s.add(RoleAssignment(role_id=role.id, principal_kind="user", principal_id="bob", workspace_id=WORKSPACE))
        s.add(RoleAssignment(role_id=role.id, principal_kind="everyone", principal_id="", workspace_id=None))
        s.commit()
        assert role.permissions == ["workspace.view", "booking.book_own"] and role.meta == {}
    return part_c_engine


def _copy_assignment(where: str, **changes: str) -> str:
    columns = ["id", "tenant_id", "role_id", "principal_kind", "principal_id", "workspace_id", "created_at"]
    values = [changes.get(name, name) for name in columns]
    return (
        f"INSERT INTO os_role_assignment ({', '.join([*columns, 'updated_at'])})"
        f" SELECT {', '.join([*values, 'updated_at'])} FROM os_role_assignment WHERE {where}"
    )


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE os_resource SET user_id = 'bob'",  # two resources for one user
        "INSERT INTO os_role (id, tenant_id, name, permissions, preset, metadata, created_at, updated_at)"
        " SELECT :new_id, tenant_id, name, permissions, NULL, metadata, created_at, updated_at FROM os_role",
        "INSERT INTO os_role (id, tenant_id, name, permissions, preset, metadata, created_at, updated_at)"
        " SELECT :new_id, tenant_id, 'Other', permissions, preset, metadata, created_at, updated_at FROM os_role",
        _copy_assignment("principal_kind = 'user'", id=":new_id"),  # the same in a workspace
        _copy_assignment("principal_kind = 'everyone'", id=":new_id"),  # the same tenant-wide
        "UPDATE os_role_assignment SET principal_id = 'x' WHERE principal_kind = 'everyone'",
        "UPDATE os_role_assignment SET principal_id = '' WHERE principal_kind = 'user'",
        "UPDATE os_role_assignment SET principal_kind = 'robot' WHERE principal_kind = 'user'",
        "UPDATE os_role_assignment SET role_id = :missing",
        "UPDATE os_role_assignment SET workspace_id = :missing WHERE workspace_id IS NOT NULL",
        "DELETE FROM os_role",  # still assigned
    ],
)
def test_role_tables_have_their_constraints(permission_rows: Engine, statement: str) -> None:
    sqlite = permission_rows.dialect.name == "sqlite"
    missing, new_id = uuid.uuid4(), uuid.uuid4()
    values: dict[str, object] = {
        "missing": missing.hex if sqlite else missing,
        "new_id": new_id.hex if sqlite else new_id,
    }
    params = {name: value for name, value in values.items() if f":{name}" in statement}
    with pytest.raises(IntegrityError), permission_rows.begin() as connection:
        connection.execute(text(statement), params)


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE os_resource SET user_id = NULL",  # any number of resources that are nobody
        _copy_assignment("principal_kind = 'user'", id=":new_id", principal_id="'chris'"),
        _copy_assignment("principal_kind = 'user'", id=":new_id", workspace_id="NULL"),  # Bob's, also tenant-wide
        _copy_assignment("principal_kind = 'everyone'", id=":new_id", workspace_id="'" + WORKSPACE.hex + "'"),
    ],
)
def test_role_tables_allow_what_differs(permission_rows: Engine, statement: str) -> None:
    sqlite = permission_rows.dialect.name == "sqlite"
    new_id = uuid.uuid4()
    statement = statement if sqlite else statement.replace("'" + WORKSPACE.hex + "'", "'" + str(WORKSPACE) + "'")
    params = {"new_id": new_id.hex if sqlite else new_id} if ":new_id" in statement else {}
    with permission_rows.begin() as connection:
        connection.execute(text(statement), params)


def test_downgrade_to_0004_keeps_every_booking_and_upgrade_again(permission_rows: Engine) -> None:
    to_revision(permission_rows, "0004", down=True)
    assert not NEW_TABLES & set(inspect(permission_rows).get_table_names())
    assert "booked_for" not in {c["name"] for c in inspect(permission_rows).get_columns("os_booking")}
    assert "booked_for" not in {c["name"] for c in inspect(permission_rows).get_columns("os_booking_series")}
    assert "user_id" not in {c["name"] for c in inspect(permission_rows).get_columns("os_resource")}
    with permission_rows.connect() as connection:
        assert connection.execute(text("SELECT COUNT(*) FROM os_booking")).scalar_one() == 2
    migrate(permission_rows)
    assert schema_diff(permission_rows) == []
    with Database(permission_rows).session(TENANT) as s:
        assert [b.booked_for for b in s.scalars(select(Booking).order_by(Booking.id))] == list(BOOKINGS.values())
