"""Shared fixtures of the app's tests (M7 part C plan, decision 1): databases on SQLite and, when
OS_TEST_POSTGRES_URL is set, on PostgreSQL too, migrated with the library's tables and the app's (`database`) or
empty (`empty_database`); a clock tests move by hand; and a recorder of the secrets a test makes, none of which may
reach a log line (Review Focus 5)."""

import logging
import os
import shutil
import threading
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from argon2 import PasswordHasher
from sqlalchemy import JSON, Engine, String, column, create_engine, event, insert, inspect, null, table, text
from sqlalchemy.engine import make_url

from open_scheduler.plugins import Plugins
from open_scheduler.server import prepare_database
from open_scheduler.storage import Database
from open_scheduler_app import passwords
from open_scheduler_app.storage import APP_HISTORY, SEED_SETTINGS

from .smtp_server import SmtpServer, smtp_server

POSTGRES_URL = os.environ.get("OS_TEST_POSTGRES_URL")
SETTING = table("osa_setting", column("key", String()), column("value", JSON()))


def migrate_for_tests(database: Database) -> None:
    """The library's tables, its built-in plugins', the installed plugins' (the AI plugin's, M9) and the app's, as
    `app migrate` makes them."""
    prepare_database(database, Plugins(), migrate=True, extra=[APP_HISTORY])


def seed(database: Database) -> None:
    """The rows the app's migration inserts, again after a test emptied the tables."""
    with database.engine.begin() as connection:
        for key, value in SEED_SETTINGS.items():
            stored = null() if value is None else value  # SQL NULL, as the migration inserts it, not JSON null
            connection.execute(insert(SETTING).values(key=key, value=stored))


@pytest.fixture(scope="session")
def sqlite_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A migrated SQLite file, copied for every test (faster than migrating each time)."""
    path = tmp_path_factory.mktemp("template") / "app.db"
    database = Database(f"sqlite:///{path}")
    migrate_for_tests(database)
    database.engine.dispose()
    return path


def _schema(url: str, schema: str) -> str:
    return make_url(url).update_query_dict({"options": f"-csearch_path={schema}"}).render_as_string(hide_password=False)


@pytest.fixture(scope="session")
def postgres_url() -> Iterator[str]:
    """A fresh, migrated schema for this test session; dropped at the end."""
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schema = f"osa_test_{uuid.uuid4().hex[:12]}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    url = _schema(POSTGRES_URL, schema)
    database = Database(url)
    migrate_for_tests(database)
    database.engine.dispose()
    yield url
    with admin.begin() as connection:
        connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
    admin.dispose()


class WriterWatch:
    """Notes, per thread, the connections of a SQLite engine the thread holds and which of them write, and records a
    violation when a thread opens a write while it holds another connection, or a connection while it holds a write
    (part D plan, Task 4): SQLite has one writer, so the inner one would wait on the outer, its own thread, until the
    busy timeout. Reads outside a transaction (Python's sqlite3 opens none for a SELECT) are no writes; a connection
    writes once it's in a transaction (`BEGIN IMMEDIATE`) or runs an INSERT, UPDATE or DELETE."""

    def __init__(self) -> None:
        self.violations: list[str] = []
        self._local = threading.local()

    def _held(self) -> dict[int, bool]:
        held: dict[int, bool] | None = getattr(self._local, "held", None)
        if held is None:
            held = {}
            self._local.held = held
        return held

    def holding(self) -> bool:
        """Whether this thread holds a connection of the watched engine now."""
        return bool(self._held())

    def watch(self, engine: Engine) -> None:
        if engine.dialect.name != "sqlite":
            return

        def checkout(dbapi: Any, record: Any, proxy: Any) -> None:
            held = self._held()
            if any(held.values()):
                self.violations.append("a connection was opened while this thread held a write")
            held[id(dbapi)] = False

        def checkin(dbapi: Any, record: Any) -> None:
            self._held().pop(id(dbapi), None)

        def before_cursor_execute(
            connection: Any, cursor: Any, statement: str, parameters: Any, context: Any, executemany: bool
        ) -> None:
            dbapi = connection.connection.dbapi_connection
            held = self._held()
            key = id(dbapi)
            if held.get(key, False):
                return
            verb = statement.lstrip()[:6].upper()
            if dbapi.in_transaction or verb in ("INSERT", "UPDATE", "DELETE"):
                if any(other != key for other in held):
                    self.violations.append(f"a write began while this thread held another connection: {statement[:80]}")
                held[key] = True

        event.listen(engine, "checkout", checkout)
        event.listen(engine, "checkin", checkin)
        event.listen(engine, "before_cursor_execute", before_cursor_execute)


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def database(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[Database]:
    """A migrated database, the same for every test. On SQLite, a test that nests a writer fails (`WriterWatch`)."""
    if request.param == "sqlite":
        template: Path = request.getfixturevalue("sqlite_template")
        path = tmp_path / "app.db"
        shutil.copy(template, path)
        database = Database(f"sqlite:///{path}")
        watch = WriterWatch()
        watch.watch(database.engine)
        yield database
        database.engine.dispose()
        assert watch.violations == [], "a writer was nested in another connection of the same thread"
        return
    database = Database(request.getfixturevalue("postgres_url"))
    yield database
    with database.engine.begin() as connection:  # every table, the library's and the app's, but not the histories
        names = [name for name in inspect(connection).get_table_names() if not name.endswith("alembic_version")]
        connection.execute(text(f"TRUNCATE {', '.join(f'{chr(34)}{name}{chr(34)}' for name in names)} CASCADE"))
    seed(database)
    database.engine.dispose()


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def empty_database(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[Database]:
    """A database without any table, for the migration and start tests."""
    if request.param == "sqlite":
        database = Database(f"sqlite:///{tmp_path / 'empty.db'}")
        yield database
        database.engine.dispose()
        return
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schema = f"osa_empty_{uuid.uuid4().hex[:12]}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    database = Database(_schema(POSTGRES_URL, schema))
    yield database
    database.engine.dispose()
    with admin.begin() as connection:
        connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
    admin.dispose()


class FakeClock:
    """An aware UTC clock that moves only when told."""

    def __init__(self, start: datetime | None = None) -> None:
        self._now = start or datetime(2026, 12, 7, 9, 0, tzinfo=UTC)

    def now(self) -> datetime:
        return self._now

    def advance(self, delta: timedelta) -> None:
        self._now += delta


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


FAST_HASHER = PasswordHasher(time_cost=1, memory_cost=1024, parallelism=1)


@pytest.fixture(autouse=True)
def fast_hashing(monkeypatch: pytest.MonkeyPatch) -> None:
    """argon2 with tiny costs, so tests that make users don't each spend 64 MiB and a tenth of a second."""
    monkeypatch.setattr(passwords, "HASHER", FAST_HASHER)


class Secrets:
    """The secrets a test made or was given (passwords, codes, session ids, keys), which must never be logged."""

    def __init__(self) -> None:
        self.values: set[str] = set()
        self.allowed_lines: list[str] = []  # log lines that may hold a secret: the setup code's own line

    def secret(self, value: str) -> str:
        if len(value) >= 6:  # shorter strings would match by chance
            self.values.add(value)
        return value

    def allow_line(self, fragment: str) -> None:
        self.allowed_lines.append(fragment)

    def leaks(self, lines: list[str]) -> list[str]:
        """The lines that hold a recorded secret, apart from those allowed."""
        return [
            line
            for line in lines
            if not any(fragment in line for fragment in self.allowed_lines)
            and any(value in line for value in self.values)
        ]

    def leaks_in(self, records: list[logging.LogRecord]) -> list[str]:
        """The log records that hold a recorded secret, in their message, exception or stack (a failed statement's
        values would be in its exception's text: review I4)."""
        formatter = logging.Formatter()
        texts = []
        for record in records:
            parts = [record.getMessage()]
            if record.exc_info:
                parts.append(formatter.formatException(record.exc_info))
            elif record.exc_text:
                parts.append(record.exc_text)
            if record.stack_info:
                parts.append(formatter.formatStack(record.stack_info))
            texts.append("\n".join(parts))
        return self.leaks(texts)


@pytest.fixture(autouse=True)
def secrets(caplog: pytest.LogCaptureFixture) -> Iterator[Secrets]:
    caplog.set_level(logging.DEBUG)
    recorded = Secrets()
    yield recorded
    # Every phase's records: in a fixture's teardown, `caplog.records` holds only the teardown's.
    records = [record for phase in ("setup", "call", "teardown") for record in caplog.get_records(phase)]
    leaked = recorded.leaks_in(records)
    assert not leaked, f"a secret reached the log: {leaked}"


@pytest.fixture
def smtp() -> Iterator[SmtpServer]:
    """A test SMTP server on 127.0.0.1 offering STARTTLS, with a certificate from a CA of the test's own."""
    with smtp_server() as server:
        yield server
