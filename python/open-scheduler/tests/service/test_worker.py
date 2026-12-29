"""The worker (M3 spec §7.2): a claiming thread and a pool that runs the due jobs, woken by its own process's commits
and checking every few seconds for the rest, surviving jobs that raise and a database that's briefly gone, stopping
after the jobs it runs, and pruning at start.

Earlier tests of the process may have left workers of other databases running, such as the guides' examples. So what
a test puts in place of `jobs.claim` or `Worker._claim` is for its own scheduler alone, and `said` leaves out what the
others log."""

import asyncio
import logging
import signal
import sys
import threading
import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

import open_scheduler.storage.db as storage
from open_scheduler.hooks import User
from open_scheduler.ids import uuid7
from open_scheduler.plugins import Plugins
from open_scheduler.schemas import WebhookIn, WorkspaceIn
from open_scheduler.service import Scheduler, jobs, worker
from open_scheduler.service.context import Context
from open_scheduler.stopping import stops_raise
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job, WebhookAttempt

KIND = "test.worker"
ALICE = User(id="alice")
LONG = timedelta(seconds=60)  # a poll too slow to explain a quick run

Said = Callable[[], list[logging.LogRecord]]


def eventually(check: Callable[[], bool], timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


class Kind:
    """The test kind: records the payloads it ran; a payload may ask it to raise or to wait for `release`."""

    def __init__(self) -> None:
        self.ran: list[dict[str, Any]] = []
        self.started = threading.Event()
        self.release = threading.Event()

    def __call__(self, running: jobs.Running) -> None:
        payload = running.job.payload
        if payload.get("block"):
            self.started.set()
            assert self.release.wait(10)
        if payload.get("raise"):
            raise RuntimeError("the job broke")
        self.ran.append(payload)


@pytest.fixture
def kind(monkeypatch: pytest.MonkeyPatch) -> Kind:
    kind = Kind()
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(kind))
    return kind


@pytest.fixture
def scheduler(db: Database) -> Iterator[Scheduler]:
    scheduler = Scheduler(db, load_entry_points=False)
    yield scheduler
    scheduler.stop_worker(timeout=10)


@pytest.fixture
def said(caplog: pytest.LogCaptureFixture) -> Said:
    """What was logged during the test, less what the workers that ran before it log."""
    others = {thread.ident for thread in threads()}
    return lambda: [record for record in caplog.records if record.thread not in others]


def queue(db: Database, **payload: Any) -> None:
    ctx = Context(db, "acme", ALICE, None, Plugins((), load_entry_points=False))
    with ctx.write() as s:
        jobs.queue(s, KIND, payload, now=ctx.now())


def threads() -> set[threading.Thread]:
    """The workers' threads that run: the claiming loops and the jobs'."""
    return {thread for thread in threading.enumerate() if thread.name.startswith("open-scheduler-")}


def serves(its: worker.Worker, scheduler: Scheduler) -> bool:
    return its._scheduler is scheduler  # pyright: ignore[reportPrivateUsage]


def statuses(db: Database) -> list[str]:
    with db.session("any") as s:
        return list(s.scalars(select(Job.status).order_by(Job.created_at)))


def job_names(db: Database) -> list[str]:
    """Each job as the worker's log names it: its kind and id."""
    with db.session("any") as s:
        return [f"{job.kind} {job.id}" for job in s.scalars(select(Job).order_by(Job.created_at))]


def test_the_worker_runs_a_job_as_soon_as_a_write_here_queues_it(scheduler: Scheduler, kind: Kind) -> None:
    scheduler.start_worker(poll_every=LONG)
    assert scheduler.worker_running
    time.sleep(0.2)  # the worker's first look found nothing; now it waits for a wake or its minute
    queue(scheduler.db, n=1)
    eventually(lambda: kind.ran == [{"n": 1}], timeout=3)
    eventually(lambda: statuses(scheduler.db) == ["done"])


def test_the_worker_finds_the_jobs_other_processes_queue_when_it_checks(
    scheduler: Scheduler, kind: Kind, db: Database
) -> None:
    other = Database(db.engine.url.render_as_string(hide_password=False))  # another process's engine: no wake here
    try:
        scheduler.start_worker(poll_every=timedelta(milliseconds=200))
        queue(other, n=1)
        eventually(lambda: kind.ran == [{"n": 1}], timeout=3)
    finally:
        other.engine.dispose()


def test_a_job_that_raises_leaves_the_worker_running(scheduler: Scheduler, kind: Kind) -> None:
    scheduler.start_worker(poll_every=LONG)
    queue(scheduler.db, n=1, **{"raise": True})
    eventually(lambda: statuses(scheduler.db) == ["failed"])  # its kind has no retries
    queue(scheduler.db, n=2)
    eventually(lambda: kind.ran == [{"n": 2}])
    assert scheduler.worker_running


def test_the_worker_outlives_a_database_that_is_briefly_gone(
    scheduler: Scheduler, kind: Kind, monkeypatch: pytest.MonkeyPatch, said: Said
) -> None:
    claim = jobs.claim
    failures = [OperationalError("SELECT", {}, Exception("the server went away"))] * 3

    def flaky(db: Database, *args: Any, **options: Any) -> list[jobs.Claimed]:
        if db is scheduler.db and failures:
            raise failures.pop()
        return claim(db, *args, **options)

    monkeypatch.setattr(jobs, "claim", flaky)
    queue(scheduler.db, n=1)
    scheduler.start_worker(poll_every=timedelta(milliseconds=50))
    eventually(lambda: kind.ran == [{"n": 1}])
    lines = [r for r in said() if r.levelno >= logging.WARNING and "could not claim jobs" in r.getMessage()]
    assert len(lines) == 1  # the first failure in a row; the rest go to debug


# --- while another write holds SQLite ---------------------------------------------------------------------------------


@pytest.fixture
def hasty(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    """SQLite, whose writes wait for each other a moment only, not half a minute."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 50)
    monkeypatch.setattr(jobs, "RECORD_AGAIN", timedelta(milliseconds=20))


def test_a_busy_database_is_one_line_in_the_log(
    hasty: None,
    scheduler: Scheduler,
    kind: Kind,
    caplog: pytest.LogCaptureFixture,
    said: Said,
) -> None:
    """It's no fault: a large import holds the one write lock for a minute or two, and the jobs wait for it."""
    queue(scheduler.db, n=1)
    with caplog.at_level(logging.INFO, logger="open_scheduler"):
        with scheduler.db.system_write():
            scheduler.start_worker(poll_every=timedelta(milliseconds=30))
            time.sleep(0.6)  # several cycles, each refused
            assert kind.ran == []
        eventually(lambda: statuses(scheduler.db) == ["done"])
    lines = [r for r in said() if r.levelno >= logging.WARNING]
    assert [r.exc_info for r in lines] == [None] * len(lines), caplog.text
    assert sum("could not claim jobs" in r.getMessage() for r in lines) == 1
    assert all("another write holds the database" in r.getMessage() for r in lines)


def hold_for(db: Database, seconds: float) -> threading.Thread:
    """Another write that holds SQLite's lock from now on, for `seconds`."""
    began = threading.Event()

    def write() -> None:
        with db.system_write(wait=5):
            began.set()
            time.sleep(seconds)

    holder = threading.Thread(target=write)
    holder.start()
    assert began.wait(5)
    return holder


def test_a_job_that_did_its_work_is_recorded_once_the_database_is_free(
    hasty: None,
    scheduler: Scheduler,
    monkeypatch: pytest.MonkeyPatch,
    said: Said,
) -> None:
    """Its email went: were its outcome lost, it would run again after its lease, and the email go out twice."""
    ran: list[int] = []
    holders: list[threading.Thread] = []

    def send(running: jobs.Running) -> None:
        ran.append(running.job.attempt)
        holders.append(hold_for(running.ctx.db, 0.5))  # ten times as long as a write waits

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(send))
    queue(scheduler.db, n=1)
    assert scheduler.run_due_jobs().done == 1
    holders[0].join()
    assert ran == [1] and statuses(scheduler.db) == ["done"]
    assert not any(record.exc_info for record in said())


def test_a_job_whose_own_write_is_refused_runs_again(
    hasty: None,
    scheduler: Scheduler,
    monkeypatch: pytest.MonkeyPatch,
    said: Said,
) -> None:
    """Of a kind without retries, such as the products' reminders."""
    monkeypatch.setattr(jobs, "BUSY_AGAIN", timedelta(milliseconds=50), raising=False)
    ran: list[int] = []
    holders: list[threading.Thread] = []

    def work(running: jobs.Running) -> None:
        if not holders:
            holders.append(hold_for(running.ctx.db, 0.3))
        with running.ctx.write():
            ran.append(running.job.attempt)

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(work))
    queue(scheduler.db, n=1)
    scheduler.start_worker(threads=1, poll_every=timedelta(milliseconds=30))
    eventually(lambda: statuses(scheduler.db) in (["done"], ["failed"]))
    holders[0].join()
    assert ran == [1] and statuses(scheduler.db) == ["done"]
    assert not any(record.exc_info for record in said())


def test_a_job_whose_outcome_never_finds_the_database_free_is_given_up(
    hasty: None, scheduler: Scheduler, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(jobs, "RECORD_FOR", timedelta(milliseconds=200))
    holders: list[threading.Thread] = []

    def send(running: jobs.Running) -> None:
        holders.append(hold_for(running.ctx.db, 1.0))

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(send))
    queue(scheduler.db, n=1)
    scheduler.start_worker(threads=1, poll_every=LONG)
    eventually(lambda: "could not record how job" in caplog.text)
    holders[0].join()
    assert statuses(scheduler.db) == ["running"]  # until its lease runs out
    assert scheduler.worker_running


class Stopped(BaseException):
    """A BaseException of a job's own, as some libraries define them."""


@pytest.mark.parametrize(
    "error",
    [SystemExit(3), asyncio.CancelledError(), KeyboardInterrupt(), GeneratorExit(), Stopped()],
    ids=["SystemExit", "CancelledError", "KeyboardInterrupt", "GeneratorExit", "own"],
)
def test_a_job_raising_a_base_exception_fails_its_attempt_and_the_worker_goes_on(
    scheduler: Scheduler, monkeypatch: pytest.MonkeyPatch, error: BaseException
) -> None:
    """M4 spec §4.3 (M3 minor M1): anything a job raises costs an attempt, never a pool thread. Not even
    KeyboardInterrupt, which in a pool thread can only come from the job itself (a signal goes to the main thread)."""
    attempts: list[int] = []

    def raises_once(running: jobs.Running) -> None:
        attempts.append(running.job.attempt)
        if running.job.attempt == 1:
            raise error

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(raises_once, retries=(timedelta(0),)))
    scheduler.start_worker(threads=1, poll_every=timedelta(milliseconds=50))
    queue(scheduler.db, n=1)
    eventually(lambda: statuses(scheduler.db) == ["done"])
    assert attempts == [1, 2]
    queue(scheduler.db, n=2)  # the one pool thread still runs jobs
    eventually(lambda: statuses(scheduler.db) == ["done", "done"])
    assert scheduler.worker_running


def test_run_due_jobs_counts_a_base_exception_as_a_failed_attempt_but_stops_at_ctrl_c(
    scheduler: Scheduler, monkeypatch: pytest.MonkeyPatch
) -> None:
    """In the calling thread too, a job's BaseException costs the attempt; only KeyboardInterrupt on the main thread,
    Ctrl+C in a script, ends the call, and that job runs again once its lease runs out."""
    raised: list[BaseException] = [asyncio.CancelledError(), KeyboardInterrupt()]

    def raises(running: jobs.Running) -> None:
        raise raised.pop(0)

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(raises, retries=(LONG,)))
    queue(scheduler.db, n=1)
    assert scheduler.run_due_jobs() == jobs.JobsRun(done=0, retried=1, failed=0)
    assert statuses(scheduler.db) == ["queued"]
    queue(scheduler.db, n=2)
    with pytest.raises(KeyboardInterrupt):
        scheduler.run_due_jobs()
    assert statuses(scheduler.db) == ["queued", "running"]


def test_the_claiming_loop_outlives_an_error_in_a_cycle(
    scheduler: Scheduler, kind: Kind, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """M3 minor M9: an unexpected error in a cycle is logged, and the loop goes on after `RECOVER_AFTER`."""
    monkeypatch.setattr(worker, "RECOVER_AFTER", timedelta(milliseconds=50))
    claim = worker.Worker._claim  # pyright: ignore[reportPrivateUsage]
    failures = [RuntimeError("a bug in the cycle")]

    def flaky(self: worker.Worker) -> None:
        if serves(self, scheduler) and failures:
            raise failures.pop()
        claim(self)

    monkeypatch.setattr(worker.Worker, "_claim", flaky)
    queue(scheduler.db, n=1)
    scheduler.start_worker(poll_every=LONG)
    eventually(lambda: kind.ran == [{"n": 1}])
    assert "a bug in the cycle" in caplog.text
    assert scheduler.worker_running


def test_a_base_exception_ends_the_claiming_loop_and_a_new_worker_can_start(
    scheduler: Scheduler, kind: Kind, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """`worker_running` is True only while the loop runs (M4 spec §4.3), and the end is logged (a thread's SystemExit
    is otherwise silent); `start_worker` replaces a worker whose loop ended."""
    claim = worker.Worker._claim  # pyright: ignore[reportPrivateUsage]
    exits = [SystemExit(1)]

    def exit_once(self: worker.Worker) -> None:
        if serves(self, scheduler) and exits:
            raise exits.pop()
        claim(self)

    monkeypatch.setattr(worker.Worker, "_claim", exit_once)
    scheduler.start_worker(poll_every=LONG)
    eventually(lambda: not scheduler.worker_running)
    eventually(lambda: "the worker stopped claiming jobs" in caplog.text)  # logged as the thread ends, just after
    scheduler.start_worker(poll_every=timedelta(milliseconds=50))
    assert scheduler.worker_running
    queue(scheduler.db, n=1)
    eventually(lambda: kind.ran == [{"n": 1}])


def test_maintenance_fails_the_jobs_no_worker_has_known_for_30_days(db: Database, kind: Kind) -> None:
    """M4 spec §4.3: a kind no worker knows fails after 30 days due; a known kind's old job runs."""
    now = datetime(2026, 12, 3, 9, tzinfo=UTC)
    with db.session("any") as s:
        for job_kind, age in (("ghost.x", 31), ("ghost.y", 29), (KIND, 31)):
            s.add(
                Job(
                    tenant_id="acme",
                    kind=job_kind,
                    payload={"age": age},
                    run_at=now - timedelta(days=age),
                    status="queued",
                    attempts=0,
                    created_at=now - timedelta(days=age),
                )
            )
        s.commit()
    scheduler = Scheduler(db, load_entry_points=False, clock=lambda: now)
    try:
        scheduler.start_worker(poll_every=LONG)
        eventually(lambda: kind.ran == [{"age": 31}])

        def settled() -> dict[str, str]:
            with db.session("any") as s:
                return {job.kind: job.status for job in s.scalars(select(Job))}

        eventually(lambda: settled() == {"ghost.x": "failed", "ghost.y": "queued", KIND: "done"})
    finally:
        scheduler.stop_worker()


def test_stop_waits_for_the_running_jobs_and_claims_nothing_more(scheduler: Scheduler, kind: Kind) -> None:
    scheduler.start_worker(poll_every=timedelta(milliseconds=50))
    queue(scheduler.db, n=1, block=True)
    assert kind.started.wait(5)
    assert scheduler.stop_worker(timeout=0.1) is False  # the job still runs
    assert not scheduler.worker_running
    kind.release.set()
    eventually(lambda: statuses(scheduler.db) == ["done"])
    queue(scheduler.db, n=2)
    time.sleep(0.3)
    assert statuses(scheduler.db) == ["done", "queued"]  # a stopped worker claims nothing
    assert scheduler.stop_worker() is True  # none runs


def test_a_stop_that_leaves_a_running_job_names_it(
    scheduler: Scheduler, kind: Kind, caplog: pytest.LogCaptureFixture
) -> None:
    scheduler.start_worker(poll_every=timedelta(milliseconds=50))
    queue(scheduler.db, n=1, block=True)
    assert kind.started.wait(5)
    assert scheduler.stop_worker(timeout=0.1) is False
    kind.release.set()
    [said] = [record for record in caplog.records if "still ran" in record.message]
    assert said.levelname == "WARNING"
    assert f"1 of its jobs still ran: {job_names(scheduler.db)[0]};" in said.message
    assert "within 5 minutes" in said.message


@pytest.mark.skipif(sys.platform == "win32", reason="no signal can be sent to one thread there")
def test_a_second_stop_names_the_jobs_it_no_longer_waits_for(
    scheduler: Scheduler, kind: Kind, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO")
    main = threading.main_thread().ident
    assert main is not None

    def stop_twice() -> None:
        assert kind.started.wait(5)
        signal.pthread_kill(main, signal.SIGINT)
        eventually(lambda: "waits for the jobs it runs" in caplog.text)
        signal.pthread_kill(main, signal.SIGINT)

    queue(scheduler.db, n=1, block=True)
    try:
        with pytest.raises(KeyboardInterrupt), stops_raise():  # as the commands take their stops
            threading.Thread(target=stop_twice, daemon=True).start()
            scheduler.run_worker(poll_every=LONG, drain=20)
    finally:
        kind.release.set()
    assert f"1 of its jobs still ran: {job_names(scheduler.db)[0]};" in caplog.text
    assert scheduler.worker_left_jobs


def test_stop_returns_once_the_running_jobs_finish(
    scheduler: Scheduler, kind: Kind, caplog: pytest.LogCaptureFixture
) -> None:
    scheduler.start_worker(poll_every=timedelta(milliseconds=50))
    queue(scheduler.db, n=1, block=True)
    assert kind.started.wait(5)
    threading.Timer(0.2, kind.release.set).start()
    assert scheduler.stop_worker(timeout=10) is True
    assert statuses(scheduler.db) == ["done"]
    assert "still ran" not in caplog.text


def test_the_worker_prunes_events_jobs_and_attempts_when_it_starts(db: Database, kind: Kind) -> None:
    now = datetime(2026, 12, 3, 9, tzinfo=UTC)
    earlier = Scheduler(db, load_entry_points=False, clock=lambda: now - timedelta(days=40))
    with earlier.session("acme", ALICE) as s:
        s.workspaces.create(WorkspaceIn(name="Old"))  # an event 40 days old
        hook = s.webhooks.create(WebhookIn(url="https://hooks.example.com/in", events=["booking.*"]))
    with db.session("any") as s:
        s.add(
            Job(tenant_id="acme", kind=KIND, payload={}, run_at=now, status="done", finished_at=now - timedelta(days=8))
        )
        s.commit()
    with db.session("acme") as s:
        for age in (timedelta(days=31), timedelta(days=1)):
            s.add(
                WebhookAttempt(
                    id=uuid7(),
                    webhook_id=hook.id,
                    message_id=uuid7(),
                    type="booking.created",
                    attempt=1,
                    attempted_at=now - age,
                    duration_ms=5,
                    status_code=200,
                    response="ok",
                    succeeded=True,
                    private=False,
                )
            )
        s.commit()
    scheduler = Scheduler(db, load_entry_points=False, clock=lambda: now)
    try:
        scheduler.start_worker(poll_every=LONG)

        def pruned() -> bool:
            with db.session("acme") as s:
                attempts = [a.attempted_at for a in s.scalars(select(WebhookAttempt))]
                return (
                    s.scalars(select(Event)).first() is None
                    and statuses(db) == []
                    and attempts == [now - timedelta(days=1)]
                )

        eventually(pruned)
    finally:
        scheduler.stop_worker()


def test_run_worker_keeps_the_calling_thread_until_stopped(scheduler: Scheduler, kind: Kind) -> None:
    caller = threading.Thread(target=lambda: scheduler.run_worker(poll_every=timedelta(milliseconds=50)))
    caller.start()
    eventually(lambda: scheduler.worker_running)
    with pytest.raises(RuntimeError, match="already runs"):
        scheduler.run_worker()
    scheduler.start_worker()  # one runs already: nothing happens
    queue(scheduler.db, n=1)
    eventually(lambda: kind.ran == [{"n": 1}])
    assert scheduler.stop_worker(timeout=5) is True
    caller.join(5)
    assert not caller.is_alive()
    assert not scheduler.worker_running


def test_run_worker_stops_on_keyboard_interrupt_after_its_running_jobs(
    scheduler: Scheduler, kind: Kind, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Also one that something in the claiming loop raises: the worker stops claiming and waits for the jobs it runs."""
    claim = jobs.claim
    interrupted = threading.Event()

    def claim_then_interrupt(db: Database, *args: Any, **options: Any) -> list[jobs.Claimed]:
        if db is scheduler.db and kind.started.is_set() and not interrupted.is_set():
            interrupted.set()
            threading.Timer(0.2, kind.release.set).start()
            raise KeyboardInterrupt
        return claim(db, *args, **options)

    monkeypatch.setattr(jobs, "claim", claim_then_interrupt)
    queue(scheduler.db, n=1, block=True)
    scheduler.run_worker(poll_every=timedelta(milliseconds=20))  # returns once the job finished
    assert interrupted.is_set()
    assert statuses(scheduler.db) == ["done"]
    assert not scheduler.worker_running


def stop_as_it_claims(
    monkeypatch: pytest.MonkeyPatch, scheduler: Scheduler, stop: signal.Signals
) -> list[signal.Signals]:
    """Once a claim of the scheduler's has taken a job, before the pool has it, `stop` is sent to the main thread;
    empty once it was."""
    claim = jobs.claim
    stops = [stop]

    def claim_then_stop(db: Database, *args: Any, **options: Any) -> list[jobs.Claimed]:
        claimed = claim(db, *args, **options)
        if db is scheduler.db and claimed and stops:
            main = threading.main_thread().ident
            assert main is not None
            signal.pthread_kill(main, stops.pop())
        return claimed

    monkeypatch.setattr(jobs, "claim", claim_then_stop)
    return stops


@pytest.mark.skipif(sys.platform == "win32", reason="no signal can be sent to one thread there")
def test_a_stop_leaves_the_claim_under_way_alone(
    scheduler: Scheduler, kind: Kind, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ctrl+C (and SIGTERM, which `open-scheduler worker` turns into the same) lands in the main thread, which only
    waits. In the claiming loop it left jobs just claimed unrun until their lease ran out, 5 minutes later."""
    stops = stop_as_it_claims(monkeypatch, scheduler, signal.SIGINT)
    queue(scheduler.db, n=1)
    before = signal.signal(signal.SIGINT, signal.default_int_handler)  # a shell's background job starts with it ignored
    try:
        assert scheduler.run_worker(poll_every=LONG, drain=5) is True
    finally:
        signal.signal(signal.SIGINT, before)
    assert not stops
    assert kind.ran == [{"n": 1}]
    assert statuses(scheduler.db) == ["done"]
    assert not scheduler.worker_running


@pytest.mark.skipif(sys.platform == "win32", reason="no signal can be sent to one thread there")
def test_a_host_that_exits_at_a_signal_leaves_no_worker_behind(
    scheduler: Scheduler, kind: Kind, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A host's own handler may call `sys.exit()`, which comes out of `run_worker`. Were the process to go on, its loop
    would go on claiming, unseen: `worker_running` is False, and another `run_worker()` would start a second."""
    stops = stop_as_it_claims(monkeypatch, scheduler, signal.SIGTERM)
    before = threads()

    def leave(signum: int, frame: object) -> None:
        sys.exit(7)

    queue(scheduler.db, n=1)
    handler = signal.signal(signal.SIGTERM, leave)
    try:
        with pytest.raises(SystemExit) as left:
            scheduler.run_worker(poll_every=LONG)
    finally:
        signal.signal(signal.SIGTERM, handler)
    assert left.value.code == 7 and not stops
    eventually(lambda: threads() <= before)
    assert kind.ran == [{"n": 1}]  # what it had claimed ran first
    assert not scheduler.worker_running


def test_a_stop_in_pythons_own_lock_code_is_a_stop_too(
    scheduler: Scheduler, kind: Kind, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A signal's exception may come just before a thread that waited takes its lock back, as when it has started
    another thread. Python then gives a lock back that it doesn't have, and a RuntimeError hides the interrupt."""
    wait = threading.Event.wait
    interrupts = [KeyboardInterrupt()]

    def interrupted(self: threading.Event, timeout: float | None = None) -> bool:
        if interrupts and threading.current_thread() is threading.main_thread():
            lock = threading.Lock()
            with lock:
                lock.release()
                raise interrupts.pop()
        return wait(self, timeout)

    before = threads()
    monkeypatch.setattr(threading.Event, "wait", interrupted)
    assert scheduler.run_worker(poll_every=LONG) is True
    assert not interrupts
    assert not scheduler.worker_running
    eventually(lambda: threads() <= before)


def test_what_ends_the_claiming_loop_comes_out_of_run_worker(
    scheduler: Scheduler, monkeypatch: pytest.MonkeyPatch
) -> None:
    claim = worker.Worker._claim  # pyright: ignore[reportPrivateUsage]

    def leave(self: worker.Worker) -> None:
        if serves(self, scheduler):
            raise SystemExit(3)
        claim(self)

    monkeypatch.setattr(worker.Worker, "_claim", leave)
    with pytest.raises(SystemExit) as left:
        scheduler.run_worker(poll_every=LONG)
    assert left.value.code == 3
    assert not scheduler.worker_running
