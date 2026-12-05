"""What the timeline says the user may do (M3 spec §3.8): the host's hook answers for the workspace and for each
booking it lists."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import BookingFacts, User
from open_scheduler.schemas import BookingAction, WorkspaceAction
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, resource, resource_type, workspace
from .test_authorization import ALICE, Recorder
from .test_decide_flows import DecideHooks, give

EVERYTHING = ["update", "delete", "cancel", "approve"]
HINTS = ["book", "book_others", "approve", "override", "admin"]
CHANGES = ["update", "delete", "cancel"]


@pytest.fixture
def hooks() -> Recorder:
    return Recorder()


@pytest.fixture
def s(db: Database, hooks: Recorder) -> Iterator[SchedulerSession]:
    with Scheduler(db, hooks, load_entry_points=False).session("acme", ALICE) as session:
        yield session


def test_the_hook_answers_for_the_workspace_and_each_booking(s: SchedulerSession, hooks: Recorder) -> None:
    ws = workspace(s)
    scope = resource(s, "Microscope")
    place(s, ws, scope)
    confirmed = book(s, booking_type(s, ws, "Meeting"), at(9), at(10), scope)
    request = book(s, booking_type(s, ws, "Leave", approval="required"), at(11), at(12), scope)
    hooks.checks.clear()
    view = s.timeline(ws.id, start=at(0), end=at(0, day=1))
    assert (view.actions, view.allowed) == (
        HINTS,
        {confirmed.id: EVERYTHING, request.id: EVERYTHING},  # an edit can send a confirmed one back for approval
    )
    asked = [(check.action, getattr(check.target, "id", None)) for check in hooks.checks]
    assert asked == [
        ("workspace.view", ws.id),
        ("booking.view", confirmed.id),  # who sees what comes first (M3 spec §4.7)
        ("booking.view", request.id),
        ("workspace.book", ws.id),
        ("workspace.book_others", ws.id),
        ("workspace.approve", ws.id),
        ("workspace.override", ws.id),
        ("workspace.admin", ws.id),
        *[(f"booking.{action}", confirmed.id) for action in EVERYTHING],
        *[(f"booking.{action}", request.id) for action in EVERYTHING],
    ]
    assert {check.workspace_id for check in hooks.checks} == {ws.id}
    mine = BookingFacts(own=True, involved=True)
    per_booking = [check.booking for check in hooks.checks if check.action.startswith("booking.")]
    assert per_booking == [mine] * 10  # each with the booking's facts

    hooks.allow = lambda check: check.action not in ("workspace.admin", "booking.delete", "booking.approve")
    view = s.timeline(ws.id, start=at(0), end=at(0, day=1))
    assert (view.actions, view.allowed) == (
        ["book", "book_others", "approve", "override"],
        {confirmed.id: ["update", "cancel"], request.id: ["update", "cancel"]},
    )
    hooks.allow = lambda check: check.action == "workspace.view" or getattr(check.target, "id", None) == request.id
    view = s.timeline(ws.id, start=at(0), end=at(0, day=1))
    assert (view.actions, view.allowed) == ([], {request.id: EVERYTHING})  # the other one may not be viewed
    assert [(b.start, b.end) for b in view.private_bookings] == [(confirmed.start, confirmed.end)]


def test_an_empty_timeline_allows_nothing_per_booking(s: SchedulerSession) -> None:
    ws = workspace(s)
    view = s.timeline(ws.id, start=at(0), end=at(0, day=1))
    assert (view.actions, view.allowed) == (HINTS, {})


def test_viewers_members_and_owners_get_what_the_presets_give(db: Database) -> None:
    """Alice owns the tenant; in the workspace, Bob is a member and Eve a viewer; Gina has no role."""
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as setup:
        presets = {str(r.preset): r for r in setup.roles.presets()}
        ws = workspace(setup, "Team")
        person = resource_type(setup, "Person")
        alice = resource(setup, "Alice", type_=person, user_id="alice")
        bob = resource(setup, "Bob", type_=person, user_id="bob")
        for row in (alice, bob):
            place(setup, ws, row)
        leave = booking_type(setup, ws, "Leave", approval="required")
        hers = book(setup, leave, at(9), at(10), alice)
        his = book(setup, leave, at(9), at(10), bob)
        give(setup, presets["owner"], "alice")
        give(setup, presets["member"], "bob", ws)
        give(setup, presets["viewer"], "eve", ws)
        hookless = setup.timeline(ws.id, start=at(0), end=at(0, day=1))
        assert (hookless.actions, hookless.allowed) == (
            HINTS,
            {hers.id: EVERYTHING, his.id: EVERYTHING},
        )

    scheduler = Scheduler(db, DecideHooks(), load_entry_points=False)

    def timeline(user: str) -> tuple[list[WorkspaceAction], dict[uuid.UUID, list[BookingAction]]]:
        with scheduler.session("acme", User(id=user)) as session:
            view = session.timeline(ws.id, start=at(0), end=at(0, day=1))
            return view.actions, view.allowed

    assert timeline("eve") == ([], {hers.id: [], his.id: []})
    assert timeline("bob") == (["book"], {hers.id: [], his.id: CHANGES})  # not his own approval
    assert timeline("alice") == (
        HINTS,
        {hers.id: EVERYTHING, his.id: EVERYTHING},
    )
    with pytest.raises(Forbidden):
        timeline("gina")


def _reads_of_resource_users(db: Database) -> list[str]:
    """The statements that look up which user a resource is (`access.users_of`)."""
    statements: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        if statement.lstrip().startswith("SELECT os_resource.id, os_resource.user_id"):
            statements.append(statement)

    event.listen(db.engine, "before_cursor_execute", record)
    return statements


@pytest.mark.parametrize("hooked", [True, False], ids=["hooks", "no hooks"])
def test_the_timeline_reads_the_users_of_its_rows_once_and_only_for_hooks(db: Database, hooked: bool) -> None:
    """However many bookings it lists, the timeline reads which users their rows are in one query, and not at all
    without hooks, which need no facts (final review, finding 2)."""
    with Scheduler(db, Recorder() if hooked else None, load_entry_points=False).session("acme", ALICE) as s:
        ws = workspace(s)
        leave = booking_type(s, ws, "Leave")
        person = resource_type(s, "Person")
        for n in range(6):
            row = resource(s, f"Person {n}", type_=person, user_id=f"user-{n}")
            place(s, ws, row)
            book(s, leave, at(9), at(10), row)
        reads = _reads_of_resource_users(db)
        view = s.timeline(ws.id, start=at(0), end=at(0, day=1))
    assert len(view.allowed) == 6
    assert len(reads) == (1 if hooked else 0)
