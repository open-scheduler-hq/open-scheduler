"""What the timeline says the user may do (M3 spec §3.8): the host's hook answers for the workspace and for each
booking it lists."""

import uuid
from collections.abc import Iterator

import pytest

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import BookingFacts, User
from open_scheduler.schemas import BookingAction, WorkspaceAction
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, resource, resource_type, workspace
from .test_authorization import ALICE, Recorder
from .test_decide_flows import DecideHooks, give

EVERYTHING = ["update", "delete", "cancel", "approve"]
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
        ["book", "admin"],
        {confirmed.id: EVERYTHING, request.id: EVERYTHING},  # an edit can send a confirmed one back for approval
    )
    asked = [(check.action, getattr(check.target, "id", None)) for check in hooks.checks]
    assert asked == [
        ("workspace.view", ws.id),
        ("workspace.book", ws.id),
        ("workspace.admin", ws.id),
        *[(f"booking.{action}", confirmed.id) for action in EVERYTHING],
        *[(f"booking.{action}", request.id) for action in EVERYTHING],
    ]
    assert {check.workspace_id for check in hooks.checks} == {ws.id}
    mine = BookingFacts(own=True, involved=True)
    assert [check.booking for check in hooks.checks[3:]] == [mine] * 8  # each with the booking's facts

    hooks.allow = lambda check: check.action not in ("workspace.admin", "booking.delete", "booking.approve")
    view = s.timeline(ws.id, start=at(0), end=at(0, day=1))
    assert (view.actions, view.allowed) == (
        ["book"],
        {confirmed.id: ["update", "cancel"], request.id: ["update", "cancel"]},
    )
    hooks.allow = lambda check: check.action == "workspace.view" or getattr(check.target, "id", None) == request.id
    view = s.timeline(ws.id, start=at(0), end=at(0, day=1))
    assert (view.actions, view.allowed) == ([], {confirmed.id: [], request.id: EVERYTHING})


def test_an_empty_timeline_allows_nothing_per_booking(s: SchedulerSession) -> None:
    ws = workspace(s)
    view = s.timeline(ws.id, start=at(0), end=at(0, day=1))
    assert (view.actions, view.allowed) == (["book", "admin"], {})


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
            ["book", "admin"],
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
        ["book", "admin"],
        {hers.id: EVERYTHING, his.id: EVERYTHING},
    )
    with pytest.raises(Forbidden):
        timeline("gina")
