"""A template's sample bookings (M4 spec §13.3): made through the booking service, so every rule and the capacity check
apply to them; one they reject is left out with a warning, never failing the apply. Their times are relative to the
day the template is applied, in the workspace's zone."""

import copy
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import ResourcePatch, TemplateAppliedOut, TemplateApplyIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, Event

WEEKDAYS = {day: [{"start": "08:00", "end": "18:00"}] for day in ("mon", "tue", "wed", "thu", "fri")}
FRIDAY_NOON = datetime(2027, 1, 15, 11, 0, tzinfo=UTC)  # 12:00 in Berlin
WEDNESDAY_NOON = datetime(2027, 1, 13, 11, 0, tzinfo=UTC)


def sample(ref: str, kind: str, days: int, start: str, end: str, **extra: Any) -> dict[str, Any]:
    return {
        "ref": ref,
        "type": {"$ref": kind},
        "resources": [{"$ref": "a"}],
        "start": {"$relative": {"days": days, "time": start}},
        "end": {"$relative": {"days": days, "time": end}},
        **extra,
    }


ROOMS: dict[str, Any] = {
    "format": 1,
    "name": "Rooms",
    "workspace": {"name": "Rooms", "time_zone": "Europe/Berlin"},
    "calendars": [{"ref": "weekdays", "name": "Weekdays", "time_zone": "Europe/Berlin", "weeks": [{"days": WEEKDAYS}]}],
    "resource_types": [{"ref": "room", "name": "Room", "calendar": {"$ref": "weekdays"}}],
    "resources": [{"ref": "a", "type": {"$ref": "room"}, "name": "Room A"}],
    "tree": [{"resource": {"$ref": "a"}}],
    "booking_types": [
        {
            "ref": "meeting",
            "name": "Meeting",
            "field_defs": [{"key": "x", "label": "X", "type": "number"}],
            "rules": [{"kind": "duration", "max": "PT2H"}],
        },
        {"ref": "workday", "name": "Workday", "rules": [{"kind": "working_time"}]},
        {"ref": "soft", "name": "Soft", "rules": [{"kind": "duration", "max": "PT1H", "on_violation": "warn"}]},
    ],
    "bookings": [],
}


def rooms(*bookings: dict[str, Any]) -> dict[str, Any]:
    document = copy.deepcopy(ROOMS)
    document["bookings"] = list(bookings)
    return document


@pytest.fixture
def at(db: Database) -> Iterator[Callable[[datetime], SchedulerSession]]:
    """A session of Alice whose clock shows `now`."""
    with ExitStack() as stack:

        def make(now: datetime) -> SchedulerSession:
            scheduler = Scheduler(db, load_entry_points=False, clock=lambda: now)
            return stack.enter_context(scheduler.session("acme", User(id="alice")))

        yield make


def apply(s: SchedulerSession, document: dict[str, Any], **options: Any) -> TemplateAppliedOut:
    return s.templates.apply(TemplateApplyIn(template=document, **options))


def warnings(applied: TemplateAppliedOut) -> list[tuple[list[str | int], str, bool]]:
    return [(w.path, w.code, w.left_out) for w in applied.warnings]


def bookings_in(db: Database) -> int:
    with db.session("acme") as session:
        return session.scalar(select(func.count()).select_from(Booking)) or 0


def test_samples_are_made_at_their_relative_times_in_the_workspaces_zone(
    at: Callable[[datetime], SchedulerSession],
) -> None:
    s = at(FRIDAY_NOON)
    applied = apply(
        s, rooms(sample("first", "meeting", 3, "10:00", "11:00"), sample("next", "meeting", 4, "09:00", "10:30"))
    )
    first, after = s.bookings.get(applied.refs["first"]), s.bookings.get(applied.refs["next"])
    assert (first.start, first.end) == (datetime(2027, 1, 18, 9, tzinfo=UTC), datetime(2027, 1, 18, 10, tzinfo=UTC))
    assert (after.start, after.end) == (datetime(2027, 1, 19, 8, tzinfo=UTC), datetime(2027, 1, 19, 9, 30, tzinfo=UTC))
    assert applied.warnings == []


def test_a_sample_a_rule_rejects_is_left_out_and_the_rest_are_made(
    at: Callable[[datetime], SchedulerSession], db: Database
) -> None:
    s = at(FRIDAY_NOON)
    with db.session("acme") as session:
        before = session.scalar(select(func.coalesce(func.max(Event.seq), 0))) or 0
    long = sample("long", "meeting", 3, "09:00", "12:00")  # over the 2 hours the type allows
    applied = apply(
        s, rooms(sample("first", "meeting", 3, "13:00", "14:00"), long, sample("last", "meeting", 3, "15:00", "16:00"))
    )
    assert warnings(applied) == [(["template", "bookings", 1], "booking.too_long", True)]
    assert applied.warnings[0].params["max"] == "PT2H"
    assert list(applied.refs).count("long") == 0 and {"first", "last"} <= applied.refs.keys()
    with db.session("acme") as session:
        logged = [e.type for e in session.scalars(select(Event).where(Event.seq > before))]
    assert logged.count("booking.created") == 2


def test_two_samples_on_one_room_at_once_leave_the_second_out(at: Callable[[datetime], SchedulerSession]) -> None:
    applied = apply(
        at(FRIDAY_NOON),
        rooms(sample("one", "meeting", 3, "09:00", "10:00"), sample("two", "meeting", 3, "09:30", "10:30")),
    )
    assert warnings(applied) == [(["template", "bookings", 1], "booking.conflict", True)]
    assert "one" in applied.refs and "two" not in applied.refs


def test_a_sample_a_warning_rule_flags_is_made_with_the_warning(at: Callable[[datetime], SchedulerSession]) -> None:
    applied = apply(at(FRIDAY_NOON), rooms(sample("flagged", "soft", 3, "09:00", "11:00")))
    assert warnings(applied) == [(["template", "bookings", 0], "booking.too_long", False)]
    assert "flagged" in applied.refs


def test_a_sample_on_the_weekend_is_left_out_on_a_weekday_made(at: Callable[[datetime], SchedulerSession]) -> None:
    tomorrow = sample("work", "workday", 1, "10:00", "11:00")
    on_friday = apply(at(FRIDAY_NOON), rooms(tomorrow))  # Saturday: no working time
    assert warnings(on_friday) == [(["template", "bookings", 0], "booking.outside_working_time", True)]
    on_wednesday = apply(at(WEDNESDAY_NOON), rooms(tomorrow))
    assert on_wednesday.warnings == [] and "work" in on_wednesday.refs


def test_a_sample_the_template_got_wrong_fails_the_apply(
    at: Callable[[datetime], SchedulerSession], db: Database
) -> None:
    before = bookings_in(db)
    with pytest.raises(ValidationFailed) as caught:
        apply(at(FRIDAY_NOON), rooms(sample("bad", "meeting", 3, "09:00", "10:00", fields={"x": "not a number"})))
    assert [(".".join(map(str, i.path)), i.code) for i in caught.value.issues] == [
        ("template.bookings.0.fields.x", "field.invalid_type")
    ]
    assert bookings_in(db) == before


def test_samples_false_makes_none_and_a_dry_run_with_samples_leaves_nothing(
    at: Callable[[datetime], SchedulerSession], db: Database
) -> None:
    s = at(FRIDAY_NOON)
    document = rooms(sample("one", "meeting", 3, "09:00", "10:00"), sample("two", "meeting", 3, "09:30", "10:30"))
    dry = apply(s, document, dry_run=True)
    assert warnings(dry) == [(["template", "bookings", 1], "booking.conflict", True)] and bookings_in(db) == 0
    none = apply(s, document, samples=False)
    assert "one" not in none.refs and none.warnings == [] and bookings_in(db) == 0


def test_a_sample_in_the_spring_gap_starts_when_the_clocks_jump(at: Callable[[datetime], SchedulerSession]) -> None:
    saturday = datetime(2027, 3, 27, 11, 0, tzinfo=UTC)
    document = rooms(sample("night", "meeting", 1, "02:30", "04:00"))
    applied = apply(at(saturday), document)
    night = at(saturday).bookings.get(applied.refs["night"])
    assert (night.start, night.end) == (
        datetime(2027, 3, 28, 1, 0, tzinfo=UTC),
        datetime(2027, 3, 28, 2, 0, tzinfo=UTC),
    )


def test_a_sample_or_period_wholly_in_the_spring_gap_is_left_out_with_a_warning(
    at: Callable[[datetime], SchedulerSession], db: Database
) -> None:
    """Review I4: between 02:00 and 03:00 on the spring day in Berlin there's no time, so both ends land on 03:00. A
    sample or blocked period given there is left out with a warning, never failing the apply (spec §19: a template
    applies on any day); one whose own ends are out of order is still the template's mistake."""
    saturday = datetime(2027, 3, 27, 11, 0, tzinfo=UTC)
    closed = {
        "ref": "closed",
        "name": "Closed",
        "start": {"$relative": {"days": 1, "time": "02:00"}},
        "end": {"$relative": {"days": 1, "time": "03:00"}},
        "booking_types": [{"$ref": "workday"}],  # so it doesn't block the meetings on an ordinary night
    }
    document = rooms(
        sample("gap", "meeting", 1, "02:00", "02:30"),
        sample("edge", "meeting", 1, "02:30", "03:00"),  # ends as the clocks jump
        sample("after", "meeting", 1, "04:00", "05:00"),
    )
    document["blocked_periods"] = [closed]
    applied = apply(at(saturday), document)
    assert warnings(applied) == [
        (["template", "blocked_periods", 0], "template.time_skipped", True),
        (["template", "bookings", 0], "template.time_skipped", True),
        (["template", "bookings", 1], "template.time_skipped", True),
    ]
    assert {"gap", "edge", "closed"}.isdisjoint(applied.refs) and "after" in applied.refs
    assert bookings_in(db) == 1
    two_days_before = apply(at(datetime(2027, 3, 25, 11, 0, tzinfo=UTC)), document)  # an ordinary night
    assert two_days_before.warnings == [] and {"gap", "edge", "closed"} <= two_days_before.refs.keys()
    backwards = rooms(sample("backwards", "meeting", 1, "03:00", "02:00"))
    with pytest.raises(ValidationFailed) as caught:
        apply(at(saturday), backwards)
    assert [i.code for i in caught.value.issues] == ["booking.end_before_start"]


def test_a_tentative_sample_applies_and_one_of_an_archived_type_fails_the_apply(
    at: Callable[[datetime], SchedulerSession], db: Database
) -> None:
    """M8 part F plan decision 8a: a sample of an archived type, or a tentative one of a type without `tentative`, is
    invalid like any other invalid sample: the apply fails at it."""
    document = rooms(sample("maybe", "soft", 3, "09:00", "10:00", tentative=True))
    document["booking_types"][2]["tentative"] = True
    made = apply(at(FRIDAY_NOON), document)
    s = at(FRIDAY_NOON)
    assert s.bookings.get(made.refs["maybe"]).tentative is True
    before = bookings_in(db)
    off = rooms(sample("maybe", "soft", 3, "09:00", "10:00", tentative=True))
    with pytest.raises(ValidationFailed) as caught:
        apply(at(FRIDAY_NOON), off)
    assert [(".".join(map(str, i.path)), i.code) for i in caught.value.issues] == [
        ("template.bookings.0.tentative", "booking.tentative_off")
    ]
    closed = rooms(sample("closed", "soft", 3, "09:00", "10:00"))
    closed["booking_types"][2]["archived"] = True
    with pytest.raises(ValidationFailed) as caught:
        apply(at(FRIDAY_NOON), closed)
    assert [(".".join(map(str, i.path)), i.code) for i in caught.value.issues] == [
        ("template.bookings.0.type", "booking_type.archived")
    ]
    assert bookings_in(db) == before


def test_a_sample_on_a_resource_linked_to_another_user_is_left_out(
    at: Callable[[datetime], SchedulerSession], db: Database
) -> None:
    """Packs share their sample people by `external_id`. Once one is linked to a member's account, another pack's
    samples on it would be booked for that member, use their quota and send them notices (correctness review, I2)."""
    s = at(FRIDAY_NOON)
    first = rooms()
    first["resource_types"][0]["external_id"] = "room"
    first["resources"][0]["external_id"] = "room-a"
    applied = apply(s, first)
    room = applied.refs["a"]
    s.resources.update(room, ResourcePatch(user_id="bob"))
    second = rooms(sample("on_bob", "meeting", 3, "09:00", "10:00"))
    second["workspace"]["name"] = "Rooms again"
    second["resource_types"][0]["external_id"] = "room"
    second["resources"][0]["external_id"] = "room-a"
    again = apply(s, second)
    assert warnings(again) == [(["template", "bookings", 0], "template.sample_for_other", True)]
    assert "on_bob" not in again.refs and bookings_in(db) == 0
    s.resources.update(room, ResourcePatch(user_id="alice"))  # the applier's own row keeps its samples
    second["workspace"]["name"] = "Rooms, mine"
    mine = apply(s, second)
    assert mine.warnings == [] and s.bookings.get(mine.refs["on_bob"]).booked_for == "alice"
