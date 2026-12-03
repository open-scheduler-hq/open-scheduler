"""Reading the event log (M3 spec §5.3). It takes `tenant.admin`, and returns the events after `after`, in order, each
as the reader may see it:

- a booking or series event only if `booking.view` allows its subject after the change (before it, for `deleted`),
  asked with the event's facts, never the rows as they are now; its `changes` only if the reader may view the subject
  as it was too;
- private fields out of `data` and `changes` without `booking.view_private` (`resource.view_private` for resources),
  and no `updated` event at all when nothing else visible changed;
- comments as history comments show: to users involved in the booking and users allowed `booking.approve` on it;
- allowance and grant events of a quota that counted a private type only with `quota.view_private`.

`last_seq` is the last seq looked at; without `after` there are no events, and the current `last_seq`; an `after` below
what pruning kept or above the last seq is 410 `events.expired`."""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select, update

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import EventsExpired, Forbidden
from open_scheduler.hooks import AuthCheck, BookingFacts, User
from open_scheduler.schemas import (
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    EventOut,
    QuotaGrantIn,
    QuotaIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypeOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, EventCounter

from .build import at, book, booking_type, place, resource, resource_type, workspace
from .rules import Rules, always, private_unless_involved
from .series_build import repeat, week

AGENDA = FieldDef(key="agenda", label="Agenda", type=FieldType.TEXT, private=True)
ROOM = FieldDef(key="room", label="Room", type=FieldType.TEXT)
SALARY = FieldDef(key="salary", label="Salary", type=FieldType.NUMBER, private=True)


@dataclass
class Team:
    ws: WorkspaceOut
    person: ResourceTypeOut  # with a private salary
    bob: ResourceOut  # the user bob
    room: ResourceOut
    meeting: BookingTypeOut  # public, with a private agenda and a public room
    sick: BookingTypeOut  # private, labelled "Absent", blocks everywhere


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def rules() -> Rules:
    return Rules()


@pytest.fixture
def reader(db: Database, rules: Rules) -> Iterator[SchedulerSession]:
    """Audrey, a tenant admin, as far as the host's rules say."""
    with Scheduler(db, rules, load_entry_points=False).session("acme", User(id="audrey")) as session:
        yield session


@pytest.fixture
def team(setup: SchedulerSession) -> Team:
    ws = workspace(setup, "Team")
    person = resource_type(setup, "Person", field_defs=[SALARY])
    bob = resource(setup, "Bob", type_=person, user_id="bob", fields={"salary": 100})
    room = resource(setup, "Room 1")
    for row in (bob, room):
        place(setup, ws, row)
    meeting = booking_type(setup, ws, "Meeting", field_defs=[AGENDA, ROOM])
    sick = booking_type(setup, ws, "Sick leave", blocks=Blocks.EVERYWHERE, privacy="private", private_label="Absent")
    return Team(ws, person, bob, room, meeting, sick)


def read(s: SchedulerSession, after: int, limit: int = 100) -> list[EventOut]:
    return s.events.list(after=after, limit=limit).items


def now(s: SchedulerSession) -> int:
    return s.events.list().last_seq


def test_a_new_reader_starts_from_now(setup: SchedulerSession, reader: SchedulerSession) -> None:
    assert (reader.events.list().items, reader.events.list().last_seq) == ([], 0)
    workspace(setup, "Team")
    workspace(setup, "Lab")
    page = reader.events.list()
    assert (page.items, page.last_seq) == ([], 2)


def test_events_come_in_order_a_page_at_a_time(setup: SchedulerSession, reader: SchedulerSession) -> None:
    made = [workspace(setup, name) for name in ("Team", "Lab", "Garage")]
    first = reader.events.list(after=0, limit=2)
    assert [(e.seq, e.type, e.subject_id) for e in first.items] == [
        (1, "workspace.created", made[0].id),
        (2, "workspace.created", made[1].id),
    ]
    assert first.last_seq == 2
    rest = reader.events.list(after=first.last_seq, limit=2)
    assert ([e.seq for e in rest.items], rest.last_seq) == ([3], 3)
    end = reader.events.list(after=rest.last_seq)
    assert (end.items, end.last_seq) == ([], 3)
    shown = first.items[0]
    assert (shown.actor, shown.workspace_id, shown.data) == ("setup", made[0].id, made[0].model_dump(mode="json"))
    assert (shown.changes, shown.comment, shown.overridden) == (None, None, [])
    assert "facts" not in shown.model_dump()


def test_reading_the_log_takes_tenant_admin(reader: SchedulerSession, rules: Rules) -> None:
    rules.refuse["tenant.admin"] = always
    with pytest.raises(Forbidden):
        reader.events.list(after=0)
    with pytest.raises(Forbidden):
        reader.events.list()


def test_an_after_outside_the_log_is_expired(db: Database, setup: SchedulerSession, reader: SchedulerSession) -> None:
    for name in ("Team", "Lab", "Garage"):
        workspace(setup, name)
    with pytest.raises(EventsExpired) as expired:
        reader.events.list(after=4)  # a restored database: the reader is ahead of the log
    assert (expired.value.status, expired.value.code) == (410, "events.expired")
    with db.session("acme") as s:
        s.execute(update(EventCounter).values(pruned_through=2))
        s.commit()
    with pytest.raises(EventsExpired):
        reader.events.list(after=1)  # event 2 is gone
    assert [e.seq for e in read(reader, 2)] == [3]
    assert read(reader, 3) == []


def test_a_booking_event_shows_only_if_its_subject_may_be_viewed(
    setup: SchedulerSession, reader: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.view"] = private_unless_involved
    start = now(reader)
    sick = book(setup, team.sick, at(0), at(24), team.bob)
    meeting = book(setup, team.meeting, at(9), at(10), team.room)
    setup.bookings.delete(sick.id)
    page = reader.events.list(after=start)
    assert [(e.type, e.subject_id) for e in page.items] == [("booking.created", meeting.id)]
    assert page.last_seq == now(reader)  # the hidden ones are looked at, and skipped once
    asked = [(getattr(c.target, "id", None), c.booking) for c in rules.checks if c.action == "booking.view"]
    hidden = BookingFacts(own=False, involved=False, private=True)
    assert asked == [(sick.id, hidden), (meeting.id, BookingFacts(own=False, involved=False)), (sick.id, hidden)]


def test_an_event_the_log_cannot_show_is_left_out_and_logged(
    db: Database,
    setup: SchedulerSession,
    reader: SchedulerSession,
    rules: Rules,
    team: Team,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A hook that raises on an event, or an event an older release wrote that the models can't read any more (review
    I1), would fail every page that holds it for as long as the log keeps it. The reader leaves it out, as it does an
    event the user may not see, logs why, and goes on."""
    start = now(reader)
    broken = book(setup, team.meeting, at(9), at(10), team.room)
    old = book(setup, team.meeting, at(11), at(12), team.room)
    fine = book(setup, team.meeting, at(13), at(14), team.room)

    def raising(check: AuthCheck) -> bool:
        if getattr(check.target, "id", None) == broken.id:
            raise RuntimeError("the host's hook broke")
        return False

    rules.refuse["booking.view"] = raising
    with db.session("acme") as s:  # as an older release wrote it: without a property BookingOut needs now
        row = s.scalars(select(Event).where(Event.subject_id == old.id)).one()
        written = {key: value for key, value in row.data.items() if key != "created_by"}
        s.execute(update(Event).where(Event.id == row.id).values(data=written))
        s.commit()
    page = reader.events.list(after=start)
    assert [e.subject_id for e in page.items] == [fine.id]
    assert page.last_seq == start + 3
    assert "the host's hook broke" in caplog.text
    assert "created_by" in caplog.text


def test_the_facts_are_the_events_not_the_rows_as_they_are_now(
    setup: SchedulerSession, db: Database, rules: Rules, team: Team
) -> None:
    """Bob's row was Bob when Chris's sick leave was booked on it: Bob was involved, so he sees its event, though his
    row is Robert's now. A tenant admin without `booking.view_private`, Bob can't see the leave today."""
    rules.refuse["booking.view"] = private_unless_involved
    start = setup.events.list().last_seq
    sick = book(setup, team.sick, at(0), at(24), team.bob, booked_for="chris")
    setup.resources.update(team.bob.id, ResourcePatch(user_id="robert"))
    with Scheduler(db, rules, load_entry_points=False).session("acme", User(id="bob")) as bob:
        assert [(e.type, e.subject_id) for e in read(bob, start)] == [
            ("booking.created", sick.id),
            ("resource.updated", team.bob.id),
        ]
        with pytest.raises(Forbidden):
            bob.bookings.get(sick.id)


def test_private_fields_leave_data_and_changes(
    setup: SchedulerSession, reader: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.view_private"] = always
    start = now(reader)
    made = book(setup, team.meeting, at(9), at(10), team.room, fields={"agenda": "Pay rise", "room": "A"})
    setup.bookings.update(made.id, BookingPatch(fields={"agenda": "Raise", "room": "A"}))  # only a private change
    setup.bookings.update(made.id, BookingPatch(fields={"agenda": "Raise", "room": "B"}, description="Moved"))
    created, updated = read(reader, start)
    assert created.data["fields"] == {"room": "A"}
    assert (updated.data["fields"], updated.changes) == ({"room": "B"}, {"fields": {"room": "A"}, "description": None})
    setup.bookings.update(made.id, BookingPatch(fields={"agenda": "Rise", "room": "B"}, description="Moved again"))
    (described,) = read(reader, updated.seq)
    assert described.changes == {"description": "Moved"}  # the fields' change was only the agenda


def test_resource_events_hide_private_fields(
    setup: SchedulerSession, reader: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["resource.view_private"] = always
    start = now(reader)
    alice = resource(setup, "Alice", type_=team.person, user_id="alice", fields={"salary": 90})
    setup.resources.update(alice.id, ResourcePatch(fields={"salary": 95}))  # only a private change
    setup.resources.update(alice.id, ResourcePatch(name="Alice B.", fields={"salary": 99}))
    setup.resources.delete(alice.id)
    created, renamed, deleted = read(reader, start)
    assert [e.type for e in (created, renamed, deleted)] == ["resource.created", "resource.updated", "resource.deleted"]
    assert (created.data["fields"], renamed.data["fields"], deleted.data["fields"]) == ({}, {}, {})
    assert renamed.changes == {"name": "Alice"}
    asked = [c.target for c in rules.checks if c.action == "resource.view_private"]
    assert {r.id for r in asked if isinstance(r, ResourceOut)} == {alice.id}


def test_comments_show_as_history_comments_do(setup: SchedulerSession, db: Database, rules: Rules, team: Team) -> None:
    leave = booking_type(setup, team.ws, "Leave", approval="required")
    start = setup.events.list().last_seq
    asked = book(setup, leave, at(0), at(24), team.bob)
    setup.bookings.approve(asked.id, "Enjoy")
    rules.refuse["booking.approve"] = always
    for user, comment in (("audrey", None), ("bob", "Enjoy")):  # Bob is involved
        with Scheduler(db, rules, load_entry_points=False).session("acme", User(id=user)) as session:
            approved = read(session, start)[-1]
            assert (approved.type, approved.comment) == ("booking.approved", comment), user
    del rules.refuse["booking.approve"]
    with Scheduler(db, rules, load_entry_points=False).session("acme", User(id="audrey")) as session:
        assert read(session, start)[-1].comment == "Enjoy"


def test_grants_of_a_quota_that_counted_a_private_type_need_quota_view_private(
    setup: SchedulerSession, reader: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["quota.view_private"] = always
    days = setup.quotas.create(
        QuotaIn(
            workspace_id=team.ws.id,
            name="Sick days",
            booking_type_ids=[team.sick.id],
            unit="days",
            per="resource",
            period="year",
        )
    )
    hours = setup.quotas.create(
        QuotaIn(
            workspace_id=team.ws.id,
            name="Meeting hours",
            booking_type_ids=[team.meeting.id],
            unit="hours",
            per="resource",
            period="year",
        )
    )
    start = now(reader)
    grant = QuotaGrantIn(subject=str(team.bob.id), amount=Decimal(2), valid_from=date(2026, 1, 1))
    setup.quota_grants.create(days.id, grant)
    shown = setup.quota_grants.create(hours.id, grant)
    setup.booking_types.update(team.sick.id, BookingTypePatch(privacy="public"))  # the event knew it was private
    assert [(e.type, e.subject_id) for e in read(reader, start)] == [
        ("quota_grant.created", shown.id),
        ("booking_type.updated", team.sick.id),
    ]


def test_changes_of_a_subject_the_reader_could_not_view_are_left_out(
    setup: SchedulerSession, reader: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.view"] = private_unless_involved
    made = book(setup, team.sick, at(0), at(24), team.room)
    start = now(reader)
    setup.bookings.update(made.id, BookingPatch(booking_type_id=team.meeting.id, description="Workshop"))
    (retyped,) = read(reader, start)
    assert (retyped.type, retyped.data["description"], retyped.changes) == ("booking.updated", "Workshop", None)


def test_series_events_follow_the_same_rules(
    setup: SchedulerSession, reader: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.view"] = private_unless_involved
    rules.refuse["booking.view_private"] = always
    start = now(reader)
    repeat(setup, team.sick, week(1), week(1, 17), team.bob, rule="FREQ=WEEKLY;COUNT=2")
    shown = repeat(setup, team.meeting, week(1, 9), week(1, 10), team.room, rule="FREQ=WEEKLY;COUNT=2",
                   fields={"agenda": "Plans", "room": "A"})  # fmt: skip
    events = read(reader, start)
    assert [(e.type, e.subject_id) for e in events] == [
        ("series.created", shown.id),
        *(("booking.created", b.id) for b in shown.bookings),
    ]
    assert all(e.data["fields"] == {"room": "A"} for e in events)
