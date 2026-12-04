"""Plugins' event handlers (M4 spec §4.2): one job per event and handler that hears it, queued in the write that appends
the event; private events only with `include_private`, and complete; a plugin never hears its own writes; a handler's
events in the log's order; failures retried with the same event, holding up no other handler; a pruned event fails its
jobs without running them."""

from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta

import pytest
from sqlalchemy import select

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Conflict
from open_scheduler.plugins import EventHandler, Handling, JobKind, Running, hookimpl, queue
from open_scheduler.schemas import BookingIn, EventOut, WorkspaceIn
from open_scheduler.service import JobsRun, Scheduler, jobs
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job

from ..plugins.notes import NOTES, Note
from .build import alloc, book, booking_type, workspace
from .conftest import ALICE
from .series_build import Clock, make_lab, sessions, week

MINUTE = timedelta(minutes=1)
NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True)


@dataclass(frozen=True)
class Heard:
    handler: str
    event: EventOut
    attempt: int
    acting_as: str  # the user the handler's session acts as


class Recorder:
    """A plugin whose handlers record what they hear: `recorder.all` (every event), `recorder.private` (every event,
    private ones included) and `recorder.broken` (workspaces' events; it always raises); with the job kind
    `recorder.make`, which creates a workspace through its session."""

    OPEN_SCHEDULER_NAME = "recorder"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.heard: list[Heard] = []

    def of(self, handler: str) -> list[Heard]:
        return [heard for heard in self.heard if heard.handler == handler]

    def _hearing(self, name: str, *, breaks: bool = False) -> Callable[[Handling], None]:
        def run(handling: Handling) -> None:
            self.heard.append(Heard(name, handling.event, handling.attempt, handling.session.user.id))
            if breaks:
                raise RuntimeError(f"{name} broke")

        return run

    @staticmethod
    def _make(running: Running) -> None:
        running.session.workspaces.create(WorkspaceIn(name=running.job.payload["name"]))

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        once = {"retries": (MINUTE,), "jitter": 0.0}
        return [
            EventHandler("recorder.all", self._hearing("recorder.all"), **once),  # pyright: ignore[reportArgumentType]
            EventHandler(
                "recorder.private",
                self._hearing("recorder.private"),
                include_private=True,
                **once,  # pyright: ignore[reportArgumentType]
            ),
            EventHandler(
                "recorder.broken",
                self._hearing("recorder.broken", breaks=True),
                events=("workspace.*",),
                **once,  # pyright: ignore[reportArgumentType]
            ),
        ]

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind("recorder.make", self._make)]


class Listener:
    """A second plugin, hearing workspaces being created: it hears what `recorder` writes."""

    OPEN_SCHEDULER_NAME = "listener"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.heard: list[tuple[str, str]] = []  # (the event's type, its actor)

    def _hear(self, handling: Handling) -> None:
        self.heard.append((handling.event.type, handling.event.actor))

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [EventHandler("listener.workspaces", self._hear, events=("workspace.created",))]


def _ignore(handling: Handling) -> None: ...


class Patterns:
    """Handlers with one kind of pattern each."""

    OPEN_SCHEDULER_NAME = "patterns"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [
            EventHandler("patterns.any", _ignore, events=("*",)),
            EventHandler("patterns.bookings", _ignore, events=("booking.*",)),
            EventHandler("patterns.created", _ignore, events=("booking.created",)),
            EventHandler("patterns.two", _ignore, events=("workspace.created", "resource.created")),
        ]


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def recorder() -> Recorder:
    return Recorder()


@pytest.fixture
def listener() -> Listener:
    return Listener()


@pytest.fixture
def scheduler(db: Database, clock: Clock, recorder: Recorder, listener: Listener) -> Scheduler:
    return Scheduler(db, plugins=[NOTES, recorder, listener], load_entry_points=False, clock=clock)


def stored_jobs(db: Database) -> list[Job]:
    with db.session("any") as s:  # a system table
        return list(s.scalars(select(Job).order_by(Job.created_at, Job.id)))


def logged(db: Database, tenant: str = "acme") -> list[Event]:
    with db.session(tenant) as s:
        return list(s.scalars(select(Event).order_by(Event.seq)))


def test_a_write_queues_one_job_per_event_and_handler_that_hears_it(
    scheduler: Scheduler, db: Database, clock: Clock
) -> None:
    with scheduler.session("acme", ALICE) as s:
        workspace(s, "Lab")
    [created] = logged(db)
    jobs = stored_jobs(db)
    assert sorted((job.kind, job.lane, job.payload["event_id"]) for job in jobs) == [
        ("listener.workspaces", "listener.workspaces", str(created.id)),
        ("recorder.all", "recorder.all", str(created.id)),
        ("recorder.broken", "recorder.broken", str(created.id)),
        ("recorder.private", "recorder.private", str(created.id)),
    ]
    assert {(job.tenant_id, job.status, job.run_at, job.created_at) for job in jobs} == {
        ("acme", "queued", clock.now, clock.now)
    }


def test_a_write_that_appends_nothing_queues_nothing(scheduler: Scheduler, db: Database) -> None:
    with scheduler.session("acme", ALICE) as s:
        lab = make_lab(s)
        book(s, lab.session, week(1), week(1, 11), lab.microscope)
        before = len(stored_jobs(db))
        assert before > 0  # the writes that committed queued their handlers' jobs
        draft = BookingIn(
            booking_type_id=lab.session.id, start=week(2), end=week(2, 11), resources=[alloc(lab.microscope)]
        )
        s.bookings.create(draft, dry_run=True)
        with pytest.raises(Conflict):
            book(s, lab.session, week(1), week(1, 11), lab.microscope)  # refused: rolled back
    assert len(stored_jobs(db)) == before


def test_a_handler_takes_a_tenants_events_one_at_a_time_and_tenants_dont_wait_for_each_other(
    scheduler: Scheduler, db: Database, clock: Clock
) -> None:
    """A handler's jobs share a lane per tenant (M4 spec §4.2): a claim takes each handler's first event of each
    tenant, and nothing more of either until it settles."""
    tenants = ("acme", "globex")
    for tenant in tenants:
        with scheduler.session(tenant, ALICE) as s:
            workspace(s, "Lab")
            workspace(s, "Office")
    claimed = jobs.claim(db, clock.now, limit=100, kinds=scheduler.kinds)
    hearing = ("listener.workspaces", "recorder.all", "recorder.broken", "recorder.private")
    assert sorted((job.tenant_id, job.kind) for job in claimed) == [(t, kind) for t in tenants for kind in hearing]
    first = {tenant: str(logged(db, tenant)[0].id) for tenant in tenants}
    assert all(job.payload["event_id"] == first[job.tenant_id] for job in claimed)


def test_a_handler_hears_the_events_its_patterns_name(db: Database, clock: Clock) -> None:
    scheduler = Scheduler(db, plugins=[Patterns()], load_entry_points=False, clock=clock)
    with scheduler.session("acme", ALICE) as s:
        lab = make_lab(s)
        book(s, lab.session, week(1), week(1, 11), lab.microscope)
    type_of = {str(event.id): event.type for event in logged(db)}
    heard: defaultdict[str, set[str]] = defaultdict(set)
    for job in stored_jobs(db):
        heard[job.kind].add(type_of[job.payload["event_id"]])
    types = set(type_of.values())
    assert {"workspace.created", "resource.created", "booking_type.created", "booking.created"} <= types
    assert heard == {
        "patterns.any": types,
        "patterns.bookings": {"booking.created"},  # not booking_type.created: another kind
        "patterns.created": {"booking.created"},
        "patterns.two": {"workspace.created", "resource.created"},
    }


def test_private_events_reach_only_handlers_with_include_private_and_whole(
    scheduler: Scheduler, recorder: Recorder
) -> None:
    with scheduler.session("acme", ALICE) as s:
        lab = make_lab(s)
        sick = booking_type(s, lab.ws, "Sick leave", privacy="private", private_label="Absent", field_defs=[NOTE])
        booking = book(s, sick, week(1), week(1, 11), lab.microscope, fields={"note": "flu"}).id
    scheduler.run_due_jobs()
    private = [heard.event for heard in recorder.of("recorder.private") if heard.event.subject_id == booking]
    assert [event.type for event in private] == ["booking.created"]
    assert private[0].data["fields"] == {"note": "flu"}  # complete: a handler is server code the host installed
    assert all(heard.event.subject_id != booking for heard in recorder.of("recorder.all"))


def test_a_plugin_never_hears_its_own_writes_but_another_plugin_does(
    scheduler: Scheduler, recorder: Recorder, listener: Listener
) -> None:
    with scheduler.session("acme", ALICE) as s, s.write() as w:
        queue(w, "recorder.make", {"name": "Made by a plugin"})
    assert scheduler.run_due_jobs() == JobsRun(done=2, retried=0, failed=0)  # recorder.make, then listener's
    assert listener.heard == [("workspace.created", "plugin:recorder")]
    assert recorder.heard == []


def test_a_handler_gets_events_in_the_logs_order_within_and_across_writes(
    scheduler: Scheduler, recorder: Recorder, db: Database
) -> None:
    with scheduler.session("acme", ALICE) as s:
        lab = make_lab(s)  # several writes
        sessions(s, lab)  # one write: the series and its ten bookings
    scheduler.run_due_jobs()
    seqs = [event.seq for event in logged(db)]
    assert len(seqs) > 12
    assert [heard.event.seq for heard in recorder.of("recorder.all")] == seqs


def test_a_failing_handler_runs_again_with_the_same_event_and_holds_up_no_other(
    scheduler: Scheduler, recorder: Recorder, listener: Listener, db: Database, clock: Clock
) -> None:
    with scheduler.session("acme", ALICE) as s:
        workspace(s, "Lab")
    [created] = logged(db)
    assert scheduler.run_due_jobs() == JobsRun(done=3, retried=1, failed=0)
    assert [heard.handler for heard in recorder.heard if heard.handler != "recorder.broken"] == [
        "recorder.all",
        "recorder.private",
    ]
    assert listener.heard == [("workspace.created", "alice")]
    clock.now += MINUTE  # the retry is due
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=1)  # its schedule's last attempt
    broken = recorder.of("recorder.broken")
    assert [(heard.event.id, heard.attempt, heard.acting_as) for heard in broken] == [
        (created.id, 1, "plugin:recorder"),
        (created.id, 2, "plugin:recorder"),
    ]


def test_a_pruned_event_fails_its_jobs_without_running_the_handlers(
    db: Database, clock: Clock, recorder: Recorder
) -> None:
    scheduler = Scheduler(
        db, plugins=[recorder], load_entry_points=False, clock=clock, event_retention=timedelta(hours=1)
    )
    with scheduler.session("acme", ALICE) as s:
        workspace(s, "Lab")
    clock.now += timedelta(hours=2)
    assert scheduler.prune_events().deleted == 1
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=3)
    assert recorder.heard == []
    assert all("pruned" in (job.last_error or "") for job in stored_jobs(db))


def test_approving_or_declining_a_booking_makes_the_notes_plugin_note_it(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        lab = make_lab(s)
        leave = booking_type(s, lab.ws, "Leave", approval="required")
        approved = book(s, leave, week(1), week(1, 11), lab.microscope).id
        declined = book(s, leave, week(2), week(2, 11), lab.microscope).id
        s.bookings.approve(approved, "enjoy")
        s.bookings.decline(declined)
    scheduler.run_due_jobs()
    with scheduler.session("acme", ALICE) as s, s.read() as r:
        notes = {(note.booking_id, note.author, note.text) for note in r.scalars(select(Note))}
    assert notes == {
        (approved, "plugin:notes", "alice approved this booking: enjoy"),
        (declined, "plugin:notes", "alice declined this booking"),
    }
