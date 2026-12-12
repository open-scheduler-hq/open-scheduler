"""`Database` itself: the engine it makes for a URL (M7 part C review I4)."""

from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

from open_scheduler.storage import Database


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
