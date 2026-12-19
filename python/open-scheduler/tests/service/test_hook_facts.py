"""What the authorize hook learns besides the action and target (M3 spec §2.3, §3.1): facts about the booking, the
workspace the check is about, and the user's permissions there, from their role assignments."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.hooks import AuthCheck, BookingFacts, User
from open_scheduler.schemas import (
    BookingOut,
    BookingPatch,
    BookingTypeOut,
    QuotaIn,
    QuotaSubject,
    ResourceOut,
    SeriesPatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Role, RoleAssignment

from .build import alloc, at, book, booking_type, place, resource, resource_type, workspace
from .series_build import repeat, week
from .test_authorization import Recorder

ALICE = User(id="alice", display_name="Alice")
BOB = User(id="bob", display_name="Bob", groups=("staff",))
CHRIS = User(id="chris", display_name="Chris")
THREE_WEEKS = "FREQ=WEEKLY;COUNT=3"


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


@pytest.fixture
def bobs(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", BOB) as session:
        yield session


@dataclass
class Team:
    ws: WorkspaceOut
    alice: ResourceOut  # user "alice"
    bob: ResourceOut  # user "bob"
    microscope: ResourceOut  # not a user
    meeting: BookingTypeOut
    leave: BookingTypeOut  # needs approval


@pytest.fixture
def team(s: SchedulerSession) -> Team:
    ws = workspace(s, "Team")
    person = resource_type(s, "Person")
    alice = resource(s, "Alice", type_=person, user_id="alice")
    bob = resource(s, "Bob", type_=person, user_id="bob")
    microscope = resource(s, "Microscope")
    for row in (alice, bob, microscope):
        place(s, ws, row)
    meeting = booking_type(s, ws, "Meeting")
    leave = booking_type(s, ws, "Leave", approval="required")
    return Team(ws, alice, bob, microscope, meeting, leave)


def booking_checks(hooks: Recorder) -> list[AuthCheck]:
    return [c for c in hooks.checks if c.action.startswith("booking.")]


def facts_of(hooks: Recorder, session: SchedulerSession, booking: BookingOut) -> tuple[BookingFacts, BookingFacts]:
    """The facts of a booking as stored and as it would be saved, from a no-op update by `session`'s user."""
    hooks.checks.clear()
    session.bookings.update(booking.id, BookingPatch())
    stored, draft = (c.booking for c in hooks.checks if c.action == "booking.update")
    assert stored is not None and draft is not None
    return stored, draft


# --- facts ------------------------------------------------------------------------------------------------------------


def test_every_booking_check_carries_facts(s: SchedulerSession, hooks: Recorder, team: Team) -> None:
    single = book(s, team.leave, at(9), at(10), team.bob)
    s.bookings.update(single.id, BookingPatch(start=at(8)))
    s.bookings.approve(single.id)
    s.bookings.history(single.id)
    s.bookings.cancel(single.id)
    other = book(s, team.leave, at(11), at(12), team.bob)
    s.bookings.decline(other.id)
    s.bookings.delete(other.id)
    series = repeat(s, team.leave, week(1), week(1, 11), team.bob, rule=THREE_WEEKS)
    s.series.update(series.id, SeriesPatch(resources=[alloc(team.alice)]))  # a template change
    s.series.approve(series.id)
    restarted = s.series.update(series.id, SeriesPatch(rule="FREQ=WEEKLY;COUNT=2"))  # a schedule change
    s.series.decline(restarted.id)
    again = repeat(s, team.leave, week(5), week(5, 11), team.microscope, rule=THREE_WEEKS)
    s.series.cancel(again.id)
    s.series.delete(again.id)
    checks = booking_checks(hooks)
    actions = {c.action for c in checks}
    assert actions == {
        "booking.create",
        "booking.update",
        "booking.delete",
        "booking.approve",
        "booking.cancel",
        "booking.view",  # reading the history (M3 part B)
    }
    assert all(c.booking is not None for c in checks), [c.action for c in checks if c.booking is None]


def test_facts_for_rows_of_the_user_of_others_and_of_nobody(
    s: SchedulerSession, bobs: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    on_bobs_row = book(bobs, team.meeting, at(9), at(10), team.bob)
    on_alices_row = book(bobs, team.meeting, at(9), at(10), team.alice)  # Bob enters it: it's Alice's
    microscope = book(bobs, team.meeting, at(9), at(10), team.microscope)  # Bob's, as its creator
    nobodys = book(bobs, team.meeting, at(11), at(12), team.microscope, booked_for=None)
    both = book(s, team.meeting, at(13), at(14), team.alice, team.bob, booked_for="alice")
    mine = BookingFacts(own=True, involved=True)
    theirs = BookingFacts(own=False, involved=False)
    assert facts_of(hooks, s, on_bobs_row) == (theirs, theirs)
    assert facts_of(hooks, bobs, on_bobs_row) == (mine, mine)
    assert facts_of(hooks, s, on_alices_row) == (mine, mine)
    assert facts_of(hooks, bobs, on_alices_row)[0] == BookingFacts(own=False, involved=True)  # Bob created it
    assert facts_of(hooks, s, microscope)[0] == theirs
    assert facts_of(hooks, bobs, microscope)[0] == mine
    assert facts_of(hooks, s, nobodys)[0] == theirs
    assert facts_of(hooks, bobs, nobodys)[0] == BookingFacts(own=False, involved=True)  # nobody's own
    assert facts_of(hooks, s, both)[0] == BookingFacts(own=False, involved=True)  # Bob's row is in it
    assert facts_of(hooks, bobs, both)[0] == BookingFacts(own=False, involved=True)  # his row is in it


def test_the_second_update_check_has_the_drafts_facts(
    s: SchedulerSession, bobs: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    on_bobs_row = book(bobs, team.meeting, at(9), at(10), team.bob)
    hooks.checks.clear()
    moved = s.bookings.update(on_bobs_row.id, BookingPatch(resources=[alloc(team.alice)]))
    assert moved.booked_for == "alice"
    stored, draft = (c.booking for c in hooks.checks if c.action == "booking.update")
    assert (stored, draft) == (BookingFacts(own=False, involved=False), BookingFacts(own=True, involved=True))


def test_facts_say_whether_the_type_is_private(s: SchedulerSession, hooks: Recorder, team: Team) -> None:
    sick = booking_type(s, team.ws, "Sick leave", privacy="private", private_label="Absent")
    hidden = book(s, sick, at(9), at(10), team.bob)
    shown = book(s, team.meeting, at(11), at(12), team.bob)
    assert [facts.private for facts in facts_of(hooks, s, hidden)] == [True, True]
    assert [facts.private for facts in facts_of(hooks, s, shown)] == [False, False]
    hooks.checks.clear()
    s.bookings.update(shown.id, BookingPatch(booking_type_id=sick.id))
    stored, draft = (c.booking for c in hooks.checks if c.action == "booking.update")
    assert stored is not None and draft is not None
    assert (stored.private, draft.private) == (False, True)


def test_a_series_template_and_a_quota_subject_are_asked_about_like_the_rest(
    s: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    """Part B asks `booking.view` of series templates and `quota.view_private` of a quota's subjects (M3 spec §3.1):
    a template has a booking's facts, and a subject is asked in its quota's workspace."""
    sick = booking_type(s, team.ws, "Sick leave", privacy="private")
    made = repeat(s, sick, week(1), week(1, 11), team.bob, rule=THREE_WEEKS)  # a SeriesOut
    days = QuotaIn(
        workspace_id=team.ws.id, name="Days", booking_type_ids=[sick.id], unit="days", per="user", period="year"
    )
    quota = s.quotas.create(days)
    hooks.checks.clear()
    ctx = s._ctx  # pyright: ignore[reportPrivateUsage]
    with ctx.read():
        ctx.allowed("booking.view", made)
        ctx.allowed("quota.view_private", QuotaSubject(quota=quota, subject="bob", user_id="bob"))
    template, subject = hooks.checks
    assert (template.workspace_id, template.booking) == (
        team.ws.id,
        BookingFacts(own=False, involved=True, private=True),
    )
    assert (subject.workspace_id, subject.booking, subject.permissions) == (team.ws.id, None, frozenset())


# --- the workspace ----------------------------------------------------------------------------------------------------


def test_workspace_id_comes_from_the_target(s: SchedulerSession, hooks: Recorder, team: Team) -> None:
    hooks.checks.clear()
    made = book(s, team.meeting, at(9), at(10), team.microscope)
    s.bookings.get(made.id)
    s.booking_types.get(team.meeting.id)
    resource(s, "Laptop")
    kinds = {(c.action, type(c.target).__name__, c.workspace_id) for c in hooks.checks}
    assert kinds == {
        ("booking.create", "BookingDraft", team.ws.id),
        ("workspace.view", "WorkspaceOut", team.ws.id),
        ("booking.view", "BookingOut", team.ws.id),  # reading it (M3 part B)
        ("booking.view", "BookingDraft", team.ws.id),  # creating it (M3 part B)
        ("resource_type.write", "Write", None),  # `resource()` makes its type too (M10 spec §3.1)
        ("resource.write", "Write", None),
    }


# --- permissions ------------------------------------------------------------------------------------------------------


def assign(db: Database, role: str, permissions: list[str], kind: str, principal: str, ws: uuid.UUID | None) -> None:
    """A role with these permissions, given to one principal; added with the ORM."""
    with db.session("acme") as orm:
        found = Role(name=role, permissions=permissions)
        orm.add(found)
        orm.flush()
        orm.add(RoleAssignment(role_id=found.id, principal_kind=kind, principal_id=principal, workspace_id=ws))
        orm.commit()


def permissions_in(hooks: Recorder, action: str) -> set[frozenset[str]]:
    return {c.permissions for c in hooks.checks if c.action == action}


def test_permissions_come_from_the_users_groups_and_everyones_assignments(
    db: Database, scheduler: Scheduler, s: SchedulerSession, bobs: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    other = workspace(s, "Other")
    assign(db, "Booker", ["booking.book_own"], "user", "bob", team.ws.id)
    assign(db, "Staff", ["workspace.view"], "group", "staff", None)
    assign(db, "Approver", ["booking.approve"], "everyone", "", other.id)
    assign(db, "Admin", ["tenant.admin"], "user", "alice", None)
    hooks.checks.clear()
    bobs.workspaces.get(team.ws.id)
    bobs.workspaces.get(other.id)
    resource_type(bobs, "Laptop")  # a tenant-wide check
    assert [c.permissions for c in hooks.checks] == [
        frozenset({"booking.book_own", "workspace.view"}),
        frozenset({"workspace.view", "booking.approve"}),
        frozenset({"workspace.view"}),  # tenant-wide: only tenant-wide assignments
    ]
    hooks.checks.clear()
    with scheduler.session("acme", CHRIS) as chris:
        chris.workspaces.get(other.id)
        chris.workspaces.get(team.ws.id)
    assert [c.permissions for c in hooks.checks] == [frozenset({"booking.approve"}), frozenset()]


def test_no_assignments_means_no_permissions(s: SchedulerSession, hooks: Recorder, team: Team) -> None:
    hooks.checks.clear()
    s.workspaces.get(team.ws.id)
    assert [c.permissions for c in hooks.checks] == [frozenset()]


def test_a_long_lived_session_sees_an_assignment_added_between_operations(
    db: Database, bobs: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    hooks.checks.clear()
    bobs.workspaces.get(team.ws.id)
    assign(db, "Viewer", ["workspace.view"], "user", "bob", team.ws.id)
    bobs.workspaces.get(team.ws.id)
    assert [c.permissions for c in hooks.checks] == [frozenset(), frozenset({"workspace.view"})]


def _count_assignment_reads(db: Database) -> list[str]:
    statements: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        if "os_role_assignment" in statement:
            statements.append(statement)

    event.listen(db.engine, "before_cursor_execute", record)
    return statements


def test_assignments_are_read_once_per_operation(db: Database, s: SchedulerSession, team: Team) -> None:
    reads = _count_assignment_reads(db)
    made = repeat(s, team.meeting, week(1), week(1, 11), team.bob, rule=THREE_WEEKS)  # a check per occurrence
    assert len(reads) == 1
    s.series.update(made.id, SeriesPatch(description="Weekly"))
    assert len(reads) == 2


def test_without_hooks_nothing_is_read(db: Database) -> None:
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as plain:
        reads = _count_assignment_reads(db)
        ws = workspace(plain, "Team")
        row = resource(plain, "Microscope")
        place(plain, ws, row)
        book(plain, booking_type(plain, ws, "Meeting"), at(9), at(10), row)
    assert reads == []
