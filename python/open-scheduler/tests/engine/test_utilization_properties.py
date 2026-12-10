"""Utilization's properties (M5 spec §13.4), on random small calendars in zones with clock changes, with random away
and booked loads."""

import dataclasses
from datetime import date, datetime, timedelta
from decimal import Decimal
from fractions import Fraction
from zoneinfo import ZoneInfo

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.calendars import Calendar, working_time
from open_scheduler.engine.intervals import Interval
from open_scheduler.engine.localtime import at, zone
from open_scheduler.engine.utilization import Load, ResourceLoads, measure

from .calendar_helpers import FakeHolidays
from .test_usage_properties import NEAR, calendar_or_none, moments

NO_HOLIDAYS = FakeHolidays({})
QUARTER = timedelta(minutes=15)
CAPACITIES = [Decimal(1), Decimal(8), Decimal(100), Decimal("2.5")]


@st.composite
def window(draw: st.DrawFn) -> tuple[ZoneInfo, Calendar | None, datetime, datetime]:
    zone_name = draw(st.sampled_from(sorted(NEAR)))
    tz = zone(zone_name)
    near = draw(st.sampled_from(NEAR[zone_name]))
    first = near + timedelta(days=draw(st.integers(-2, 0)))
    start = at(first, 0, tz)
    end = at(first + timedelta(days=draw(st.integers(1, 4))), 0, tz)
    return tz, draw(calendar_or_none(zone_name, near)), start, end


@st.composite
def some_loads(draw: st.DrawFn, start: datetime, end: datetime, tz: ZoneInfo, capacity: Decimal) -> list[Load]:
    found: list[Load] = []
    for _ in range(draw(st.integers(0, 3))):
        first = draw(moments(draw(st.sampled_from(_dates(start, end, tz))), tz))
        last = first + QUARTER * draw(st.integers(1, 4 * 24 * 2))
        share = draw(st.sampled_from([Decimal("0.25"), Decimal("0.5"), Decimal(1), Decimal("1.5")]))
        found.append(Load(first, last, capacity * share))
    return found


def _dates(start: datetime, end: datetime, tz: ZoneInfo) -> list[date]:
    first, last = start.astimezone(tz).date(), end.astimezone(tz).date()
    return [first + timedelta(days=offset) for offset in range((last - first).days + 1)]


def _working(calendar: Calendar | None, start: datetime, end: datetime) -> list[Interval]:
    return [(start, end)] if calendar is None else working_time(calendar, start, end, NO_HOLIDAYS)


@st.composite
def cases(draw: st.DrawFn, with_away: bool = True) -> tuple[ResourceLoads, datetime, datetime, ZoneInfo]:
    tz, calendar, start, end = draw(window())
    capacity = draw(st.sampled_from(CAPACITIES))
    away = draw(some_loads(start, end, tz, capacity)) if with_away else []
    booked = draw(some_loads(start, end, tz, capacity))
    return ResourceLoads(capacity, _working(calendar, start, end), away, booked), start, end, tz


@settings(max_examples=300, deadline=None)
@given(cases(), st.data())
def test_a_bucket_split_in_two_adds_up_to_the_whole(
    case: tuple[ResourceLoads, datetime, datetime, ZoneInfo], data: st.DataObject
) -> None:
    loads, start, end, _ = case
    cut = start + QUARTER * data.draw(st.integers(1, (end - start) // QUARTER - 1))
    [whole] = measure(loads, [(start, end)])
    first, second = measure(loads, [(start, cut), (cut, end)])
    assert first.present + second.present == whole.present
    assert first.available + second.available == whole.available
    assert first.booked + second.booked == whole.booked


@settings(max_examples=300, deadline=None)
@given(cases())
def test_available_never_exceeds_present(case: tuple[ResourceLoads, datetime, datetime, ZoneInfo]) -> None:
    loads, start, end, _ = case
    [found] = measure(loads, [(start, end)])
    assert 0 <= found.available <= found.present
    assert found.booked >= 0
    assert (found.ratio is None) == (found.present == 0)


@settings(max_examples=300, deadline=None)
@given(cases(with_away=False))
def test_with_no_away_time_available_equals_present(case: tuple[ResourceLoads, datetime, datetime, ZoneInfo]) -> None:
    loads, start, end, _ = case
    [found] = measure(loads, [(start, end)])
    assert found.available == found.present
    assert found.present * 3600 == sum(((last - first).total_seconds() for first, last in loads.working), 0.0)


@settings(max_examples=100, deadline=None)
@given(st.sampled_from(sorted(NEAR)), st.data())
def test_a_day_around_the_clock_counts_its_real_length(zone_name: str, data: st.DataObject) -> None:
    tz = zone(zone_name)
    day = data.draw(st.sampled_from(NEAR[zone_name]))
    start, end = at(day, 0, tz), at(day + timedelta(days=1), 0, tz)
    [found] = measure(ResourceLoads(Decimal(1), [(start, end)], [], []), [(start, end)])
    assert found.present * 3600 == (end - start).total_seconds()


@settings(max_examples=300, deadline=None)
@given(cases())
def test_peak_is_the_brute_force_max_and_bounds_the_average(
    case: tuple[ResourceLoads, datetime, datetime, ZoneInfo],
) -> None:
    """`peak` (M8 part D plan decision 25) is the max of away + booked over every moment of working time, sampled at
    each change and each working piece's start; the average booked share never exceeds it."""
    loads, start, end, _ = case
    [found] = measure(loads, [(start, end)])
    pieces = [(max(first, start), min(last, end)) for first, last in loads.working if first < end and last > start]
    pieces = [(first, last) for first, last in pieces if first < last]
    if not pieces:
        assert found.peak is None
        return
    moments = {first for first, _ in pieces}
    for load in (*loads.away, *loads.booked):
        moments.update((load.start, load.end))
    inside = [m for m in moments if any(first <= m < last for first, last in pieces)]

    def in_use(moment: datetime) -> Fraction:
        return sum(
            (Fraction(load.amount) for load in (*loads.away, *loads.booked) if load.start <= moment < load.end),
            Fraction(0),
        )

    assert found.peak == max(in_use(moment) for moment in inside)
    assert found.peak is not None
    if found.present:
        assert found.booked / found.present * Fraction(loads.capacity) <= found.peak


@settings(max_examples=300, deadline=None)
@given(cases(), st.data())
def test_the_tentative_share_is_part_of_booked(
    case: tuple[ResourceLoads, datetime, datetime, ZoneInfo], data: st.DataObject
) -> None:
    """M8 part F plan decision 9: `0 ≤ tentative ≤ booked` in every bucket, with away loads around; marking every
    booked load tentative makes it all of `booked`, and none makes it 0."""
    loads, start, end, _ = case
    flags = [data.draw(st.booleans()) for _ in loads.booked]
    flagged = [dataclasses.replace(load, tentative=flag) for load, flag in zip(loads.booked, flags, strict=True)]
    marked = dataclasses.replace(loads, booked=flagged)
    cut = start + QUARTER * data.draw(st.integers(1, (end - start) // QUARTER - 1))
    for found in measure(marked, [(start, cut), (cut, end)]):
        assert 0 <= found.tentative <= found.booked
    every = dataclasses.replace(loads, booked=[dataclasses.replace(load, tentative=True) for load in loads.booked])
    [all_of_it] = measure(every, [(start, end)])
    [none_of_it] = measure(loads, [(start, end)])
    assert all_of_it.tentative == all_of_it.booked and none_of_it.tentative == 0
