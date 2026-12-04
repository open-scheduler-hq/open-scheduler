"""Plugins' job kinds (M4 spec §4.1): queued with `queue()` in the plugin's own write, run by the schedulers that have
the plugin and by no other, acting as the plugin, in lanes of the plugin's own."""

import math
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.plugins import EventHandler, Handling, JobKind, Retry, Running, hookimpl, queue
from open_scheduler.schemas import WorkspaceIn
from open_scheduler.service import JobsRun, Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job

from ..plugins.notes import NOTES, Note
from .build import book
from .conftest import ALICE
from .series_build import Clock, make_lab, week

MINUTE = timedelta(minutes=1)


class Tally:
    """A plugin with one job kind, which records what each attempt got, raises the next of `outcomes` (None: goes on),
    then creates a workspace through its session."""

    OPEN_SCHEDULER_NAME = "tally"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.runs: list[tuple[str, dict[str, Any], int, str]] = []
        self.outcomes: list[Exception | None] = []

    def count(self, running: Running) -> None:
        job, session = running.job, running.session
        self.runs.append((job.kind, job.payload, job.attempt, session.user.id))
        outcome = self.outcomes.pop(0) if self.outcomes else None
        if outcome is not None:
            raise outcome
        session.workspaces.create(WorkspaceIn(name=f"Tally {job.payload['n']}"))

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind("tally.count", self.count, retries=(MINUTE,))]


def _ignore(handling: Handling) -> None: ...


class Hearing:
    """A plugin with an event handler: `queue()` refuses its name, since the writes that append events queue it."""

    OPEN_SCHEDULER_NAME = "hearing"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [EventHandler("hearing.all", _ignore)]


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def tally() -> Tally:
    return Tally()


@pytest.fixture
def scheduler(db: Database, clock: Clock, tally: Tally) -> Scheduler:
    return Scheduler(db, plugins=[NOTES, tally], load_entry_points=False, clock=clock)


def stored(db: Database) -> list[Job]:
    """Every tenant's jobs: `os_job` is a system table."""
    with db.session("any") as s:
        return list(s.scalars(select(Job).order_by(Job.created_at, Job.id)))


def queue_tally(scheduler: Scheduler, n: int = 1, *, run_at: datetime | None = None) -> uuid.UUID:
    with scheduler.session("acme", ALICE) as session, session.write() as s:
        return queue(s, "tally.count", {"n": n}, run_at=run_at)


def test_a_plugins_job_runs_as_the_plugin_with_its_payload_and_attempt(
    scheduler: Scheduler, tally: Tally, clock: Clock
) -> None:
    job_id = queue_tally(scheduler)
    [job] = stored(scheduler.db)
    assert (job.id, job.tenant_id, job.kind, job.payload, job.lane) == (job_id, "acme", "tally.count", {"n": 1}, None)
    tally.outcomes = [Retry("not yet")]
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    clock.now += MINUTE  # the kind's retry, without jitter
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    assert tally.runs == [
        ("tally.count", {"n": 1}, 1, "plugin:tally"),
        ("tally.count", {"n": 1}, 2, "plugin:tally"),
    ]
    with scheduler.session("acme", ALICE) as session, session.read() as s:
        [created] = s.scalars(select(Event).where(Event.type == "workspace.created"))
    assert created.actor == "plugin:tally"  # its writes record the plugin on their events


def test_a_job_queued_for_later_waits_for_its_time(scheduler: Scheduler, tally: Tally, clock: Clock) -> None:
    queue_tally(scheduler, run_at=clock.now + timedelta(hours=1))
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)
    clock.now += timedelta(hours=1)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)


def test_a_reminder_runs_in_a_lane_of_the_plugins_own_and_adds_a_note(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as session:
        lab = make_lab(session)
        booking = book(session, lab.session, week(1), week(1, 11), lab.microscope).id
        with session.write() as s:
            queue(s, "notes.remind", {"booking_id": str(booking)})
    [job] = stored(scheduler.db)
    assert (job.kind, job.lane) == ("notes.remind", f"notes:{booking}")
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    with scheduler.session("acme", ALICE) as session, session.read() as s:
        [note] = s.scalars(select(Note))
    assert (note.booking_id, note.author, note.text) == (booking, "plugin:notes", "reminder")


def test_a_write_that_rolls_back_queues_nothing(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as session:
        with pytest.raises(RuntimeError), session.write() as s:
            queue(s, "tally.count", {"n": 1})
            raise RuntimeError("the plugin's write fails")
        with session.write(dry_run=True) as s:
            queue(s, "tally.count", {"n": 2})
    assert stored(scheduler.db) == []


def test_queue_works_in_a_write_only(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as session:
        with session.read() as s, pytest.raises(ValueError, match=r"session\.write\(\)"):
            queue(s, "tally.count", {"n": 1})
        with session.write() as s:
            pass
        with pytest.raises(ValueError, match=r"session\.write\(\)"):
            queue(s, "tally.count", {"n": 2})  # the write is over
    with scheduler.db.session("acme") as s, pytest.raises(ValueError, match=r"session\.write\(\)"):
        queue(s, "tally.count", {"n": 3})  # a session of the host's own
    assert stored(scheduler.db) == []


REFUSED_KINDS = {
    "tally.nothing": "unknown job kind",
    "webhook.delivery": "unknown job kind",  # the core's: only the library queues those
    "hearing.all": "event handler",
    "off.count": "unknown job kind",  # a switched-off plugin's
}


@pytest.mark.parametrize("kind", sorted(REFUSED_KINDS))
def test_queue_takes_the_job_kinds_of_active_plugins_only(db: Database, clock: Clock, kind: str) -> None:
    class Off(Tally):
        OPEN_SCHEDULER_NAME = "off"

        @hookimpl
        def job_kinds(self) -> list[JobKind]:
            return [JobKind("off.count", self.count)]

    scheduler = Scheduler(
        db, plugins=[Tally(), Hearing(), Off()], disabled_plugins=("off",), load_entry_points=False, clock=clock
    )
    message = REFUSED_KINDS[kind]
    with scheduler.session("acme", ALICE) as session, session.write() as s, pytest.raises(ValueError, match=message):
        queue(s, kind, {})
    assert stored(db) == []


@pytest.mark.parametrize(
    "payload",
    [
        {"at": datetime(2027, 1, 4, tzinfo=UTC)},
        {"id": uuid.UUID(int=1)},
        {1: "a key that isn't a string"},
        {"n": math.nan},
        {"pair": (1, 2)},
        ["not", "an", "object"],
    ],
    ids=["datetime", "uuid", "int key", "nan", "tuple", "list"],
)
def test_a_payload_is_a_json_object(scheduler: Scheduler, payload: Any) -> None:
    with scheduler.session("acme", ALICE) as session, session.write() as s, pytest.raises(TypeError, match="JSON"):
        queue(s, "tally.count", payload)
    assert stored(scheduler.db) == []


def test_a_scheduler_runs_only_its_own_plugins_kinds(db: Database, clock: Clock, tally: Tally) -> None:
    """Two schedulers on one database, as an API process and a worker may be: the one without the plugin never claims
    its jobs, which wait for the one with it."""
    with_tally = Scheduler(db, plugins=[tally], load_entry_points=False, clock=clock)
    without = Scheduler(db, load_entry_points=False, clock=clock)
    assert "tally.count" in with_tally.kinds
    assert "tally.count" not in without.kinds
    assert "webhook.delivery" in without.kinds
    queue_tally(with_tally)
    assert without.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)
    [job] = stored(db)
    assert (job.status, job.attempts) == ("queued", 0)
    assert with_tally.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    assert [run[2] for run in tally.runs] == [1]
