"""Simultaneous requests: exactly one wins the last slot, and one of two same-version edits (spec §3.5); tree writes
in one workspace take turns (§2.2).

On SQLite these pass by construction, because one write transaction runs at a time; PostgreSQL is where the locks
are tested.
"""

import threading
import time
import uuid
from collections.abc import Callable
from datetime import datetime

import pytest
from sqlalchemy import text
from starlette.requests import Request

from open_scheduler.errors import Conflict, InUse, SchedulerError, Stale, ValidationFailed
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.plugins import BookingCheck, Finding, hookimpl
from open_scheduler.schemas import (
    AllocationIn,
    BookingOut,
    BookingPatch,
    BookingTypeOut,
    NodeIn,
    NodeOut,
    NodePatch,
    ResourceOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, resource, resource_type, workspace
from .conftest import ALICE


def race(scheduler: Scheduler, attempts: list[Callable[[SchedulerSession], object]]) -> list[str]:
    barrier = threading.Barrier(len(attempts))
    results: list[str] = []
    lock = threading.Lock()

    def run(attempt: Callable[[SchedulerSession], object]) -> None:
        with scheduler.session("acme", ALICE) as s:
            barrier.wait()
            try:
                attempt(s)
                outcome = "ok"
            except SchedulerError as error:
                outcome = type(error).__name__
        with lock:
            results.append(outcome)

    threads = [threading.Thread(target=run, args=(attempt,)) for attempt in attempts]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    return sorted(results)


def booking_attempt(
    type_: BookingTypeOut, start: datetime, end: datetime, item: ResourceOut
) -> Callable[[SchedulerSession], object]:
    return lambda s: book(s, type_, start, end, item)


def test_exactly_one_request_gets_the_last_slot(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        ws = workspace(s)
        scope = resource(s, "Microscope")
        place(s, ws, scope)
        type_ = booking_type(s, ws)
    for round_ in range(5):
        start, end = at(round_ * 2), at(round_ * 2 + 1)
        results = race(scheduler, [booking_attempt(type_, start, end, scope) for _ in range(3)])
        assert results == sorted(["ok", Conflict.__name__, Conflict.__name__]), results


def test_exactly_one_of_two_same_version_edits_wins(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        ws = workspace(s)
        scope = resource(s, "Microscope")
        place(s, ws, scope)
        created = book(s, booking_type(s, ws), at(9), at(10), scope)
    results = race(
        scheduler,
        [
            lambda s: s.bookings.update(created.id, BookingPatch(start=at(8)), expected_version=1),
            lambda s: s.bookings.update(created.id, BookingPatch(end=at(11)), expected_version=1),
        ],
    )
    assert results == sorted(["ok", Stale.__name__])


# --- a booking moved to another resource while an edit waits ----------------------------------------------------------


def wait_until(condition: Callable[[], bool], seconds: float = 10) -> bool:
    deadline = time.monotonic() + seconds
    while not condition():
        if time.monotonic() > deadline:
            return False
        time.sleep(0.02)
    return True


def waiting_for_a_lock(db: Database) -> bool:
    """Whether some transaction of this database waits for a row lock (PostgreSQL)."""
    query = "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
    with db.engine.connect() as connection:
        return bool(connection.scalar(text(query)))


class Gates:
    """Hooks and a plugin that hold thread T1 at two points of its update: before its locks, and in the check."""

    def __init__(self) -> None:
        self.t1_read = threading.Event()  # T1 has read the booking, and takes no lock until `moved`
        self.moved = threading.Event()
        self.t1_checking = threading.Event()  # T1 holds its locks and checks, and saves only after `release`
        self.release = threading.Event()

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return ALICE

    def authorize(self, check: AuthCheck) -> bool:
        if threading.current_thread().name == "T1" and isinstance(check.target, BookingOut):
            self.t1_read.set()
            assert self.moved.wait(10)
        return True

    OPEN_SCHEDULER_NAME = "gates"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def validate_booking(self, check: BookingCheck) -> list[Finding]:
        if threading.current_thread().name == "T1":
            self.t1_checking.set()
            assert self.release.wait(10)
        return []


def test_an_edit_locks_the_resource_its_booking_was_just_moved_to(db: Database) -> None:
    """T1 changes a booking's times. After T1 read the booking, T2 moved it from A to B. T1 must hold B's lock while
    it checks; otherwise T3 books B for the same hour in the meantime, and B ends up double-booked (spec §3.5)."""
    if db.dialect_name != "postgresql":
        pytest.skip("SQLite runs one write at a time: T2 can't commit while T1's transaction is open")
    gates = Gates()
    scheduler = Scheduler(db, gates, plugins=[gates], load_entry_points=False)
    with scheduler.session("acme", ALICE) as s:
        ws = workspace(s)
        a, b = resource(s, "A"), resource(s, "B")
        place(s, ws, a)
        place(s, ws, b)
        type_ = booking_type(s, ws)
        booking = book(s, type_, at(1), at(2), a)
    outcomes: dict[str, str] = {}

    def start(name: str, attempt: Callable[[SchedulerSession], object]) -> threading.Thread:
        def run() -> None:
            with scheduler.session("acme", ALICE) as s:
                try:
                    attempt(s)
                    outcomes[name] = "ok"
                except SchedulerError as error:
                    outcomes[name] = type(error).__name__

        thread = threading.Thread(target=run, name=name)
        thread.start()
        return thread

    t1 = start("T1", lambda s: s.bookings.update(booking.id, BookingPatch(start=at(10), end=at(11))))
    assert gates.t1_read.wait(10)
    with scheduler.session("acme", ALICE) as s:  # T2
        s.bookings.update(booking.id, BookingPatch(resources=[AllocationIn(resource_id=b.id)]))
    gates.moved.set()
    assert gates.t1_checking.wait(10)
    t3 = start("T3", lambda s: book(s, type_, at(10), at(11), b))
    assert wait_until(lambda: not t3.is_alive() or waiting_for_a_lock(db))  # T3 waits for T1, or got through
    gates.release.set()
    t1.join(10)
    t3.join(10)
    assert outcomes == {"T1": "ok", "T3": Conflict.__name__}
    with scheduler.session("acme", ALICE) as s:
        window = s.bookings.list(ws.id, start=at(10), end=at(11)).items
    assert [[r.resource_id for r in item.resources] for item in window] == [[b.id]]


# --- a type deleted while something is made of it ---------------------------------------------------------------------


@pytest.mark.parametrize("what", ["a resource", "a booking"])
def test_a_type_isnt_deleted_while_something_is_made_of_it(scheduler: Scheduler, db: Database, what: str) -> None:
    """The deletion waits until what is being made is there, and is refused as it is when it was there before."""
    if db.dialect_name != "postgresql":
        pytest.skip("SQLite runs one write at a time")
    with scheduler.session("acme", ALICE) as s:
        ws = workspace(s)
        kind = resource_type(s)
        scope = resource(s, "Microscope")
        place(s, ws, scope)
        type_ = booking_type(s, ws)
    outcome: list[object] = []

    def deleting() -> None:
        with scheduler.session("acme", ALICE) as s:
            try:
                s.resource_types.delete(kind.id) if what == "a resource" else s.booking_types.delete(type_.id)
                outcome.append(None)
            except Exception as error:
                outcome.append(error)

    thread = threading.Thread(target=deleting)
    with scheduler.session("acme", ALICE) as s, s.write():
        if what == "a resource":
            resource(s, "Camera", type_=kind)
        else:
            book(s, type_, at(1), at(2), scope)
        thread.start()
        assert wait_until(lambda: waiting_for_a_lock(db))
    thread.join(10)
    [error] = outcome
    assert isinstance(error, InUse), error
    assert error.code == ("resource_type.in_use" if what == "a resource" else "booking_type.in_use")


# --- tree writes ------------------------------------------------------------------------------------------------------


def add(ws: WorkspaceOut, node: NodeIn) -> Callable[[SchedulerSession], object]:
    return lambda s: s.nodes.create(ws.id, node)


def to_front(node: NodeOut) -> Callable[[SchedulerSession], object]:
    return lambda s: s.nodes.update(node.id, NodePatch(position=0))


def delete_resource(item: ResourceOut) -> Callable[[SchedulerSession], object]:
    return lambda s: s.resources.delete(item.id)


def test_simultaneous_tree_writes_keep_positions_dense_and_a_resource_in_once(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        ws = workspace(s)
        scope, old = resource(s, "Microscope"), resource(s, "Old microscope")
        place(s, ws, old)
    results = race(scheduler, [add(ws, NodeIn(resource_id=scope.id)) for _ in range(4)])
    assert results == sorted(["ok", *[ValidationFailed.__name__] * 3])
    results = race(scheduler, [*(add(ws, NodeIn(label=f"Group {i}")) for i in range(6)), delete_resource(old)])
    assert results == ["ok"] * 7
    with scheduler.session("acme", ALICE) as s:
        nodes = s.nodes.list(ws.id)
    assert sorted(n.position for n in nodes) == list(range(7))  # the microscope and six groups
    assert race(scheduler, [to_front(n) for n in nodes[:5]]) == ["ok"] * 5
    with scheduler.session("acme", ALICE) as s:
        assert sorted(n.position for n in s.nodes.list(ws.id)) == list(range(7))


def test_a_held_tree_is_no_one_elses_until_the_write_ends(scheduler: Scheduler) -> None:
    """The write that holds it makes a group later on; who came meanwhile comes after it. A workspace that's gone, and
    another tenant's, are held by no one and are no error."""
    with scheduler.session("acme", ALICE) as s:
        ws, gone = workspace(s), workspace(s, "Gone")
        s.workspaces.delete(gone.id)
    with scheduler.session("other", ALICE) as s:
        theirs = workspace(s)
    held, theirs_done = threading.Event(), threading.Event()

    def other(tenant: str, workspace_id: uuid.UUID, done: threading.Event | None = None) -> None:
        assert held.wait(10)
        with scheduler.session(tenant, ALICE) as s:
            s.nodes.create(workspace_id, NodeIn(label="Second"))
        if done is not None:
            done.set()

    threads = [
        threading.Thread(target=other, args=("acme", ws.id)),
        threading.Thread(target=other, args=("other", theirs.id, theirs_done)),
    ]
    for thread in threads:
        thread.start()
    with scheduler.session("acme", ALICE) as s, s.write():
        s.nodes.hold([ws.id, gone.id, theirs.id])
        held.set()
        if scheduler.db.dialect_name == "postgresql":  # SQLite lets one write in at a time, whatever it holds
            assert theirs_done.wait(10)
            assert wait_until(lambda: waiting_for_a_lock(scheduler.db))
        s.nodes.create(ws.id, NodeIn(label="First"))
    for thread in threads:
        thread.join(20)
    with scheduler.session("acme", ALICE) as s:
        assert [n.label for n in s.nodes.list(ws.id)] == ["First", "Second"]
