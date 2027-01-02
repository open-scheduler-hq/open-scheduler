"""The write transaction and row locks (spec §3.5)."""

import signal
import sqlite3
import subprocess
import sys
import threading
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import create_engine, event, select, text

import open_scheduler.storage.db as storage
from open_scheduler.storage import Database
from open_scheduler.storage.db import _enable_sqlite_foreign_keys, database_busy
from open_scheduler.storage.models import (
    Booking,
    BookingSeries,
    BookingType,
    Calendar,
    Quota,
    Resource,
    ResourceType,
    Workspace,
)

from ..timing import quick


def make_resource(db: Database) -> Resource:
    with db.session("a") as s:
        resource_type = ResourceType(name="Device", capacity_unit="units", default_capacity=Decimal(1))
        s.add(resource_type)
        s.flush()
        resource = Resource(resource_type_id=resource_type.id, name="scope", capacity=Decimal(1))
        s.add(resource)
        s.commit()
        return resource


def test_begin_write_must_start_the_transaction(db: Database) -> None:
    with db.session("a") as s:
        s.execute(select(Resource))
        with pytest.raises(RuntimeError, match="begin_write"):
            db.begin_write(s)


def test_second_writer_waits_for_the_first(db: Database) -> None:
    resource = make_resource(db)
    order: list[str] = []
    first_has_lock = threading.Event()

    def first() -> None:
        with db.session("a") as s:
            db.begin_write(s)
            db.lock_resources(s, [resource.id])
            first_has_lock.set()
            time.sleep(0.3)
            order.append("first commits")
            s.commit()

    def second() -> None:
        first_has_lock.wait()
        with db.session("a") as s:
            db.begin_write(s)
            db.lock_resources(s, [resource.id])
            order.append("second has lock")
            s.commit()

    threads = [threading.Thread(target=first), threading.Thread(target=second)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert order == ["first commits", "second has lock"]


def test_locked_rows_are_read_fresh_at_read_committed(db: Database) -> None:
    resource = make_resource(db)
    with db.session("a") as reader:
        db.begin_write(reader)
        with db.session("a") as writer:
            row = writer.get(Resource, resource.id)
            assert row is not None
            row.name = "renamed"
            if db.dialect_name == "postgresql":
                writer.commit()
        if db.dialect_name == "sqlite":
            return  # the writer can't commit while BEGIN IMMEDIATE holds the database
        db.lock_resources(reader, [resource.id])
        assert reader.scalar(select(Resource.name)) == "renamed"


def test_write_runs_at_read_committed_whatever_the_host_default(db: Database) -> None:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only")
    host_engine = create_engine(db.engine.url, isolation_level="REPEATABLE READ")
    try:
        ours = Database(host_engine)
        with ours.session("a") as s:
            db_level = s.scalar(text("SHOW transaction_isolation"))
            assert db_level == "repeatable read"
        with ours.session("a") as s:
            ours.begin_write(s)
            assert s.scalar(text("SHOW transaction_isolation")) == "read committed"
    finally:
        host_engine.dispose()


def test_host_engine_gets_no_listeners(tmp_path: Path) -> None:
    host_engine = create_engine(f"sqlite:///{tmp_path / 'host.db'}")
    Database(host_engine)
    assert not event.contains(host_engine, "connect", _enable_sqlite_foreign_keys)
    with host_engine.connect() as connection:
        assert connection.exec_driver_sql("PRAGMA foreign_keys").scalar() == 0


def test_calendar_writers_take_turns(db: Database) -> None:
    """A write that changes a calendar's parent locks all of the tenant's calendars first (M2 spec §3.2)."""
    with db.session("a") as s:
        s.add_all([Calendar(name="Office", time_zone="Europe/Berlin"), Calendar(name="Lab", time_zone="UTC")])
        s.commit()
    order: list[str] = []
    first_has_lock = threading.Event()

    def first() -> None:
        with db.session("a") as s:
            db.begin_write(s)
            db.lock_calendars(s)
            first_has_lock.set()
            time.sleep(0.3)
            order.append("first commits")
            s.commit()

    def second() -> None:
        first_has_lock.wait()
        with db.session("a") as s:
            db.begin_write(s)
            db.lock_calendars(s)
            order.append("second has lock")
            s.commit()

    threads = [threading.Thread(target=first), threading.Thread(target=second)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert order == ["first commits", "second has lock"]


def test_calendar_lock_leaves_other_tenants_alone(db: Database) -> None:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite serializes all writers")
    for tenant in ("a", "b"):
        with db.session(tenant) as s:
            s.add(Calendar(name="Office", time_zone="UTC"))
            s.commit()
    with db.session("a") as holder:
        db.begin_write(holder)
        db.lock_calendars(holder)
        with db.session("b") as other:
            db.begin_write(other)
            other.execute(text("SET LOCAL lock_timeout = '2s'"))
            db.lock_calendars(other)  # would time out if tenant a's lock covered tenant b's calendars
            other.commit()
        holder.commit()


def test_quota_writers_take_turns(db: Database) -> None:
    """A booking write locks the quotas that count it before it reads their usage (M2 spec §6.4)."""
    with db.session("a") as s:
        workspace = Workspace(name="Team")
        s.add(workspace)
        s.flush()
        quotas = [
            Quota(
                workspace_id=workspace.id,
                name=name,
                booking_type_ids=[],
                unit="days",
                per="resource",
                period="year",
                allowance=Decimal(25),
                on_exceed="reject",
            )
            for name in ("Annual leave", "Training")
        ]
        s.add_all(quotas)
        s.commit()
    ids = [quota.id for quota in quotas]
    order: list[str] = []
    first_has_lock = threading.Event()

    def first() -> None:
        with db.session("a") as s:
            db.begin_write(s)
            db.lock_quotas(s, ids)
            first_has_lock.set()
            time.sleep(0.3)
            order.append("first commits")
            s.commit()

    def second() -> None:
        first_has_lock.wait()
        with db.session("a") as s:
            db.begin_write(s)
            db.lock_quotas(s, list(reversed(ids)))  # any order: the lock takes them in id order
            order.append("second has lock")
            s.commit()

    threads = [threading.Thread(target=first), threading.Thread(target=second)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert order == ["first commits", "second has lock"]


def test_series_writers_take_turns_and_occurrences_still_insert(db: Database) -> None:
    """A series write locks the series' row first (M2 spec §8.3). The lock doesn't stop the writer's own new
    occurrences, which point at the series."""
    with db.session("a") as s:
        workspace = Workspace(name="Lab")
        s.add(workspace)
        s.flush()
        booking_type = BookingType(workspace_id=workspace.id, name="Session", color="#336699", blocks="everywhere")
        booking_type.on_conflict = "reject"
        s.add(booking_type)
        s.flush()
        start = datetime(2027, 1, 4, 8, tzinfo=UTC)
        series = BookingSeries(
            workspace_id=workspace.id,
            booking_type_id=booking_type.id,
            rule="FREQ=WEEKLY;COUNT=2",
            time_zone="UTC",
            start_at=start,
            end_at=start + timedelta(hours=1),
        )
        s.add(series)
        s.commit()
    order: list[str] = []
    first_has_lock = threading.Event()

    def first() -> None:
        with db.session("a") as s:
            db.begin_write(s)
            db.lock_series(s, series.id)
            s.add(
                Booking(
                    workspace_id=workspace.id,
                    booking_type_id=booking_type.id,
                    start_at=start,
                    end_at=start + timedelta(hours=1),
                    series_id=series.id,
                    recurrence_id=start,
                )
            )
            s.flush()
            first_has_lock.set()
            time.sleep(0.3)
            order.append("first commits")
            s.commit()

    def second() -> None:
        first_has_lock.wait()
        with db.session("a") as s:
            db.begin_write(s)
            db.lock_series(s, series.id)
            order.append("second has lock")
            s.commit()

    threads = [threading.Thread(target=first), threading.Thread(target=second)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert order == ["first commits", "second has lock"]


def test_a_write_that_wont_wait_is_refused_at_once(tmp_path: Path) -> None:
    """`system_write(wait=0)`, for what may as well be written later: SQLite's writers wait half a minute, and one that
    isn't worth it doesn't. The connection waits again afterwards."""
    db = Database(f"sqlite:///{tmp_path / 'os.db'}")
    with db.system_write() as connection:
        connection.exec_driver_sql("CREATE TABLE t (v INTEGER)")
    with db.system_write():
        started = time.monotonic()
        with pytest.raises(Exception) as raised, db.system_write(wait=0):
            pass
        assert time.monotonic() - started < 5
    assert database_busy(raised.value)
    assert not database_busy(ValueError("database is locked"))
    with db.system_write(wait=0) as connection:
        assert connection.exec_driver_sql("PRAGMA busy_timeout").scalar() == 30000
        connection.exec_driver_sql("INSERT INTO t VALUES (1)")
    with db.engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT v FROM t").scalar() == 1
    db.engine.dispose()


@pytest.mark.parametrize("wait", [-1, -0.001, float("nan")])
def test_a_wait_below_nothing_is_refused(db: Database, wait: float) -> None:
    """Not taken for "without end", which it is to the lock the writes wait in line for."""
    with pytest.raises(ValueError, match="`wait` is a number of seconds, 0 or more"), db.system_write(wait=wait):
        pass
    with db.session("acme") as s, pytest.raises(ValueError, match="`wait` is a number of seconds, 0 or more"):
        db.begin_write(s, wait=wait)
    with db.system_write(wait=0):  # and nobody is left in the line
        pass


def busy_writer(db: Database, took: list[float]) -> None:
    """Try a write while another one holds the lock; `took`: how long until it was refused as busy."""
    started = time.monotonic()
    with pytest.raises(Exception) as raised, db.system_write():
        raise AssertionError("another write held the lock")
    assert database_busy(raised.value), raised.value
    took.append(time.monotonic() - started)


def test_writes_that_wait_leave_the_connections_to_the_reads(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """They stand in line for SQLite's write lock without a connection, all but the first; and each waits its time
    once, not once in line and once more at SQLite."""
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 1500)
    db = Database(f"sqlite:///{tmp_path / 'line.db'}")
    took: list[float] = []
    with db.system_write():
        writers = [threading.Thread(target=busy_writer, args=(db, took)) for _ in range(20)]
        for writer in writers:
            writer.start()
        time.sleep(0.3)
        assert db.engine.pool.checkedout() == 2  # type: ignore[attr-defined]  # who writes, and who is next
        started = time.monotonic()
        with db.engine.connect() as connection:
            assert connection.scalar(text("SELECT 1")) == 1
        assert time.monotonic() - started < 0.5
        for writer in writers:
            writer.join(10)
    assert len(took) == 20 and min(took) > 1.4 and max(took) < 2.5, took
    with db.system_write() as connection:  # the line is as before
        connection.execute(text("CREATE TABLE t (x)"))
    db.engine.dispose()


def test_a_long_line_is_refused_sooner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Each waiting write holds one of the server's threads, which the reads need too: once many wait, those that come
    after them wait a few seconds only."""
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 1500)
    monkeypatch.setattr(storage, "_PATIENT", 3)
    monkeypatch.setattr(storage, "_SOONER", 0.2)
    db = Database(f"sqlite:///{tmp_path / 'line.db'}")
    first: list[float] = []
    later: list[float] = []
    with db.system_write():
        waiting = [threading.Thread(target=busy_writer, args=(db, first)) for _ in range(3)]
        for writer in waiting:
            writer.start()
        time.sleep(0.2)
        after = [threading.Thread(target=busy_writer, args=(db, later)) for _ in range(4)]
        for writer in after:
            writer.start()
        for writer in [*waiting, *after]:
            writer.join(10)
    assert len(first) == 3 and min(first) > 1.4, first
    assert len(later) == 4 and max(later) < 1, later
    db.engine.dispose()


def test_a_burst_of_short_writes_all_go_through(tmp_path: Path) -> None:
    db = Database(f"sqlite:///{tmp_path / 'line.db'}")
    with db.system_write() as connection:
        connection.execute(text("CREATE TABLE t (x)"))

    def add(n: int) -> None:
        with db.system_write() as connection:
            connection.execute(text("INSERT INTO t VALUES (:n)"), {"n": n})

    writers = [threading.Thread(target=add, args=(n,)) for n in range(60)]
    for writer in writers:
        writer.start()
    for writer in writers:
        writer.join(30)
    with db.engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM t")) == 60
    db.engine.dispose()


WAITS = """
import sys
from open_scheduler.plugins import Plugins
from open_scheduler.stopping import stops_raise
from open_scheduler.storage import Database, migrate
Plugins()  # loads the installed ones, which takes seconds on a slow machine: done before it says that it waits
db = Database(sys.argv[1])
try:
    with stops_raise():
        print("waiting", flush=True)
        {write}
except KeyboardInterrupt:
    print("stopped", flush=True)
"""


@pytest.mark.parametrize("write", ["migrate(db.engine)", "db.system_write().__enter__()"], ids=["migration", "write"])
@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
def test_a_stop_ends_the_wait_for_another_processs_write(stop: signal.Signals, write: str, tmp_path: Path) -> None:
    """Python sees to a signal only between two steps of its own, so SQLite's wait of half a minute is taken in short
    ones: `docker stop` waits ten seconds."""
    path = tmp_path / "held.db"
    holder = sqlite3.connect(path, isolation_level=None)
    holder.execute("PRAGMA journal_mode=WAL")
    holder.execute("BEGIN IMMEDIATE")
    command = [sys.executable, "-c", WAITS.format(write=write), f"sqlite:///{path}"]
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as process:
        try:
            assert process.stdout is not None and process.stdout.readline() == "waiting\n"
            time.sleep(1)
            assert process.poll() is None
            with quick(3):
                process.send_signal(stop)
                said = process.communicate(timeout=60)
        finally:
            process.kill()
    holder.close()
    assert (process.returncode, said) == (0, ("stopped\n", ""))


def test_a_write_waits_its_whole_time_in_the_short_steps(tmp_path: Path) -> None:
    """And gets the lock once it's free, within a step."""
    db = Database(f"sqlite:///{tmp_path / 'held.db'}")
    holder = sqlite3.connect(tmp_path / "held.db", isolation_level=None, check_same_thread=False)
    holder.execute("BEGIN IMMEDIATE")
    started = time.monotonic()
    with pytest.raises(Exception) as raised, db.system_write(wait=1.2):
        pass
    assert database_busy(raised.value) and 1.1 < time.monotonic() - started < 2.2
    threading.Timer(1.2, holder.execute, ["ROLLBACK"]).start()
    started = time.monotonic()
    with db.system_write(wait=20) as connection:
        assert 1.1 < time.monotonic() - started < 5
        assert connection.exec_driver_sql("PRAGMA busy_timeout").scalar() == 30000
    db.engine.dispose()
    holder.close()
