"""Usage against a minute-by-minute count (spec §6.2, §12): on random small calendars in zones with DST, bookings of
up to three days on one to three resources, for every unit and subject."""

from collections.abc import Sequence
from dataclasses import replace
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.calendars import Calendar, CalendarException, day_plan, resolve, working_time
from open_scheduler.engine.localtime import at, local_date, zone
from open_scheduler.engine.quotas import QuotaPer, QuotaUnit
from open_scheduler.engine.usage import booking_usage

from .calendar_helpers import DAYS, FakeHolidays, hours, level, week
from .quota_helpers import booking, quota

MINUTE = timedelta(minutes=1)
NO_HOLIDAYS = FakeHolidays({})
# Dates around each zone's DST changes in 2027, and one ordinary week.
NEAR = {
    "Europe/Berlin": [date(2027, 3, 28), date(2027, 10, 31), date(2027, 1, 13)],
    "America/Santiago": [date(2027, 4, 4), date(2027, 9, 5), date(2027, 1, 13)],
    "America/New_York": [date(2027, 3, 14), date(2027, 11, 7), date(2027, 1, 13)],
    "UTC": [date(2027, 1, 13)],
}
HOURS = ["", "09:00-17:00", "08:00-12:00", "00:00-24:00", "09:00-12:00,13:00-17:00", "22:00-24:00", "00:00-06:00"]
VALUES = [Decimal(0), Decimal("0.25"), Decimal("0.5"), Decimal(1)]


@st.composite
def calendar_or_none(draw: st.DrawFn, zone_name: str, near: date) -> Calendar | None:
    if draw(st.integers(0, 4)) == 0:
        return None  # works all the time
    days = {name: draw(st.sampled_from(HOURS)) for name in DAYS}
    exceptions: list[CalendarException] = []
    if draw(st.booleans()):
        day = near + timedelta(days=draw(st.integers(-2, 3)))
        found = CalendarException(
            day, day, hours(draw(st.sampled_from(HOURS))), "Short day", draw(st.sampled_from(VALUES))
        )
        exceptions.append(found)
    return resolve([level("c", zone=zone_name, weeks=[week(None, **days)], exceptions=exceptions)])


@st.composite
def moments(draw: st.DrawFn, day: date, tz: ZoneInfo) -> datetime:
    """Mostly midnights and noons, where whole and half days start and end; else any quarter hour of the day."""
    kind = draw(st.sampled_from(["midnight", "noon", "quarter"]))
    if kind == "midnight":
        return at(day, 0, tz)
    if kind == "noon":
        return at(day, 720, tz)
    return at(day, 0, tz) + 15 * MINUTE * draw(st.integers(0, 95))


@st.composite
def cases(draw: st.DrawFn) -> tuple[QuotaUnit, QuotaPer, datetime, datetime, dict[str, Calendar | None], ZoneInfo]:
    zone_name = draw(st.sampled_from(sorted(NEAR)))
    tz = zone(zone_name)
    near = draw(st.sampled_from(NEAR[zone_name]))
    first = near + timedelta(days=draw(st.integers(-2, 1)))
    start = draw(moments(first, tz))
    end = draw(moments(first + timedelta(days=draw(st.integers(0, 3))), tz))
    if end <= start:
        end = start + 15 * MINUTE * draw(st.integers(1, 4 * 24 * 3))
    resources = {f"r{index}": draw(calendar_or_none(zone_name, near)) for index in range(draw(st.integers(1, 3)))}
    return draw(st.sampled_from(list(QuotaUnit))), draw(st.sampled_from(list(QuotaPer))), start, end, resources, tz


def _round(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)


def _minutes(intervals: Sequence[tuple[datetime, datetime]], origin: datetime) -> set[int]:
    found: set[int] = set()
    for start, end in intervals:
        found.update(range((start - origin) // MINUTE, (end - origin) // MINUTE))
    return found


def _expected(
    unit: QuotaUnit, start: datetime, end: datetime, calendars: list[Calendar | None], tz: ZoneInfo
) -> dict[date, Decimal]:
    """One subject's usage from minute sets."""
    first, last = local_date(start, tz), local_date(end - MINUTE, tz)
    if unit is QuotaUnit.BOOKINGS:
        return {first: Decimal(1)}
    origin, stop = at(first, 0, tz), at(last + timedelta(days=1), 0, tz)
    booked = _minutes([(start, end)], origin)
    working = [
        _minutes([(origin, stop)] if c is None else working_time(c, origin, stop, NO_HOLIDAYS), origin)
        for c in calendars
    ]
    result: dict[date, Decimal] = {}
    day = first
    while day <= last:
        span = _minutes([(at(day, 0, tz), at(day + timedelta(days=1), 0, tz))], origin)
        mine = booked & span
        works = set[int]().union(*(w & span for w in working))
        if unit is QuotaUnit.HOURS:
            amount = Decimal(len(mine)) / 60
        elif unit is QuotaUnit.WORKING_HOURS:
            amount = Decimal(len(mine & works)) / 60
        elif not works:
            amount = Decimal(0)
        else:
            value = max(
                Decimal(1) if c is None else day_plan(c, day, NO_HOLIDAYS).day_value
                for c, w in zip(calendars, working, strict=True)
                if w & span
            )
            morning = _minutes([(at(day, 0, tz), at(day, 720, tz))], origin)
            afternoon = _minutes([(at(day, 720, tz), at(day + timedelta(days=1), 0, tz))], origin)
            if works <= mine:
                amount = value
            elif (mine == morning and works & morning) or (mine == afternoon and works & afternoon):
                amount = value / 2
            else:
                amount = value * Decimal(len(mine & works)) / Decimal(len(works))
        if (rounded := _round(amount)) != 0:
            result[day] = rounded
        day += timedelta(days=1)
    return result


@settings(max_examples=300, deadline=None)
@given(cases())
def test_usage_equals_a_minute_by_minute_count(
    case: tuple[QuotaUnit, QuotaPer, datetime, datetime, dict[str, Calendar | None], ZoneInfo],
) -> None:
    unit, per, start, end, resources, tz = case
    item = booking(start, end, *resources, booked_for="bob")
    spec = replace(quota(unit, per), group_ids=frozenset({"lab", "staff"}))
    found = booking_usage(spec, item, resources, tz, NO_HOLIDAYS, groups=["students", "staff"])
    if per is QuotaPer.RESOURCE:
        wanted = {r: _expected(unit, start, end, [c], tz) for r, c in resources.items()}
    else:
        subject = {QuotaPer.USER: "bob", QuotaPer.GROUP: "staff", QuotaPer.WORKSPACE: ""}[per]
        wanted = {subject: _expected(unit, start, end, list(resources.values()), tz)}
    assert found == {subject: dates for subject, dates in wanted.items() if dates}
    assert all(amount > 0 for dates in found.values() for amount in dates.values())
