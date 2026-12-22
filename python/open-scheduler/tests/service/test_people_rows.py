"""Resource types whose rows are people (`people`, M3 spec §2.3, M10 spec §3.15): a row of one that isn't linked to a
user is someone else, so a booking on it is never a member's own, whoever it's for; and its `active_until`, a
person's last day, shows only to users who may see its private fields. Rows of other types are unchanged: a device
nobody is stays anyone's own to book, and its last day shows to everyone. And who acted on a booking shows, beyond
its creator and the person it's for, only to those who see its comments or its private details (M3 spec §4.4)."""

import datetime as dt
from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingIn,
    BookingPatch,
    ResourceOut,
    ResourcePatch,
    ResourceTypeIn,
    ResourceTypePatch,
    SeriesIn,
    WorkspacePatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.delivery import message
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import alloc, at, book, place, resource, resource_type
from .privacy_build import Clinic, Users, decided, hookless, open_clinic
from .rules import Rules, always
from .test_decide_flows import DecideHooks, give

LAST_DAY = dt.date(2027, 12, 31)


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with hookless(db) as session:
        yield session


@pytest.fixture
def as_(db: Database) -> Iterator[Users]:
    with decided(db) as users:
        yield users


@pytest.fixture
def clinic(setup: SchedulerSession) -> Clinic:
    """The privacy tests' clinic, its Person type holding people."""
    made = open_clinic(setup)
    setup.resource_types.update(made.bob.resource_type_id, ResourceTypePatch(people=True))
    return made


def unlinked(setup: SchedulerSession, clinic: Clinic, name: str = "Erin") -> ResourceOut:
    """A person of the clinic without an account yet."""
    row = resource(setup, name, type_=setup.resource_types.get(clinic.bob.resource_type_id))
    place(setup, clinic.ws, row)
    return row


def test_a_type_says_whether_its_rows_are_people(setup: SchedulerSession) -> None:
    device = resource_type(setup, "Device")
    assert device.people is False
    assert setup.resource_types.update(device.id, ResourceTypePatch(name="Devices")).people is False
    staff = setup.resource_types.create(ResourceTypeIn(name="Staff", people=True))
    assert (staff.people, setup.resource_types.get(staff.id).people) == (True, True)
    assert setup.resource_types.update(staff.id, ResourceTypePatch(people=False)).people is False


# --- own (M3 spec §2.3) -----------------------------------------------------------------------------------------------


def test_a_members_booking_on_an_unlinked_persons_row_is_never_their_own(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    erin = unlinked(setup, clinic)
    bob = as_("bob")
    givens: list[dict[str, Any]] = [{}, {"booked_for": "bob"}, {"booked_for": None}]
    for given in givens:
        with pytest.raises(Forbidden):
            book(bob, clinic.leave, at(9), at(10), erin, **given)
        with pytest.raises(Forbidden):  # a dry run too: it would tell Erin's numbers
            asked = {"booking_type_id": clinic.leave.id, "start": at(9), "end": at(10), "resources": [alloc(erin)]}
            bob.bookings.create(BookingIn.model_validate({**asked, **given}), dry_run=True)
    with pytest.raises(Forbidden):
        bob.series.create(
            SeriesIn(
                booking_type_id=clinic.meeting.id,
                start=at(9),
                end=at(10),
                resources=[alloc(erin)],
                rule="FREQ=DAILY;COUNT=2",
            )
        )
    mine = book(bob, clinic.meeting, at(11), at(12), clinic.bob)
    with pytest.raises(Forbidden):
        bob.bookings.update(mine.id, BookingPatch(resources=[alloc(erin)]))
    with pytest.raises(Forbidden):  # his own row and hers together
        book(bob, clinic.meeting, at(13), at(14), clinic.bob, erin)


def test_a_device_nobody_is_and_ones_own_row_are_still_ones_own(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    microscope = resource(setup, "Microscope")
    place(setup, clinic.ws, microscope)
    bob = as_("bob")
    assert book(bob, clinic.meeting, at(9), at(10), microscope).booked_for == "bob"
    assert book(bob, clinic.leave, at(11), at(12), clinic.bob).booked_for == "bob"


def test_who_may_book_for_others_still_books_an_unlinked_persons_row(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    erin = unlinked(setup, clinic)
    for user in ("alice", "frank", "paula"):  # the owner, an admin, a planner (booking.book_any)
        made = book(as_(user), clinic.meeting, at(9), at(10), erin, booked_for=None)
        assert made.booked_for is None
        as_(user).bookings.delete(made.id)


def test_once_linked_the_row_is_its_users_own(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    erin = unlinked(setup, clinic)
    setup.resources.update(erin.id, ResourcePatch(user_id="erin"))
    give(setup, clinic.presets["member"], "erin", clinic.ws)
    assert book(as_("erin"), clinic.leave, at(9), at(10), erin).booked_for == "erin"


# --- a person's last day (M10 spec §3.15, §4.1) ---------------------------------------------------------------------


def test_a_persons_last_day_shows_only_to_who_sees_their_private_fields(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    setup.resources.update(clinic.chris.id, ResourcePatch(active_until=LAST_DAY))
    microscope = resource(setup, "Microscope", active_until=LAST_DAY)
    place(setup, clinic.ws, microscope)

    def seen(user: str, row: ResourceOut) -> set[dt.date | None]:
        session = as_(user)
        found = {session.resources.get(row.id).active_until}
        found |= {r.active_until for r in session.resources.list().items if r.id == row.id}
        found |= {r.active_until for r in session.resources.get_many([row.id]).values()}
        if row.user_id is not None:
            found |= {r.active_until for r in session.resources.of_users([row.user_id]).values()}
        if user != "alice":  # Alice has no role in the workspace; she owns the tenant
            shown = session.timeline(clinic.ws.id, start=at(0), end=at(24))
            found |= {r.active_until for r in shown.resources if r.id == row.id}
        return found

    for user in ("bob", "dana", "frank", "paula"):  # colleagues, a viewer, the workspace's admin, a planner
        assert seen(user, clinic.chris) == {None}, user
        assert seen(user, microscope) == {LAST_DAY}, user  # a device's last day is no one's private matter
    for user in ("chris", "alice"):  # the person; the tenant's owner
        assert seen(user, clinic.chris) == {LAST_DAY}, user


def test_a_persons_last_day_leaves_the_events_and_webhooks_of_those_who_may_not_see_it(
    db: Database, setup: SchedulerSession, clinic: Clinic
) -> None:
    start = setup.events.list().last_seq
    setup.resources.update(clinic.chris.id, ResourcePatch(name="Chris B.", active_until=LAST_DAY))
    setup.resources.update(clinic.chris.id, ResourcePatch(active_until=None))  # only the date: nothing to show
    resource(setup, "Microscope", active_until=LAST_DAY)
    rules = Rules()
    rules.refuse["resource.view_private"] = always
    with Scheduler(db, rules, load_entry_points=False).session("acme", User(id="audrey")) as reader:
        events = [e for e in reader.events.list(after=start).items if e.subject_kind == "resource"]
    dated, device = events
    assert (dated.type, dated.data["active_until"], dated.changes) == ("resource.updated", None, {"name": "Chris"})
    assert (device.type, device.data["active_until"]) == ("resource.created", LAST_DAY.isoformat())
    with setup.read() as s:
        rows = list(s.query(Event).filter(Event.seq > start, Event.subject_kind == "resource").order_by(Event.seq))
        public = [message(row, include_private=False) for row in rows]
        everything = [message(row, include_private=True) for row in rows]
    date = LAST_DAY.isoformat().encode()
    renamed, undated, made = public
    assert renamed is not None and date not in renamed[0]
    assert undated is None  # all that changed is left out
    assert made is not None and date in made[0]
    assert everything[0] is not None and date in everything[0][0] and everything[0][1] is True
    assert everything[1] is not None and everything[1][1] is True


NOON = dt.datetime(2026, 12, 22, 12, tzinfo=dt.UTC)  # the clock of the timeline's last-day test: Tuesday noon UTC


def on(day: dt.date) -> dt.datetime:
    """The start of `day` in UTC."""
    return dt.datetime.combine(day, dt.time(), tzinfo=dt.UTC)


def test_a_last_day_one_may_not_see_retires_a_person_from_the_timeline_only_once_it_has_passed(
    db: Database, setup: SchedulerSession, clinic: Clinic
) -> None:
    """A window starting the day after it would tell the date to the day (M10 spec §3.15): to who may not see it, a
    person stays on the timeline until their last day has passed in the workspace's zone, whatever the window; then
    they leave every window without a booking of theirs, so an earlier one doesn't tell it either. A device's last
    day, and who may see a person's, are unchanged."""
    microscope = resource(setup, "Microscope", active_until=LAST_DAY)
    place(setup, clinic.ws, microscope)
    scheduler = Scheduler(db, DecideHooks(), load_entry_points=False, clock=lambda: NOON)

    def shown(user: str, day: dt.date) -> set[str]:
        with scheduler.session("acme", User(id=user)) as session:
            timeline = session.timeline(clinic.ws.id, start=on(day), end=on(day) + dt.timedelta(days=7))
        return {r.name for r in timeline.resources} & {"Chris", "Microscope"}

    setup.resources.update(clinic.chris.id, ResourcePatch(active_until=LAST_DAY))  # a year ahead
    after = LAST_DAY + dt.timedelta(days=1)
    for user in ("bob", "dana", "frank", "paula"):  # colleagues, a viewer, the workspace's admin, a planner
        assert shown(user, LAST_DAY) == {"Chris", "Microscope"}, user
        assert shown(user, after) == {"Chris"}, user  # a device's last day is no one's private matter
    assert (shown("chris", LAST_DAY), shown("chris", after)) == ({"Chris", "Microscope"}, set())

    setup.resources.update(clinic.chris.id, ResourcePatch(active_until=dt.date(2026, 12, 21)))  # yesterday
    for user in ("bob", "paula"):
        assert shown(user, dt.date(2026, 12, 1)) == {"Microscope"}, user
        assert shown(user, NOON.date()) == {"Microscope"}, user
    assert shown("chris", dt.date(2026, 12, 1)) == {"Chris", "Microscope"}

    setup.resources.update(clinic.chris.id, ResourcePatch(active_until=NOON.date()))  # today, in UTC
    assert shown("bob", after) == {"Chris"}
    setup.workspaces.update(clinic.ws.id, WorkspacePatch(time_zone="Pacific/Auckland"))  # already tomorrow there
    assert shown("bob", after) == set()


def test_a_writer_who_may_not_see_a_last_day_neither_clears_nor_sets_it(
    db: Database, setup: SchedulerSession, clinic: Clinic
) -> None:
    """They read it as null (M10 spec §4.1): sent back as null, it stays as it is, as a private field does; a date is
    422 `field.private` at `active_until`, whether one is stored or not, so the answer tells nothing; and so is moving
    the row to a type whose rows aren't people, which would show it. A device's last day, and who may see a person's,
    are unchanged."""
    setup.resources.update(clinic.chris.id, ResourcePatch(active_until=LAST_DAY))
    erin = unlinked(setup, clinic)  # no last day
    microscope = resource(setup, "Microscope", active_until=LAST_DAY)
    rules = Rules()
    rules.refuse["resource.view_private"] = always
    with Scheduler(db, rules, load_entry_points=False).session("acme", User(id="audrey")) as audrey:
        seen = audrey.resources.get(clinic.chris.id)
        assert seen.active_until is None
        sent_back = ResourcePatch(fields={**seen.fields, "team": "B"}, active_until=None)
        assert audrey.resources.update(clinic.chris.id, sent_back).active_until is None
        assert setup.resources.get(clinic.chris.id).active_until == LAST_DAY
        audrey.resources.update(clinic.chris.id, ResourcePatch(active_until=None))
        for row in (clinic.chris, erin):
            for patch in (
                ResourcePatch(active_until=LAST_DAY),
                ResourcePatch(active_until=dt.date(2030, 1, 1)),
                ResourcePatch(resource_type_id=microscope.resource_type_id),
            ):
                with pytest.raises(ValidationFailed) as refused:
                    audrey.resources.update(row.id, patch)
                assert [(i.code, i.path) for i in refused.value.issues] == [("field.private", ("active_until",))]
        assert audrey.resources.update(microscope.id, ResourcePatch(active_until=None)).active_until is None
    chris = setup.resources.get(clinic.chris.id)
    assert (chris.active_until, chris.fields["team"], chris.resource_type_id) == (
        LAST_DAY,
        "B",
        clinic.chris.resource_type_id,
    )
    assert setup.resources.get(erin.id).active_until is None
    with Scheduler(db, Rules(), load_entry_points=False).session("acme", User(id="olga")) as olga:  # may see it
        assert olga.resources.update(clinic.chris.id, ResourcePatch(active_until=None)).active_until is None


def test_turning_people_off_publishes_their_last_days_so_it_takes_a_tenant_admin(
    setup: SchedulerSession, clinic: Clinic, as_: Users, db: Database
) -> None:
    rules = Rules()
    rules.refuse["tenant.admin"] = always
    kind = clinic.bob.resource_type_id
    with Scheduler(db, rules, load_entry_points=False).session("acme", User(id="tess")) as tess:
        tess.resource_types.update(kind, ResourceTypePatch(name="Staff"))
        tess.resource_types.update(kind, ResourceTypePatch(people=True))  # no change
        with pytest.raises(Forbidden):
            tess.resource_types.update(kind, ResourceTypePatch(people=False))
    assert setup.resource_types.update(kind, ResourceTypePatch(people=False)).people is False


# --- who acted (M3 spec §4.4) ---------------------------------------------------------------------------------------


def test_who_acted_on_someone_elses_booking_shows_to_those_who_see_its_comments_or_private_details(
    clinic: Clinic, as_: Users
) -> None:
    asked = book(as_("bob"), clinic.leave, at(9), at(10), clinic.bob)
    as_("frank").bookings.approve(asked.id, "Enjoy")

    def actors(user: str) -> list[tuple[str, str | None]]:
        return [(e.status, e.user_id) for e in as_(user).bookings.history(asked.id).items]

    for user in ("bob", "frank", "alice"):  # it's Bob's; Frank may approve it; Alice sees private details
        assert actors(user) == [("requested", "bob"), ("confirmed", "frank")], user
    for user in ("chris", "dana"):  # a colleague, a viewer: the step, without who
        assert actors(user) == [("requested", "bob"), ("confirmed", None)], user
        named = as_(user).bookings.history(asked.id, include=["users"]).users
        assert named is not None and "frank" not in {u.id for u in named}, user
