"""Utilization's fixed cases (M5 spec §13.2, §20): what a resource's shared bookings use of what it has, per bucket."""

import time
from datetime import date, datetime, timedelta
from decimal import Decimal
from fractions import Fraction

import pytest

from open_scheduler.engine.calendars import Calendar, resolve, working_time
from open_scheduler.engine.holidays import HolidayRegion
from open_scheduler.engine.intervals import Interval
from open_scheduler.engine.localtime import at, zone
from open_scheduler.engine.utilization import (
    Load,
    Measure,
    ResourceLoads,
    State,
    UtilizationStep,
    measure,
    utilization_buckets,
)

from .calendar_helpers import OFFICE, FakeHolidays, level, week

BERLIN = zone("Europe/Berlin")
NO_HOLIDAYS = FakeHolidays({})
# Monday 2027-01-11 to Sunday 2027-01-17, in Berlin.
MONDAY = date(2027, 1, 11)


def day(offset: int, hour: int = 0) -> datetime:
    """`hour` o'clock Berlin time, `offset` days after MONDAY, in UTC."""
    return at(MONDAY + timedelta(days=offset), hour * 60, BERLIN)


def days(first: int, last: int) -> list[Interval]:
    """Day buckets from MONDAY + first to MONDAY + last, inclusive."""
    return utilization_buckets(day(first), day(last + 1), UtilizationStep.DAY, BERLIN)


def office(holidays: FakeHolidays = NO_HOLIDAYS, calendar: Calendar | None = None) -> list[Interval]:
    """Working time from Monday to the next Monday: 9–17 on weekdays."""
    found = calendar or resolve([level("office", weeks=[OFFICE], holidays=[HolidayRegion("XX")])])
    return working_time(found, day(0), day(7), holidays)


def loads(
    working: list[Interval],
    away: list[Load] | None = None,
    booked: list[Load] | None = None,
    capacity: str = "100",
) -> ResourceLoads:
    return ResourceLoads(Decimal(capacity), working, away or [], booked or [])


def load(start: datetime, end: datetime, amount: str) -> Load:
    return Load(start, end, Decimal(amount))


def numbers(found: Measure) -> tuple[State, Fraction, Fraction, Fraction, Fraction | None]:
    return found.state, found.present, found.available, found.booked, found.ratio


def test_the_demos_60_plus_60_is_120_percent() -> None:
    [wednesday] = measure(
        loads(office(), booked=[load(day(0), day(12), "60"), load(day(2), day(5), "60")]),
        days(2, 2),
    )
    assert numbers(wednesday) == (State.WORKING, 8, 8, Fraction(48, 5), Fraction(6, 5))


def test_a_week_with_two_days_away_measures_the_three_days_there() -> None:
    [whole] = measure(
        loads(office(), away=[load(day(3), day(5), "100")], booked=[load(day(0), day(5), "50")]),
        utilization_buckets(day(0), day(7), UtilizationStep.WEEK, BERLIN),
    )
    assert numbers(whole) == (State.WORKING, 24, 24, 12, Fraction(1, 2))
    by_day = measure(
        loads(office(), away=[load(day(3), day(5), "100")], booked=[load(day(0), day(5), "50")]),
        days(0, 6),
    )
    assert [found.state for found in by_day] == [State.WORKING] * 3 + [State.AWAY] * 2 + [State.OFF] * 2
    assert [found.ratio for found in by_day[3:]] == [None] * 4


def test_a_part_time_week_counts_only_its_days() -> None:
    part_time = resolve(
        [level("part", weeks=[week(mon="09:00-17:00", tue="09:00-17:00", wed="09:00-17:00")])],
    )
    working = working_time(part_time, day(0), day(7), NO_HOLIDAYS)
    [whole] = measure(
        loads(working, booked=[load(day(0), day(7), "80")]),
        utilization_buckets(day(0), day(7), UtilizationStep.WEEK, BERLIN),
    )
    assert numbers(whole) == (State.WORKING, 24, 24, Fraction(96, 5), Fraction(4, 5))
    assert measure(loads(working), days(3, 3))[0].state is State.OFF


def test_a_holiday_is_off_and_leaves_its_week() -> None:
    holidays = FakeHolidays({"XX": {MONDAY + timedelta(days=2): "A holiday"}})
    working = office(holidays)
    assert measure(loads(working), days(2, 2))[0].state is State.OFF
    [whole] = measure(
        loads(working, booked=[load(day(0), day(7), "50")]),
        utilization_buckets(day(0), day(7), UtilizationStep.WEEK, BERLIN),
    )
    assert numbers(whole) == (State.WORKING, 32, 32, 16, Fraction(1, 2))


@pytest.mark.parametrize(("change", "hours"), [(date(2027, 3, 28), 23), (date(2027, 10, 31), 25)])
def test_a_day_with_a_clock_change_counts_its_real_length(change: date, hours: int) -> None:
    start, end = at(change, 0, BERLIN), at(change + timedelta(days=1), 0, BERLIN)
    [found] = measure(loads([(start, end)], booked=[load(start, end, "100")]), [(start, end)])
    assert numbers(found) == (State.WORKING, hours, hours, hours, 1)


def test_mixed_units_give_the_same_shares() -> None:
    [hours] = measure(loads(office(), booked=[load(day(0), day(1), "4.8")], capacity="8"), days(0, 0))
    [percent] = measure(loads(office(), booked=[load(day(0), day(1), "60")], capacity="100"), days(0, 0))
    assert numbers(hours) == numbers(percent) == (State.WORKING, 8, 8, Fraction(24, 5), Fraction(3, 5))


def test_a_resource_without_a_calendar_works_around_the_clock() -> None:
    [found] = measure(loads([(day(5), day(6))], booked=[load(day(5, 10), day(5, 16), "100")]), days(5, 5))
    assert numbers(found) == (State.WORKING, 24, 24, 6, Fraction(1, 4))


def test_away_at_partial_load_halves_what_is_available() -> None:
    [found] = measure(
        loads(office(), away=[load(day(0), day(1), "50")], booked=[load(day(0), day(1), "25")]),
        days(0, 0),
    )
    assert numbers(found) == (State.WORKING, 8, 4, 2, Fraction(1, 2))


def test_wholly_away_on_a_working_day_is_away() -> None:
    [found] = measure(
        loads(office(), away=[load(day(0), day(1), "100")], booked=[load(day(0), day(1), "50")]), days(0, 0)
    )
    assert numbers(found) == (State.AWAY, 0, 0, 0, None)


def test_away_above_capacity_is_wholly_away() -> None:
    [found] = measure(loads(office(), away=[load(day(0), day(1), "60"), load(day(0), day(1), "60")]), days(0, 0))
    assert found.state is State.AWAY


def test_away_for_part_of_a_day_leaves_the_rest() -> None:
    [found] = measure(
        loads(office(), away=[load(day(0, 9), day(0, 13), "100")], booked=[load(day(0), day(1), "100")]),
        days(0, 0),
    )
    assert numbers(found) == (State.WORKING, 4, 4, 4, 1)


def test_a_load_counts_only_its_part_inside_the_bucket() -> None:
    [monday, tuesday] = measure(loads(office(), booked=[load(day(0, 13), day(1, 11), "100")]), days(0, 1))
    assert (monday.booked, tuesday.booked) == (4, 2)


def test_booked_without_working_time_counts_nothing() -> None:
    [saturday] = measure(loads(office(), booked=[load(day(5), day(7), "100")]), days(5, 5))
    assert numbers(saturday) == (State.OFF, 0, 0, 0, None)


def test_overlapping_loads_add_up() -> None:
    [found] = measure(
        loads(office(), booked=[load(day(0, 9), day(0, 13), "50"), load(day(0, 11), day(0, 17), "50")]),
        days(0, 0),
    )
    # 9–11 at 50, 11–13 at 100, 13–17 at 50: 1 + 2 + 2 hours of capacity.
    assert found.booked == 5


def test_a_year_of_working_pieces_is_measured_in_one_pass() -> None:
    """Review I1: each bucket finds its working pieces without scanning all of them, so a year of days over a
    calendar of 10 pieces a day stays fast (it took about half a second when each bucket clipped every piece)."""
    first = day(0)
    working = [
        (first + timedelta(days=offset, minutes=60 * piece), first + timedelta(days=offset, minutes=60 * piece + 50))
        for offset in range(399)
        for piece in range(10)
    ]
    booked = [
        load(first + timedelta(days=offset), first + timedelta(days=offset + 3), "30") for offset in range(0, 399, 2)
    ]
    buckets = days(0, 398)
    started = time.perf_counter()
    found = measure(loads(working, booked=booked), buckets)
    assert time.perf_counter() - started < 0.15
    assert len(found) == 399
    assert found[0].present == Fraction(50 * 10, 60)


class TestBuckets:
    def test_days_follow_the_zone_across_a_clock_change(self) -> None:
        start, end = at(date(2027, 3, 27), 0, BERLIN), at(date(2027, 3, 30), 0, BERLIN)
        found = utilization_buckets(start, end, UtilizationStep.DAY, BERLIN)
        assert [(last - first) / timedelta(hours=1) for first, last in found] == [24, 23, 24]
        assert found[-1][1] == end

    def test_weeks_start_on_monday_by_default_and_on_sunday_with_7(self) -> None:
        start, end = day(-3), day(14)  # Friday to the Monday two weeks on
        assert [begin for begin, _ in utilization_buckets(start, end, UtilizationStep.WEEK, BERLIN)] == [
            start,
            day(0),
            day(7),
        ]
        sundays = utilization_buckets(start, end, UtilizationStep.WEEK, BERLIN, week_start=7)
        assert [begin for begin, _ in sundays] == [start, day(-1), day(6), day(13)]

    def test_months_start_on_the_first(self) -> None:
        start = at(date(2027, 1, 20), 0, BERLIN)
        found = utilization_buckets(start, at(date(2027, 4, 10), 0, BERLIN), UtilizationStep.MONTH, BERLIN)
        assert [begin for begin, _ in found] == [
            start,
            at(date(2027, 2, 1), 0, BERLIN),
            at(date(2027, 3, 1), 0, BERLIN),
            at(date(2027, 4, 1), 0, BERLIN),
        ]

    def test_the_window_clips_the_first_and_last_bucket(self) -> None:
        found = utilization_buckets(day(0, 12), day(2, 6), UtilizationStep.DAY, BERLIN)
        assert found == [(day(0, 12), day(1)), (day(1), day(2)), (day(2), day(2, 6))]

    def test_one_day(self) -> None:
        assert utilization_buckets(day(0), day(1), UtilizationStep.DAY, BERLIN) == [(day(0), day(1))]

    def test_an_empty_window_has_no_buckets(self) -> None:
        assert utilization_buckets(day(1), day(1), UtilizationStep.DAY, BERLIN) == []
        assert utilization_buckets(day(1), day(0), UtilizationStep.WEEK, BERLIN) == []

    def test_week_start_must_be_a_day_of_the_week(self) -> None:
        with pytest.raises(ValueError, match="week_start"):
            utilization_buckets(day(0), day(7), UtilizationStep.WEEK, BERLIN, week_start=0)


# --- peak: the most units in use at once (M8 spec §5.2, part D plan decision 25) -------------------------------------


def test_peak_is_the_most_units_in_use_at_once() -> None:
    """Five laptops: loans of 1 and 1 overlap on Tuesday afternoon, a loan of 2 on Wednesday; Thursday is free."""
    working = office()
    found = measure(
        loads(
            working,
            booked=[
                load(day(1, 9), day(1, 17), "1"),
                load(day(1, 13), day(2, 12), "1"),
                load(day(2, 14), day(2, 16), "2"),
            ],
            capacity="5",
        ),
        days(0, 5),
    )
    assert [m.peak for m in found] == [Fraction(0), Fraction(2), Fraction(2), Fraction(0), Fraction(0), None]


def test_peak_counts_only_working_time_and_away_units() -> None:
    """A loan at night doesn't count; two laptops in maintenance (`everywhere`, so away) do."""
    working = office()
    [tuesday, wednesday] = measure(
        loads(
            working,
            away=[load(day(2, 8), day(2, 18), "2")],
            booked=[load(day(1, 19), day(1, 23), "3"), load(day(2, 10), day(2, 11), "1")],
            capacity="5",
        ),
        days(1, 2),
    )
    assert tuesday.peak == 0
    assert wednesday.peak == 3


def test_a_wholly_away_day_peaks_at_its_capacity() -> None:
    [found] = measure(loads(office(), away=[load(day(0, 0), day(1, 0), "5")], capacity="5"), days(0, 0))
    assert found.state is State.AWAY
    assert found.peak == 5


def test_a_tentative_load_counts_in_booked_and_in_its_own_share() -> None:
    """M8 part F plan decision 9: `tentative` is the part of `booked` that tentative bookings use."""
    maybe = Load(day(0), day(5), Decimal(40), tentative=True)
    [monday] = measure(loads(office(), booked=[load(day(0), day(5), "60"), maybe]), days(0, 0))
    assert (monday.booked, monday.tentative, monday.ratio) == (8, Fraction(16, 5), 1)
    [firm] = measure(loads(office(), booked=[load(day(0), day(5), "60")]), days(0, 0))
    assert firm.tentative == 0
