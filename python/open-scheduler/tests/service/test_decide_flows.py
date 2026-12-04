"""`decide()` behind a real scheduler (M3 spec §3.3): preset roles assigned the way a host would, and what each user
may then do with bookings, series, roles and assignments."""

from collections.abc import Callable, Iterator
from contextlib import ExitStack
from dataclasses import dataclass

import pytest
from starlette.requests import Request

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.schemas import (
    BookingPatch,
    BookingTypeOut,
    Principal,
    ResourceOut,
    RoleAssignmentIn,
    RoleAssignmentOut,
    RoleIn,
    RoleOut,
    RolePatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import alloc, at, book, booking_type, place, resource, resource_type, workspace
from .series_build import repeat, week

THREE_WEEKS = "FREQ=WEEKLY;COUNT=3"


class DecideHooks:
    """A host that uses the model as it is."""

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)


@dataclass
class Office:
    ws: WorkspaceOut
    alice: ResourceOut  # user "alice"
    bob: ResourceOut  # user "bob"
    microscope: ResourceOut  # not a user
    meeting: BookingTypeOut
    leave: BookingTypeOut  # needs approval
    presets: dict[str, RoleOut]


def give(s: SchedulerSession, given: RoleOut, user: str, ws: WorkspaceOut | None = None) -> RoleAssignmentOut:
    principal = Principal(kind="user", id=user)
    return s.role_assignments.create(
        RoleAssignmentIn(role_id=given.id, principal=principal, workspace_id=ws.id if ws else None)
    )


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    """A session without hooks, where everything is allowed (M1): how a host's setup code works."""
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def office(setup: SchedulerSession) -> Office:
    """Alice owns the tenant. In the workspace, Bob is a member, Chris an approver, Dana a planner, Eve a viewer and
    Frank an admin. Gina has no role."""
    presets = {str(r.preset): setup.roles.get(r.id) for r in setup.roles.presets()}  # as a role reads
    ws = workspace(setup, "Team")
    person = resource_type(setup, "Person")
    alice = resource(setup, "Alice", type_=person, user_id="alice")
    bob = resource(setup, "Bob", type_=person, user_id="bob")
    microscope = resource(setup, "Microscope")
    for row in (alice, bob, microscope):
        place(setup, ws, row)
    meeting = booking_type(setup, ws, "Meeting")
    leave = booking_type(setup, ws, "Leave", approval="required")
    give(setup, presets["owner"], "alice")
    for user, preset in (("bob", "member"), ("chris", "approver"), ("dana", "planner"), ("eve", "viewer")):
        give(setup, presets[preset], user, ws)
    give(setup, presets["admin"], "frank", ws)
    return Office(ws, alice, bob, microscope, meeting, leave, presets)


@pytest.fixture
def as_(db: Database) -> Iterator[Callable[[str], SchedulerSession]]:
    """A session of the named user, whose checks `decide()` answers."""
    scheduler = Scheduler(db, DecideHooks(), load_entry_points=False)
    with ExitStack() as stack:

        def open_session(name: str) -> SchedulerSession:
            return stack.enter_context(scheduler.session("acme", User(id=name, display_name=name.title())))

        yield open_session


# --- bookings ---------------------------------------------------------------------------------------------------------


def test_a_member_books_their_own_and_nobody_elses(office: Office, as_: Callable[[str], SchedulerSession]) -> None:
    bob = as_("bob")
    request = book(bob, office.leave, at(9), at(10), office.bob)
    assert (request.status, request.booked_for) == ("requested", "bob")
    assert book(bob, office.meeting, at(9), at(10), office.microscope).booked_for == "bob"  # a device: his own
    for elsewhere in (
        lambda: book(bob, office.leave, at(12), at(13), office.alice),  # for Alice
        lambda: book(bob, office.leave, at(12), at(13), office.alice, booked_for="bob"),  # on Alice's row
        lambda: bob.bookings.update(request.id, BookingPatch(resources=[alloc(office.alice)])),  # moved there
    ):
        with pytest.raises(Forbidden):
            elsewhere()
    bob.bookings.update(request.id, BookingPatch(end=at(11)))
    bob.bookings.cancel(request.id)


def test_a_member_cant_approve_their_own_even_as_approver_but_can_as_owner(
    office: Office, as_: Callable[[str], SchedulerSession], setup: SchedulerSession
) -> None:
    bob = as_("bob")
    request = book(bob, office.leave, at(9), at(10), office.bob)
    with pytest.raises(Forbidden):
        bob.bookings.approve(request.id)
    give(setup, office.presets["approver"], "bob", office.ws)
    with pytest.raises(Forbidden):
        bob.bookings.approve(request.id)  # it's his own
    give(setup, office.presets["owner"], "bob")
    assert bob.bookings.approve(request.id).status == "confirmed"


def test_an_approver_decides_others_requests_but_doesnt_book_for_them(
    office: Office, as_: Callable[[str], SchedulerSession]
) -> None:
    bob = as_("bob")
    first = book(bob, office.leave, at(9), at(10), office.bob)
    second = book(bob, office.leave, at(9, day=1), at(10, day=1), office.bob)
    chris = as_("chris")
    assert chris.bookings.approve(first.id).status == "confirmed"
    assert chris.bookings.decline(second.id).status == "declined"
    with pytest.raises(Forbidden):
        chris.bookings.cancel(first.id)
    with pytest.raises(Forbidden):
        book(chris, office.leave, at(9), at(10), office.bob)


def test_a_planner_books_for_others(office: Office, as_: Callable[[str], SchedulerSession]) -> None:
    dana = as_("dana")
    for_bob = book(dana, office.leave, at(9), at(10), office.bob)
    assert (for_bob.status, for_bob.booked_for, for_bob.created_by) == ("requested", "bob", "dana")
    moved = dana.bookings.update(for_bob.id, BookingPatch(resources=[alloc(office.alice)]))
    assert moved.booked_for == "alice"
    with pytest.raises(Forbidden):
        dana.bookings.approve(for_bob.id)
    dana.bookings.delete(for_bob.id)


def test_a_viewer_sees_but_doesnt_book_and_someone_without_a_role_sees_nothing(
    office: Office, as_: Callable[[str], SchedulerSession]
) -> None:
    eve = as_("eve")
    assert eve.workspaces.get(office.ws.id) == office.ws
    with pytest.raises(Forbidden):
        book(eve, office.meeting, at(9), at(10), office.microscope)
    gina = as_("gina")
    assert gina.workspaces.list().items == []
    with pytest.raises(Forbidden):
        gina.workspaces.get(office.ws.id)


def test_a_confirmed_create_on_an_approval_type_needs_self_approve(
    office: Office, as_: Callable[[str], SchedulerSession]
) -> None:
    with pytest.raises(Forbidden):
        book(as_("chris"), office.leave, at(9), at(10), office.microscope, status="confirmed")  # he creates it
    with pytest.raises(Forbidden):
        book(as_("dana"), office.leave, at(9), at(10), office.bob, status="confirmed")
    confirmed = book(as_("frank"), office.leave, at(9), at(10), office.bob, status="confirmed")
    assert (confirmed.status, confirmed.booked_for) == ("confirmed", "bob")


def test_series_follow_the_same_rules(office: Office, as_: Callable[[str], SchedulerSession]) -> None:
    bob = as_("bob")
    mine = repeat(bob, office.leave, week(1), week(1, 11), office.bob, rule=THREE_WEEKS)
    assert [b.status for b in mine.bookings] == ["requested"] * 3
    with pytest.raises(Forbidden):
        repeat(bob, office.leave, week(1), week(1, 11), office.alice, rule=THREE_WEEKS)
    with pytest.raises(Forbidden):
        bob.series.approve(mine.id)
    chris = as_("chris")
    assert [b.status for b in chris.series.approve(mine.id).bookings] == ["confirmed"] * 3
    with pytest.raises(Forbidden):
        chris.series.cancel(mine.id)
    bob.series.cancel(mine.id)


# --- roles and assignments --------------------------------------------------------------------------------------------


def test_a_workspace_admin_assigns_only_roles_within_their_own_permissions(
    office: Office, as_: Callable[[str], SchedulerSession], setup: SchedulerSession
) -> None:
    frank = as_("frank")
    gina = give(frank, office.presets["member"], "gina", office.ws)
    give(frank, office.presets["admin"], "gina", office.ws)
    hr = setup.roles.create(RoleIn(name="HR", permissions=["workspace.view", "booking.view_private"]))
    for above in (
        lambda: give(frank, office.presets["owner"], "gina", office.ws),
        lambda: give(frank, hr, "gina", office.ws),
        lambda: give(frank, office.presets["member"], "gina"),  # tenant-wide
    ):
        with pytest.raises(Forbidden):
            above()
    frank.role_assignments.delete(gina.id)
    listed = frank.role_assignments.list(workspace_id=office.ws.id).items
    assert [(a.principal.id, a.role.preset) for a in listed] == [
        ("bob", "member"),
        ("chris", "approver"),
        ("dana", "planner"),
        ("eve", "viewer"),
        ("frank", "admin"),
        ("gina", "admin"),
    ]
    with pytest.raises(Forbidden):
        frank.role_assignments.list()


def test_owner_in_a_workspace_is_no_tenant_admin(
    office: Office, as_: Callable[[str], SchedulerSession], setup: SchedulerSession
) -> None:
    give(setup, office.presets["owner"], "gina", office.ws)
    gina = as_("gina")
    confirmed = book(gina, office.leave, at(9), at(10), office.bob, status="confirmed")  # everything in the workspace
    assert confirmed.status == "confirmed"
    for tenant_wide in (lambda: resource_type(gina, "Room"), lambda: gina.roles.create(RoleIn(name="Mine"))):
        with pytest.raises(Forbidden):
            tenant_wide()


def test_only_tenant_admins_write_roles(office: Office, as_: Callable[[str], SchedulerSession]) -> None:
    for name in ("bob", "frank"):
        with pytest.raises(Forbidden):
            as_(name).roles.create(RoleIn(name=f"By {name}"))
    alice = as_("alice")
    hr = alice.roles.create(RoleIn(name="HR", permissions=["workspace.view", "booking.view_private"]))
    alice.roles.update(hr.id, RolePatch(permissions=["workspace.view"]))
    alice.roles.delete(hr.id)
    owner = office.presets["owner"]
    assert as_("gina").roles.get(owner.id) == owner  # reading roles needs no permission
