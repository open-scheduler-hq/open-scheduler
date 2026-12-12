"""The database at the engine's start (M6 spec §3.5; part B plan, Task 3 and decisions 4, 9, 10): migrated under a
PostgreSQL advisory lock, or checked; a database newer than the engine refused; `/readyz`'s answer."""

import logging
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from alembic.config import Config
from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import OperationalError
from sqlalchemy.pool import AssertionPool, Pool, QueuePool, SingletonThreadPool, StaticPool

from open_scheduler.plugins import Plugins
from open_scheduler.server.database import (
    MIGRATION_LOCK,
    DatabaseNotReady,
    Histories,
    MigrationHistory,
    prepare_database,
    readiness,
)
from open_scheduler.storage import Database
from open_scheduler.storage.migrate import CORE_HISTORY, VERSION_TABLE, revisions

from ..conftest import POSTGRES_URL


def built_in() -> Plugins:
    """The built-in plugins and no hooks, as `db upgrade` builds them (decision 4): `ics` has tables."""
    return Plugins(load_entry_points=False)


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def empty(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[Database]:
    """A database without a table: a SQLite file, or a PostgreSQL schema of its own."""
    if request.param == "sqlite":
        database = Database(f"sqlite:///{tmp_path / 'empty.db'}")
        yield database
        database.engine.dispose()
        return
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    yield from _schema()


def _schema() -> Iterator[Database]:
    assert POSTGRES_URL
    schema = f"os_test_{uuid.uuid4().hex[:12]}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    url = make_url(POSTGRES_URL).update_query_dict({"options": f"-csearch_path={schema}"})
    database = Database(url)
    yield database
    database.engine.dispose()
    with admin.begin() as connection:
        connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
    admin.dispose()


def tables(database: Database) -> set[str]:
    with database.engine.connect() as connection:
        return set(inspect(connection).get_table_names())


def at_head(database: Database) -> bool:
    return all(current == head for current, head in revisions(database.engine, built_in()).values())


# --- migrating and checking -------------------------------------------------------------------------------------------


def test_migrate_brings_every_history_to_its_head(empty: Database) -> None:
    prepare_database(empty, built_in(), migrate=True)
    assert at_head(empty)
    assert {VERSION_TABLE, "osp_ics_alembic_version"} <= tables(empty)  # the core's and ics', with no hooks to leave it
    prepare_database(empty, built_in(), migrate=True)  # nothing left to do
    assert at_head(empty)


def test_a_stop_halfway_through_the_migration_leaves_a_database_the_next_start_migrates(empty: Database) -> None:
    """`serve` turns SIGTERM and Ctrl+C into KeyboardInterrupt while it migrates. Halfway through the core's history
    (the engine's database has SQLite's foreign keys on), the interrupt comes through as itself, nothing of the history
    stays, and the next start migrates (the M6 part B review: SQLite committed each CREATE TABLE at once)."""
    created = 0

    def interrupt_at_the_fifth_table(*args: object) -> None:
        nonlocal created
        if str(args[2]).lstrip().upper().startswith("CREATE TABLE"):  # (connection, cursor, statement, ...)
            created += 1
            if created == 5:
                raise KeyboardInterrupt

    event.listen(empty.engine, "before_cursor_execute", interrupt_at_the_fifth_table)
    try:
        with pytest.raises(KeyboardInterrupt):
            prepare_database(empty, built_in(), migrate=True)
    finally:
        event.remove(empty.engine, "before_cursor_execute", interrupt_at_the_fifth_table)
    assert created == 5
    assert readiness(empty, built_in()) is not None
    with empty.engine.connect() as connection:
        assert not [name for name in inspect(connection).get_table_names() if name.startswith(("os_", "osp_"))]
    prepare_database(empty, built_in(), migrate=True)
    assert readiness(empty, built_in()) is None


def test_without_migrate_an_empty_database_is_refused_naming_whats_behind(empty: Database) -> None:
    with pytest.raises(DatabaseNotReady) as raised:
        prepare_database(empty, built_in(), migrate=False)
    assert raised.value.reason == (
        "the database isn't up to date (open-scheduler: not migrated; ics: not migrated): run "
        "`open-scheduler db upgrade` with the same plugins first"
    )
    assert tables(empty) == set()


def test_without_migrate_an_up_to_date_database_is_fine(empty: Database) -> None:
    prepare_database(empty, built_in(), migrate=True)
    prepare_database(empty, built_in(), migrate=False)


@pytest.mark.parametrize("migrate", [True, False])
def test_a_database_newer_than_the_engine_is_refused(empty: Database, migrate: bool) -> None:
    prepare_database(empty, built_in(), migrate=True)
    with empty.engine.begin() as connection:
        connection.execute(text(f"UPDATE {VERSION_TABLE} SET version_num = 'ffffffffffff'"))
    with pytest.raises(DatabaseNotReady) as raised:
        prepare_database(empty, built_in(), migrate=migrate)
    assert raised.value.reason.startswith("the database is newer than this engine (open-scheduler at ffffffffffff")


# --- the lock (decision 9) --------------------------------------------------------------------------------------------


@pytest.mark.postgres
def test_an_engine_waits_for_anothers_migration_then_finds_nothing_to_do() -> None:
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schemas = _schema()
    database = next(schemas)
    try:
        holder = create_engine(POSTGRES_URL).connect().execution_options(isolation_level="AUTOCOMMIT")
        assert holder.execute(text("SELECT pg_try_advisory_lock(:key)"), {"key": MIGRATION_LOCK}).scalar_one()
        failed: list[BaseException] = []

        def start() -> None:
            try:
                prepare_database(database, built_in(), migrate=True)
            except BaseException as error:  # reported below
                failed.append(error)

        waiting = threading.Thread(target=start)
        waiting.start()
        time.sleep(1.5)
        assert waiting.is_alive() and tables(database) == set()  # it waits for the lock, migrating nothing
        holder.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": MIGRATION_LOCK})
        waiting.join(60)
        assert (failed, waiting.is_alive(), at_head(database)) == ([], False, True)
        locks = holder.execute(text("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'")).scalar_one()
        assert locks == 0
        holder.close()
        prepare_database(database, built_in(), migrate=True)  # a later engine: nothing to do
    finally:
        next(schemas, None)


# --- readiness (decision 10) ------------------------------------------------------------------------------------------


def test_readiness_says_why_a_database_isnt_ready(empty: Database) -> None:
    assert readiness(empty, built_in()) == (
        "the database isn't up to date (open-scheduler: not migrated; ics: not migrated)"
    )
    prepare_database(empty, built_in(), migrate=True)
    assert readiness(empty, built_in()) is None
    with empty.engine.begin() as connection:  # a newer engine migrated meanwhile: still ready
        connection.execute(text(f"UPDATE {VERSION_TABLE} SET version_num = 'ffffffffffff'"))
    assert readiness(empty, built_in()) is None


def test_readiness_logs_nothing(empty: Database, caplog: pytest.LogCaptureFixture) -> None:
    """Kubernetes probes every few seconds: a probe that logs floods the engine's log."""
    prepare_database(empty, built_in(), migrate=True)
    caplog.clear()
    with caplog.at_level(logging.DEBUG):
        assert readiness(empty, built_in()) is None
    assert [record.getMessage() for record in caplog.records if record.name != "sqlalchemy.engine.Engine"] == []


def test_readiness_names_a_history_with_two_heads(empty: Database) -> None:
    prepare_database(empty, built_in(), migrate=True)
    with empty.engine.begin() as connection:
        connection.execute(text(f"INSERT INTO {VERSION_TABLE} (version_num) VALUES ('aaaaaaaaaaaa')"))
    reason = readiness(empty, built_in())
    assert reason is not None and "open-scheduler: at " in reason and "aaaaaaaaaaaa" in reason, reason


def test_readiness_of_a_database_that_doesnt_answer_is_a_reason_not_an_exception() -> None:
    closed = Database("postgresql+psycopg://scheduler:hunter2@127.0.0.1:1/scheduler?connect_timeout=2")
    try:
        reason = readiness(closed, built_in())
    finally:
        closed.engine.dispose()
    assert reason is not None and reason.startswith("the database doesn't answer")
    assert "hunter2" not in reason


def test_the_lock_key_is_a_64_bit_constant() -> None:
    assert -(2**63) <= MIGRATION_LOCK < 2**63
    assert CORE_HISTORY == "open-scheduler"


def _unused_config(connection: object) -> Config:
    raise AssertionError("a refused history's config is never read")


@pytest.mark.parametrize(
    "extra",
    [
        [MigrationHistory("app", VERSION_TABLE, _unused_config)],  # the core's
        [MigrationHistory("app", "xa_version", _unused_config), MigrationHistory("app", "xb_version", _unused_config)],
        [MigrationHistory("a", "x_version", _unused_config), MigrationHistory("b", "x_version", _unused_config)],
    ],
    ids=["core-table", "same-name", "same-table"],
)
def test_a_history_that_shares_a_name_or_version_table_is_refused(extra: list[MigrationHistory]) -> None:
    with pytest.raises(ValueError, match="version table"):
        Histories(Plugins(load_entry_points=False), extra)


# --- the lock outside the engine's start (the whole-project review, I7) ----------------------------------------------


@pytest.mark.postgres
@pytest.mark.parametrize("how", ["migrate", "db upgrade"])
def test_migrate_and_db_upgrade_wait_for_anothers_migration(how: str) -> None:
    """An embedded host's `migrate()` at each worker's start, and two `db upgrade` runs at once, hold the same lock as
    the engine's start: without it, all but one crash on PostgreSQL with a duplicate type or column."""
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    from open_scheduler.cli import main
    from open_scheduler.storage import migrate

    schemas = _schema()
    database = next(schemas)
    holder = create_engine(POSTGRES_URL).connect().execution_options(isolation_level="AUTOCOMMIT")
    try:
        assert holder.execute(text("SELECT pg_try_advisory_lock(:key)"), {"key": MIGRATION_LOCK}).scalar_one()
        failed: list[BaseException] = []
        url = database.engine.url.render_as_string(hide_password=False)

        def start() -> None:
            try:
                if how == "migrate":
                    migrate(database.engine, load_entry_points=False)
                else:
                    assert main(["db", "upgrade", "--url", url]) == 0
            except BaseException as error:  # reported below
                failed.append(error)

        waiting = threading.Thread(target=start)
        waiting.start()
        time.sleep(1.5)
        assert waiting.is_alive() and tables(database) == set()  # it waits for the lock, migrating nothing
        holder.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": MIGRATION_LOCK})
        waiting.join(60)
        assert (failed, waiting.is_alive(), at_head(database)) == ([], False, True)
        locks = holder.execute(text("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'")).scalar_one()
        assert locks == 0
    finally:
        holder.execute(text("SELECT pg_advisory_unlock_all()"))  # a failure above may hold it still
        holder.close()
        next(schemas, None)


@pytest.mark.postgres
def test_four_processes_migrating_an_empty_database_at_once_all_succeed() -> None:
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schemas = _schema()
    database = next(schemas)
    try:
        url = database.engine.url.render_as_string(hide_password=False)
        code = "import sys; from sqlalchemy import create_engine; from open_scheduler.storage import migrate; "
        code += "migrate(create_engine(sys.argv[1]), load_entry_points=False)"
        started = [
            subprocess.Popen([sys.executable, "-c", code, url], stderr=subprocess.PIPE, text=True) for _ in range(4)
        ]
        outcomes = [(process.wait(120), process.stderr.read() if process.stderr else "") for process in started]
        assert [code for code, _ in outcomes] == [0, 0, 0, 0], [error[-500:] for _, error in outcomes]
        assert at_head(database)
    finally:
        next(schemas, None)


@pytest.mark.postgres
@pytest.mark.parametrize(
    ("pool", "options"),
    [
        (QueuePool, {"pool_size": 1, "max_overflow": 0}),
        (QueuePool, {"pool_size": 1, "max_overflow": 0, "pool_timeout": 600}),
        (StaticPool, {}),
        (SingletonThreadPool, {}),
        (AssertionPool, {}),
    ],
    ids=["one connection", "one connection, a long wait", "static", "one per thread", "assertion"],
)
def test_migrating_with_an_engine_of_one_connection_says_it_needs_two(
    pool: type[Pool], options: dict[str, object], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The lock stands on a connection of its own, so a host's engine that gives only one is refused at once, with the
    reason, not after the pool's own wait; nothing is migrated and the connection and the lock are free again."""
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    from open_scheduler.storage import migrate

    # `storage` exports the function under the module's name
    monkeypatch.setattr(sys.modules["open_scheduler.storage.migrate"], "SECOND_CONNECTION_S", 0.5)
    schemas = _schema()
    database = next(schemas)
    engine = create_engine(database.engine.url, poolclass=pool, **options)
    try:
        started = time.monotonic()
        with pytest.raises(RuntimeError, match="two database connections"):
            migrate(engine, load_entry_points=False)
        assert time.monotonic() - started < 10
        assert tables(database) == set()
        with engine.connect() as connection:  # given back
            locks = text("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'")
            assert connection.execute(locks).scalar_one() == 0
        migrate(database.engine, load_entry_points=False)
        assert at_head(database)
    finally:
        engine.dispose()
        next(schemas, None)


@pytest.mark.postgres
def test_a_second_connection_the_server_refuses_is_told_as_the_servers_error() -> None:
    """Too many clients, say: the engine's pool isn't to blame."""
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    from open_scheduler.storage import migrate

    schemas = _schema()
    database = next(schemas)
    engine = create_engine(database.engine.url)
    opened: list[object] = []

    def connect(dialect: Any, record: object, args: Any, params: Any) -> None:
        opened.append(record)
        if len(opened) > 1:
            raise dialect.dbapi.OperationalError("FATAL: sorry, too many clients already")

    event.listen(engine, "do_connect", connect)
    try:
        with pytest.raises(OperationalError, match="too many clients"):
            migrate(engine, load_entry_points=False)
        assert tables(database) == set()
    finally:
        engine.dispose()
        next(schemas, None)


@pytest.mark.postgres
def test_two_connections_are_enough_to_migrate() -> None:
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    from open_scheduler.storage import migrate

    schemas = _schema()
    database = next(schemas)
    engine = create_engine(database.engine.url, pool_size=2, max_overflow=0, pool_timeout=5)
    try:
        migrate(engine, load_entry_points=False)
        assert at_head(database)
    finally:
        engine.dispose()
        next(schemas, None)
