"""Schedules (M8 spec §4.1; plan decisions 1–7): a schedule's job is queued once per slot, one per tenant, by
whichever worker gets there first; a missed slot isn't queued; switched off, none is."""

import threading
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.plugins import JobKind, PluginError, Retry, Running, Schedule, hookimpl
from open_scheduler.schemas import WorkspaceIn
from open_scheduler.service import JobsRun, Scheduler
from open_scheduler.service.schedules import check_every, slot_start
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job

from .series_build import Clock

T0 = datetime(2027, 3, 1, 10, 2, tzinfo=UTC)


class Ticker:
    """A plugin whose job kind records the tenant and slot it ran for, failing for the tenants in `failing` once."""

    OPEN_SCHEDULER_NAME = "ticker"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self, every: str = "PT5M", tenants: Callable[[Any], list[str]] | None = None) -> None:
        self.every = every
        self.tenants = tenants
        self.runs: list[str] = []
        self.failing: set[str] = set()
        self._lock = threading.Lock()

    def tick(self, running: Running) -> None:
        tenant = running.job.tenant_id
        assert running.ctx.tenant_id == tenant  # a context of the job's own tenant
        if tenant in self.failing:
            self.failing.discard(tenant)
            raise Retry("not now")
        with self._lock:
            self.runs.append(tenant)

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind("ticker.tick", self.tick, retries=(timedelta(minutes=1),))]

    @hookimpl
    def schedules(self) -> list[Schedule]:
        return [Schedule("ticker.every", "ticker.tick", self.every, self.tenants)]


@pytest.fixture
def clock() -> Clock:
    return Clock(T0)


@pytest.fixture
def ticker() -> Ticker:
    return Ticker()


def make(db: Database, clock: Clock, ticker: Ticker, *, schedules: bool = True) -> Scheduler:
    return Scheduler(db, plugins=[ticker], load_entry_points=False, clock=clock, schedules=schedules)


@pytest.fixture
def scheduler(db: Database, clock: Clock, ticker: Ticker) -> Scheduler:
    scheduler = make(db, clock, ticker)
    for tenant in ("acme", "globex"):
        with scheduler.session(tenant, User(id="alice")) as session:
            session.workspaces.create(WorkspaceIn(name="Team"))
    return scheduler


def keys(db: Database) -> list[tuple[str, str | None]]:
    with db.system_session() as s:
        return [(job.tenant_id, job.key) for job in s.scalars(select(Job).order_by(Job.key))]


def test_the_slots_line_up_with_midnight_utc() -> None:
    assert slot_start(T0, timedelta(minutes=5)) == datetime(2027, 3, 1, 10, 0, tzinfo=UTC)
    assert slot_start(T0, timedelta(hours=1)) == datetime(2027, 3, 1, 10, 0, tzinfo=UTC)
    assert slot_start(T0, timedelta(days=1)) == datetime(2027, 3, 1, tzinfo=UTC)


@pytest.mark.parametrize("text", ["PT5M", "PT10M", "PT1H", "PT8H", "P1D"])
def test_every_that_fits(text: str) -> None:
    check_every(text)


@pytest.mark.parametrize("text", ["PT4M", "PT7M", "P2D", "P1M", "PT11M", "nonsense"])
def test_every_that_doesnt(text: str) -> None:
    with pytest.raises(ValueError):
        check_every(text)


def test_one_job_per_tenant_and_slot(scheduler: Scheduler, ticker: Ticker, clock: Clock) -> None:
    assert scheduler.run_due_jobs() == JobsRun(done=2, retried=0, failed=0)
    assert sorted(ticker.runs) == ["acme", "globex"]
    assert keys(scheduler.db) == [
        ("acme", "schedule:ticker.every:2027-03-01T10:00:00Z:acme"),
        ("globex", "schedule:ticker.every:2027-03-01T10:00:00Z:globex"),
    ]
    clock.now = T0 + timedelta(minutes=2)  # 10:04, the same slot
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)
    clock.now = T0 + timedelta(minutes=4)  # 10:06, the next
    assert scheduler.run_due_jobs() == JobsRun(done=2, retried=0, failed=0)


def test_a_missed_slot_isnt_queued(scheduler: Scheduler, ticker: Ticker, clock: Clock) -> None:
    scheduler.run_due_jobs()
    clock.now = datetime(2027, 3, 1, 11, 31, tzinfo=UTC)
    scheduler.run_due_jobs()
    slots = sorted({key.split(":")[2] + ":" + key.split(":")[3] for _, key in keys(scheduler.db) if key})
    assert slots == ["2027-03-01T10:00", "2027-03-01T11:30"]


def test_a_tenants_failure_retries_alone(scheduler: Scheduler, ticker: Ticker, clock: Clock) -> None:
    ticker.failing = {"acme"}
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=1, failed=0)
    clock.now += timedelta(minutes=1)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    assert sorted(ticker.runs) == ["acme", "globex"]


def test_a_schedule_whose_tenants_raise_holds_up_no_other(
    db: Database, clock: Clock, scheduler: Scheduler, caplog: pytest.LogCaptureFixture
) -> None:
    """Deferred finding 326: an installed plugin's broken `tenants` stopped every schedule after it, on every loop
    (overdue notices, carry-over, cleanup). It's logged with its schedule's name, once per slot, and tried again."""

    def broken(engine: Any) -> list[str]:
        raise RuntimeError("the plugin's own bug")

    class Broken(Ticker):
        OPEN_SCHEDULER_NAME = "broken"

        @hookimpl
        def job_kinds(self) -> list[JobKind]:
            return [JobKind("broken.tick", self.tick)]

        @hookimpl
        def schedules(self) -> list[Schedule]:
            return [Schedule("broken.every", "broken.tick", self.every, self.tenants)]

    ticker = Ticker()
    both = Scheduler(db, plugins=[Broken(tenants=broken), ticker], load_entry_points=False, clock=clock)
    assert list(both.schedules).index("broken.every") < list(both.schedules).index("ticker.every")
    assert both.run_due_jobs() == JobsRun(done=2, retried=0, failed=0)
    assert sorted(ticker.runs) == ["acme", "globex"]
    both.run_due_jobs()
    failures = [r for r in caplog.records if "broken.every" in r.getMessage()]
    assert len(failures) == 1 and failures[0].exc_info is not None


def test_no_job_runs_without_a_tenant(scheduler: Scheduler) -> None:
    scheduler.run_due_jobs()
    assert "" not in {tenant for tenant, _ in keys(scheduler.db)}


def test_a_schedule_picks_its_tenants(db: Database, clock: Clock) -> None:
    ticker = Ticker(tenants=lambda engine: ["only"])
    scheduler = make(db, clock, ticker)
    scheduler.run_due_jobs()
    assert ticker.runs == ["only"]


def test_switched_off_queues_nothing(db: Database, clock: Clock, ticker: Ticker, scheduler: Scheduler) -> None:
    off = make(db, clock, ticker, schedules=False)
    assert off.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)
    assert keys(db) == []


def test_two_workers_queue_a_slot_once(db: Database, clock: Clock, ticker: Ticker, scheduler: Scheduler) -> None:
    """Another process's scheduler, with its own memory of the slots it queued, finds the slot's jobs there."""
    other = make(db, clock, ticker)
    assert len(scheduler.queue_schedules(clock.now)) == 2
    assert other.queue_schedules(clock.now) == []
    assert len(keys(db)) == 2


@pytest.fixture
def second(db: Database) -> Iterator[Database]:
    database = Database(db.engine.url.render_as_string(hide_password=False))
    yield database
    database.engine.dispose()


def test_workers_racing_for_a_slot_queue_it_once(
    db: Database, second: Database, clock: Clock, ticker: Ticker, scheduler: Scheduler
) -> None:
    """Plan Review Focus 2: threads of two engines at once; on PostgreSQL, ON CONFLICT DO NOTHING."""
    racers = [make(database, clock, ticker) for database in (db, second, db, second)]
    barrier = threading.Barrier(len(racers))
    queued: list[int] = []
    errors: list[BaseException] = []

    def race(racer: Scheduler) -> None:
        try:
            barrier.wait()
            queued.append(len(racer.queue_schedules(clock.now)))
        except BaseException as error:
            errors.append(error)

    threads = [threading.Thread(target=race, args=(racer,)) for racer in racers]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert not errors
    assert sum(queued) == 2
    assert len(keys(db)) == 2


@pytest.mark.parametrize(
    ("every", "kind", "name", "message"),
    [
        ("PT7M", "ticker.tick", "ticker.every", "every"),
        ("PT5M", "ticker.other", "ticker.every", "job kind"),
        ("PT5M", "ticker.tick", "other.every", "ticker.<name>"),
    ],
)
def test_a_schedule_is_checked_when_its_plugin_loads(
    db: Database, every: str, kind: str, name: str, message: str
) -> None:
    class Wrong(Ticker):
        @hookimpl
        def schedules(self) -> list[Schedule]:
            return [Schedule(name, kind, every)]

    with pytest.raises(PluginError, match=message):
        Scheduler(db, plugins=[Wrong()], load_entry_points=False)
