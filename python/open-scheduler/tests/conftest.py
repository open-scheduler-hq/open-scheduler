"""Shared fixtures. `db` runs each test on SQLite and, when OS_TEST_POSTGRES_URL is set, on PostgreSQL too. Every test
database is migrated with the test plugin `notes` (M4 spec §6), whose tables point at the core's."""

import importlib.metadata
import os
import shutil
import threading
import uuid
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from importlib.metadata import EntryPoints
from pathlib import Path
from typing import Any

import pytest
import time_machine
from sqlalchemy import Engine, create_engine, inspect, text
from sqlalchemy.engine import make_url

from open_scheduler.storage import Database, migrate

from .plugins.notes import NOTES

POSTGRES_URL = os.environ.get("OS_TEST_POSTGRES_URL")
REAL_ENTRY_POINTS = importlib.metadata.entry_points  # before the fixture hides any


def library_entry_points(**params: Any) -> EntryPoints:
    """The installed entry points, less the plugins of other distributions: the workspace installs the AI plugin and
    the templates beside the library, and the library's tests see the library alone, whatever else is installed."""
    found = REAL_ENTRY_POINTS(**params)
    if params.get("group") != "open_scheduler.plugins":
        return found
    return EntryPoints(point for point in found if point.dist is not None and point.dist.name == "open-scheduler")


@pytest.fixture(autouse=True)
def _the_library_alone(monkeypatch: pytest.MonkeyPatch) -> None:
    import open_scheduler.plugins.manager as manager

    monkeypatch.setattr(importlib.metadata, "entry_points", library_entry_points)
    monkeypatch.setattr(manager, "entry_points", library_entry_points)


@pytest.fixture
def before_the_bookings() -> Iterator[None]:
    """Every clock of the process runs from 2026-12-01 12:00 UTC (the 1st in every time zone), before the bookings
    most tests make (2026-12-14): a series can't start in the past, and its occurrences there are left alone, so those
    tests would fail once that day was over. The scheduler's clock, rows' timestamps and the tests' own `datetime.now()`
    move together; `time.monotonic` stays real. On for every test of `api`, `identity` and `service`; the command line
    and the server start processes of their own, so they run on the real clock."""
    with time_machine.travel(datetime(2026, 12, 1, 12, tzinfo=UTC), tick=True):
        yield


def migrate_for_tests(engine: Engine) -> None:
    """The core's tables and the test plugin's, without installed plugins."""
    migrate(engine, plugins=[NOTES], load_entry_points=False)


@pytest.fixture(scope="session")
def sqlite_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A migrated SQLite file, copied for every test (faster than migrating each time)."""
    path = tmp_path_factory.mktemp("template") / "os.db"
    engine = create_engine(f"sqlite:///{path}")
    migrate_for_tests(engine)
    engine.dispose()
    return path


@pytest.fixture(scope="session")
def postgres_url() -> Iterator[str]:
    """A fresh, migrated schema for this test session; dropped at the end."""
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schema = f"os_test_{uuid.uuid4().hex[:12]}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    url = make_url(POSTGRES_URL).update_query_dict({"options": f"-csearch_path={schema}"})
    engine = create_engine(url)
    migrate_for_tests(engine)
    engine.dispose()
    yield url.render_as_string(hide_password=False)
    with admin.begin() as connection:
        connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
    admin.dispose()


def _workers() -> set[threading.Thread]:
    return {thread for thread in threading.enumerate() if thread.name == "open-scheduler-worker"}


def _no_worker_left(before: set[threading.Thread]) -> None:
    """A worker nobody stops goes on in the database that the later tests share, and fails any of them. An app of
    `create_app` starts one at its first request: a test passes `run_jobs=False`, or stops it. `before`: those that
    ran when the test began, as the guides' examples leave some, in a database of their own."""
    left = _workers() - before
    for thread in left:
        thread.join(5)  # one that was told to stop
    assert not any(thread.is_alive() for thread in left), "the test left a worker running"


@contextmanager
def database_at(url: str) -> Generator[Database]:
    """The database at `url`, for one test: whatever that test leaves behind, the next one finds it empty."""
    workers = _workers()
    database = Database(url)
    try:
        yield database
        _no_worker_left(workers)
    finally:
        if database.dialect_name == "postgresql":  # a SQLite file is the test's own
            with database.engine.begin() as connection:  # every table, the plugins' too, but not the histories
                names = [name for name in inspect(connection).get_table_names() if not name.endswith("alembic_version")]
                quoted = ", ".join(f'"{name}"' for name in names)
                connection.execute(text(f"TRUNCATE {quoted} CASCADE"))
        database.engine.dispose()


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def db(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[Database]:
    if request.param == "sqlite":
        shutil.copy(request.getfixturevalue("sqlite_template"), tmp_path / "os.db")
        url = f"sqlite:///{tmp_path / 'os.db'}"
    else:
        url = request.getfixturevalue("postgres_url")
    with database_at(url) as database:
        yield database
