"""Granularity, booking-type rules and blocked periods (spec §4)."""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta

import pytest

from open_scheduler.engine import BookingStatus
from open_scheduler.engine.calendars import CalendarException, resolve
from open_scheduler.engine.localtime import at, to_utc, zone
from open_scheduler.engine.rules import (
    BlockedPeriodSpec,
    DurationRule,
    Granularity,
    NoticeRule,
    OnViolation,
    OverlapRule,
    Scope,
    WorkingTimeRule,
    check_blocked,
    check_type_rules,
    on_grid,
)

from .calendar_helpers import OFFICE, level, week
from .rule_helpers import BERLIN, LAB, SICK, VACATION, check, codes, d, local, rules, spec

REJECT, WARN = OnViolation.REJECT, OnViolation.WARN
MONDAY = (2027, 1, 4)


# Granularity (spec §4.1)


@pytest.mark.parametrize(
    ("time", "expected"),
    [((9, 30, 0), True), ((9, 31, 0), False), ((9, 30, 30), False), ((0, 0, 0), True), ((23, 30, 0), True)],
)
def test_minute_steps(time: tuple[int, int, int], expected: bool) -> None:
    assert on_grid(local(*MONDAY, *time), Granularity.MINUTE, 30, BERLIN) is expected


def test_a_grid_time_that_a_gap_skips_moves_with_it() -> None:
    # Berlin, 2027-03-28: clocks jump from 02:00 to 03:00. With 45-minute steps 02:15 is a grid time; it moves to 03:15.
    day = (2027, 3, 28)
    assert on_grid(local(*day, 3, 0), Granularity.MINUTE, 45, BERLIN)
    assert on_grid(local(*day, 3, 15), Granularity.MINUTE, 45, BERLIN)
    assert not on_grid(local(*day, 3, 30), Granularity.MINUTE, 45, BERLIN)


def test_both_occurrences_of_a_repeated_grid_time_are_on_the_grid() -> None:
    first, second = datetime(2027, 10, 31, 0, 30, tzinfo=UTC), datetime(2027, 10, 31, 1, 30, tzinfo=UTC)  # 02:30 twice
    assert on_grid(first, Granularity.MINUTE, 30, BERLIN)
    assert on_grid(second, Granularity.MINUTE, 30, BERLIN)


def test_days_start_at_local_midnight_or_where_a_gap_moves_it() -> None:
    santiago = zone("America/Santiago")
    assert on_grid(to_utc(datetime(2026, 9, 6, 1, 0), santiago), Granularity.DAY, 1, santiago)
    assert on_grid(local(2027, 3, 28), Granularity.DAY, 1, BERLIN)
    assert on_grid(local(2027, 10, 31), Granularity.DAY, 1, BERLIN)
    assert not on_grid(datetime(2027, 1, 4, tzinfo=UTC), Granularity.DAY, 1, BERLIN)  # 01:00 in Berlin
    assert not on_grid(local(2027, 1, 4, 12), Granularity.DAY, 1, BERLIN)


def test_half_days() -> None:
    assert on_grid(local(*MONDAY, 12), Granularity.HALF_DAY, 1, BERLIN)
    assert on_grid(local(*MONDAY), Granularity.HALF_DAY, 1, BERLIN)
    assert not on_grid(local(*MONDAY, 12, 30), Granularity.HALF_DAY, 1, BERLIN)


def test_any_time_is_on_the_any_grid() -> None:
    assert on_grid(local(*MONDAY, 9, 30, 30), Granularity.ANY, 1, BERLIN)


def test_a_misaligned_start_and_end_are_reported_with_their_paths() -> None:
    thirty = rules(granularity=Granularity.MINUTE, step=30)
    found = check(spec("b", local(*MONDAY, 9, 10), local(*MONDAY, 9, 50), "r1"), type_rules=thirty)
    assert [(v.code, v.path, v.reject) for v in found] == [
        ("booking.misaligned", ("start",), True),
        ("booking.misaligned", ("end",), True),
    ]
    assert found[0].params == {"granularity": "minute", "minute_step": 30, "time_zone": "Europe/Berlin"}


def test_an_update_checks_only_the_endpoints_it_changes() -> None:
    thirty = rules(granularity=Granularity.MINUTE, step=30)
    stored = spec("b", local(*MONDAY, 9, 10), local(*MONDAY, 10), "r1")  # off the grid since the zone changed
    assert check(replace(stored, end=local(*MONDAY, 10, 30)), stored, thirty) == []
    assert [v.path for v in check(replace(stored, end=local(*MONDAY, 10, 20)), stored, thirty)] == [("end",)]
    assert check(replace(stored, allocations=()), stored, thirty) == []


def test_a_type_change_checks_both_endpoints() -> None:
    thirty = rules(granularity=Granularity.MINUTE, step=30)
    stored = spec("b", local(*MONDAY, 9, 10), local(*MONDAY, 10), "r1", type_id=SICK)
    assert [v.path for v in check(replace(stored, booking_type_id=LAB), stored, thirty)] == [("start",)]


# Duration (spec §4.2)


def test_duration_limits() -> None:
    lab = rules(DurationRule(d("PT30M"), d("PT8H"), REJECT))
    start = local(*MONDAY, 9)
    assert check(spec("b", start, start + timedelta(minutes=30), "r2"), type_rules=lab) == []
    assert check(spec("b", start, start + timedelta(hours=8), "r2"), type_rules=lab) == []
    short = check(spec("b", start, start + timedelta(minutes=29), "r2"), type_rules=lab)
    assert [(v.code, v.path, dict(v.params)) for v in short] == [("booking.too_short", ("end",), {"min": "PT30M"})]
    long = check(spec("b", start, start + timedelta(hours=8, minutes=1), "r2"), type_rules=lab)
    assert [(v.code, dict(v.params)) for v in long] == [("booking.too_long", {"max": "PT8H"})]


def test_a_rule_kind_can_warn_and_reject_at_different_lengths() -> None:
    lab = rules(DurationRule(None, d("PT4H"), WARN), DurationRule(None, d("PT8H"), REJECT))
    start = local(*MONDAY, 9)
    assert [(v.code, v.reject) for v in check(spec("b", start, start + timedelta(hours=5), "r2"), type_rules=lab)] == [
        ("booking.too_long", False)
    ]
    assert [v.reject for v in check(spec("b", start, start + timedelta(hours=9), "r2"), type_rules=lab)] == [
        False,
        True,
    ]


def test_days_count_in_local_time() -> None:
    vacation = rules(DurationRule(None, d("P1D"), REJECT))
    saturday = local(2027, 3, 27)
    assert (
        check(spec("b", saturday + timedelta(days=1), local(2027, 3, 29), "r2"), type_rules=vacation) == []
    )  # 23 hours
    assert check(spec("b", saturday, local(2027, 3, 28, 1), "r2"), type_rules=vacation) != []


def test_a_day_that_a_gap_starts_at_one_still_lasts_a_day() -> None:
    # In Santiago clocks jump from 00:00 to 01:00 on Sunday 2027-09-05, so that day starts at 01:00 (spec §2.3).
    santiago = zone("America/Santiago")
    one_day = rules(DurationRule(d("P1D"), d("P1D"), REJECT), granularity=Granularity.DAY)
    for first in (date(2027, 9, 4), date(2027, 9, 5)):
        booking = spec("b", at(first, 0, santiago), at(first + timedelta(days=1), 0, santiago), "r2")
        found = check_type_rules(booking, None, one_day, tz=santiago, now=local(2027, 1, 1), calendars={}, existing=())
        assert found == [], first


def test_duration_is_checked_only_when_the_times_or_the_type_change() -> None:
    lab = rules(DurationRule(d("PT30M"), None, REJECT))
    stored = spec("b", local(*MONDAY, 9), local(*MONDAY, 9, 10), "r2")
    assert (
        check(
            replace(stored, allocations=(*stored.allocations, *spec("x", stored.start, stored.end, "r3").allocations)),
            stored,
            lab,
        )
        == []
    )
    assert codes(check(replace(stored, booking_type_id=SICK), stored, lab)) == ["booking.too_short"]


# Notice (spec §4.2)


def test_notice() -> None:
    now = local(*MONDAY, 8)
    soon = rules(NoticeRule(d("PT1H"), d("P90D"), REJECT))
    hour = timedelta(hours=1)
    found = check(spec("b", now + hour - timedelta(minutes=1), now + 2 * hour, "r2"), type_rules=soon, now=now)
    assert [(v.code, v.path, dict(v.params)) for v in found] == [("booking.too_soon", ("start",), {"min": "PT1H"})]
    assert check(spec("b", now + hour, now + 2 * hour, "r2"), type_rules=soon, now=now) == []
    far = local(2027, 4, 5)  # 91 days ahead
    assert codes(check(spec("b", far, far + hour, "r2"), type_rules=soon, now=now)) == ["booking.too_far_ahead"]


def test_notice_runs_on_a_create_and_when_the_start_changes() -> None:
    now = local(*MONDAY, 8)
    soon = rules(NoticeRule(d("PT1H"), None, REJECT))
    stored = spec("b", local(*MONDAY, 8, 30), local(*MONDAY, 9), "r2")
    assert check(replace(stored, end=local(*MONDAY, 10)), stored, soon, now=now) == []
    assert (
        check(replace(stored, booking_type_id=SICK), stored, soon, now=now) == []
    )  # a past booking can be reclassified
    assert codes(check(replace(stored, start=local(*MONDAY, 8, 45)), stored, soon, now=now)) == ["booking.too_soon"]


# Working time (spec §4.2, §4.3)


def test_working_time_for_the_whole_booking() -> None:
    entire = rules(WorkingTimeRule(Scope.ENTIRE, REJECT))
    found = check(spec("b", local(*MONDAY, 16), local(*MONDAY, 18), "r1"), type_rules=entire)
    assert [(v.code, v.path) for v in found] == [("booking.outside_working_time", ("resources", 0))]
    assert found[0].params == {
        "resource_id": "r1",
        "scope": "entire",
        "start": local(*MONDAY, 17),
        "end": local(*MONDAY, 18),
    }
    assert check(spec("b", local(*MONDAY, 16), local(*MONDAY, 17), "r1"), type_rules=entire) == []
    assert codes(check(spec("b", local(*MONDAY, 8), local(*MONDAY, 17), "r1"), type_rules=entire)) == [
        "booking.outside_working_time"
    ]


def test_working_time_at_the_endpoints() -> None:
    endpoints = rules(WorkingTimeRule(Scope.ENDPOINTS, REJECT))
    assert check(spec("b", local(*MONDAY, 16), local(*MONDAY, 17), "r1"), type_rules=endpoints) == []
    late = check(spec("b", local(*MONDAY, 16), local(*MONDAY, 18), "r1"), type_rules=endpoints)
    assert [(v.code, v.params["scope"]) for v in late] == [("booking.outside_working_time", "endpoints")]
    assert late[0].params["start"] == local(*MONDAY, 17)
    early = check(spec("b", local(*MONDAY, 8), local(*MONDAY, 17), "r1"), type_rules=endpoints)
    assert [(v.params["start"], v.params["end"]) for v in early] == [(local(*MONDAY, 0), local(*MONDAY, 9))]
    overnight = check(spec("b", local(*MONDAY, 16), local(2027, 1, 5, 10), "r1"), type_rules=endpoints)
    assert overnight == []  # both ends fall in working time; the night between doesn't matter here


def test_an_end_may_fall_exactly_when_working_time_starts() -> None:
    endpoints = rules(WorkingTimeRule(Scope.ENDPOINTS, REJECT))
    loan = spec("b", local(*MONDAY, 16), local(2027, 1, 5, 9), "r1")  # back when the office opens on Tuesday
    assert check(loan, type_rules=endpoints) == []
    lunch = resolve([level("lunch", weeks=[week(mon="09:00-12:00,13:00-17:00")])])
    morning = spec("b", local(*MONDAY, 9), local(*MONDAY, 13), "r1")  # back when the lunch break ends
    assert check(morning, type_rules=endpoints, calendars={"r1": lunch}) == []
    nights = resolve([level("nights", weeks=[week(tue="00:00-06:00")])])
    a_week = spec("b", local(2027, 1, 5, 2), local(2027, 1, 12), "r1")  # back at midnight, when it opens again
    assert check(a_week, type_rules=endpoints, calendars={"r1": nights}) == []
    late_start = check(spec("b", local(*MONDAY, 17), local(2027, 1, 5, 10), "r1"), type_rules=endpoints)
    assert [(v.params["start"], v.params["end"]) for v in late_start] == [(local(*MONDAY, 17), local(2027, 1, 5))]


def test_a_resource_without_a_calendar_always_works() -> None:
    both = rules(WorkingTimeRule(Scope.ENTIRE, REJECT), WorkingTimeRule(Scope.ENDPOINTS, REJECT))
    assert check(spec("b", local(*MONDAY, 2), local(*MONDAY, 3), "r2"), type_rules=both) == []


def test_an_update_is_checked_for_the_time_it_adds() -> None:
    entire = rules(WorkingTimeRule(Scope.ENTIRE, REJECT))
    stored = spec("b", local(*MONDAY, 16), local(*MONDAY, 18), "r1")  # already reaches past closing time
    later = check(replace(stored, end=local(*MONDAY, 19)), stored, entire)
    assert [(v.params["start"], v.params["end"]) for v in later] == [(local(*MONDAY, 18), local(*MONDAY, 19))]
    assert check(replace(stored, end=local(*MONDAY, 17, 30)), stored, entire) == []
    assert check(stored, stored, entire) == []


def test_an_update_checks_the_endpoints_it_changes_and_new_resources() -> None:
    endpoints = rules(WorkingTimeRule(Scope.ENDPOINTS, REJECT))
    stored = spec("b", local(*MONDAY, 8), local(*MONDAY, 12), "r2")  # starts before opening on r1's calendar
    with_r1 = replace(stored, allocations=spec("x", stored.start, stored.end, "r2", "r1").allocations)
    assert [v.path for v in check(with_r1, stored, endpoints)] == [("resources", 1)]
    on_r1 = spec("b", local(*MONDAY, 8), local(*MONDAY, 12), "r1")
    assert check(replace(on_r1, end=local(*MONDAY, 13)), on_r1, endpoints) == []


def test_some_working_time_in_the_booking() -> None:
    """`some`: a booking with no working time at all in it is refused; a weekend inside one, or at its edge, isn't."""
    some = rules(WorkingTimeRule(Scope.SOME, REJECT))
    friday, saturday, sunday = local(2027, 1, 1), local(2027, 1, 2), local(2027, 1, 3)
    monday, tuesday = local(*MONDAY), local(2027, 1, 5)
    found = check(spec("b", saturday, monday, "r1"), type_rules=some)
    assert [(v.code, v.path, v.reject) for v in found] == [("booking.outside_working_time", ("resources", 0), True)]
    assert found[0].params == {"resource_id": "r1", "scope": "some", "start": saturday, "end": monday}
    assert codes(check(spec("b", saturday, sunday, "r1"), type_rules=some)) == ["booking.outside_working_time"]
    for start, end in ((friday, tuesday), (friday, sunday), (sunday, tuesday), (local(2026, 12, 23), sunday)):
        assert check(spec("b", start, end, "r1"), type_rules=some) == []
    a_minute = spec("b", saturday, local(*MONDAY, 9, 1), "r1")
    assert check(a_minute, type_rules=some) == []
    assert codes(check(spec("b", saturday, local(*MONDAY, 9), "r1"), type_rules=some)) == [
        "booking.outside_working_time"
    ]


def test_some_working_time_on_a_holiday_and_in_the_booked_half() -> None:
    some = rules(WorkingTimeRule(Scope.SOME, REJECT), granularity=Granularity.HALF_DAY)
    epiphany = local(2027, 1, 6), local(2027, 1, 7)  # a Wednesday
    closed = resolve(
        [level("office", weeks=[OFFICE], exceptions=[CalendarException(date(2027, 1, 6), date(2027, 1, 6), ())])]
    )
    assert check(spec("b", *epiphany, "r1"), type_rules=some) == []
    assert codes(check(spec("b", *epiphany, "r1"), type_rules=some, calendars={"r1": closed})) == [
        "booking.outside_working_time"
    ]
    assert check(spec("b", epiphany[0], local(2027, 1, 8), "r1"), type_rules=some, calendars={"r1": closed}) == []
    mornings = {"r1": resolve([level("mornings", weeks=[week(mon="08:00-12:00")])])}
    morning, afternoon = (local(*MONDAY), local(*MONDAY, 12)), (local(*MONDAY, 12), local(2027, 1, 5))
    assert check(spec("b", *morning, "r1"), type_rules=some, calendars=mornings) == []
    assert codes(check(spec("b", *afternoon, "r1"), type_rules=some, calendars=mornings)) == [
        "booking.outside_working_time"
    ]


def test_some_working_time_is_asked_of_each_resource_with_a_calendar() -> None:
    some = rules(WorkingTimeRule(Scope.SOME, WARN))
    weekend = spec("b", local(2027, 1, 2), local(*MONDAY), "r2", "r1")
    found = check(weekend, type_rules=some)
    assert [(v.path, v.reject) for v in found] == [(("resources", 1), False)]  # r2 has no calendar: it always works


def test_an_update_may_not_leave_a_booking_without_working_time() -> None:
    """What the change does counts (spec §4.3): shortened to its weekend, or moved there, a booking loses its working
    time; one that never had any may be shortened or left as it is, but not moved or lengthened over more of it."""
    some = rules(WorkingTimeRule(Scope.SOME, REJECT))
    refused = ["booking.outside_working_time"]
    long = spec("b", local(2027, 1, 1), local(2027, 1, 5), "r1")  # Friday to Monday
    weekend = replace(long, start=local(2027, 1, 2), end=local(*MONDAY))
    saturday = replace(weekend, end=local(2027, 1, 3))
    assert codes(check(weekend, long, some)) == refused
    assert check(weekend, weekend, some) == []
    assert check(saturday, weekend, some) == []
    assert codes(check(weekend, saturday, some)) == refused
    assert codes(check(replace(saturday, start=local(2027, 1, 3), end=local(*MONDAY)), saturday, some)) == refused
    assert check(replace(weekend, end=local(2027, 1, 5)), weekend, some) == []
    with_r1 = replace(weekend, allocations=spec("x", weekend.start, weekend.end, "r2", "r1").allocations)
    on_r2 = replace(weekend, allocations=spec("x", weekend.start, weekend.end, "r2").allocations)
    assert [v.path for v in check(with_r1, on_r2, some)] == [("resources", 1)]
    assert codes(check(weekend, replace(weekend, booking_type_id=SICK), some)) == refused


# Overlap (spec §4.2)


def test_no_overlap_with_bookings_of_the_same_type() -> None:
    no_overlap = rules(OverlapRule(frozenset(), REJECT))
    first = spec("v1", local(2027, 1, 4), local(2027, 1, 6), "r1", type_id=VACATION)
    second = spec("v2", local(2027, 1, 5), local(2027, 1, 7), "r1", type_id=VACATION)
    found = check(second, type_rules=no_overlap, existing=[first])
    assert [(v.code, v.path) for v in found] == [("booking.overlap", ("resources", 0))]
    assert found[0].params == {
        "resource_id": "r1",
        "start": local(2027, 1, 5),
        "end": local(2027, 1, 6),
        "booking_ids": ["v1"],
    }
    assert (
        check(
            replace(second, allocations=spec("x", second.start, second.end, "r2").allocations),
            type_rules=no_overlap,
            existing=[first],
        )
        == []
    )


def test_a_declined_or_cancelled_vacation_leaves_its_place_free() -> None:
    no_overlap = rules(OverlapRule(frozenset(), REJECT))
    second = spec("v2", local(2027, 1, 5), local(2027, 1, 7), "r1", type_id=VACATION)
    for status in (BookingStatus.DECLINED, BookingStatus.CANCELLED):
        first = replace(spec("v1", local(2027, 1, 4), local(2027, 1, 6), "r1", type_id=VACATION), status=status)
        assert check(second, type_rules=no_overlap, existing=[first]) == []


def test_overlap_only_counts_the_listed_types() -> None:
    sick = spec("s1", local(2027, 1, 4), local(2027, 1, 6), "r1", type_id=SICK)
    vacation = spec("v2", local(2027, 1, 5), local(2027, 1, 7), "r1", type_id=VACATION)
    assert check(vacation, type_rules=rules(OverlapRule(frozenset(), REJECT)), existing=[sick]) == []
    listed = rules(OverlapRule(frozenset({VACATION, SICK}), REJECT))
    assert codes(check(vacation, type_rules=listed, existing=[sick])) == ["booking.overlap"]


def test_an_update_that_shrinks_or_keeps_its_own_place_passes() -> None:
    no_overlap = rules(OverlapRule(frozenset(), REJECT))
    first = spec("v1", local(2027, 1, 4), local(2027, 1, 6), "r1", type_id=VACATION)
    stored = spec("v2", local(2027, 1, 5), local(2027, 1, 8), "r1", type_id=VACATION)
    assert check(replace(stored, end=local(2027, 1, 7)), stored, no_overlap, existing=[first, stored]) == []
    moved = replace(stored, start=local(2027, 1, 6), end=local(2027, 1, 9))
    assert check(moved, stored, no_overlap, existing=[first, stored]) == []


# Blocked periods (spec §4.4)


YEAR_END = BlockedPeriodSpec("p1", "Year-end", local(2027, 12, 20), local(2028, 1, 1), frozenset(), None, WARN)


def test_a_blocked_period_without_types_or_nodes_stops_every_booking() -> None:
    found = check_blocked(spec("b", local(2027, 12, 22), local(2027, 12, 23), "r1"), None, [YEAR_END])
    assert [(v.code, v.reject, v.path) for v in found] == [("booking.blocked", False, ("resources", 0))]
    assert found[0].params == {
        "blocked_period_id": "p1",
        "name": "Year-end",
        "start": local(2027, 12, 20),
        "end": local(2028, 1, 1),
        "resource_id": "r1",
    }


def test_a_blocked_period_stops_only_its_types_and_resources() -> None:
    vacations = replace(YEAR_END, booking_type_ids=frozenset({VACATION}))
    assert check_blocked(spec("b", local(2027, 12, 22), local(2027, 12, 23), "r1"), None, [vacations]) == []
    only_r2 = replace(YEAR_END, resource_ids=frozenset({"r2"}), on_violation=REJECT)
    assert check_blocked(spec("b", local(2027, 12, 22), local(2027, 12, 23), "r1"), None, [only_r2]) == []
    found = check_blocked(spec("b", local(2027, 12, 22), local(2027, 12, 23), "r1", "r2"), None, [only_r2])
    assert [(v.path, v.reject) for v in found] == [(("resources", 1), True)]


def test_a_blocked_period_checks_only_the_time_an_update_adds() -> None:
    stored = spec("b", local(2027, 12, 18), local(2027, 12, 22), "r1")
    assert check_blocked(replace(stored, end=local(2027, 12, 21)), stored, [YEAR_END]) == []
    assert codes(check_blocked(replace(stored, end=local(2027, 12, 23)), stored, [YEAR_END])) == ["booking.blocked"]
    assert check_blocked(spec("b", local(2027, 12, 1), local(2027, 12, 20), "r1"), None, [YEAR_END]) == []
