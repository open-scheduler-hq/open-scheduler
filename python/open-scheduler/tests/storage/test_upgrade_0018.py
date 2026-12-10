"""Migration 0018 (M8 spec §7; part F plan decision 1): a booking type's `tentative`, `category` and `archived`, a
booking's and a series' `tentative`. Rows made before it keep their values and get the defaults; a downgrade drops
the columns."""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import Column, String, event, inspect, text
from sqlalchemy.engine import Engine

from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff

from .migration_helpers import old_table, to_revision

WORKSPACES = old_table("os_workspace", Column("name", String(200)))
TYPES = old_table(
    "os_booking_type",
    Column("workspace_id", String(36)),
    Column("name", String(200)),
    Column("color", String(7)),
    Column("blocks", String(16)),
    Column("on_conflict", String(16)),
)
CREATED = datetime(2026, 12, 10, 8, tzinfo=UTC)
WS = uuid.UUID(int=1)
TYPE = uuid.UUID(int=2)


@pytest.fixture
def m8e_engine(empty_engine: Engine) -> Engine:
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0017")
    with empty_engine.begin() as connection:
        connection.execute(
            WORKSPACES.insert(),
            [{"id": WS, "tenant_id": "t1", "name": "Projects", "metadata": {}, "created_at": CREATED,
              "updated_at": CREATED}],
        )  # fmt: skip
        connection.execute(
            text(
                "INSERT INTO os_booking_type (id, tenant_id, workspace_id, name, color, field_defs, blocks, "
                "on_conflict, metadata, created_at, updated_at) VALUES (:id, 't1', :ws, 'Apollo', '#7c3aed', '[]', "
                "'shared', 'warn', '{}', :at, :at)"
            ),
            {"id": TYPE.hex if empty_engine.dialect.name == "sqlite" else TYPE, "ws": WS.hex
             if empty_engine.dialect.name == "sqlite" else WS, "at": CREATED},
        )  # fmt: skip
    return empty_engine


def test_upgrade_adds_the_columns_with_their_defaults(m8e_engine: Engine) -> None:
    to_revision(m8e_engine, "0018")
    assert schema_diff(m8e_engine) == []
    inspector = inspect(m8e_engine)
    assert {"tentative", "category", "archived"} <= {c["name"] for c in inspector.get_columns("os_booking_type")}
    assert "tentative" in {c["name"] for c in inspector.get_columns("os_booking")}
    assert "tentative" in {c["name"] for c in inspector.get_columns("os_booking_series")}
    with m8e_engine.connect() as connection:
        row = connection.execute(text("SELECT name, tentative, category, archived FROM os_booking_type")).one()
    assert (row.name, bool(row.tentative), row.category, bool(row.archived)) == ("Apollo", False, None, False)


def test_downgrade_drops_them(m8e_engine: Engine) -> None:
    to_revision(m8e_engine, "0018")
    to_revision(m8e_engine, "0017", down=True)
    inspector = inspect(m8e_engine)
    assert not {"tentative", "category", "archived"} & {c["name"] for c in inspector.get_columns("os_booking_type")}
    assert "tentative" not in {c["name"] for c in inspector.get_columns("os_booking")}
    assert "tentative" not in {c["name"] for c in inspector.get_columns("os_booking_series")}
    with m8e_engine.connect() as connection:
        assert connection.execute(text("SELECT name FROM os_booking_type")).scalar_one() == "Apollo"
