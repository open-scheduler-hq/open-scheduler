"""Property tests for calendars (spec §3.3, §12).

Hours are drawn on quarter hours and the zones' offsets are whole half hours, so whether a moment works is constant
within each UTC quarter hour: checking one moment per quarter hour checks them all.
"""

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from itertools import pairwise

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.calendars import (
    Calendar,
    CalendarException,
    CalendarLevel,
    HolidayRegion,
    Hours,
    WeekPattern,
    day_plan,
    non_working,
    resolve,
    working_time,
)
from open_scheduler.engine.localtime import to_utc, zone

from .calendar_helpers import FakeHolidays

ZONES = ("UTC", "Europe/Berlin", "America/New_York", "America/Santiago", "Australia/Lord_Howe")
QUARTER = timedelta(minutes=15)


def change_days(name: str) -> list[date]:
    """The local dates in 2026–2028 on which the zone's offset changes (one ordinary date for UTC)."""
    tz = zone(name)

    def offset(day: date) -> timedelta | None:
        return to_utc(datetime.combine(day, time()), tz).astimezone(tz).utcoffset()

    days = [date(2026, 1, 1) + timedelta(days=n) for n in range(3 * 366)]
    return [day for day in days if offset(day) != offset(day + timedelta(days=1))] or [date(2027, 3, 28)]


CHANGE_DAYS = {name: change_days(name) for name in ZONES}


@st.composite
def day_hours(draw: st.DrawFn) -> tuple[Hours, ...]:
    points = sorted(draw(st.sets(st.integers(0, 96), max_size=6)))
    if len(points) % 2:
        points = points[:-1]
    return tuple(Hours(points[i] * 15, points[i + 1] * 15) for i in range(0, len(points), 2))


@st.composite
def scenario(draw: st.DrawFn) -> tuple[Calendar, FakeHolidays, datetime, datetime]:
    name = draw(st.sampled_from(ZONES))
    around = draw(st.sampled_from(CHANGE_DAYS[name])) + timedelta(days=draw(st.integers(-1, 1)))
    near = st.integers(-3, 3).map(lambda days: around + timedelta(days=days))
    table: dict[str, dict[date, str]] = {}
    levels: list[CalendarLevel] = []
    depth = draw(st.integers(1, 3))
    for index in range(depth):
        weeks: list[WeekPattern] = []
        if draw(st.booleans()):
            weeks.append(WeekPattern(None, tuple(draw(day_hours()) for _ in range(7))))
            if draw(st.booleans()):
                weeks.append(WeekPattern(draw(near), tuple(draw(day_hours()) for _ in range(7))))
        exceptions: list[CalendarException] = []
        for start in sorted(set(draw(st.lists(near, max_size=2)))):
            end = start + timedelta(days=draw(st.integers(0, 1)))
            if exceptions and start <= exceptions[-1].end_date:
                continue
            value = draw(st.sampled_from([Decimal(1), Decimal("0.5")]))
            exceptions.append(CalendarException(start, end, draw(day_hours()), f"x{index}", value))
        country = f"H{index}"
        table[country] = {day: f"holiday {index}" for day in draw(st.sets(near, max_size=2))}
        levels.append(
            CalendarLevel(
                f"c{index}",
                f"c{index + 1}" if index + 1 < depth else None,
                name if index == depth - 1 else draw(st.sampled_from([None, name])),
                tuple(weeks),
                (HolidayRegion(country),),
                tuple(exceptions),
            )
        )
    tz = zone(name)
    start = to_utc(datetime(around.year, around.month, around.day), tz).replace(second=0)
    start -= timedelta(minutes=start.minute % 15) + QUARTER * draw(st.integers(0, 8))
    end = start + QUARTER * draw(st.integers(1, 4 * 24 * 3))
    return resolve(levels), FakeHolidays(table), start, end


def contains(intervals: list[tuple[datetime, datetime]], moment: datetime) -> bool:
    return any(start <= moment < end for start, end in intervals)


@settings(max_examples=150, deadline=None)
@given(scenario())
def test_working_time_matches_the_wall_clock(case: tuple[Calendar, FakeHolidays, datetime, datetime]) -> None:
    calendar, holidays, start, end = case
    tz = zone(calendar.time_zone)
    working = working_time(calendar, start, end, holidays)
    plans: dict[date, tuple[Hours, ...]] = {}
    moment = start
    while moment < end:
        wall = moment.astimezone(tz).replace(tzinfo=None)
        if to_utc(wall, tz) == moment:  # skip the second pass through a repeated hour (spec §2.3: the first counts)
            day = wall.date()
            if day not in plans:
                plans[day] = day_plan(calendar, day, holidays).hours
            minute = wall.hour * 60 + wall.minute
            expected = any(hours.start <= minute < hours.end for hours in plans[day])
            assert contains(working, moment) == expected, (moment, wall)
        moment += QUARTER


@settings(max_examples=150, deadline=None)
@given(scenario())
def test_working_and_non_working_time_cover_the_window_once(
    case: tuple[Calendar, FakeHolidays, datetime, datetime],
) -> None:
    calendar, holidays, start, end = case
    segments = non_working(calendar, start, end, holidays)
    working = [(s, e, "work") for s, e in working_time(calendar, start, end, holidays)]
    pieces = sorted(working + [(segment.start, segment.end, segment.kind) for segment in segments])
    assert pieces, "a window is never empty here"
    assert pieces[0][0] == start
    assert pieces[-1][1] == end
    for (_, previous_end, _), (next_start, next_end, _) in pairwise(pieces):
        assert previous_end == next_start
        assert next_start < next_end
    for previous, following in pairwise(segments):  # neighbours with the same kind and name are merged
        assert previous.end < following.start or (previous.kind, previous.name) != (following.kind, following.name)
