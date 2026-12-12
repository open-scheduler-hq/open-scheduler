"""Booking statuses (M2 spec §5): what creates and updates set, the approve, decline and cancel actions, the history,
and that only requested and confirmed bookings count."""

from collections.abc import Callable, Iterator
from dataclasses import dataclass

import pytest
from sqlalchemy import select

from open_scheduler.engine import Blocks
from open_scheduler.errors import Conflict, Forbidden, InvalidState, NotFound, Stale, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.ids import uuid7
from open_scheduler.schemas import (
    BookingDraft,
    BookingOut,
    BookingPatch,
    BookingTypeOut,
    BookingWrite,
    OverlapRuleIn,
    ResourceOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import BookingStatusChange

from .build import alloc, at, book, booking_type, issue_codes, place, resource, workspace
from .test_authorization import ALICE, Recorder, deny

BOB = User(id="bob", display_name="Bob")
CAROL = User(id="carol", display_name="Carol")
STATUSES = ("requested", "confirmed", "declined", "cancelled")
TARGET = {"approve": "confirmed", "decline": "declined", "cancel": "cancelled"}
STARTS = {"approve": {"requested"}, "decline": {"requested"}, "cancel": {"requested", "confirmed"}}


@pytest.fixture
def hooks() -> Recorder:
    return Recorder()


@pytest.fixture
def scheduler(db: Database, hooks: Recorder) -> Scheduler:
    return Scheduler(db, hooks, load_entry_points=False)


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


@dataclass
class Team:
    ws: WorkspaceOut
    alice: ResourceOut  # Alice's row
    bob: ResourceOut
    vacation: BookingTypeOut  # needs approval
    meeting: BookingTypeOut  # doesn't


def make_team(s: SchedulerSession) -> Team:
    ws = workspace(s, "Team")
    alice, bob = (resource(s, name) for name in ("Alice", "Bob"))
    for row in (alice, bob):
        place(s, ws, row)
    vacation = booking_type(s, ws, "Vacation", blocks=Blocks.EVERYWHERE, approval="required")
    return Team(ws, alice, bob, vacation, booking_type(s, ws, "Meeting"))


@pytest.fixture
def team(s: SchedulerSession) -> Team:
    return make_team(s)


def vacation(s: SchedulerSession, team: Team, day: int = 0, **kw: object) -> BookingWrite:
    """A day of vacation on Alice's row, `day` days after the base date."""
    return book(s, team.vacation, at(9, day), at(17, day), team.alice, **kw)


def with_status(s: SchedulerSession, team: Team, status: str, day: int = 0) -> BookingOut:
    """A vacation that has `status`."""
    item = vacation(s, team, day, status="confirmed" if status == "confirmed" else "requested")
    if status == "declined":
        return s.bookings.decline(item.id)
    if status == "cancelled":
        return s.bookings.cancel(item.id)
    return item


# --- create -----------------------------------------------------------------------------------------------------------


def test_a_type_without_approval_confirms_and_one_with_approval_requests(s: SchedulerSession, team: Team) -> None:
    assert book(s, team.meeting, at(9), at(10), team.alice).status == "confirmed"
    assert vacation(s, team, day=1).status == "requested"


def test_sending_confirmed_needs_the_approve_permission(s: SchedulerSession, hooks: Recorder, team: Team) -> None:
    deny(hooks, "booking.approve")
    with pytest.raises(Forbidden):
        vacation(s, team, status="confirmed")
    hooks.allow = lambda check: True
    assert vacation(s, team, status="confirmed").status == "confirmed"


def test_a_request_may_be_asked_for_on_a_type_without_approval(s: SchedulerSession, team: Team) -> None:
    assert book(s, team.meeting, at(9), at(10), team.alice, status="requested").status == "requested"


def test_the_draft_carries_the_creator_and_the_status(s: SchedulerSession, hooks: Recorder, team: Team) -> None:
    def drafts() -> list[tuple[str, str | None, str]]:
        found = [(c.action, c.target) for c in hooks.checks if isinstance(c.target, BookingDraft)]
        return [(action, draft.created_by, draft.status) for action, draft in found]

    hooks.checks.clear()
    vacation(s, team)
    assert drafts() == [("booking.create", "alice", "requested"), ("booking.view", "alice", "requested")]
    hooks.checks.clear()
    vacation(s, team, day=1, status="confirmed")
    assert drafts() == [
        ("booking.create", "alice", "confirmed"),
        ("booking.approve", "alice", "confirmed"),
        ("booking.view", "alice", "confirmed"),  # nobody makes a booking they couldn't view (M3 spec §4.2)
    ]


# --- update -----------------------------------------------------------------------------------------------------------


def test_moving_a_confirmed_booking_of_an_approval_type_asks_again(s: SchedulerSession, team: Team) -> None:
    item = vacation(s, team, status="confirmed")
    moved = s.bookings.update(item.id, BookingPatch(start=at(9, 1), end=at(17, 1)))
    assert (moved.status, moved.version) == ("requested", 2)
    resized = vacation(s, team, day=3, status="confirmed")
    assert s.bookings.update(resized.id, BookingPatch(resources=[alloc(team.alice, 0.5)])).status == "requested"


def test_changing_only_the_description_keeps_the_status(s: SchedulerSession, team: Team) -> None:
    item = vacation(s, team, status="confirmed")
    edited = s.bookings.update(item.id, BookingPatch(description="Family visit", metadata={"source": "test"}))
    assert (edited.status, edited.version) == ("confirmed", 2)


def test_a_type_change_to_a_type_without_approval_confirms_a_request(s: SchedulerSession, team: Team) -> None:
    item = vacation(s, team)
    changed = s.bookings.update(item.id, BookingPatch(booking_type_id=team.meeting.id))
    assert (changed.status, changed.version) == ("confirmed", 2)


def test_keeping_a_moved_booking_confirmed_needs_the_approve_permission(
    s: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    item = vacation(s, team, status="confirmed")
    move = BookingPatch(start=at(9, 1), end=at(17, 1), status="confirmed")
    deny(hooks, "booking.approve")
    with pytest.raises(Forbidden):
        s.bookings.update(item.id, move)
    drafts = [c.target for c in hooks.checks if c.action == "booking.approve" and isinstance(c.target, BookingDraft)]
    assert [(d.status, d.created_by) for d in drafts] == [("confirmed", "alice")]
    hooks.allow = lambda check: True
    assert s.bookings.update(item.id, move).status == "confirmed"


def test_confirming_a_request_by_update_needs_the_approve_permission(
    s: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    item = vacation(s, team)
    deny(hooks, "booking.approve")
    with pytest.raises(Forbidden):
        s.bookings.update(item.id, BookingPatch(status="confirmed"))
    hooks.allow = lambda check: True
    confirmed = s.bookings.update(item.id, BookingPatch(status="confirmed"))
    assert (confirmed.status, confirmed.version) == ("confirmed", 2)
    assert [e.status for e in s.bookings.history(item.id).items] == ["requested", "confirmed"]


def test_a_null_status_is_refused() -> None:
    with pytest.raises(ValueError, match="null"):
        BookingPatch.model_validate({"status": None})


@pytest.mark.parametrize("status", ["declined", "cancelled"])
def test_declined_and_cancelled_bookings_cant_be_changed(s: SchedulerSession, team: Team, status: str) -> None:
    item = with_status(s, team, status)
    with pytest.raises(InvalidState) as error:
        s.bookings.update(item.id, BookingPatch(description="Changed my mind"))
    assert (error.value.status, error.value.code, error.value.params) == (409, "booking.inactive", {"status": status})


def test_a_stale_version_is_412_before_the_409(s: SchedulerSession, team: Team) -> None:
    item = with_status(s, team, "cancelled")
    assert item.version == 2
    with pytest.raises(Stale):
        s.bookings.update(item.id, BookingPatch(description="x"), expected_version=1)


# --- actions ----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("action", "start"),
    [("approve", "requested"), ("decline", "requested"), ("cancel", "requested"), ("cancel", "confirmed")],
)
def test_each_action_moves_the_booking_on_and_raises_its_version(
    s: SchedulerSession, team: Team, action: str, start: str
) -> None:
    item = with_status(s, team, start)
    done = getattr(s.bookings, action)(item.id, "A comment", expected_version=item.version)
    assert (done.status, done.version) == (TARGET[action], item.version + 1)
    assert s.bookings.get(item.id).status == TARGET[action]


@pytest.mark.parametrize(("action", "status"), [(a, st) for a in TARGET for st in STATUSES if st not in STARTS[a]])
def test_any_other_start_is_an_invalid_transition(s: SchedulerSession, team: Team, action: str, status: str) -> None:
    item = with_status(s, team, status)
    with pytest.raises(InvalidState) as error:
        getattr(s.bookings, action)(item.id)
    assert (error.value.code, error.value.params) == (
        "booking.invalid_transition",
        {"from": status, "to": TARGET[action]},
    )
    assert s.bookings.get(item.id).version == item.version


@pytest.mark.parametrize(
    ("action", "permission"),
    [("approve", "booking.approve"), ("decline", "booking.approve"), ("cancel", "booking.cancel")],
)
def test_each_action_needs_its_permission_on_the_booking(
    s: SchedulerSession, hooks: Recorder, team: Team, action: str, permission: str
) -> None:
    item = vacation(s, team)
    deny(hooks, permission)
    with pytest.raises(Forbidden):
        getattr(s.bookings, action)(item.id)
    [check] = [c for c in hooks.checks if c.action == permission]
    assert isinstance(check.target, BookingOut) and check.target.id == item.id
    assert s.bookings.get(item.id).status == "requested"


@pytest.mark.parametrize("action", ["approve", "decline", "cancel"])
def test_an_action_on_a_stale_version_is_refused(s: SchedulerSession, team: Team, action: str) -> None:
    item = vacation(s, team)
    s.bookings.update(item.id, BookingPatch(description="Edited"))
    with pytest.raises(Stale):
        getattr(s.bookings, action)(item.id, expected_version=1)


def test_an_action_on_an_unknown_booking_is_404(s: SchedulerSession) -> None:
    for action in (s.bookings.approve, s.bookings.decline, s.bookings.cancel):
        with pytest.raises(NotFound):
            action(uuid7())


# --- history ----------------------------------------------------------------------------------------------------------


def test_the_history_lists_every_status_oldest_first(scheduler: Scheduler, s: SchedulerSession, team: Team) -> None:
    item = vacation(s, team)
    s.bookings.approve(item.id, "Enjoy!")
    with scheduler.session("acme", BOB) as bob:
        bob.bookings.cancel(item.id, "Plans changed")
    page = s.bookings.history(item.id)
    assert [(e.status, e.user_id, e.comment) for e in page.items] == [
        ("requested", "alice", None),
        ("confirmed", "alice", "Enjoy!"),
        ("cancelled", "bob", "Plans changed"),
    ]
    assert {e.booking_id for e in page.items} == {item.id}
    assert page.next_cursor is None
    first = s.bookings.history(item.id, limit=2)
    assert [e.status for e in first.items] == ["requested", "confirmed"]
    rest = s.bookings.history(item.id, limit=2, cursor=first.next_cursor)
    assert ([e.status for e in rest.items], rest.next_cursor) == (["cancelled"], None)


def test_comments_show_only_to_the_creator_and_to_approvers(
    scheduler: Scheduler, hooks: Recorder, s: SchedulerSession, team: Team
) -> None:
    item = vacation(s, team)
    s.bookings.decline(item.id, "Too many people away")
    deny(hooks, "booking.approve")
    with scheduler.session("acme", CAROL) as carol:
        assert [(e.status, e.comment) for e in carol.bookings.history(item.id).items] == [
            ("requested", None),
            ("declined", None),
        ]
    assert [e.comment for e in s.bookings.history(item.id).items] == [None, "Too many people away"]  # the creator
    hooks.allow = lambda check: True
    with scheduler.session("acme", CAROL) as carol:  # now an approver
        assert [e.comment for e in carol.bookings.history(item.id).items] == [None, "Too many people away"]


def test_the_history_needs_view_permission(s: SchedulerSession, hooks: Recorder, team: Team) -> None:
    item = vacation(s, team)
    deny(hooks, "workspace.view")
    with pytest.raises(Forbidden):
        s.bookings.history(item.id)


def test_deleting_a_booking_deletes_its_history_and_cancelling_keeps_it(
    db: Database, s: SchedulerSession, team: Team
) -> None:
    kept = with_status(s, team, "cancelled")
    gone = vacation(s, team, day=1)
    s.bookings.delete(gone.id)
    assert [e.status for e in s.bookings.history(kept.id).items] == ["requested", "cancelled"]
    with pytest.raises(NotFound):
        s.bookings.history(gone.id)
    with db.session("acme") as raw:
        assert set(raw.scalars(select(BookingStatusChange.booking_id))) == {kept.id}


def test_deleting_a_workspace_deletes_its_bookings_history(db: Database, s: SchedulerSession, team: Team) -> None:
    with_status(s, team, "declined")
    vacation(s, team, day=1)
    s.workspaces.delete(team.ws.id)
    with db.session("acme") as raw:
        assert list(raw.scalars(select(BookingStatusChange))) == []


# --- counting ---------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("action", ["decline", "cancel"])
def test_a_request_holds_its_place_until_its_declined_or_cancelled(
    s: SchedulerSession, team: Team, action: str
) -> None:
    first = vacation(s, team)
    with pytest.raises(Conflict):
        vacation(s, team)
    getattr(s.bookings, action)(first.id)
    assert vacation(s, team).status == "requested"


def test_closed_bookings_are_neither_on_the_timeline_nor_shown_elsewhere(s: SchedulerSession, team: Team) -> None:
    projects = workspace(s, "Projects")
    place(s, projects, team.alice)
    requested, confirmed = vacation(s, team), vacation(s, team, day=1, status="confirmed")
    with_status(s, team, "declined", day=2)
    with_status(s, team, "cancelled", day=3)
    view = s.timeline(team.ws.id, start=at(0), end=at(0, 7))
    assert {b.id: b.status for b in view.bookings} == {requested.id: "requested", confirmed.id: "confirmed"}
    elsewhere = s.timeline(projects.id, start=at(0), end=at(0, 7))  # without hooks, in detail (M3 spec §4.7)
    assert ([b.id for b in elsewhere.others], elsewhere.busy) == ([requested.id, confirmed.id], [])


def test_closed_bookings_dont_trigger_the_overlap_rule(s: SchedulerSession, team: Team) -> None:
    lab = resource(s, "Lab", capacity=2)
    place(s, team.ws, lab)
    training = booking_type(
        s, team.ws, "Training", rules=[OverlapRuleIn(kind="overlap", booking_type_ids=[team.vacation.id])]
    )
    away = book(s, team.vacation, at(9), at(17), alloc(lab, 1))
    with pytest.raises(ValidationFailed) as error:
        book(s, training, at(10), at(12), alloc(lab, 1))
    assert issue_codes(error.value) == [("booking.overlap", ("resources", 0))]
    s.bookings.cancel(away.id)
    assert book(s, training, at(10), at(12), alloc(lab, 1)).status == "confirmed"


# --- list -------------------------------------------------------------------------------------------------------------


def test_the_list_filters_by_status_and_needs_no_window_with_one(s: SchedulerSession, team: Team) -> None:
    requested = vacation(s, team)
    confirmed = vacation(s, team, day=1, status="confirmed")
    declined = with_status(s, team, "declined", day=2)

    def ids(**kw: object) -> set[object]:
        return {b.id for b in s.bookings.list(team.ws.id, **kw).items}  # type: ignore[arg-type]

    assert ids(statuses=["requested"]) == {requested.id}
    assert ids(statuses=["requested", "declined"]) == {requested.id, declined.id}
    assert ids(start=at(0), end=at(0, 7), statuses=["confirmed"]) == {confirmed.id}
    assert ids(start=at(0), end=at(0, 7)) == {requested.id, confirmed.id, declined.id}  # every status by default
    with pytest.raises(ValidationFailed) as error:
        s.bookings.list(team.ws.id)
    assert error.value.issues[0].params == {"reason": "window_or_external_id"}
    with pytest.raises(ValidationFailed) as error:
        s.bookings.list(team.ws.id, statuses=["maybe"])
    assert issue_codes(error.value) == [("value.invalid", ("status",))]


# --- more cases -------------------------------------------------------------------------------------------------------


def test_without_hooks_a_request_stays_requested_after_every_edit(db: Database) -> None:
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as s:
        team = make_team(s)
        longer = booking_type(s, team.ws, "Long vacation", blocks=Blocks.EVERYWHERE, approval="required")
        item: BookingOut = vacation(s, team)
        edits: list[Callable[[], BookingPatch]] = [
            lambda: BookingPatch(start=at(8), end=at(18)),
            lambda: BookingPatch(resources=[alloc(team.bob)]),
            lambda: BookingPatch(resources=[alloc(team.bob, 0.5)]),
            lambda: BookingPatch(description="Family visit"),
            lambda: BookingPatch(metadata={"source": "test"}),
            lambda: BookingPatch(booking_type_id=longer.id),
        ]
        for edit in edits:
            item = s.bookings.update(item.id, edit())
            assert item.status == "requested"
        assert [e.status for e in s.bookings.history(item.id).items] == ["requested"]
