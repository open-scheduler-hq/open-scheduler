"""Booking rules end to end: granularity, the type's rules, blocked periods, and when each runs (M2 spec §4, §8.1).

The lab books in Berlin. Its devices work 08:00-18:00 on weekdays (their type's calendar); the robot's type has no
calendar, so it works all the time. December 14, 2026 is a Monday; Berlin is UTC+1 then.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.errors import Conflict, ValidationFailed
from open_scheduler.schemas import (
    BlockedPeriodIn,
    BlockedPeriodPatch,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    DurationRuleIn,
    NoticeRuleIn,
    OverlapRuleIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypeIn,
    WorkingTimeRuleIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import book, booking_type, calendar, issue_codes, place, problems, resource, week, workspace
from .conftest import ALICE

BERLIN = ZoneInfo("Europe/Berlin")
NOW = datetime(2026, 12, 11, 12, tzinfo=UTC)  # Friday, 13:00 in Berlin
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri")


def local(day: int, hour: int, minute: int = 0) -> datetime:
    """December `day`, 2026, at `hour:minute` in Berlin."""
    return datetime(2026, 12, day, hour, minute, tzinfo=BERLIN)


class Clock:
    def __init__(self, now: datetime) -> None:
        self.now = now

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock(NOW)


@pytest.fixture
def s(db: Database, clock: Clock) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False, clock=clock).session("acme", ALICE) as session:
        yield session


@dataclass
class Lab:
    ws: WorkspaceOut
    scope: ResourceOut
    robot: ResourceOut
    alice: ResourceOut
    device: BookingTypeOut  # 30-minute steps, 30 minutes to 8 hours, within working time
    vacation: BookingTypeOut  # half days; a person's vacations don't overlap


def make_lab(s: SchedulerSession) -> Lab:
    ws = workspace(s, "Lab", time_zone="Europe/Berlin")
    hours = calendar(s, "Lab hours", weeks=[week(**dict.fromkeys(WEEKDAYS, "08:00-18:00"))])
    devices = s.resource_types.create(ResourceTypeIn(name="Device", calendar_id=hours.id))
    scope = resource(s, "Microscope", type_=devices)
    robot = resource(s, "Robot")
    alice = resource(s, "Alice")
    for item in (scope, robot, alice):
        place(s, ws, item)
    device = booking_type(
        s,
        ws,
        "Instrument time",
        granularity="minute",
        minute_step=30,
        rules=[DurationRuleIn(kind="duration", min="PT30M", max="PT8H"), WorkingTimeRuleIn(kind="working_time")],
    )
    vacation = booking_type(
        s,
        ws,
        "Vacation",
        blocks=Blocks.EVERYWHERE,
        on_conflict=OnConflict.WARN,
        granularity="half_day",
        rules=[OverlapRuleIn(kind="overlap")],
    )
    return Lab(ws, scope, robot, alice, device, vacation)


# --- granularity --------------------------------------------------------------------------------------------------


def test_a_start_off_the_step_is_rejected(s: SchedulerSession) -> None:
    lab = make_lab(s)
    with pytest.raises(ValidationFailed) as error:
        book(s, lab.device, local(14, 9, 10), local(14, 10), lab.scope)
    grid = {"granularity": "minute", "minute_step": 30, "time_zone": "Europe/Berlin"}
    assert problems(error.value) == [("booking.misaligned", ("start",), grid)]
    assert book(s, lab.device, local(14, 9, 30), local(14, 10), lab.scope).warnings == []


def test_half_days_are_measured_in_the_workspace_zone(s: SchedulerSession) -> None:
    lab = make_lab(s)
    book(s, lab.vacation, local(14, 12), local(15, 0), lab.alice)  # an afternoon in Berlin
    with pytest.raises(ValidationFailed) as error:  # 13:00 and 01:00 in Berlin
        book(s, lab.vacation, datetime(2026, 12, 16, 12, tzinfo=UTC), datetime(2026, 12, 17, tzinfo=UTC), lab.alice)
    assert issue_codes(error.value) == [("booking.misaligned", ("start",)), ("booking.misaligned", ("end",))]


# --- the type's rules ---------------------------------------------------------------------------------------------


def test_a_booking_longer_than_the_maximum_is_rejected(s: SchedulerSession) -> None:
    lab = make_lab(s)
    with pytest.raises(ValidationFailed) as error:
        book(s, lab.device, local(14, 8), local(14, 17), lab.scope)
    assert problems(error.value) == [("booking.too_long", ("end",), {"max": "PT8H"})]
    assert book(s, lab.device, local(14, 8), local(14, 16), lab.scope).warnings == []  # exactly 8 hours


def test_a_booking_after_closing_time_names_the_resource(s: SchedulerSession) -> None:
    lab = make_lab(s)
    with pytest.raises(ValidationFailed) as error:
        book(s, lab.device, local(14, 19), local(14, 19, 30), lab.robot, lab.scope)
    outside = {
        "resource_id": str(lab.scope.id),
        "resource_name": "Microscope",
        "scope": "entire",
        "start": "2026-12-14T18:00:00Z",
        "end": "2026-12-14T18:30:00Z",
    }
    assert problems(error.value) == [("booking.outside_working_time", ("resources", 1), outside)]  # not the robot


def test_a_resource_s_own_calendar_comes_before_its_type_s(s: SchedulerSession) -> None:
    lab = make_lab(s)
    night = calendar(s, "Night shift", weeks=[week(**dict.fromkeys(WEEKDAYS, "18:00-24:00"))])
    s.resources.update(lab.scope.id, ResourcePatch(calendar_id=night.id))
    assert book(s, lab.device, local(14, 19), local(14, 19, 30), lab.scope).warnings == []
    with pytest.raises(ValidationFailed):
        book(s, lab.device, local(14, 9), local(14, 9, 30), lab.scope)


def test_working_time_at_the_endpoints_only(s: SchedulerSession) -> None:
    lab = make_lab(s)
    loan = booking_type(s, lab.ws, "Loan", rules=[WorkingTimeRuleIn(kind="working_time", scope="endpoints")])
    book(s, loan, local(14, 17), local(15, 18), lab.scope)  # overnight, back exactly at closing time
    with pytest.raises(ValidationFailed) as error:
        book(s, loan, local(16, 17), local(17, 18, 30), lab.scope)
    [(code, path, params)] = problems(error.value)
    assert (code, path, params["scope"], params["resource_name"]) == (
        "booking.outside_working_time",
        ("resources", 0),
        "endpoints",
        "Microscope",
    )


def test_at_least_some_working_time_in_the_booking(s: SchedulerSession) -> None:
    lab = make_lab(s)
    leave = booking_type(s, lab.ws, "Leave", rules=[WorkingTimeRuleIn(kind="working_time", scope="some")])
    assert book(s, leave, local(11, 0), local(15, 0), lab.scope).warnings == []  # Friday to Monday
    with pytest.raises(ValidationFailed) as error:
        book(s, leave, local(19, 0), local(21, 0), lab.scope)  # a weekend
    weekend = {
        "resource_id": str(lab.scope.id),
        "resource_name": "Microscope",
        "scope": "some",
        "start": "2026-12-18T23:00:00Z",
        "end": "2026-12-20T23:00:00Z",
    }
    assert problems(error.value) == [("booking.outside_working_time", ("resources", 0), weekend)]
    free = s.availability.free(lab.ws.id, [lab.scope.id], start=local(18, 0), end=local(22, 0), length="P1D")
    assert free.slots == []  # without the type, a slot lies inside working time
    typed = s.availability.free(
        lab.ws.id,
        [lab.scope.id],
        start=local(18, 0),
        end=local(22, 0),
        length="P1D",
        step="P1D",
        booking_type_id=leave.id,
    )
    assert [slot.start for slot in typed.slots] == [local(18, 0), local(21, 0)]


def test_rules_that_warn_save_the_booking_and_say_why(s: SchedulerSession) -> None:
    lab = make_lab(s)
    loose = booking_type(
        s,
        lab.ws,
        "Loose",
        rules=[
            DurationRuleIn(kind="duration", max="PT1H", on_violation="warn"),
            WorkingTimeRuleIn(kind="working_time", on_violation="warn"),
        ],
    )
    saved = book(s, loose, local(14, 17), local(14, 19), lab.scope)
    outside = {
        "resource_id": str(lab.scope.id),
        "resource_name": "Microscope",
        "scope": "entire",
        "start": "2026-12-14T17:00:00Z",
        "end": "2026-12-14T18:00:00Z",
    }
    assert [(w.code, w.params) for w in saved.warnings] == [
        ("booking.too_long", {"max": "PT1H"}),
        ("booking.outside_working_time", outside),
    ]
    assert s.bookings.get(saved.id).end == local(14, 19)


def test_two_vacations_of_one_person_dont_overlap(s: SchedulerSession) -> None:
    lab = make_lab(s)
    first = book(s, lab.vacation, local(14, 0), local(15, 0), lab.alice)
    with pytest.raises(ValidationFailed) as error:  # its capacity warning doesn't count: the rule rejects
        book(s, lab.vacation, local(14, 12), local(16, 0), lab.alice)
    overlap = {
        "resource_id": str(lab.alice.id),
        "resource_name": "Alice",
        "start": "2026-12-14T11:00:00Z",
        "end": "2026-12-14T23:00:00Z",
        "booking_ids": [str(first.id)],
        "private": 0,
        "other_workspaces": 0,
    }
    assert problems(error.value) == [("booking.overlap", ("resources", 0), overlap)]
    assert book(s, lab.vacation, local(15, 0), local(16, 0), lab.alice).warnings == []


def test_a_rule_failure_comes_before_a_conflict(s: SchedulerSession) -> None:
    lab = make_lab(s)
    book(s, lab.device, local(14, 9), local(14, 10), lab.scope)
    with pytest.raises(Conflict):
        book(s, lab.device, local(14, 9, 30), local(14, 10, 30), lab.scope)
    with pytest.raises(ValidationFailed) as error:
        book(s, lab.device, local(14, 9, 30), local(14, 10, 15), lab.scope)
    assert issue_codes(error.value) == [("booking.misaligned", ("end",))]


def test_notice_is_measured_from_the_clock(s: SchedulerSession) -> None:
    lab = make_lab(s)
    ahead = booking_type(s, lab.ws, "Ahead", rules=[NoticeRuleIn(kind="notice", min="PT1H", max="P90D")])
    with pytest.raises(ValidationFailed) as error:
        book(s, ahead, NOW + timedelta(minutes=59), NOW + timedelta(hours=2), lab.robot)
    assert problems(error.value) == [("booking.too_soon", ("start",), {"min": "PT1H"})]
    book(s, ahead, NOW + timedelta(hours=1), NOW + timedelta(hours=2), lab.robot)
    with pytest.raises(ValidationFailed) as error:
        book(s, ahead, NOW + timedelta(days=90, minutes=1), NOW + timedelta(days=91), lab.robot)
    assert problems(error.value) == [("booking.too_far_ahead", ("start",), {"max": "P90D"})]


def test_notice_runs_on_a_create_and_when_the_start_moves(s: SchedulerSession, clock: Clock) -> None:
    lab = make_lab(s)
    ahead = booking_type(s, lab.ws, "Ahead", rules=[NoticeRuleIn(kind="notice", min="PT1H")])
    booked = book(s, ahead, NOW + timedelta(hours=1), NOW + timedelta(hours=2), lab.robot)
    clock.now = NOW + timedelta(minutes=30)
    assert s.bookings.update(booked.id, BookingPatch(end=NOW + timedelta(hours=3))).warnings == []
    with pytest.raises(ValidationFailed) as error:
        s.bookings.update(booked.id, BookingPatch(start=NOW + timedelta(hours=1, minutes=15)))
    assert issue_codes(error.value) == [("booking.too_soon", ("start",))]


def test_a_type_change_checks_everything_but_notice(s: SchedulerSession) -> None:
    lab = make_lab(s)
    plain = booking_type(s, lab.ws, "Plain")
    strict = booking_type(
        s, lab.ws, "Strict", rules=[NoticeRuleIn(kind="notice", min="P1D"), WorkingTimeRuleIn(kind="working_time")]
    )
    evening = book(s, plain, local(10, 19), local(10, 19, 30), lab.scope)  # Thursday, before the clock's now
    with pytest.raises(ValidationFailed) as error:
        s.bookings.update(evening.id, BookingPatch(booking_type_id=strict.id))
    assert issue_codes(error.value) == [("booking.outside_working_time", ("resources", 0))]  # and no booking.too_soon
    morning = book(s, plain, local(10, 9), local(10, 10), lab.scope)
    assert s.bookings.update(morning.id, BookingPatch(booking_type_id=strict.id)).booking_type_id == strict.id


def test_rules_added_later_dont_stop_edits_that_add_nothing(s: SchedulerSession) -> None:
    lab = make_lab(s)
    evening = booking_type(s, lab.ws, "Evening")
    booked = book(s, evening, local(14, 19), local(14, 20), lab.scope)
    s.booking_types.update(
        evening.id, BookingTypePatch(rules=[WorkingTimeRuleIn(kind="working_time")])
    )  # existing bookings stay
    assert s.bookings.update(booked.id, BookingPatch(description="Overnight run")).description == "Overnight run"
    assert s.bookings.update(booked.id, BookingPatch(end=local(14, 19, 30))).end == local(14, 19, 30)
    with pytest.raises(ValidationFailed) as error:
        s.bookings.update(booked.id, BookingPatch(end=local(14, 21)))
    [(_, _, params)] = problems(error.value)
    assert (params["start"], params["end"]) == ("2026-12-14T18:30:00Z", "2026-12-14T20:00:00Z")  # only what it adds


# --- blocked periods ----------------------------------------------------------------------------------------------


def test_a_blocked_period_warns_or_rejects(s: SchedulerSession) -> None:
    lab = make_lab(s)
    plain = booking_type(s, lab.ws, "Plain")
    closing = s.blocked_periods.create(
        BlockedPeriodIn(
            workspace_id=lab.ws.id, name="Year-end closing", start=local(21, 0), end=local(23, 0), on_violation="warn"
        )
    )
    saved = book(s, plain, local(22, 9), local(22, 10), lab.robot)
    blocked = {
        "blocked_period_id": str(closing.id),
        "name": "Year-end closing",
        "start": "2026-12-20T23:00:00Z",
        "end": "2026-12-22T23:00:00Z",
        "resource_id": str(lab.robot.id),
        "resource_name": "Robot",
    }
    assert [(w.code, w.params) for w in saved.warnings] == [("booking.blocked", blocked)]
    s.blocked_periods.update(closing.id, BlockedPeriodPatch(on_violation="reject"))
    with pytest.raises(ValidationFailed) as error:
        book(s, plain, local(22, 11), local(22, 12), lab.robot)
    assert issue_codes(error.value) == [("booking.blocked", ("resources", 0))]
    assert book(s, plain, local(23, 0), local(23, 1), lab.robot).warnings == []  # starting at its end is fine


def test_rules_need_a_booking_inside_the_years_2_to_9998(s: SchedulerSession) -> None:
    lab = make_lab(s)
    for start, end, field in (
        (datetime(1, 1, 1, tzinfo=UTC), datetime(1, 1, 1, 1, tzinfo=UTC), "start"),
        (datetime(9999, 12, 31, 22, tzinfo=UTC), datetime(9999, 12, 31, 23, tzinfo=UTC), "start"),
        (datetime(9998, 12, 30, 8, tzinfo=UTC), datetime(9999, 1, 1, 8, tzinfo=UTC), "end"),
    ):
        with pytest.raises(ValidationFailed) as error:
            book(s, lab.device, start, end, lab.scope)
        assert problems(error.value) == [("value.invalid", (field,), {"reason": "out_of_range"})]
    plain = booking_type(s, lab.ws, "Plain")  # no grid and no rules: the years 1 to 9999, as in M1
    assert book(s, plain, datetime(1, 1, 1, tzinfo=UTC), datetime(1, 1, 1, 1, tzinfo=UTC), lab.scope).warnings == []
