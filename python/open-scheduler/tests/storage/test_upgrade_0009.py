"""Migration 0009 on a database that already holds roles (M4 spec §5.2): each preset role gets `preset_permissions`, the
permissions of its preset in M3, also when the tenant trimmed the role; the tenant's own roles get none. Downgrading
drops the column and keeps the roles.

Like the earlier upgrade tests, this runs SQLite with foreign keys on, since earlier upgrades rebuild tables.
"""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import Column, String, event, inspect, select
from sqlalchemy.engine import Engine

from open_scheduler.storage import Database, migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Role
from open_scheduler.storage.types import JSONType

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 12, 3, 8, tzinfo=UTC)
_MEMBER = ["workspace.view", "booking.book_own"]
M3_PRESETS: dict[str, list[str]] = {  # the presets as M3 shipped them, written out
    "viewer": ["workspace.view"],
    "member": _MEMBER,
    "planner": [*_MEMBER, "booking.book_any"],
    "approver": [*_MEMBER, "booking.approve"],
    "admin": [
        "workspace.view",
        "workspace.admin",
        "booking.book_own",
        "booking.book_any",
        "booking.approve",
        "booking.self_approve",
        "booking.override_rules",
    ],
    "owner": [
        "tenant.admin",
        "workspace.view",
        "workspace.admin",
        "booking.book_own",
        "booking.book_any",
        "booking.approve",
        "booking.self_approve",
        "booking.view_private",
        "booking.override_rules",
    ],
}

ROLES = old_table("os_role", Column("name", String(200)), Column("permissions", JSONType), Column("preset", String(32)))


def role(n: int, name: str, permissions: list[str], preset: str | None) -> dict[str, Any]:
    return {
        "id": uuid.UUID(int=n),
        "tenant_id": TENANT,
        "name": name,
        "permissions": permissions,
        "preset": preset,
        "metadata": {},
        "created_at": CREATED,
        "updated_at": CREATED,
    }


@pytest.fixture
def part_d_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0008 with the six preset roles, Member trimmed by the tenant, and a role of its own."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0008")
    rows = [
        role(n, preset.title(), ["workspace.view"] if preset == "member" else permissions, preset)
        for n, (preset, permissions) in enumerate(M3_PRESETS.items(), start=1)
    ]
    with empty_engine.begin() as connection:
        connection.execute(ROLES.insert(), [*rows, role(9, "HR", ["workspace.view", "booking.view_private"], None)])
    return empty_engine


def test_upgrade_gives_each_preset_role_its_m3_presets_permissions(part_d_engine: Engine) -> None:
    migrate(part_d_engine)
    assert schema_diff(part_d_engine) == []
    with Database(part_d_engine).session(TENANT) as s:
        stored = {r.name: (r.permissions, r.preset_permissions) for r in s.scalars(select(Role))}
    assert stored == {
        **{preset.title(): (permissions, permissions) for preset, permissions in M3_PRESETS.items()},
        "Member": (["workspace.view"], _MEMBER),  # trimmed by the tenant: book_own stays off
        "HR": (["workspace.view", "booking.view_private"], None),
    }


def test_downgrade_drops_the_column_and_keeps_the_roles(part_d_engine: Engine) -> None:
    migrate(part_d_engine)
    assert "preset_permissions" in {c["name"] for c in inspect(part_d_engine).get_columns("os_role")}
    to_revision(part_d_engine, "0008", down=True)
    assert "preset_permissions" not in {c["name"] for c in inspect(part_d_engine).get_columns("os_role")}
    with part_d_engine.connect() as connection:
        assert len(connection.execute(select(ROLES.c.name)).all()) == 7
