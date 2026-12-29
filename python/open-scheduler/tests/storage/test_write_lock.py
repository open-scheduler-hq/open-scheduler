"""The write transaction and row locks (spec §3.5)."""

import threading
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import create_engine, event, select, text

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
    """`system_write(wait=False)`, for what may as well be written later: SQLite's writers wait half a minute, and one
    that isn't worth it doesn't. The connection waits again afterwards."""
    db = Database(f"sqlite:///{tmp_path / 'os.db'}")
    with db.system_write() as connection:
        connection.exec_driver_sql("CREATE TABLE t (v INTEGER)")
    with db.system_write():
        started = time.monotonic()
        with pytest.raises(Exception) as raised, db.system_write(wait=False):
            pass
        assert time.monotonic() - started < 5
    assert database_busy(raised.value)
    assert not database_busy(ValueError("database is locked"))
    with db.system_write(wait=False) as connection:
        assert connection.exec_driver_sql("PRAGMA busy_timeout").scalar() == 30000
        connection.exec_driver_sql("INSERT INTO t VALUES (1)")
    with db.engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT v FROM t").scalar() == 1
    db.engine.dispose()
