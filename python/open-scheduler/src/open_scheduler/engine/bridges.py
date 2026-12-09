"""Bridge days (M8 spec §4.6): short stretches of working days that join days off, one of them a holiday, into a
break at least twice as long as they cost.

A fact about a calendar: no bookings are read. Plain functions over local dates.
"""

from dataclasses import dataclass
from datetime import date, timedelta

from .calendars import Calendar, HolidayLookup, day_plan
from .holidays import holiday_names
from .prorate import pattern_on

__all__ = ["MARGIN_DAYS", "Bridge", "bridge_days"]

MARGIN_DAYS = 14
"""How far beyond the window the days off around a suggestion are followed."""
_DAY = timedelta(days=1)


@dataclass(frozen=True, slots=True)
class Bridge:
    """A suggestion: the working days to take, the run of days off it gives (`off_from` to `off_to`, `off_days`
    long), and the names of the holidays and days off by exception in that run, in the order they fall."""

    take: tuple[date, ...]
    off_from: date
    off_to: date
    off_days: int
    holidays: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class _Day:
    day: date
    working: bool
    counts: bool  # a holiday or exception day off on a weekday the person would work
    name: str


def bridge_days(
    calendar: Calendar,
    start: date,
    end: date,
    max_days: int,
    *,
    holidays: HolidayLookup = holiday_names,
    language: str | None = None,
) -> list[Bridge]:
    """The suggestions whose days to take lie in `start`..`end`, in date order.

    A suggestion is a whole run of working days, 1 to `max_days` long, between two runs of days off, such that the
    three together are at least twice as long as it, and the runs of days off hold at least one holiday or day off
    by exception that falls on a weekday the week pattern in force has working hours (a holiday on a Saturday, or on
    a part-timer's free weekday, doesn't count). A day is a working day when its plan has working hours, so a short
    day by exception is one; each day taken costs one, whatever its value.
    """
    days = [
        _read(calendar, start + _DAY * offset, holidays, language)
        for offset in range(-MARGIN_DAYS, (end - start).days + MARGIN_DAYS + 1)
    ]
    runs: list[list[_Day]] = []
    for day in days:
        if runs and runs[-1][0].working == day.working:
            runs[-1].append(day)
        else:
            runs.append([day])
    found: list[Bridge] = []
    for index in range(1, len(runs) - 1):
        run = runs[index]
        if not run[0].working or len(run) > max_days:
            continue
        before, after = runs[index - 1], runs[index + 1]
        if not (start <= run[0].day and run[-1].day <= end):
            continue
        off = [*before, *after]
        if len(before) + len(run) + len(after) < 2 * len(run) or not any(day.counts for day in off):
            continue
        found.append(
            Bridge(
                take=tuple(day.day for day in run),
                off_from=before[0].day,
                off_to=after[-1].day,
                off_days=len(before) + len(run) + len(after),
                holidays=tuple(day.name for day in off if day.name),
            )
        )
    return found


def _read(calendar: Calendar, day: date, holidays: HolidayLookup, language: str | None) -> _Day:
    plan = day_plan(calendar, day, holidays, language)
    if plan.hours:
        return _Day(day, True, False, "")
    special = plan.kind in ("holiday", "exception")
    pattern = pattern_on(calendar.weeks, day)
    would_work = pattern is None or bool(pattern.days[day.weekday()])
    return _Day(day, False, special and would_work, plan.name if special else "")
