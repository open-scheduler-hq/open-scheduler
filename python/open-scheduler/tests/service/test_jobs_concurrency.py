"""Workers on one database never run a job at the same time, and every job runs once (M3 spec §7.1; plan Review
Focus 1). Two `Database`s stand for two processes' engines, with several threads each. On PostgreSQL this tests the
claim's FOR UPDATE SKIP LOCKED; on SQLite, its BEGIN IMMEDIATE."""

import threading
import time
import uuid
from collections import Counter
from collections.abc import Callable, Iterator
from datetime import UTC, datetime

import pytest
from sqlalchemy import text

from open_scheduler.hooks import User
from open_scheduler.plugins import Plugins
from open_scheduler.service import JobsRun, Scheduler, jobs
from open_scheduler.service.context import Context
from open_scheduler.storage import Database

T0 = datetime(2026, 12, 3, 9, tzinfo=UTC)
KIND = "test.concurrency"


@pytest.fixture
def other(db: Database) -> Iterator[Database]:
    """The same database through an engine of its own, as another process has it."""
    database = Database(db.engine.url.render_as_string(hide_password=False))
    yield database
    database.engine.dispose()


@pytest.fixture
def ran(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    ran: list[int] = []
    lock = threading.Lock()

    def record(running: jobs.Running) -> None:
        time.sleep(0.002)  # long enough for the other workers to try for the same job
        with lock:
            ran.append(running.job.payload["n"])

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(record))
    return ran


def queue_many(db: Database, count: int) -> set[uuid.UUID]:
    ctx = Context(db, "acme", User(id="alice"), None, Plugins((), load_entry_points=False), lambda: T0)
    with ctx.write() as s:
        queued = [jobs.queue(s, KIND, {"n": n}, now=T0) for n in range(count)]
    return {job.id for job in queued}


def at_once(*work: Callable[[], None]) -> None:
    """Run each function in a thread of its own, all starting together; re-raise the first error."""
    barrier = threading.Barrier(len(work))
    errors: list[BaseException] = []

    def start(function: Callable[[], None]) -> None:
        try:
            barrier.wait()
            function()
        except BaseException as error:
            errors.append(error)

    threads = [threading.Thread(target=start, args=(function,)) for function in work]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=120)
    assert not any(thread.is_alive() for thread in threads)
    if errors:
        raise errors[0]


def test_claims_at_once_never_share_a_job(db: Database, other: Database, ran: list[int]) -> None:
    queued = queue_many(db, 120)
    claimed: list[uuid.UUID] = []
    lock = threading.Lock()

    def claimer(database: Database) -> Callable[[], None]:
        def claim() -> None:
            while got := jobs.claim(database, T0, limit=5, kinds=jobs.KINDS, lease=jobs.LEASE):
                with lock:
                    claimed.extend(job.id for job in got)

        return claim

    at_once(*(claimer(database) for database in (db, other) for _ in range(3)))
    assert Counter(claimed) == Counter(queued)  # each job claimed once


def test_two_schedulers_running_due_jobs_at_once_run_each_job_once(
    db: Database, other: Database, ran: list[int]
) -> None:
    queue_many(db, 40)
    schedulers = [Scheduler(database, load_entry_points=False, clock=lambda: T0) for database in (db, other)]
    results: list[JobsRun] = []

    def runner(scheduler: Scheduler) -> Callable[[], None]:
        return lambda: results.append(scheduler.run_due_jobs())

    at_once(*(runner(scheduler) for scheduler in schedulers for _ in range(2)))
    assert sorted(ran) == list(range(40))
    assert sum(result.done for result in results) == 40
    assert sum(result.retried + result.failed for result in results) == 0


def test_workers_at_once_never_run_two_jobs_of_a_lane_together(
    db: Database, other: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Jobs in one lane (a webhook's deliveries) run one at a time, also when workers in two processes claim at
    once."""
    lock = threading.Lock()
    running = Counter[str]()
    overlapped: list[str] = []
    ran: list[int] = []

    def record(job: jobs.Running) -> None:
        lane = job.job.payload["lane"]
        with lock:
            running[lane] += 1
            if running[lane] > 1:
                overlapped.append(lane)
        time.sleep(0.002)  # long enough for the other workers to claim meanwhile
        with lock:
            running[lane] -= 1
            ran.append(job.job.payload["n"])

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(record, lane=lambda payload: payload["lane"]))
    ctx = Context(db, "acme", User(id="alice"), None, Plugins((), load_entry_points=False), lambda: T0)
    with ctx.write() as s:
        for n in range(60):
            jobs.queue(s, KIND, {"n": n, "lane": f"lane-{n % 3}"}, now=T0)
    schedulers = [Scheduler(database, load_entry_points=False, clock=lambda: T0) for database in (db, other)]

    def runner(scheduler: Scheduler) -> Callable[[], None]:
        def run() -> None:
            scheduler.run_due_jobs()

        return run

    at_once(*(runner(scheduler) for scheduler in schedulers for _ in range(3)))
    assert overlapped == []
    assert sorted(ran) == list(range(60))


def test_workers_at_once_never_run_more_of_a_kind_than_its_limit(
    db: Database, other: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`max_running` holds across workers in two processes that claim at once, and every job still runs once."""
    lock = threading.Lock()
    running = 0
    most = 0
    ran: list[int] = []

    def record(job: jobs.Running) -> None:
        nonlocal running, most
        with lock:
            running += 1
            most = max(most, running)
        time.sleep(0.01)  # long enough for the other workers to claim meanwhile
        with lock:
            running -= 1
            ran.append(job.job.payload["n"])

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(record, max_running=2))
    queue_many(db, 60)
    schedulers = [Scheduler(database, load_entry_points=False, clock=lambda: T0) for database in (db, other)]

    def runner(scheduler: Scheduler) -> Callable[[], None]:
        def run() -> None:
            while len(ran) < 60:  # a worker that finds both places taken looks again
                scheduler.run_due_jobs()

        return run

    at_once(*(runner(scheduler) for scheduler in schedulers for _ in range(3)))
    assert 1 <= most <= 2
    assert sorted(ran) == list(range(60))


@pytest.mark.postgres
def test_a_held_limits_lock_holds_up_only_the_limited_kinds(
    db: Database, other: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A claim that hangs in another process while it holds the limits' lock: the rest, such as email, still runs."""
    if db.dialect_name != "postgresql":
        pytest.skip("SQLite's claims run one at a time")
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(lambda job: None, max_running=1))
    monkeypatch.setitem(jobs.KINDS, "test.free", jobs.Kind(lambda job: None))
    queue_many(db, 1)
    ctx = Context(db, "acme", User(id="alice"), None, Plugins((), load_entry_points=False), lambda: T0)
    with ctx.write() as s:
        jobs.queue(s, "test.free", {}, now=T0)
    claimed: list[str] = []

    def claim() -> None:
        found = jobs.claim(db, T0, limit=10, kinds=[KIND, "test.free"], limits={KIND: 1})
        claimed.extend(job.kind for job in found)

    with other.engine.connect() as holding:
        holding.execute(text("SELECT pg_advisory_xact_lock(hashtext('open_scheduler.job_limits'))"))
        claiming = threading.Thread(target=claim, daemon=True)
        claiming.start()
        claiming.join(5)
        before = list(claimed)
        holding.rollback()
    claiming.join(5)
    assert before == ["test.free"]
    claim()
    assert claimed == ["test.free", KIND]
