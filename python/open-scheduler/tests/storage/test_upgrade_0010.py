"""Migration 0010 on a database that already holds data (M6 spec §2.5): the system table `os_known_user`, empty, with
one row per tenant and user and an index on `seen_at`. Downgrading drops it.

Like the earlier upgrade tests, this runs SQLite with foreign keys on, since earlier upgrades rebuild tables.
"""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import Column, String, event, insert, inspect, select
from sqlalchemy.engine import Engine

from open_scheduler.storage import migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import KnownUserRow

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 12, 5, 8, tzinfo=UTC)
WORKSPACE = uuid.UUID(int=1)

WORKSPACES = old_table("os_workspace", Column("name", String(200)))


@pytest.fixture
def m5_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0009 with a workspace; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0009")
    with empty_engine.begin() as connection:
        row = {"id": WORKSPACE, "tenant_id": TENANT, "name": "Team", "metadata": {}}
        connection.execute(WORKSPACES.insert(), [row | {"created_at": CREATED, "updated_at": CREATED}])
    return empty_engine


def test_upgrade_adds_the_known_users_table_empty(m5_engine: Engine) -> None:
    assert "os_known_user" not in inspect(m5_engine).get_table_names()
    migrate(m5_engine)
    assert schema_diff(m5_engine) == []
    found = inspect(m5_engine)
    assert found.get_pk_constraint("os_known_user")["constrained_columns"] == ["tenant_id", "user_id"]
    assert [index["column_names"] for index in found.get_indexes("os_known_user")] == [["seen_at"]]
    with m5_engine.connect() as connection:
        assert connection.execute(select(KnownUserRow.user_id)).all() == []
        assert connection.execute(select(WORKSPACES.c.name)).scalar_one() == "Team"


def test_downgrade_drops_it_and_keeps_the_rest(m5_engine: Engine) -> None:
    migrate(m5_engine)
    with m5_engine.begin() as connection:
        row = {"tenant_id": TENANT, "user_id": "alice", "display_name": "Alice", "groups": ["staff"]}
        connection.execute(insert(KnownUserRow), [row | {"issued_at": CREATED, "seen_at": CREATED}])
    to_revision(m5_engine, "0009", down=True)
    assert "os_known_user" not in inspect(m5_engine).get_table_names()
    with m5_engine.connect() as connection:
        assert connection.execute(select(WORKSPACES.c.name)).scalar_one() == "Team"
