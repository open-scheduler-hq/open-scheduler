"""Calendars: when something works (spec §3).

A calendar has weekly working hours that can change over time, public-holiday regions and dated exceptions, and can
inherit from a parent. `resolve` merges a chain of stored calendars into one; `day_plan` says what a local date looks
like; `working_time` and `non_working` turn that into UTC intervals for a window.
"""

from bisect import bisect_right
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal

from .holidays import HolidayRegion, holiday_names, match_language
from .intervals import Interval, clip, subtract
from .localtime import MINUTES_PER_DAY, at, local_date, local_interval, zone

__all__ = [
    "MAX_CHAIN",
    "Calendar",
    "CalendarException",
    "CalendarLevel",
    "DayPlan",
    "HolidayLookup",
    "HolidayRegion",
    "Hours",
    "Segment",
    "WeekPattern",
    "day_plan",
    "localized",
    "non_working",
    "resolve",
    "valued_working_time",
    "working_time",
]

MAX_CHAIN = 5
DEFAULT_ZONE = "UTC"
_DAY = timedelta(days=1)

HolidayLookup = Callable[[HolidayRegion, int, str | None], Mapping[date, str]]
"""Holidays of a region in a year, by date, named in a language: `holiday_names`, or a fake in tests."""


@dataclass(frozen=True, slots=True)
class Hours:
    """Working hours of a day, in minutes after local midnight: `0 <= start < end <= 1440`."""

    start: int
    end: int


@dataclass(frozen=True, slots=True)
class WeekPattern:
    """The hours of each weekday (Monday first, 7 entries), in force from `valid_from` (None: before all others)."""

    valid_from: date | None
    days: tuple[tuple[Hours, ...], ...]


@dataclass(frozen=True, slots=True)
class CalendarException:
    """Dated hours that replace a calendar's usual ones, from `start_date` to `end_date` (both included).

    In a calendar with weeks of its own, an inherited exception can only shorten or close those days (`day_plan`).
    """

    start_date: date
    end_date: date
    hours: tuple[Hours, ...]
    name: str = ""
    day_value: Decimal = Decimal(1)


@dataclass(frozen=True, slots=True)
class CalendarLevel:
    """One stored calendar, as it is, before inheritance."""

    id: str
    parent_id: str | None
    time_zone: str | None
    weeks: tuple[WeekPattern, ...]
    holidays: tuple[HolidayRegion, ...]
    exceptions: tuple[CalendarException, ...]


@dataclass(frozen=True, slots=True)
class Calendar:
    """A calendar with its inheritance resolved (spec §3.2). `exceptions` has one tuple per level, nearest first.

    The exceptions of the first `replacing` levels, up to the one the weeks come from, replace a day's hours; those of
    the levels farther up can only shorten or close it (spec §3.3). None: every level's replace them.
    """

    id: str
    time_zone: str
    weeks: tuple[WeekPattern, ...]
    holidays: tuple[HolidayRegion, ...]
    exceptions: tuple[tuple[CalendarException, ...], ...]
    replacing: int | None = None


@dataclass(frozen=True, slots=True)
class DayPlan:
    """What a local date looks like: from an exception, a holiday or the week pattern (spec §3.3)."""

    kind: Literal["exception", "holiday", "week"]
    hours: tuple[Hours, ...]
    name: str = ""
    day_value: Decimal = Decimal(1)


@dataclass(frozen=True, slots=True)
class Segment:
    """A stretch of non-working time: `off`, or a `holiday` or `exception` with its name."""

    start: datetime
    end: datetime
    kind: Literal["off", "holiday", "exception"]
    name: str = ""


ALL_DAY = (Hours(0, MINUTES_PER_DAY),)


def resolve(chain: Sequence[CalendarLevel]) -> Calendar:
    """Merge a calendar (`chain[0]`) with its ancestors, nearest first. Reads at most `MAX_CHAIN` levels.

    The zone and the weeks come from the nearest level that has them; holidays from every level; exceptions from every
    level, the nearer overriding the farther date by date. Exceptions from farther up than the level the weeks come
    from can only shorten or close a day: they were written for other weeks. Without any zone, the calendar uses UTC.
    """
    levels = list(chain[:MAX_CHAIN])
    if not levels:
        raise ValueError("a calendar needs at least one level")
    time_zone = next((level.time_zone for level in levels if level.time_zone), DEFAULT_ZONE)
    weeks_from = next((index for index, level in enumerate(levels) if level.weeks), len(levels) - 1)
    weeks = levels[weeks_from].weeks
    return Calendar(
        id=levels[0].id,
        time_zone=time_zone,
        weeks=tuple(sorted(weeks, key=lambda week: (week.valid_from is not None, week.valid_from or date.min))),
        holidays=tuple(dict.fromkeys(region for level in levels for region in level.holidays)),
        exceptions=tuple(tuple(sorted(level.exceptions, key=lambda item: item.start_date)) for level in levels),
        replacing=weeks_from + 1,
    )


def localized(locale: str | None) -> HolidayLookup:
    """Holiday names in the language of each region's country that matches `locale` exactly or by its first part
    (`en` → `en_US`), or else in the country's own language (spec §3.3)."""

    def lookup(region: HolidayRegion, year: int, language: str | None) -> Mapping[date, str]:
        return holiday_names(region, year, match_language(region.country, locale))

    return lookup


def day_plan(
    calendar: Calendar, day: date, holidays: HolidayLookup = holiday_names, language: str | None = None
) -> DayPlan:
    """The plan of a local date: an exception that covers it, else its holidays, else the week pattern in force.

    An exception from farther up than the level the weeks come from only takes away hours: what's left of the usual
    plan (its holidays or its week) inside the exception's hours. When it takes nothing away, the usual plan stands.
    """
    for index, level in enumerate(calendar.exceptions):
        found = _exception_on(level, day)
        if found is None:
            continue
        if calendar.replacing is None or index < calendar.replacing:
            return DayPlan("exception", found.hours, found.name, found.day_value)
        usual = _usual_plan(calendar, day, holidays, language)
        left = _both(usual.hours, found.hours)
        return usual if left == usual.hours else DayPlan("exception", left, found.name, found.day_value)
    return _usual_plan(calendar, day, holidays, language)


def _usual_plan(calendar: Calendar, day: date, holidays: HolidayLookup, language: str | None) -> DayPlan:
    """A date's plan without exceptions: its holidays, else the week pattern in force."""
    names = [name for region in calendar.holidays if (name := holidays(region, day.year, language).get(day))]
    if names:
        return DayPlan("holiday", (), ", ".join(dict.fromkeys(part for name in names for part in name.split(", "))))
    return DayPlan("week", _week_hours(calendar.weeks, day))


def _both(first: tuple[Hours, ...], second: tuple[Hours, ...]) -> tuple[Hours, ...]:
    """The hours that lie in both, in order."""
    found = [
        Hours(max(a.start, b.start), min(a.end, b.end))
        for a in first
        for b in second
        if max(a.start, b.start) < min(a.end, b.end)
    ]
    return tuple(sorted(found, key=lambda hours: hours.start))


def working_time(
    calendar: Calendar, start: datetime, end: datetime, holidays: HolidayLookup = holiday_names
) -> list[Interval]:
    """The UTC intervals in `[start, end)` where the calendar works, merged where they touch."""
    if start >= end:
        return []
    tz = zone(calendar.time_zone)
    pieces: list[Interval] = []
    day, last = local_date(start, tz) - _DAY, local_date(end, tz) + _DAY
    while day <= last:
        for hours in day_plan(calendar, day, holidays).hours:
            interval = local_interval(day, hours.start, hours.end, tz)
            if interval is not None:
                pieces.append(interval)
        day += _DAY
    return clip(pieces, start, end)


def valued_working_time(
    calendar: Calendar, start: datetime, end: datetime, holidays: HolidayLookup = holiday_names
) -> list[tuple[datetime, datetime, Decimal]]:
    """`working_time` with each piece's day value (spec §3.1, §6.2): the exception's `day_value` on its days, 1 on
    others. Pieces of one local date that touch are merged; pieces of different dates aren't."""
    if start >= end:
        return []
    tz = zone(calendar.time_zone)
    result: list[tuple[datetime, datetime, Decimal]] = []
    day, last = local_date(start, tz) - _DAY, local_date(end, tz) + _DAY
    while day <= last:
        plan = day_plan(calendar, day, holidays)
        pieces = [found for hours in plan.hours if (found := local_interval(day, hours.start, hours.end, tz))]
        result.extend((first, until, plan.day_value) for first, until in clip(pieces, start, end))
        day += _DAY
    return result


def non_working(
    calendar: Calendar,
    start: datetime,
    end: datetime,
    holidays: HolidayLookup = holiday_names,
    language: str | None = None,
) -> list[Segment]:
    """The rest of `[start, end)`, as segments with a kind and a name; neighbours with the same kind and name merge."""
    if start >= end:
        return []
    tz = zone(calendar.time_zone)
    result: list[Segment] = []
    day, last = local_date(start, tz), local_date(end, tz)
    while day <= last:
        plan = day_plan(calendar, day, holidays, language)
        span = (at(day, 0, tz), at(day, MINUTES_PER_DAY, tz))
        work = [interval for hours in plan.hours if (interval := local_interval(day, hours.start, hours.end, tz))]
        kind: Literal["off", "holiday", "exception"] = "off" if plan.kind == "week" else plan.kind
        name = "" if plan.kind == "week" else plan.name
        for piece_start, piece_end in clip(subtract([span], work), start, end):
            previous = result[-1] if result else None
            if previous and previous.end == piece_start and (previous.kind, previous.name) == (kind, name):
                result[-1] = Segment(previous.start, piece_end, kind, name)
            else:
                result.append(Segment(piece_start, piece_end, kind, name))
        day += _DAY
    return result


def _exception_on(level: tuple[CalendarException, ...], day: date) -> CalendarException | None:
    index = bisect_right(level, day, key=lambda item: item.start_date) - 1
    if index >= 0 and level[index].end_date >= day:
        return level[index]
    return None


def _week_hours(weeks: tuple[WeekPattern, ...], day: date) -> tuple[Hours, ...]:
    if not weeks:
        return ALL_DAY
    in_force = weeks[0]  # the base pattern (`from: null`); patterns are sorted by their date
    for week in weeks[1:]:
        if week.valid_from is not None and week.valid_from <= day:
            in_force = week
    return in_force.days[day.weekday()]
