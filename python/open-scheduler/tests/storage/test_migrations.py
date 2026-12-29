"""Migrations: our own history and table prefix, living next to a host's tables (spec §4.2)."""

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import Column, Integer, MetaData, String, Table, UniqueConstraint, event, inspect, text
from sqlalchemy.engine import Engine

from open_scheduler.plugins import Plugins
from open_scheduler.storage import migrate
from open_scheduler.storage.base import Base
from open_scheduler.storage.migrate import VERSION_TABLE, alembic_config, schema_diff

HEAD = ScriptDirectory.from_config(alembic_config()).get_current_head()

host_metadata = MetaData()
host_users = Table("users", host_metadata, Column("id", Integer, primary_key=True), Column("email", String(200)))
host_versions = Table("alembic_version", host_metadata, Column("version_num", String(32), primary_key=True))


def test_migrate_creates_exactly_the_models(empty_engine: Engine) -> None:
    migrate(empty_engine)
    assert schema_diff(empty_engine) == []
    tables = set(inspect(empty_engine).get_table_names())
    core = {t.name for t in Base.metadata.sorted_tables if t.name.startswith("os_")}  # not the test plugin's
    assert core | {VERSION_TABLE} <= tables
    built_in = tuple(f"osp_{active.name}_" for active in Plugins([], load_entry_points=False).active)
    assert all(name.startswith(("os_", *built_in)) for name in tables)  # the core's and the built-in plugins'


def test_migrate_is_idempotent(empty_engine: Engine) -> None:
    migrate(empty_engine)
    migrate(empty_engine)
    assert schema_diff(empty_engine) == []


@pytest.mark.parametrize("stop", [RuntimeError("a revision failed"), KeyboardInterrupt()], ids=["error", "interrupt"])
def test_a_migration_stopped_halfway_leaves_the_database_as_it_was(empty_engine: Engine, stop: BaseException) -> None:
    """A revision that fails, or a stop (`serve` turns SIGTERM into KeyboardInterrupt), part way through the core's
    history rolls all of it back, on SQLite too, whose driver would otherwise commit each CREATE TABLE at once: the
    next start migrates from scratch instead of failing on a table that exists."""
    created = 0

    def fail_at_the_fifth_table(*args: object) -> None:
        nonlocal created
        if str(args[2]).lstrip().upper().startswith("CREATE TABLE"):  # (connection, cursor, statement, ...)
            created += 1
            if created == 5:
                raise stop

    event.listen(empty_engine, "before_cursor_execute", fail_at_the_fifth_table)
    try:
        with pytest.raises(type(stop)):
            migrate(empty_engine)
    finally:
        event.remove(empty_engine, "before_cursor_execute", fail_at_the_fifth_table)
    assert created == 5
    assert inspect(empty_engine).get_table_names() == []
    migrate(empty_engine)
    assert schema_diff(empty_engine) == []


def test_a_stop_as_a_table_is_rebuilt_comes_out_as_itself(empty_engine: Engine) -> None:
    """SQLite rebuilds a table to change it, and Alembic drops the new one when that fails. A stop there has closed the
    connection, so that failed too, with an error that hid the stop: a traceback instead of a line."""
    if empty_engine.dialect.name != "sqlite":
        pytest.skip("only SQLite rebuilds tables")

    def stop_as_the_old_table_goes(*args: object) -> None:
        if str(args[2]).strip() == "DROP TABLE os_booking_type":
            raise KeyboardInterrupt

    event.listen(empty_engine, "after_cursor_execute", stop_as_the_old_table_goes)
    try:
        with pytest.raises(KeyboardInterrupt):
            migrate(empty_engine)
    finally:
        event.remove(empty_engine, "after_cursor_execute", stop_as_the_old_table_goes)
    assert inspect(empty_engine).get_table_names() == []
    migrate(empty_engine)
    assert schema_diff(empty_engine) == []


def test_host_tables_and_host_alembic_history_are_left_alone(empty_engine: Engine) -> None:
    host_metadata.create_all(empty_engine)
    with empty_engine.begin() as connection:
        connection.execute(host_users.insert().values(id=1, email="host@example.org"))
        connection.execute(host_versions.insert().values(version_num="host_head"))
    migrate(empty_engine)
    assert schema_diff(empty_engine) == []  # host tables are not reported as "extra"
    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT email FROM users")).scalar_one() == "host@example.org"
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "host_head"
        assert connection.execute(text(f"SELECT version_num FROM {VERSION_TABLE}")).scalar_one() == HEAD


def test_every_table_has_the_tenant_keys() -> None:
    """Every table of the core but the system tables has a unique (tenant_id, id): the event counter, with one row per
    tenant (M3 spec §5.1), the jobs, which workers claim across tenants (§7.1), and the users tokens showed, one row per
    tenant and user, which `KnownUsers` writes outside any tenant (M6 spec §2.5). Plugins' tables (the test plugin's
    are on the same `Base`) have rules of their own, which `check_models` enforces (M4 spec §6)."""
    for table in Base.metadata.sorted_tables:
        if table.name.startswith("osp_"):
            continue
        assert table.name.startswith("os_")
        if table.name == "os_secret_key":  # the host's key's fingerprint, of the instance (M9 spec §2.5)
            assert [c.name for c in table.primary_key.columns] == ["id"]
            continue
        assert "tenant_id" in table.c
        if table.name == "os_event_counter":
            assert [c.name for c in table.primary_key.columns] == ["tenant_id"]
            continue
        if table.name == "os_job":
            assert [c.name for c in table.primary_key.columns] == ["id"]
            assert not table.foreign_key_constraints
            continue
        if table.name == "os_known_user":  # the users tokens showed, one row per tenant and user (M6 spec §2.5)
            assert [c.name for c in table.primary_key.columns] == ["tenant_id", "user_id"]
            assert not table.foreign_key_constraints
            continue
        uniques = [{c.name for c in con.columns} for con in table.constraints if isinstance(con, UniqueConstraint)]
        assert {"tenant_id", "id"} in uniques, table.name
        for fk in table.foreign_key_constraints:
            assert fk.column_keys[0] == "tenant_id", (table.name, fk.column_keys)
            assert fk.elements[0].column.name == "tenant_id"
