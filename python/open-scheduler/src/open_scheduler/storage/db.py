"""`Database`: our sessions, the write transaction, row locks (spec §3.5, §4.4), and who hears of new events (M3 spec
§6.4) and of queued jobs (§7.2)."""

import json
import logging
import os
import re
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable, Collection, Generator, Sequence
from contextlib import ExitStack, contextmanager
from pathlib import Path
from typing import Any, Final, cast

from sqlalchemy import Connection, Engine, create_engine, event, func, select, text
from sqlalchemy.engine import URL, ExceptionContext, make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session, sessionmaker

from ..stopping import Stopped
from .models import Booking, BookingSeries, BookingType, Calendar, Quota, Resource, ResourceType, Workspace
from .tenant import TENANT_KEY, OSSession

__all__ = [
    "DEADLOCK",
    "EVENTS_CHANNEL",
    "Database",
    "database_busy",
    "engine_url",
    "hide_server_detail",
    "keep_sqlite_file_private",
    "lowercase",
    "read_notice",
    "sqlstate",
    "violated",
    "write_conflict",
]

# PostgreSQL's channel for new events. Each notice is JSON: {"tenant": <the tenant id>, "seq": <its log's last seq>}.
EVENTS_CHANNEL: Final = "open_scheduler_events"
_NOTIFY = text("SELECT pg_notify(:channel, :notice)")
_SUPPORTED = ("sqlite", "postgresql")
# How long a SQLite writer waits for the write lock before "database is locked": the driver's own 5 s is too short
# behind a slow authorize hook, a big template apply or a worker's job.
_SQLITE_BUSY_TIMEOUT_MS: Final = 30_000
_STEP: Final = 0.5  # seconds of that in one call of SQLite's
# How many of our writes wait that long at once. Each holds one of the server's threads (40), and so does each read:
# those that come after them wait `_SOONER` seconds only.
_PATIENT = 20
_SOONER = 5.0
NOTE_WAIT: Final = 0.05
"""How many seconds a request's note waits for another write: what it writes in passing, such as when its user was last
seen. Ordinary writes take some milliseconds, so they don't cost the note; beside a long one the request goes on, and
a later one writes it."""
_log = logging.getLogger(__name__)


def read_notice(payload: str) -> tuple[str, int] | None:
    """The tenant and the log's last seq a notice on `EVENTS_CHANNEL` tells of; None for a payload that isn't one
    (anyone who can reach the database can notify)."""
    try:
        found: object = json.loads(payload)
    except ValueError:
        return None
    if not isinstance(found, dict):
        return None
    notice = cast("dict[str, object]", found)
    tenant, seq = notice.get("tenant"), notice.get("seq")
    if not isinstance(tenant, str) or not isinstance(seq, int) or isinstance(seq, bool):
        return None
    return tenant, seq


def _lower(value: str | bytes | int | float | None) -> str | bytes | int | float | None:
    return value.lower() if isinstance(value, str) else value


def sqlite_function(s: Session, name: str, function: Callable[[Any], Any]) -> Callable[[Any], Any]:
    """`function` as a SQL function of the SQLite connection `s` runs on, given to each connection once: SQLite takes
    none of a name it has while a statement of the connection still runs, such as one whose rows are being read. Call it
    in the read or write that runs the query: the session keeps that connection until its transaction ends."""
    connection = s.connection().connection
    if name not in connection.info:
        assert isinstance(connection.driver_connection, sqlite3.Connection)
        connection.driver_connection.create_function(name, 1, function, deterministic=True)
        connection.info[name] = True
    return getattr(func, name)


def lowercase(s: Session) -> Callable[[Any], Any]:
    """SQL's `lower()` for comparing text in any case alike on both databases, with the query's own text in Python's
    `str.lower`: PostgreSQL's folds every letter, SQLite's A to Z only, so there it's Python's `str.lower`, as
    `os_lower` (`sqlite_function`)."""
    return func.lower if s.get_bind().dialect.name != "sqlite" else sqlite_function(s, "os_lower", _lower)


def database_busy(error: BaseException) -> bool:
    """Whether SQLite refused a statement because another connection held its one write lock too long ("database is
    locked"), as SQLAlchemy raises it or the driver itself. The write kept nothing and can be tried again. Not
    `SQLITE_LOCKED` ("database table is locked"): that is our own connection in its own way, and stays so."""
    cause = error.orig if isinstance(error, DBAPIError) else error
    code: object = getattr(cause, "sqlite_errorcode", None)
    # The primary code: the extended ones, such as `SQLITE_BUSY_SNAPSHOT`, say more in the bits above it.
    return isinstance(cause, sqlite3.OperationalError) and isinstance(code, int) and code & 0xFF == sqlite3.SQLITE_BUSY


def sqlstate(error: BaseException) -> str | None:
    """PostgreSQL's code for what went wrong (`40P01`), of an error as SQLAlchemy raises it or the driver itself; None
    for SQLite's, and for an error that isn't the server's."""
    cause = error.orig if isinstance(error, DBAPIError) else error
    code: object = getattr(cause, "sqlstate", None)
    return code if isinstance(code, str) else None


DEADLOCK: Final = "40P01"
_ENDED: Final = frozenset({DEADLOCK, "40001"})  # 40001: at a stricter isolation level than ours, which a host may set


def violated(error: BaseException) -> str | None:
    """The name of the constraint a statement broke, as PostgreSQL gives it; None where it names none."""
    cause = error.orig if isinstance(error, DBAPIError) else error
    name: object = getattr(getattr(cause, "diag", None), "constraint_name", None)
    return name if isinstance(name, str) else None


def write_conflict(error: BaseException) -> bool:
    """Whether PostgreSQL ended a write for the sake of another one that ran at the same moment: each waited for the
    other (a deadlock), or they can't be put one after the other. The write kept nothing and can be tried again."""
    return sqlstate(error) in _ENDED


def _busy() -> sqlite3.OperationalError:
    """SQLite's own refusal, for a write that waited its time without getting as far as SQLite."""
    error = sqlite3.OperationalError("database is locked")
    error.sqlite_errorcode = sqlite3.SQLITE_BUSY
    error.sqlite_errorname = "SQLITE_BUSY"
    return error


def _check_wait(wait: float | None) -> None:
    """A lock takes -1 for "without end", and SQLite for "not at all": it's a mistake either way."""
    if wait is not None and not wait >= 0:  # so that NaN is refused too
        raise ValueError(f"`wait` is a number of seconds, 0 or more (None: half a minute), not {wait!r}")


def begin_immediate(dbapi: sqlite3.Connection, wait: float | None = None) -> None:
    """BEGIN IMMEDIATE, waiting up to `wait` seconds for another write (None: as long as the connection's own
    `busy_timeout` says); the connection's later statements wait as before. Nothing inside a transaction.

    It asks again and again, for a moment each: Python sees to a stop signal only between two calls of SQLite's, and
    `docker stop` kills after ten seconds."""
    if dbapi.in_transaction:
        return
    timeout = int(dbapi.execute("PRAGMA busy_timeout").fetchone()[0])
    until = time.monotonic() + (timeout / 1000 if wait is None else wait)
    try:
        while True:
            left = max(0.0, until - time.monotonic())
            dbapi.execute(f"PRAGMA busy_timeout={round(min(left, _STEP) * 1000)}")
            try:
                dbapi.execute("BEGIN IMMEDIATE")
                return
            except sqlite3.OperationalError as error:
                if left <= _STEP or not database_busy(error):
                    raise
    finally:
        dbapi.execute(f"PRAGMA busy_timeout={timeout}")


class _Line:
    """Where this process's writes wait for a SQLite file's one write lock. The first in line asks SQLite for it, on a
    connection; the others wait behind it without one. Otherwise a long write, such as a large import, would leave
    the reads nothing to read on: fifteen waiting writes take every connection of the pool."""

    def __init__(self) -> None:
        self._first = threading.Lock()  # held by the write that asks SQLite, until it has its answer
        self._waiting = 0
        self._counting = threading.Lock()

    @contextmanager
    def turn(self, wait: float) -> Generator[float]:
        """Be the first in line, which may take `wait` seconds, or `_SOONER` once `_PATIENT` writes wait; gives the
        seconds left to ask SQLite in. `database_busy` tells the error when the time is up."""
        with self._counting:
            if self._waiting >= _PATIENT:
                wait = min(wait, _SOONER)
            self._waiting += 1
        until = time.monotonic() + wait
        try:
            if not self._first.acquire(timeout=wait):
                raise _busy()
            try:
                yield max(0.0, until - time.monotonic())
            finally:
                self._first.release()
        finally:
            with self._counting:
                self._waiting -= 1


def _enable_sqlite_foreign_keys(dbapi_connection: Any, connection_record: object) -> None:
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute(f"PRAGMA busy_timeout={_SQLITE_BUSY_TIMEOUT_MS}")
    cursor.close()


class _WriteAheadLog:
    """Puts a SQLite file in write-ahead log (WAL) mode at each connect, so readers and the writer don't hold each
    other up. The mode is kept in the file: every program that opens it uses it from then on. `synchronous` stays
    FULL, so a committed write survives a power cut. A database in memory keeps its own mode. A file that can't have
    WAL (a read-only one, or a file system without shared memory) keeps the mode it has, logged once; one that is
    locked just then gets it at a later connect."""

    def __init__(self) -> None:
        self._warned = False

    def __call__(self, dbapi_connection: Any, connection_record: object) -> None:
        cursor: sqlite3.Cursor = dbapi_connection.cursor()
        try:
            mode = str(cursor.execute("PRAGMA journal_mode=WAL").fetchone()[0])
            refused = None if mode in ("wal", "memory") else f"it stays in the mode {mode!r}"
        except sqlite3.OperationalError as error:
            refused = None if database_busy(error) else str(error)
        finally:
            cursor.close()
        if refused is not None and not self._warned:
            self._warned = True
            _log.warning(
                "the SQLite database can't use a write-ahead log (%s): it works without one, but reads and writes wait "
                "for each other",
                refused,
            )


def engine_url(url: str | URL) -> URL:
    """The URL an engine of ours is made from: PostgreSQL without a driver means psycopg, the one the `postgres` extra
    installs. SQLAlchemy 2.1 reads it so; 2.0 takes psycopg2."""
    parsed = make_url(url)
    return parsed.set(drivername="postgresql+psycopg") if parsed.drivername == "postgresql" else parsed


def _sqlite_file(url: URL) -> Path | None:
    """The file of a SQLite URL; None for another database, one in memory, or a `file:` URI (whose options, such as
    `mode=ro`, are SQLite's to apply)."""
    if url.get_backend_name() != "sqlite":
        return None
    name = url.database
    if not name or name == ":memory:" or name.startswith("file:"):
        return None
    return Path(name)


def _owner_only(path: Path) -> str | None:
    """Make `path` 0600 if it doesn't exist yet, before SQLite opens it: SQLite gives its `-wal` and `-shm` the same
    mode. If it exists, set it, and the `-wal` and `-shm` beside it, to 0600 if others may read them. Returns why one
    others may read can't be changed, else None."""
    try:
        os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
        return None
    except FileExistsError:
        pass
    except OSError:
        return None  # its directory doesn't exist or can't be written: SQLite's connect says why
    for found in (path, path.with_name(path.name + "-wal"), path.with_name(path.name + "-shm")):
        try:
            if found.stat().st_mode & 0o077:
                found.chmod(0o600)
        except FileNotFoundError:
            pass  # SQLite deletes the files beside the database when the last connection closes
        except OSError as error:
            return f"{found}: {error}"
    return None


def keep_sqlite_file_private(url: str | URL) -> None:
    """Keep a SQLite database's file to its owner, mode 0600: it holds the bookings, and webhooks' and plugins'
    secrets. A new file is made 0600 before SQLite opens it, and SQLite gives its `-wal` and `-shm` the same mode; an
    existing one others may read, and its `-wal` and `-shm`, are set to 0600, or a warning says they can't be. Only on
    POSIX; nothing for PostgreSQL, a database in memory or a `file:` URI. `Database(url)` does this at each connect; a
    host making its own engine for a SQLite file calls it first."""
    path = _sqlite_file(make_url(url))
    if path is not None and os.name == "posix" and (refused := _owner_only(path)) is not None:
        _log.warning("the database file can be read by others, and its mode can't be changed: %s", refused)


class _OwnerOnly:
    """`keep_sqlite_file_private` before each connect of our engine to a SQLite file, so a file SQLite makes is the
    owner's alone, whenever it's made; a file whose mode can't be changed is logged once."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._warned = False

    def __call__(self, dialect: object, connection_record: object, cargs: object, cparams: object) -> None:
        refused = _owner_only(self.path)
        if refused is not None and not self._warned:
            self._warned = True
            _log.warning("the database file can be read by others, and its mode can't be changed: %s", refused)


# A data error's value, from its opening quote to the end: the server quotes it as it is, so a quote or a line break in
# it doesn't end it (`invalid input syntax for type integer: "a" b"`).
_QUOTED: Final = re.compile(r'".*', re.DOTALL)


def _server_words(context: ExceptionContext) -> None:
    error = context.original_exception
    diag = getattr(error, "diag", None)
    primary: object = getattr(diag, "message_primary", None)
    if not isinstance(primary, str):
        return  # not the server's words, but the driver's own (a connection refused, say): they show no row
    sqlstate: object = getattr(diag, "sqlstate", None)
    constraint: object = getattr(diag, "constraint_name", None)
    if isinstance(sqlstate, str) and sqlstate.startswith("22"):
        primary = _QUOTED.sub('"<hidden>"', primary, count=1)  # `invalid input syntax for type uuid: "<hidden>"`
    said = [f"SQLSTATE {sqlstate}"] if isinstance(sqlstate, str) else []
    said += [f"constraint {constraint}"] if isinstance(constraint, str) else []
    text = f"{primary}\n({', '.join([*said, 'the detail hidden: it may show values'])})"
    before = str(error)
    error.args = (text,)
    wrapped = context.sqlalchemy_exception
    if wrapped is not None and wrapped.args and isinstance(message := wrapped.args[0], str):
        kind = type(error)
        wrapped.args = (
            message.replace(before, text) if before in message else f"({kind.__module__}.{kind.__name__}) {text}",
        )


def hide_server_detail(engine: Engine) -> None:
    """Keep the values a failed statement's row holds out of PostgreSQL's own words for it, which `hide_parameters`
    doesn't reach: its DETAIL (`Key (v)=(…) already exists`, `Failing row contains (…)`) and CONTEXT (a JSON's text)
    are dropped, and a data error's first line (SQLSTATE class 22) is hidden from the quote its value starts with
    (`invalid input syntax for type uuid: "<hidden>"`). What's left says what failed: the server's first line (it names
    the constraint, column or table), the SQLSTATE and the constraint's name, in the driver's error and in
    SQLAlchemy's, so in their tracebacks and the log. The driver's `diag` still holds them all. `Database(url)` does
    this on its PostgreSQL engine unless `hide_parameters=False`, and so do `db upgrade` and `db downgrade`; a host
    passing its own engine calls it. Nothing for SQLite, whose words show no row."""
    if engine.dialect.name == "postgresql" and not event.contains(engine, "handle_error", _server_words):
        event.listen(engine, "handle_error", _server_words)


class _NoStops(logging.Filter):
    """Keeps a stop signal (`Stopped`) out of the pool's log: SQLAlchemy logs whatever ends the reset of a connection
    going back to the pool as an error, with its traceback, and raises it again. That is how a command stops."""

    def filter(self, record: logging.LogRecord) -> bool:
        return not (record.exc_info and isinstance(record.exc_info[1], Stopped))


_NO_STOPS = _NoStops()


class Database:
    """Our handle on a database. Pass a URL (we create and own the engine, and a SQLite file gets a write-ahead log,
    foreign keys and mode 0600) or the host's engine (left untouched: no listener of ours, no `PRAGMA`, its file's mode
    as it is). The engine we create keeps the values a failed statement was given out of its error's text and the
    engine's log (they may be secrets, such as a webhook's), PostgreSQL's own words for it too (`hide_server_detail`);
    `hide_parameters=False` shows them, to debug a statement. A host passing its own engine sets `hide_parameters` on
    it, and calls `hide_server_detail`."""

    def __init__(self, url_or_engine: str | URL | Engine, *, hide_parameters: bool | None = None) -> None:
        self._line: _Line | None = None
        if isinstance(url_or_engine, Engine):
            if hide_parameters:
                raise ValueError("hide_parameters is for an engine Database creates: pass it to your create_engine")
            self.engine = url_or_engine
        else:
            url = engine_url(url_or_engine)
            self.engine = create_engine(url, hide_parameters=hide_parameters is not False)
            if hide_parameters is not False:
                hide_server_detail(self.engine)
            if isinstance(pool_log := self.engine.pool.logger, logging.Logger):
                pool_log.addFilter(_NO_STOPS)  # once: a logger takes the same filter only once
            if self.engine.dialect.name == "sqlite":
                # Our own engine: the file the owner's alone, made so before SQLite opens it; a write-ahead log;
                # foreign keys, which back the tenant guard (spec §2.1); and 30 s for a writer to wait for the write
                # lock, in a line that leaves the readers their connections.
                self._line = _Line()
                if (path := _sqlite_file(url)) is not None and os.name == "posix":
                    event.listen(self.engine, "do_connect", _OwnerOnly(path))
                event.listen(self.engine, "connect", _WriteAheadLog())
                event.listen(self.engine, "connect", _enable_sqlite_foreign_keys)
        self.dialect_name: str = self.engine.dialect.name
        if self.dialect_name not in _SUPPORTED:
            raise ValueError(f"unsupported database {self.dialect_name!r}; use SQLite or PostgreSQL")
        self._sessions = sessionmaker(bind=self.engine, class_=OSSession, expire_on_commit=False)
        self._listeners: list[Callable[[str, int], None]] = []
        self._job_listeners: list[Callable[[], None]] = []
        self._listeners_lock = threading.Lock()

    def add_commit_listener(self, listener: Callable[[str, int], None]) -> Callable[[], None]:
        """Call `listener(tenant_id, last_seq)` after each commit through this `Database` that appended events to the
        tenant's log (M3 spec §6.4), in the writer's thread: `last_seq` is the log's last seq after the commit. Returns
        a function that removes it. A listener that raises is logged; the write has committed, and the other listeners
        still run."""
        with self._listeners_lock:
            self._listeners.append(listener)

        def remove() -> None:
            with self._listeners_lock:
                if listener in self._listeners:
                    self._listeners.remove(listener)

        return remove

    def events_committed(self, tenant_id: str, last_seq: int) -> None:
        """Tell the listeners that `tenant_id`'s log grew to `last_seq`, then, on PostgreSQL, every instance (`NOTIFY
        open_scheduler_events` with both, M3 spec §6.4); called after the commit. Neither ever fails the write, which
        has committed: a listener that raises, or a notification that can't be sent, is logged."""
        with self._listeners_lock:
            listeners = list(self._listeners)
        for listener in listeners:
            try:
                listener(tenant_id, last_seq)
            except Exception:
                _log.exception("an event listener failed")
        if self.dialect_name == "postgresql":
            self._announce(tenant_id, last_seq)

    def add_jobs_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Call `listener()` after each commit through this `Database` that queued jobs, in the writer's thread: a
        worker wakes at once for the jobs of its own process (M3 spec §7.2). Returns a function that removes it. A
        listener that raises is logged; the write has committed, and the other listeners still run."""
        with self._listeners_lock:
            self._job_listeners.append(listener)

        def remove() -> None:
            with self._listeners_lock:
                if listener in self._job_listeners:
                    self._job_listeners.remove(listener)

        return remove

    def jobs_queued(self) -> None:
        """Tell the jobs listeners that a commit queued jobs; called after the commit, and never fails the write."""
        with self._listeners_lock:
            listeners = list(self._job_listeners)
        for listener in listeners:
            try:
                listener()
            except Exception:
                _log.exception("a jobs listener failed")

    @contextmanager
    def _turn(self, wait: float | None) -> Generator[float | None]:
        """A write's turn to ask SQLite for its write lock, on a connection it takes only then (`_Line`): how long it
        may still wait. PostgreSQL and a host's own engine have no line: `wait` as it is."""
        _check_wait(wait)
        if self._line is None:
            yield wait
            return
        with self._line.turn(_SQLITE_BUSY_TIMEOUT_MS / 1000 if wait is None else wait) as left:
            yield left

    @contextmanager
    def system_write(self, *, wait: float | None = None) -> Generator[Connection]:
        """A write transaction on the engine, outside any tenant, for the system tables (`os_job`, M3 spec §7.1):
        READ COMMITTED on PostgreSQL, BEGIN IMMEDIATE on SQLite, as `begin_write`. Commits when the block ends, rolls
        back if it raises. `wait`, for what isn't worth half a minute: how many seconds to wait at most while another
        write holds SQLite's write lock, 0 for not at all; then it raises (`database_busy` tells)."""
        with ExitStack() as open_:
            with self._turn(wait) as left:
                connection = open_.enter_context(self.engine.connect())
                if self.dialect_name == "postgresql":
                    connection.execution_options(isolation_level="READ COMMITTED")
                open_.enter_context(connection.begin())
                if self.dialect_name == "sqlite":
                    begin_immediate(cast(sqlite3.Connection, connection.connection.dbapi_connection), left)
            yield connection

    def _announce(self, tenant_id: str, last_seq: int) -> None:
        """`NOTIFY` in a transaction of its own, outside the write's, on a connection of the engine's pool."""
        notice = json.dumps({"tenant": tenant_id, "seq": last_seq}, separators=(",", ":"))
        try:
            with self.engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
                connection.execute(_NOTIFY, {"channel": EVENTS_CHANNEL, "notice": notice})
        except Exception:
            _log.warning(
                "could not announce new events of tenant %r: other instances' streams find them at their next check",
                tenant_id,
                exc_info=True,
            )

    def session(self, tenant_id: str) -> OSSession:
        """A new session that only ever sees `tenant_id`'s rows."""
        if not isinstance(tenant_id, str) or not 1 <= len(tenant_id) <= 64:  # pyright: ignore[reportUnnecessaryIsInstance]
            raise ValueError("tenant_id must be a string of 1 to 64 characters")
        return self._sessions(info={TENANT_KEY: tenant_id})

    def system_session(self) -> OSSession:
        """A new session without a tenant, for plugins' system tables (`SystemTable`, M4 spec §6): a statement on a
        tenant's table raises `TenantNotSetError`. Plugins reach it through `scheduler.system_read()`."""
        return self._sessions()

    def begin_write(self, s: OSSession, *, wait: float | None = None) -> None:
        """Start a write transaction. Must be the first thing the session does in this transaction.

        PostgreSQL: READ COMMITTED on our connection, whatever the engine's default (row locks then see the latest
        committed rows). SQLite: BEGIN IMMEDIATE, so no other writer can slip in between check and write; `wait` as
        `system_write`'s.
        """
        if s.in_transaction():
            raise RuntimeError("begin_write must be called before the session runs any statement")
        if self.dialect_name == "postgresql":
            _check_wait(wait)
            s.connection(execution_options={"isolation_level": "READ COMMITTED"})
            return
        with self._turn(wait) as left:
            begin_immediate(cast(sqlite3.Connection, s.connection().connection.dbapi_connection), left)

    def lock_resources(self, s: OSSession, ids: Collection[uuid.UUID], *, key_share: bool = False) -> None:
        """Lock the resources' rows in id order (no deadlocks). On SQLite, BEGIN IMMEDIATE already serializes.

        `key_share`: `FOR NO KEY UPDATE`, for a write that changes them and may take long: bookings wait for it all the
        same, but not the foreign-key checks of rows that only point at them."""
        if not ids:
            return
        statement = select(Resource.id).where(Resource.id.in_(sorted(set(ids)))).order_by(Resource.id)
        s.execute(statement.with_for_update(key_share=key_share)).all()

    def lock_calendars(self, s: OSSession) -> None:
        """Lock all of the tenant's calendars in id order, so changes to calendar parents take turns (M2 spec §3.2).

        A new calendar's row isn't locked, but nothing can point at it before its transaction commits. On SQLite,
        BEGIN IMMEDIATE already serializes writers.
        """
        s.execute(select(Calendar.id).order_by(Calendar.id).with_for_update()).all()

    def lock_booking(self, s: OSSession, booking_id: uuid.UUID) -> None:
        """Lock the booking's row, so writes to one booking take turns.

        `FOR NO KEY UPDATE`, not `FOR UPDATE`: rows that point at the booking, such as the quota usage a recompute
        writes while it holds the quota's lock, don't wait for it in their foreign-key checks. With `FOR UPDATE`, a
        cancel holding the booking and waiting for the quota, and a recompute holding the quota and inserting the
        booking's usage, would deadlock. Lock order: workspaces, a series, bookings, quotas, resources.
        """
        s.execute(select(Booking.id).where(Booking.id == booking_id).with_for_update(key_share=True)).all()

    def lock_bookings(self, s: OSSession, ids: Sequence[uuid.UUID]) -> None:
        """Lock the bookings' rows in id order (no deadlocks), as `lock_booking` does for one: a series write locks
        the occurrences it changes. Lock order: workspaces, a series, bookings, quotas, resources."""
        if not ids:
            return
        statement = select(Booking.id).where(Booking.id.in_(sorted(set(ids)))).order_by(Booking.id)
        s.execute(statement.with_for_update(key_share=True)).all()

    def lock_series(self, s: OSSession, series_id: uuid.UUID) -> None:
        """Lock the series' row, so writes to one series and to its occurrences take turns (M2 spec §8.3).

        `FOR NO KEY UPDATE`, like a booking's: new occurrences, which point at the series, don't wait for it in their
        foreign-key checks. A write to one occurrence that changes its series locks the series before the booking.
        Lock order: workspaces, a series, bookings, quotas, resources.
        """
        s.execute(select(BookingSeries.id).where(BookingSeries.id == series_id).with_for_update(key_share=True)).all()

    def lock_booking_type(self, s: OSSession, booking_type_id: uuid.UUID) -> None:
        """Lock a booking type's row until the write ends (`FOR UPDATE`; SQLite's write lock already holds it), and
        read it again: its deletion and its prototype checks (M10 spec §3.6) must see no booking slip in."""
        statement = select(BookingType).where(BookingType.id == booking_type_id)
        s.execute(statement.with_for_update().execution_options(populate_existing=True)).all()

    def lock_resource_type(self, s: OSSession, resource_type_id: uuid.UUID) -> None:
        """Lock a resource type's row until the write ends (`FOR UPDATE`; SQLite's write lock already holds it), and
        read it again: its deletion and a field made unique (M10 spec §3.4) must see every resource written meanwhile,
        and resource writes hold the row `FOR KEY SHARE` while they check their values against it."""
        statement = select(ResourceType).where(ResourceType.id == resource_type_id)
        s.execute(statement.with_for_update().execution_options(populate_existing=True)).all()

    def lock_imports(self, s: OSSession, resource_type_ids: Collection[uuid.UUID]) -> None:
        """Make the imports of these resource types take turns until the transaction ends (M10 spec §3.13): two that
        name the same resources in two orders would each wait for a row the other has made or changed. Before any
        other lock of the write. PostgreSQL transaction locks of their own, so only imports wait for them; on SQLite,
        BEGIN IMMEDIATE already serializes writers."""
        if self.dialect_name != "postgresql":
            return
        for id in sorted(set(resource_type_ids)):
            s.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"open_scheduler.import:{id}"})

    def lock_unique(self, s: OSSession, resource_type_id: uuid.UUID) -> None:
        """Make the writes of a resource type's unique values take turns until the transaction ends (M10 spec §3.4):
        two resources given one value at once can't both pass the check. A PostgreSQL transaction lock of its own; on
        SQLite, BEGIN IMMEDIATE already serializes writers."""
        if self.dialect_name != "postgresql":
            return
        key = f"open_scheduler.unique:{resource_type_id}"
        s.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": key})

    def lock_quotas(self, s: OSSession, ids: Sequence[uuid.UUID]) -> None:
        """Lock the quotas' rows in id order, so writes that count for the same quota take turns between reading its
        usage and writing theirs (M2 spec §6.4). Lock order: workspaces, a series, bookings, quotas, resources.
        """
        if not ids:
            return
        statement = select(Quota.id).where(Quota.id.in_(sorted(set(ids)))).order_by(Quota.id)
        s.execute(statement.with_for_update()).all()

    def lock_quota_counting(self, s: OSSession, workspace_id: uuid.UUID, *, exclusive: bool) -> None:
        """Hold which of the workspace's quotas count which booking types still until the transaction ends (M2 spec
        §6.4). Booking writes take it shared before they read their quotas (`lock_booking_quotas`); a quota write that
        changes what counts a type (creating a quota, deleting one, changing its `booking_type_ids`) takes it exclusive
        before any other lock. So the quota's recount sees every booking written meanwhile, and a booking write that
        waited sees the quota. Without it, a booking saved during the quota write went uncounted, and a booking deleted
        during its recount failed the recount's insert. A PostgreSQL transaction lock of its own; on SQLite, BEGIN
        IMMEDIATE already serializes writers.
        """
        if self.dialect_name != "postgresql":
            return
        function = "pg_advisory_xact_lock" if exclusive else "pg_advisory_xact_lock_shared"
        key = f"open_scheduler.quota_counting:{workspace_id}"
        s.execute(text(f"SELECT {function}(hashtext(:key))"), {"key": key})

    def lock_workspaces(self, s: OSSession, ids: Sequence[uuid.UUID]) -> set[uuid.UUID]:
        """Lock the workspaces' rows in id order, so writes to one tree take turns; return the ids still there.

        `FOR NO KEY UPDATE`, not `FOR UPDATE`: it doesn't wait for the foreign-key checks of booking writes in the
        same workspace, and they don't wait for it. Lock order: workspaces, a series, bookings, quotas, resources.
        """
        if not ids:
            return set()
        statement = select(Workspace.id).where(Workspace.id.in_(sorted(set(ids)))).order_by(Workspace.id)
        return set(s.scalars(statement.with_for_update(key_share=True)))
