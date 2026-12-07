"""The app's tables (M7 spec §4.4; part C plan, decision 5): its own `osa_` prefix and Alembic history, next to the
library's in one database, migrated with them."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import inspect, select
from sqlalchemy.exc import IntegrityError

from open_scheduler.plugins import Plugins
from open_scheduler.server import prepare_database, readiness
from open_scheduler.storage import Database
from open_scheduler_app.storage import (
    APP_HISTORY,
    VERSION_TABLE,
    Base,
    SettingRow,
    UserRow,
    reading,
    schema_diff,
    writing,
)

from .conftest import FakeClock


def plugins() -> Plugins:
    return Plugins(load_entry_points=False)


def test_the_apps_history_migrates_after_the_librarys(empty_database: Database) -> None:
    prepare_database(empty_database, plugins(), migrate=True)  # the library's only
    behind = readiness(empty_database, plugins(), extra=[APP_HISTORY])
    assert behind is not None and "app: not migrated" in behind
    prepare_database(empty_database, plugins(), migrate=True, extra=[APP_HISTORY])
    assert readiness(empty_database, plugins(), extra=[APP_HISTORY]) is None
    tables = set(inspect(empty_database.engine).get_table_names())
    ours = {table.name for table in Base.metadata.sorted_tables}
    assert ours | {VERSION_TABLE} <= tables
    assert all(name.startswith("osa_") for name in ours)
    assert schema_diff(empty_database.engine) == []
    prepare_database(empty_database, plugins(), migrate=True, extra=[APP_HISTORY])  # nothing left to do
    assert schema_diff(empty_database.engine) == []


def test_the_migration_inserts_the_rows_the_app_locks(database: Database) -> None:
    with reading(database) as s:
        rows = {row.key: row.value for row in s.scalars(select(SettingRow))}
    assert rows == {"setup": {"step": "none"}, "secret_key": None}


def user(email: str, key: str, clock: FakeClock) -> UserRow:
    return UserRow(email=email, email_key=key, display_name="Alice", created_at=clock.now())


def test_an_email_key_is_unique(database: Database, clock: FakeClock) -> None:
    with writing(database) as s:
        s.add(user("Alice@X.example", "alice@x.example", clock))
    with pytest.raises(IntegrityError), writing(database) as s:
        s.add(user("alice@x.example", "alice@x.example", clock))
    with reading(database) as s:
        found = s.scalars(select(UserRow)).all()
    assert [row.email for row in found] == ["Alice@X.example"]
    assert found[0].created_at == datetime(2026, 12, 7, 9, 0, tzinfo=UTC)  # aware on SQLite too
    assert found[0].instance_admin is False


def test_a_failed_write_leaves_nothing(database: Database, clock: FakeClock) -> None:
    with pytest.raises(RuntimeError), writing(database) as s:
        s.add(user("bob@x.example", "bob@x.example", clock))
        s.flush()
        raise RuntimeError("stop")
    with reading(database) as s:
        assert s.scalars(select(UserRow)).all() == []
