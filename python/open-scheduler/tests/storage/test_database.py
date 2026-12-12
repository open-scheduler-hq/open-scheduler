"""`Database` itself: the engine it makes for a URL (M7 part C review I4)."""

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

from open_scheduler.storage import Database
from open_scheduler.storage.db import engine_url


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


def test_hide_parameters_is_for_the_engine_it_makes(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'host.db'}")
    try:
        with pytest.raises(ValueError, match="hide_parameters"):
            Database(engine, hide_parameters=True)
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
