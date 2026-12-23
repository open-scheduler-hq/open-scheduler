"""`Database` itself: the engine it makes for a URL."""

import os
import sqlite3
import stat
import traceback
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError, IntegrityError

from open_scheduler.storage import Database
from open_scheduler.storage.db import engine_url, hide_server_detail


def test_hide_parameters_keeps_a_failed_statements_values_out_of_its_error(tmp_path: Path) -> None:
    """A host that stores secrets' hashes asks for it, so a failed insert can't carry one into a log."""
    for hide, shown in ((False, True), (True, False)):
        database = Database(f"sqlite:///{tmp_path / f'{hide}.db'}", hide_parameters=hide)
        try:
            with database.engine.begin() as connection:
                connection.execute(text("CREATE TABLE t (v TEXT UNIQUE)"))
                connection.execute(text("INSERT INTO t VALUES (:v)"), {"v": "MARKER-VALUE"})
            with pytest.raises(IntegrityError) as raised, database.engine.begin() as connection:
                connection.execute(text("INSERT INTO t VALUES (:v)"), {"v": "MARKER-VALUE"})
            assert ("MARKER-VALUE" in str(raised.value)) is shown
        finally:
            database.engine.dispose()


def test_a_failed_statements_values_stay_out_of_its_error_by_default(tmp_path: Path) -> None:
    """Security review L1: the engine's log showed a failed insert's values, a webhook's signing secret among them.
    Every engine the library makes from a URL hides them, so no host, nor the engine or a command, has to ask."""
    secret = "whsec_" + "MARKER"  # as the log would show it: the traceback's source lines don't hold it whole
    database = Database(f"sqlite:///{tmp_path / 'ours.db'}")
    try:
        assert database.engine.hide_parameters
        with database.engine.begin() as connection:
            connection.execute(text("CREATE TABLE t (v TEXT UNIQUE)"))
            connection.execute(text("INSERT INTO t VALUES (:v)"), {"v": secret})
        with pytest.raises(IntegrityError) as raised, database.engine.begin() as connection:
            connection.execute(text("INSERT INTO t VALUES (:v)"), {"v": secret})
        logged = "".join(traceback.format_exception(raised.value))
        assert "UNIQUE constraint failed: t.v" in logged  # it still says what failed
        assert secret not in logged
    finally:
        database.engine.dispose()


def test_a_failed_statement_on_either_database_names_no_value(db: Database) -> None:
    secret = "whsec_" + "MARKER"
    with pytest.raises(DBAPIError) as raised, db.engine.connect() as connection:
        connection.execute(text("SELECT :v FROM os_no_such_table"), {"v": secret})
    logged = "".join(traceback.format_exception(raised.value))
    assert "os_no_such_table" in logged
    assert secret not in logged


_TABLES = (
    "CREATE TEMP TABLE os_p (id TEXT PRIMARY KEY)",
    "CREATE TEMP TABLE os_t (v TEXT CONSTRAINT os_t_v_key UNIQUE, n TEXT NOT NULL,"
    " c INTEGER CONSTRAINT os_t_c_check CHECK (c > 0), p TEXT CONSTRAINT os_t_p_fkey REFERENCES os_p (id))",
)
# A statement that fails, the SQLSTATE PostgreSQL answers, and the name its error keeps. PostgreSQL's DETAIL shows
# the values: "Key (v)=(…) already exists", "Failing row contains (…)", "Key (p)=(…) is not present", a JSON's token
# (and its CONTEXT the text); a data error's message quotes the value itself.
_FAILING = (
    ("INSERT INTO os_t VALUES (:v, 'x', 1, NULL)", "23505", "os_t_v_key"),
    ("INSERT INTO os_t VALUES ('a', :v, -1, NULL)", "23514", "os_t_c_check"),
    ("INSERT INTO os_t VALUES (:v || '-2', NULL, 1, NULL)", "23502", '"n"'),
    ("INSERT INTO os_t VALUES ('b', 'x', 1, :v)", "23503", "os_t_p_fkey"),
)
_FAILING_ON_POSTGRESQL = (
    ("SELECT CAST('{\"a\": ' || :v || '}' AS JSONB)", "22P02", "json"),
    ("SELECT CAST(:v AS UUID)", "22P02", "uuid"),
    # The server quotes the value as it is: a quote in it doesn't end it (`"a" whsec_… 'b' "c"`).
    ("SELECT CAST('a\" ' || :v || ' ''b'' \"c\" ' || :v AS INTEGER)", "22P02", "integer"),
    ("SELECT CAST('a\"' || chr(10) || :v || '\"' AS INTEGER)", "22P02", "integer"),
)


def test_the_servers_own_words_for_a_failed_statement_name_no_value(db: Database) -> None:
    """Follow-up of security review L1: PostgreSQL's own text of a failed statement shows values in its DETAIL, which
    `hide_parameters` doesn't reach. An engine that hides the parameters keeps the server's first line, with its
    values out, and says the SQLSTATE and the constraint's name."""
    secret = "whsec_" + "MARKER"
    postgres = db.dialect_name == "postgresql"
    with db.engine.connect() as connection:
        for table in _TABLES:
            connection.execute(text(table))
        connection.execute(text("INSERT INTO os_t VALUES (:v, 'x', 1, NULL)"), {"v": secret})
        connection.commit()
        for statement, sqlstate, name in _FAILING + (_FAILING_ON_POSTGRESQL if postgres else ()):
            with pytest.raises(DBAPIError) as raised:
                connection.execute(text(statement), {"v": secret})
            connection.rollback()
            logged = "".join(traceback.format_exception(raised.value))
            assert secret not in logged, statement
            if postgres:
                assert f"SQLSTATE {sqlstate}" in logged, logged
                assert name in str(raised.value.orig), logged  # what the services tell a taken key by
                assert getattr(raised.value.orig, "sqlstate", None) == sqlstate


def test_a_hosts_engine_hides_the_servers_detail_when_asked(db: Database) -> None:
    engine = create_engine(db.engine.url, hide_parameters=True)
    hide_server_detail(engine)
    hide_server_detail(engine)  # once is enough; twice changes nothing
    try:
        with engine.connect() as connection:
            for table in _TABLES:
                connection.execute(text(table))
            connection.execute(text("INSERT INTO os_t VALUES ('MARKER', 'x', 1, NULL)"))
            with pytest.raises(IntegrityError) as raised:
                connection.execute(text("INSERT INTO os_t VALUES (:v, 'x', 1, NULL)"), {"v": "MARKER"})
        assert "Key (v)" not in "".join(traceback.format_exception(raised.value))
        assert ("SQLSTATE 23505, constraint os_t_v_key" in str(raised.value)) is (db.dialect_name == "postgresql")
    finally:
        engine.dispose()


def test_the_servers_detail_stays_for_debugging(db: Database) -> None:
    """`hide_parameters=False` shows the values, PostgreSQL's DETAIL too."""
    database = Database(db.engine.url, hide_parameters=False)
    try:
        with database.engine.connect() as connection:
            for table in _TABLES:
                connection.execute(text(table))
            connection.execute(text("INSERT INTO os_t VALUES ('MARKER', 'x', 1, NULL)"))
            with pytest.raises(IntegrityError) as raised:
                connection.execute(text("INSERT INTO os_t VALUES ('MARKER', 'x', 1, NULL)"))
        assert ("DETAIL:  Key (v)=(MARKER) already exists" in str(raised.value)) is (db.dialect_name == "postgresql")
    finally:
        database.engine.dispose()


def test_hide_parameters_is_for_the_engine_it_makes(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'host.db'}")
    try:
        with pytest.raises(ValueError, match="hide_parameters"):
            Database(engine, hide_parameters=True)
        assert Database(engine).engine.hide_parameters is False  # the host's engine, as it made it
    finally:
        engine.dispose()


def test_a_sqlite_writer_waits_up_to_30_s_for_the_write_lock(tmp_path: Path) -> None:
    """The driver's own 5 s isn't enough behind a slow authorize hook or a big template apply (deferred finding 011):
    the writer that waited would answer 500 "database is locked"."""
    database = Database(f"sqlite:///{tmp_path / 'ours.db'}")
    try:
        with database.engine.connect() as connection:
            assert connection.exec_driver_sql("PRAGMA busy_timeout").scalar() == 30000
    finally:
        database.engine.dispose()


def _mode(database: Database) -> object:
    with database.engine.connect() as connection:
        return connection.exec_driver_sql("PRAGMA journal_mode").scalar()


def test_a_sqlite_file_is_in_wal_mode_so_a_write_commits_beside_an_open_read(tmp_path: Path) -> None:
    """Write-ahead logging: readers don't hold up the writer, nor it them. A commit stays synced to the disk
    (`synchronous` FULL), so it survives a power cut."""
    path = tmp_path / "ours.db"
    database = Database(f"sqlite:///{path}")
    try:
        assert _mode(database) == "wal"
        with database.engine.begin() as connection:
            connection.execute(text("CREATE TABLE t (v INTEGER)"))
            connection.execute(text("INSERT INTO t VALUES (1)"))
        with database.engine.connect() as reader:
            reader.exec_driver_sql("BEGIN")
            assert reader.exec_driver_sql("SELECT count(*) FROM t").scalar() == 1
            with database.engine.connect() as writer:
                assert writer.exec_driver_sql("PRAGMA synchronous").scalar() == 2
                writer.exec_driver_sql("PRAGMA busy_timeout = 0")  # it needn't wait for the read
                writer.execute(text("INSERT INTO t VALUES (2)"))
                writer.commit()
            assert reader.exec_driver_sql("SELECT count(*) FROM t").scalar() == 1  # as it was when the read began
        assert (tmp_path / "ours.db-wal").exists()
    finally:
        database.engine.dispose()
    assert [found.name for found in tmp_path.iterdir()] == ["ours.db"]  # closed: one file again, with everything


def test_a_database_in_memory_has_no_wal_and_no_warning(caplog: pytest.LogCaptureFixture) -> None:
    for url in ("sqlite://", "sqlite:///:memory:"):
        database = Database(url)
        try:
            assert _mode(database) == "memory"
        finally:
            database.engine.dispose()
    assert caplog.records == []


def test_a_file_that_refuses_wal_still_opens_and_warns_once(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    """A read-only file can't change its mode; neither can one on some file systems."""
    path = tmp_path / "host.db"
    with sqlite3.connect(path) as made:
        made.execute("CREATE TABLE t (v INTEGER)")
    made.close()
    database = Database(f"sqlite:///file:{path}?mode=ro&uri=true")
    try:
        with database.engine.connect() as first, database.engine.connect() as second:
            assert first.exec_driver_sql("SELECT count(*) FROM t").scalar() == 0
            assert second.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1  # what comes after still applies
        (warning,) = caplog.records
        assert warning.levelname == "WARNING"
        assert "write-ahead log" in warning.getMessage()
    finally:
        database.engine.dispose()


def test_a_file_locked_at_the_first_connect_gets_wal_at_the_next_without_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / "busy.db"
    with closing(sqlite3.connect(path, isolation_level=None)) as holder:
        holder.execute("CREATE TABLE t (v INTEGER)")
        holder.execute("BEGIN EXCLUSIVE")
        database = Database(f"sqlite:///{path}?timeout=0.1")
        try:
            database.engine.connect().close()
            holder.execute("COMMIT")
            holder.close()
            database.engine.dispose()
            assert _mode(database) == "wal"
            assert caplog.records == []
        finally:
            database.engine.dispose()


# --- the file's mode (security review L2) ----------------------------------------------------------------------------

posix_only = pytest.mark.skipif(os.name != "posix", reason="file modes are POSIX's")


@pytest.fixture
def umask() -> Iterator[None]:
    """The usual umask, which leaves a new file readable by everyone."""
    before = os.umask(0o022)
    try:
        yield
    finally:
        os.umask(before)


def _modes(directory: Path) -> dict[str, int]:
    return {found.name: stat.S_IMODE(found.stat().st_mode) for found in directory.iterdir()}


@posix_only
@pytest.mark.usefixtures("umask")
def test_a_new_sqlite_file_and_its_wal_and_shm_are_the_owners_alone(tmp_path: Path) -> None:
    """The file holds bookings, and webhooks' and plugins' secrets: it was made 0644, so anyone on the host read it."""
    database = Database(f"sqlite:///{tmp_path / 'ours.db'}")
    try:
        with database.engine.begin() as connection:
            connection.execute(text("CREATE TABLE t (v TEXT)"))
            connection.execute(text("INSERT INTO t VALUES ('x')"))
        with database.engine.connect():
            modes = _modes(tmp_path)
    finally:
        database.engine.dispose()
    assert modes == {"ours.db": 0o600, "ours.db-wal": 0o600, "ours.db-shm": 0o600}


@posix_only
@pytest.mark.usefixtures("umask")
def test_an_existing_sqlite_file_others_may_read_is_set_to_the_owners_alone(tmp_path: Path) -> None:
    """As an older engine, a copy or a stopped one left them: the file, and its `-wal` and `-shm` beside it."""
    path = tmp_path / "old.db"
    with closing(sqlite3.connect(path)) as holder:
        holder.execute("PRAGMA journal_mode=WAL")
        holder.execute("CREATE TABLE t (v TEXT)")
        holder.commit()
        for found in tmp_path.iterdir():
            found.chmod(0o644)
        assert set(_modes(tmp_path)) == {"old.db", "old.db-wal", "old.db-shm"}
        database = Database(f"sqlite:///{path}")
        try:
            database.engine.connect().close()
            modes = _modes(tmp_path)
        finally:
            database.engine.dispose()
    assert modes == {"old.db": 0o600, "old.db-wal": 0o600, "old.db-shm": 0o600}


@posix_only
def test_a_file_whose_mode_cant_be_changed_still_opens_and_warns_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / "theirs.db"
    sqlite3.connect(path).close()
    path.chmod(0o644)

    def refuse(self: Path, mode: int) -> None:
        raise PermissionError(1, "Operation not permitted", str(self))

    monkeypatch.setattr(Path, "chmod", refuse)
    database = Database(f"sqlite:///{path}")
    try:
        with database.engine.connect() as first, database.engine.connect() as second:
            assert first.exec_driver_sql("SELECT 1").scalar() == second.exec_driver_sql("SELECT 1").scalar() == 1
    finally:
        database.engine.dispose()
    (warning,) = caplog.records
    assert warning.levelname == "WARNING"
    assert str(path) in warning.getMessage() and "read by others" in warning.getMessage()


@posix_only
@pytest.mark.usefixtures("umask")
def test_a_hosts_own_engine_keeps_its_files_mode(tmp_path: Path) -> None:
    path = tmp_path / "host.db"
    sqlite3.connect(path).close()
    engine = create_engine(f"sqlite:///{path}")
    try:
        Database(engine).engine.connect().close()
    finally:
        engine.dispose()
    assert _modes(tmp_path) == {"host.db": 0o644}


def test_a_hosts_own_engine_keeps_its_journal_mode(tmp_path: Path) -> None:
    """The library adds no listener to an engine it didn't make, and changes nothing about its file."""
    engine = create_engine(f"sqlite:///{tmp_path / 'host.db'}")
    try:
        assert _mode(Database(engine)) == "delete"
    finally:
        engine.dispose()


@pytest.mark.parametrize("url", ["postgresql://u:pa%40ss@db/os", "postgresql+psycopg://u:pa%40ss@db/os"])
def test_a_postgresql_url_without_a_driver_means_psycopg(url: str) -> None:
    """As SQLAlchemy 2.1 reads it; 2.0 took psycopg2, which nothing here is tested with."""
    database = Database(url)
    assert (database.engine.dialect.driver, database.engine.url.password) == ("psycopg", "pa@ss")
    assert engine_url("postgresql+asyncpg://db/os").drivername == "postgresql+asyncpg"
