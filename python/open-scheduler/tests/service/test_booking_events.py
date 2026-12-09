"""Bookings' and series' events (M3 spec §5.2): `booking.created`, `.updated`, `.deleted`, `.approved`, `.declined`
and `.cancelled`, each with the booking's `status`, `changes.status` when it changed, a status action's comment and the
codes of the findings `override_rules` let through. Their facts say, before and after the change, what reading the log
needs to filter them without another query (§5.1). A series' event is followed by one booking event per occurrence the
write creates, changes or deletes; a schedule change is `series.updated` for the old series and `series.created` for
the new one, each followed by its occurrences'. Dry runs and refused writes append nothing."""

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Conflict, SeriesRejected
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingIn,
    BookingPatch,
    BookingTypeOut,
    DurationRuleIn,
    ResourceOut,
    SeriesPatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import alloc, at, book, booking_type, place, resource, resource_type, workspace
from .series_build import Clock, repeat, week

NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True)
ROOM = FieldDef(key="room", label="Room", type=FieldType.TEXT)


@dataclass
class Team:
    ws: WorkspaceOut
    bob: ResourceOut  # the user bob
    room: ResourceOut  # no user
    meeting: BookingTypeOut  # public, green, with a private note and a public room
    sick: BookingTypeOut  # private, labelled "Absent", blocks everywhere, needs approval


@pytest.fixture
def clock() -> Clock:
    return Clock()  # 2026-12-01


@pytest.fixture
def s(db: Database, clock: Clock) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False, clock=clock).session("acme", User(id="alice")) as session:
        yield session


@pytest.fixture
def team(s: SchedulerSession) -> Team:
    ws = workspace(s, "Team", time_zone="Europe/Berlin")
    bob = resource(s, "Bob", type_=resource_type(s, "Person"), user_id="bob")
    room = resource(s, "Room 1")
    for row in (bob, room):
        place(s, ws, row)
    meeting = booking_type(s, ws, "Meeting", color="#22c55e", field_defs=[NOTE, ROOM])
    sick = booking_type(
        s, ws, "Sick leave", blocks=Blocks.EVERYWHERE, privacy="private", private_label="Absent", approval="required"
    )
    return Team(ws, bob, room, meeting, sick)


def since(db: Database, seq: int) -> list[Event]:
    with db.session("acme") as s:
        return list(s.scalars(select(Event).where(Event.seq > seq).order_by(Event.seq)))


def last(db: Database) -> int:
    with db.session("acme") as s:
        return s.scalar(select(func.max(Event.seq))) or 0


IMPLICIT = {"key": "approval", "permission": "booking.approve"}  # the one stage of a type without its own (M8 §3.1)


def facts(team: Team, type_: BookingTypeOut, *rows: ResourceOut) -> dict[str, Any]:
    """The facts a booking or series of `type_` on `rows` carries (written out in full in the first test)."""
    return {
        "resources": [str(row.id) for row in rows],
        "blocks": str(type_.blocks),
        "privacy": str(type_.privacy),
        "handover": str(type_.handover),
        "label": type_.private_label,
        "private_keys": sorted(d.key for d in type_.field_defs if d.private),
        "users": {str(row.id): row.user_id for row in rows if row.user_id is not None},
        "type_name": type_.name,
        "type_color": type_.color,
        "workspace_name": team.ws.name,
        "stages": [IMPLICIT] if str(type_.approval) == "required" else [],  # each stage and who approves it
    }


def test_a_booking_appends_created_updated_and_deleted(db: Database, s: SchedulerSession, team: Team) -> None:
    seq = last(db)
    made = book(s, team.meeting, at(9), at(10), team.bob, team.room, fields={"note": "Review", "room": "A"})
    (created,) = since(db, seq)
    assert (created.type, created.subject_kind, created.subject_id, created.workspace_id, created.actor) == (
        "booking.created",
        "booking",
        made.id,
        team.ws.id,
        "alice",
    )
    stored = s.bookings.get(made.id).model_dump(mode="json")
    assert (created.data, created.changes, created.comment, created.overridden) == (stored, None, None, [])
    assert created.data["fields"] == {"note": "Review", "room": "A"}  # in full: reading the log hides it (§5.3)
    both = {
        "resources": [str(team.bob.id), str(team.room.id)],
        "blocks": "shared",
        "privacy": "public",
        "handover": "none",
        "label": "",
        "private_keys": ["note"],
        "users": {str(team.bob.id): "bob"},
        "type_name": "Meeting",
        "type_color": "#22c55e",
        "workspace_name": "Team",
        "stages": [],
    }
    assert both == facts(team, team.meeting, team.bob, team.room)
    assert created.facts == {"before": None, "after": both}

    s.bookings.update(made.id, BookingPatch(description="Weekly"))
    (updated,) = since(db, created.seq)
    assert (updated.type, updated.changes) == ("booking.updated", {"description": None})
    assert updated.data == s.bookings.get(made.id).model_dump(mode="json")
    assert updated.facts == {"before": both, "after": both}
    s.bookings.update(made.id, BookingPatch(description="Weekly"))  # changes nothing
    assert since(db, updated.seq) == []

    s.bookings.update(made.id, BookingPatch(resources=[alloc(team.room)], booked_for="bob"))
    (moved,) = since(db, updated.seq)
    assert moved.changes == {"resources": updated.data["resources"]}
    room = {**both, "resources": [str(team.room.id)], "users": {}}
    assert moved.facts == {"before": both, "after": room}

    final = s.bookings.get(made.id).model_dump(mode="json")
    s.bookings.delete(made.id)
    (gone,) = since(db, moved.seq)
    assert (gone.type, gone.data, gone.changes) == ("booking.deleted", final, None)
    assert gone.facts == {"before": room, "after": None}


def test_a_new_type_changes_the_facts_and_may_ask_for_approval(db: Database, s: SchedulerSession, team: Team) -> None:
    made = book(s, team.meeting, at(9), at(10), team.bob, fields={"note": "Flu"})
    seq = last(db)
    s.bookings.update(made.id, BookingPatch(booking_type_id=team.sick.id))
    (retyped,) = since(db, seq)
    assert retyped.changes == {
        "booking_type_id": str(team.meeting.id),
        "fields": {"note": "Flu"},
        "status": "confirmed",
        "approval_stage": None,  # it waits at the type's first stage now (M8 spec §3.1)
    }
    assert retyped.data["status"] == "requested"  # now waits for approval (§5.2)
    assert retyped.facts == {
        "before": facts(team, team.meeting, team.bob),
        "after": {
            "resources": [str(team.bob.id)],
            "blocks": "everywhere",
            "privacy": "private",
            "handover": "none",
            "label": "Absent",
            "private_keys": [],
            "users": {str(team.bob.id): "bob"},
            "type_name": "Sick leave",
            "type_color": "#3b82f6",
            "workspace_name": "Team",
            "stages": [IMPLICIT],
        },
    }


def test_status_actions_carry_their_comment_and_the_status_before(
    db: Database, s: SchedulerSession, team: Team
) -> None:
    sick = facts(team, team.sick, team.bob)
    seq = last(db)
    asked = book(s, team.sick, at(0), at(24), team.bob)
    (created,) = since(db, seq)
    assert (created.type, created.data["status"], created.facts) == (
        "booking.created",
        "requested",
        {"before": None, "after": sick},
    )

    s.bookings.approve(asked.id, "Get well")
    (approved,) = since(db, created.seq)
    assert (approved.type, approved.changes, approved.comment, approved.data["status"]) == (
        "booking.approved",
        {"status": "requested", "approval_stage": "approval"},
        "Get well",
        "confirmed",
    )
    assert approved.facts == {"before": sick, "after": sick}

    s.bookings.update(asked.id, BookingPatch(end=at(48)))  # moving it asks for approval again
    (moved,) = since(db, approved.seq)
    assert (moved.type, moved.changes, moved.data["status"]) == (
        "booking.updated",
        {"end": approved.data["end"], "status": "confirmed", "approval_stage": None},
        "requested",
    )

    s.bookings.cancel(asked.id)
    (cancelled,) = since(db, moved.seq)
    assert (cancelled.type, cancelled.changes, cancelled.comment) == (
        "booking.cancelled",
        {"status": "requested", "approval_stage": "approval"},
        None,
    )

    other = book(s, team.sick, at(0, day=5), at(24, day=5), team.bob)
    seq = last(db)
    s.bookings.decline(other.id, "Not now")
    (declined,) = since(db, seq)
    assert (declined.type, declined.changes, declined.comment, declined.data["status"]) == (
        "booking.declined",
        {"status": "requested", "approval_stage": "approval"},
        "Not now",
        "declined",
    )


def test_the_findings_override_rules_let_through_are_named(db: Database, s: SchedulerSession, team: Team) -> None:
    strict = booking_type(s, team.ws, "Instrument time", rules=[DurationRuleIn(kind="duration", max="PT1H")])
    seq = last(db)
    made = book(s, strict, at(9), at(11), team.room, override_rules=True)
    (created,) = since(db, seq)
    assert created.overridden == ["booking.too_long"]
    s.bookings.update(made.id, BookingPatch(end=at(12), override_rules=True))
    (updated,) = since(db, created.seq)
    assert updated.overridden == ["booking.too_long"]
    s.bookings.update(made.id, BookingPatch(description="Calibration"))  # runs no check: nothing let through
    (described,) = since(db, updated.seq)
    assert described.overridden == []


def test_dry_runs_and_refused_writes_append_nothing(db: Database, s: SchedulerSession, team: Team) -> None:
    made = book(s, team.meeting, at(9), at(10), team.room)
    seq = last(db)
    body = BookingIn(booking_type_id=team.meeting.id, start=at(11), end=at(12), resources=[alloc(team.room)])
    s.bookings.create(body, dry_run=True)
    s.bookings.update(made.id, BookingPatch(description="Dry"), dry_run=True)
    with pytest.raises(Conflict):
        book(s, team.meeting, at(9), at(10), team.room)  # the room is taken
    assert since(db, seq) == []


def test_deleting_or_cancelling_an_occurrence_updates_its_series(db: Database, s: SchedulerSession, team: Team) -> None:
    made = repeat(s, team.meeting, week(1), week(1, 10), team.room, rule="FREQ=WEEKLY;COUNT=3")
    first, second, _ = made.bookings
    room = facts(team, team.meeting, team.room)
    seq = last(db)
    s.bookings.delete(first.id)
    deleted, excluded = since(db, seq)
    assert (deleted.type, deleted.subject_id) == ("booking.deleted", first.id)
    assert (excluded.type, excluded.subject_id, excluded.changes) == ("series.updated", made.id, {"excluded": []})
    assert excluded.data == s.series.get(made.id).model_dump(mode="json")
    assert excluded.facts == {"before": room, "after": room}

    s.bookings.cancel(second.id, "Away")
    cancelled, again = since(db, excluded.seq)
    assert (cancelled.type, cancelled.subject_id, cancelled.comment) == ("booking.cancelled", second.id, "Away")
    assert (again.type, again.changes) == ("series.updated", {"excluded": excluded.data["excluded"]})
    assert again.data == s.series.get(made.id).model_dump(mode="json")


def test_a_series_event_comes_before_its_occurrences(
    db: Database, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    sick = facts(team, team.sick, team.bob)
    seq = last(db)
    made = repeat(s, team.sick, week(1), week(1, 17), team.bob, rule="FREQ=WEEKLY;COUNT=3")
    first, second, third = made.bookings
    created = since(db, seq)
    assert [(e.type, e.subject_id) for e in created] == [
        ("series.created", made.id),
        ("booking.created", first.id),
        ("booking.created", second.id),
        ("booking.created", third.id),
    ]
    assert created[0].data == s.series.get(made.id).model_dump(mode="json")
    assert [e.data["status"] for e in created[1:]] == ["requested"] * 3
    assert all(e.facts == {"before": None, "after": sick} for e in created)

    s.series.update(made.id, SeriesPatch(description="Recovery"))
    updated = since(db, created[-1].seq)
    assert [(e.type, e.changes) for e in updated] == [
        ("series.updated", {"description": None}),
        *[("booking.updated", {"description": None})] * 3,
    ]
    assert all(e.facts == {"before": sick, "after": sick} for e in updated)

    s.series.approve(made.id, "Get well")
    approved = since(db, updated[-1].seq)
    assert [(e.type, e.changes, e.comment) for e in approved] == [
        ("series.approved", {"approval_stage": "approval"}, "Get well"),  # the series' stage (M8 spec §3.1)
        *[("booking.approved", {"status": "requested", "approval_stage": "approval"}, "Get well")] * 3,
    ]
    s.series.approve(made.id)  # nothing left to approve: nothing changes
    assert since(db, approved[-1].seq) == []

    clock.now = week(2, 8)  # the first one has started
    s.series.cancel(made.id)
    cancelled = since(db, approved[-1].seq)
    assert [(e.type, e.subject_id) for e in cancelled] == [
        ("series.cancelled", made.id),
        ("booking.cancelled", second.id),
        ("booking.cancelled", third.id),
    ]
    assert cancelled[0].changes == {"excluded": []}

    s.series.delete(made.id)
    gone = since(db, cancelled[-1].seq)
    assert [(e.type, e.subject_id) for e in gone] == [
        ("series.deleted", made.id),
        ("booking.updated", first.id),  # it has started: it stays, without its series
        ("booking.deleted", second.id),
        ("booking.deleted", third.id),
    ]
    assert gone[0].data == cancelled[0].data
    assert set(gone[1].changes or {}) == {"series_id", "recurrence_id"}
    assert [e.facts for e in gone] == [
        {"before": sick, "after": None},
        {"before": sick, "after": sick},
        {"before": sick, "after": None},
        {"before": sick, "after": None},
    ]


def test_a_schedule_change_updates_the_old_series_then_creates_the_new_one(
    db: Database, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    room = facts(team, team.meeting, team.room)
    made = repeat(s, team.meeting, week(1), week(1, 10), team.room, rule="FREQ=WEEKLY;COUNT=4", external_id="standup")
    clock.now = week(3, 8)  # two have started
    seq = last(db)
    renewed = s.series.update(made.id, SeriesPatch(start=week(3, 14), end=week(3, 15)))
    changed = since(db, seq)
    assert [(e.type, e.subject_id) for e in changed] == [
        ("series.updated", made.id),
        ("booking.deleted", made.bookings[2].id),
        ("booking.deleted", made.bookings[3].id),
        ("series.created", renewed.id),
        *(("booking.created", b.id) for b in renewed.bookings),
    ]
    assert changed[0].changes == {"rule": "FREQ=WEEKLY;COUNT=4", "external_id": "standup"}
    assert changed[0].data == s.series.get(made.id).model_dump(mode="json")
    assert changed[3].data == s.series.get(renewed.id).model_dump(mode="json")
    assert [e.facts for e in changed[:4]] == [
        {"before": room, "after": room},
        {"before": room, "after": None},
        {"before": room, "after": None},
        {"before": None, "after": room},
    ]

    before = s.series.get(renewed.id).model_dump(mode="json")  # nothing of it has started: it goes
    seq = last(db)
    again = s.series.update(renewed.id, SeriesPatch(rule="FREQ=WEEKLY;BYDAY=WE;COUNT=1"))
    replaced = since(db, seq)
    assert [(e.type, e.subject_id) for e in replaced] == [
        ("series.deleted", renewed.id),
        *(("booking.deleted", b.id) for b in renewed.bookings),
        ("series.created", again.id),
        *(("booking.created", b.id) for b in again.bookings),
    ]
    assert replaced[0].data == before


def test_rejected_occurrences_append_nothing(db: Database, s: SchedulerSession, team: Team) -> None:
    """A series that skips rejected occurrences appends events only for those it saves; one that saves nothing
    appends nothing."""
    book(s, team.meeting, week(2), week(2, 10), team.room)  # takes the second Monday
    seq = last(db)
    made = repeat(s, team.meeting, week(1), week(1, 10), team.room, rule="FREQ=WEEKLY;COUNT=3", on_conflict="skip")
    created = since(db, seq)
    assert [(e.type, e.subject_id) for e in created] == [
        ("series.created", made.id),
        *(("booking.created", b.id) for b in made.bookings),
    ]
    assert len(made.bookings) == 2
    assert created[0].data == s.series.get(made.id).model_dump(mode="json")
    assert created[0].data["excluded"] != []
    with pytest.raises(SeriesRejected):
        repeat(s, team.meeting, week(2), week(2, 10), team.room, rule="FREQ=WEEKLY;COUNT=1", on_conflict="skip")
    assert since(db, created[-1].seq) == []
