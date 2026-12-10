"""Migration 0017 (M8 spec §6.1; part E plan decision 4): the `os_file` table, which a downgrade drops. A workspace
made before it keeps its row through both."""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import Column, String, event, inspect
from sqlalchemy.engine import Engine

from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff

from .migration_helpers import old_table, to_revision

WORKSPACES = old_table("os_workspace", Column("name", String(200)))
CREATED = datetime(2026, 12, 9, 8, tzinfo=UTC)


@pytest.fixture
def m8d_engine(empty_engine: Engine) -> Engine:
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0016")
    with empty_engine.begin() as connection:
        connection.execute(
            WORKSPACES.insert(),
            [{"id": uuid.UUID(int=1), "tenant_id": "t1", "name": "Lab", "metadata": {}, "created_at": CREATED,
              "updated_at": CREATED}],
        )  # fmt: skip
    return empty_engine


def test_upgrade_adds_the_files_table(m8d_engine: Engine) -> None:
    to_revision(m8d_engine, "0017")
    assert schema_diff(m8d_engine) == []
    columns = {column["name"] for column in inspect(m8d_engine).get_columns("os_file")}
    assert {"tenant_id", "id", "content_type", "size", "width", "height", "sha256", "created_by"} <= columns
    with m8d_engine.connect() as connection:
        assert connection.execute(WORKSPACES.select()).one().name == "Lab"


def test_downgrade_drops_it(m8d_engine: Engine) -> None:
    to_revision(m8d_engine, "0017")
    to_revision(m8d_engine, "0016", down=True)
    assert "os_file" not in inspect(m8d_engine).get_table_names()
    with m8d_engine.connect() as connection:
        assert connection.execute(WORKSPACES.select()).one().name == "Lab"
