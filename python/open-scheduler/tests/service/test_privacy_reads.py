"""Every read follows viewing (M3 spec §4.4, §4.6), behind the ready-made model: a booking the user may not view is 403
or left out of lists, private fields are left out of `fields`, and history comments show to the involved and to
approvers."""

from collections.abc import Callable, Iterator
from contextlib import ExitStack
from dataclasses import dataclass

import pytest

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden
from open_scheduler.hooks import User
from open_scheduler.schemas import BookingOut, BookingTypeOut, ResourceOut, RoleOut, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, resource, resource_type, workspace
from .series_build import repeat, week
from .test_decide_flows import DecideHooks, give

NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True)
AGENDA = FieldDef(key="agenda", label="Agenda", type=FieldType.TEXT, private=True)
ROOM = FieldDef(key="room", label="Room", type=FieldType.TEXT)
SALARY = FieldDef(key="salary", label="Salary", type=FieldType.NUMBER, private=True)
TEAM = FieldDef(key="team", label="Team", type=FieldType.TEXT)
Users = Callable[[str], SchedulerSession]


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    """A session without hooks, where everything is allowed: how a host's setup code works."""
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def as_(db: Database) -> Iterator[Users]:
    """A session of the named user, whose checks `decide()` answers."""
    scheduler = Scheduler(db, DecideHooks(), load_entry_points=False)
    with ExitStack() as stack:
        yield lambda name: stack.enter_context(scheduler.session("acme", User(id=name)))


@dataclass
class Clinic:
    ws: WorkspaceOut
    alice: ResourceOut
    bob: ResourceOut
    chris: ResourceOut
    sick: BookingTypeOut  # private, labelled "Absent", with a private note
    meeting: BookingTypeOut  # public, with a private agenda
    leave: BookingTypeOut  # public, needs approval
    presets: dict[str, RoleOut]


@pytest.fixture
def clinic(setup: SchedulerSession) -> Clinic:
    """Alice owns the tenant; Bob and Chris are members of the workspace, Dana a viewer. Salaries are private."""
    presets = {str(r.preset): r for r in setup.roles.presets()}
    ws = workspace(setup, "Team")
    person = resource_type(setup, "Person", field_defs=[SALARY, TEAM])
    rows = {
        name: resource(setup, name.title(), type_=person, user_id=name, fields={"salary": 100, "team": "A"})
        for name in ("alice", "bob", "chris")
    }
    for row in rows.values():
        place(setup, ws, row)
    sick = booking_type(setup, ws, "Sick leave", privacy="private", private_label="Absent", field_defs=[NOTE])
    meeting = booking_type(setup, ws, "Meeting", field_defs=[AGENDA, ROOM])
    leave = booking_type(setup, ws, "Leave", approval="required")
    give(setup, presets["owner"], "alice")
    for user, preset in (("bob", "member"), ("chris", "member"), ("dana", "viewer")):
        give(setup, presets[preset], user, ws)
    return Clinic(ws, rows["alice"], rows["bob"], rows["chris"], sick, meeting, leave, presets)


def test_a_private_booking_is_403_for_others_and_shown_to_the_involved_and_to_view_private(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    sick = book(setup, clinic.sick, at(9), at(17), clinic.bob, fields={"note": "flu"}, description="Doctor")
    for user in ("chris", "dana"):
        with pytest.raises(Forbidden):
            as_(user).bookings.get(sick.id)
        with pytest.raises(Forbidden):
            as_(user).bookings.history(sick.id)
    for user in ("bob", "alice"):  # Bob is involved; Alice's owner role has booking.view_private
        shown = as_(user).bookings.get(sick.id)
        assert (shown.fields, shown.description) == ({"note": "flu"}, "Doctor")
        assert [entry.status for entry in as_(user).bookings.history(sick.id).items] == ["confirmed"]


def test_lists_leave_out_what_the_user_may_not_view_and_still_fill_a_page(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    made: list[BookingOut] = []
    for n in range(9):  # three public among six private, in id order
        kind = clinic.meeting if n % 3 == 2 else clinic.sick
        made.append(book(setup, kind, at(9 + n / 4), at(9.2 + n / 4), clinic.bob))
    public = [b.id for b in made if b.booking_type_id == clinic.meeting.id]
    chris = as_("chris")
    seen: list[list[BookingOut]] = []
    cursor = None
    while True:
        page = chris.bookings.list(clinic.ws.id, start=at(0), end=at(24), limit=2, cursor=cursor)
        seen.append(page.items)
        if page.next_cursor is None:
            break
        cursor = page.next_cursor
    assert [len(items) for items in seen] == [2, 1]
    assert [b.id for items in seen for b in items] == public
    assert [b.id for b in as_("bob").bookings.list(clinic.ws.id, start=at(0), end=at(24), limit=100).items] == [
        b.id for b in made
    ]


def test_private_fields_are_left_out_for_users_who_may_not_see_them(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    meeting = book(setup, clinic.meeting, at(9), at(10), clinic.chris, fields={"agenda": "Raise", "room": "4"})
    for user, fields in (("dana", {"room": "4"}), ("bob", {"room": "4"}), ("chris", {"agenda": "Raise", "room": "4"})):
        session = as_(user)
        assert session.bookings.get(meeting.id).fields == fields
        [listed] = session.bookings.list(clinic.ws.id, start=at(0), end=at(24)).items
        assert listed.fields == fields
    assert as_("alice").bookings.get(meeting.id).fields == {"agenda": "Raise", "room": "4"}
    defs = as_("dana").booking_types.get(clinic.meeting.id).field_defs
    assert [(d.key, d.private) for d in defs] == [("agenda", True), ("room", False)]  # still defined, marked


def test_a_series_follows_the_same_rules_with_its_template_as_the_target(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    weekly = repeat(
        setup, clinic.sick, week(1), week(1, 11), clinic.bob, rule="FREQ=WEEKLY;COUNT=3", fields={"note": "rehab"}
    )
    chris, bob = as_("chris"), as_("bob")
    with pytest.raises(Forbidden):
        chris.series.get(weekly.id)
    assert chris.series.list(clinic.ws.id).items == []
    assert chris.bookings.list(clinic.ws.id, series_id=weekly.id).items == []
    assert bob.series.get(weekly.id).fields == {"note": "rehab"}
    assert [x.id for x in bob.series.list(clinic.ws.id).items] == [weekly.id]
    assert len(bob.bookings.list(clinic.ws.id, series_id=weekly.id).items) == 3


def test_history_comments_show_to_the_involved_and_to_approvers(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    alice = as_("alice")
    request = book(alice, clinic.leave, at(9), at(17), clinic.bob)  # Alice enters it for Bob, as a request
    alice.bookings.decline(request.id, "Team event that day")
    comments = {user: [e.comment for e in as_(user).bookings.history(request.id).items] for user in ("bob", "chris")}
    assert comments == {"bob": [None, "Team event that day"], "chris": [None, None]}  # Bob didn't create it
    assert [e.comment for e in alice.bookings.history(request.id).items] == [None, "Team event that day"]


def test_a_resources_private_fields_show_to_tenant_admins_and_to_the_user_it_is(clinic: Clinic, as_: Users) -> None:
    for user, expected in (("chris", {"team": "A"}), ("bob", {"salary": 100, "team": "A"}), ("alice", None)):
        shown = as_(user).resources.get(clinic.bob.id)
        assert shown.fields == (expected or {"salary": 100, "team": "A"})
    listed = {r.name: r.fields for r in as_("chris").resources.list().items}
    assert listed == {"Alice": {"team": "A"}, "Bob": {"team": "A"}, "Chris": {"salary": 100, "team": "A"}}
