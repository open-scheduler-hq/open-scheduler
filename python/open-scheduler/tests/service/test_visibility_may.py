"""`Visibility.may` (M7 spec §2.4): whether a user may act on a booking or series exactly as the endpoints check it,
so a notice's recipients can't drift from who may approve, decline or cancel. With an event's facts, it answers about a
booking that is gone as it was."""

import itertools
import uuid
from collections.abc import Iterator
from dataclasses import dataclass

import pytest
from sqlalchemy import select
from starlette.requests import Request

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.schemas import (
    BookingIn,
    BookingOut,
    BookingPatch,
    BookingTypeOut,
    Principal,
    RoleAssignmentIn,
    RoleIn,
    SeriesOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.context import Context
from open_scheduler.service.event_facts import asked
from open_scheduler.service.holders import may_as
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import alloc, at, booking_type, place, resource, resource_type, workspace
from .series_build import repeat

USERS = ("alice", "bob", "chris", "dana", "eve", "frank", "gina", "sam")
ACTIONS = {"approve": "booking.approve", "decline": "booking.approve", "cancel": "booking.cancel"}


class DecideHooks:
    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)


@dataclass
class Office:
    ws: WorkspaceOut
    leave: BookingTypeOut  # needs approval
    sick: BookingTypeOut  # needs approval, private
    rooms: list[object]


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def office(setup: SchedulerSession) -> Office:
    """Alice owns the tenant; in the workspace Bob is a member, Chris an approver, Dana a planner, Eve a viewer, Frank
    an admin, and Sam may approve only bookings he's part of. Gina has no role."""
    presets = {str(r.preset): setup.roles.get(r.id) for r in setup.roles.presets()}
    ws = workspace(setup, "Team")
    person = resource_type(setup, "Person")
    for user in ("bob", "sam"):
        place(setup, ws, resource(setup, user.title(), type_=person, user_id=user))
    rooms: list[object] = []
    for n in range(4):
        room = resource(setup, f"Room {n}")
        place(setup, ws, room)
        rooms.append(room)
    leave = booking_type(setup, ws, "Leave", approval="required")
    sick = booking_type(setup, ws, "Sick", approval="required", privacy="private")

    def give(role_id: object, user: str, in_ws: bool = True) -> None:
        principal = Principal(kind="user", id=user)
        setup.role_assignments.create(
            RoleAssignmentIn(role_id=role_id, principal=principal, workspace_id=ws.id if in_ws else None)  # pyright: ignore[reportArgumentType]
        )

    give(presets["owner"].id, "alice", in_ws=False)
    for user, preset in (("bob", "member"), ("chris", "approver"), ("dana", "planner"), ("eve", "viewer")):
        give(presets[preset].id, user)
    give(presets["admin"].id, "frank")
    self_approvers = setup.roles.create(
        RoleIn(name="Self", permissions=["workspace.view", "booking.book_own", "booking.self_approve"])
    )
    give(self_approvers.id, "sam")
    return Office(ws, leave, sick, rooms)


def context(db: Database, user: str) -> Context:
    scheduler = Scheduler(db, DecideHooks(), load_entry_points=False)
    return Context(db, "acme", User(id=user), scheduler.hooks, scheduler.plugins)


CASES = list(itertools.product(("leave", "sick"), ("bob", "sam"), ACTIONS))


@pytest.mark.parametrize(("kind", "booked_for", "action"), CASES)
def test_may_agrees_with_the_endpoint_for_every_user(
    db: Database, setup: SchedulerSession, office: Office, kind: str, booked_for: str, action: str
) -> None:
    type_ = office.leave if kind == "leave" else office.sick
    scheduler = Scheduler(db, DecideHooks(), load_entry_points=False)
    for n, user in enumerate(USERS):
        room = office.rooms[n % len(office.rooms)]
        made = setup.bookings.create(
            BookingIn(
                booking_type_id=type_.id,
                start=at(9, day=n),
                end=at(10, day=n),
                resources=[alloc(room)],  # pyright: ignore[reportArgumentType]
                booked_for=booked_for,
            )
        )
        stored = BookingOut.model_validate(made.model_dump())
        expected = may_as(context(db, user), ACTIONS[action], stored)
        with scheduler.session("acme", User(id=user)) as s:
            try:
                getattr(s.bookings, action)(made.id)
                allowed = True
            except Forbidden:
                allowed = False
        assert (user, expected) == (user, allowed)


def test_may_answers_about_a_deleted_booking_from_its_events_facts(
    db: Database, setup: SchedulerSession, office: Office
) -> None:
    made = setup.bookings.create(
        BookingIn(
            booking_type_id=office.sick.id,
            start=at(9),
            end=at(10),
            resources=[alloc(office.rooms[0])],  # pyright: ignore[reportArgumentType]
            booked_for="bob",
        )
    )
    setup.bookings.delete(made.id)
    with db.session("acme") as s:
        row = s.scalars(select(Event).where(Event.type == "booking.deleted")).one()
        gone = BookingOut.model_validate(row.data)
        known = row.facts["before"]
    for user, may in (("eve", False), ("chris", False), ("bob", True), ("alice", True)):
        facts = asked(user, gone, known)
        assert may_as(context(db, user), "booking.view", gone, facts=facts) is may, user


def test_may_agrees_with_the_series_endpoint(db: Database, setup: SchedulerSession, office: Office) -> None:
    scheduler = Scheduler(db, DecideHooks(), load_entry_points=False)
    for n, user in enumerate(("chris", "eve", "sam", "bob")):
        room = office.rooms[n]
        made = repeat(setup, office.leave, at(9, day=n), at(10, day=n), room, booked_for="sam")  # pyright: ignore[reportArgumentType]
        expected = may_as(context(db, user), "booking.approve", _series(setup, made.id))
        with scheduler.session("acme", User(id=user)) as s:
            try:
                s.series.approve(made.id)
                allowed = True
            except Forbidden:
                allowed = False
        assert (user, expected) == (user, allowed)


def test_a_series_is_asked_about_as_itself_though_its_endpoint_asks_about_each_occurrence(
    db: Database, setup: SchedulerSession, office: Office
) -> None:
    """One occurrence moved to the private type alone: an approver without `booking.view_private` may still approve
    the series as itself (so notices about it reach them, showing only the series), while the series endpoint, which
    asks about every occurrence it changes, refuses. They approve the occurrences they see one by one."""
    made = repeat(setup, office.leave, at(9), at(10), office.rooms[0], booked_for="sam")  # pyright: ignore[reportArgumentType]
    setup.bookings.update(made.bookings[1].id, BookingPatch(booking_type_id=office.sick.id))
    assert may_as(context(db, "chris"), "booking.approve", _series(setup, made.id))
    with Scheduler(db, DecideHooks(), load_entry_points=False).session("acme", User(id="chris")) as chris:
        with pytest.raises(Forbidden):
            chris.series.approve(made.id)
        chris.bookings.approve(made.bookings[0].id)


def _series(s: SchedulerSession, id: uuid.UUID) -> SeriesOut:
    return s.series.get(id)
