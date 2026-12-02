"""ISO 8601 durations, added the way calendars do (spec §2.2).

`P[n]Y[n]M[n]W[n]D[T[n]H[n]M[n]S]`, whole non-negative numbers, at least one part. Years, months, weeks and days move
the local date in the given zone and keep the local time; hours, minutes and seconds are then added as elapsed time.
So `P1D` from 09:00 is 09:00 the next day even across a DST change, while `PT24H` is exactly 24 hours. A month added
to January 31 gives the last day of February.
"""

import calendar
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from .localtime import to_utc

__all__ = ["MAX_DURATION_TEXT", "Duration", "add_duration", "not_longer", "parse_duration"]

MAX_DURATION_TEXT = 64
_PATTERN = re.compile(
    r"P(?:([0-9]+)Y)?(?:([0-9]+)M)?(?:([0-9]+)W)?(?:([0-9]+)D)?(?:T(?:([0-9]+)H)?(?:([0-9]+)M)?(?:([0-9]+)S)?)?"
)
# Durations are measured from here: for the 10-year limit and for comparing two durations.
_REFERENCE = datetime(2001, 1, 1, tzinfo=UTC)
_LIMIT = datetime(2011, 1, 1, tzinfo=UTC)
_UTC = ZoneInfo("UTC")


@dataclass(frozen=True, slots=True)
class Duration:
    """A parsed duration; `text` is what was given."""

    years: int
    months: int
    weeks: int
    days: int
    hours: int
    minutes: int
    seconds: int
    text: str

    @property
    def calendar_part(self) -> bool:
        """Whether it moves the local date (years, months, weeks or days)."""
        return bool(self.years or self.months or self.weeks or self.days)


def parse_duration(text: str) -> Duration:
    """Parse `text`. Raises ValueError for anything else, or for more than 10 years (measured from 2001-01-01)."""
    match = _PATTERN.fullmatch(text) if len(text) <= MAX_DURATION_TEXT else None
    if match is None or not any(match.groups()) or text.endswith("T"):
        raise ValueError(f"not an ISO 8601 duration: {text!r}")
    years, months, weeks, days, hours, minutes, seconds = (int(part or 0) for part in match.groups())
    duration = Duration(years, months, weeks, days, hours, minutes, seconds, text)
    try:
        too_long = add_duration(_REFERENCE, duration, _UTC) > _LIMIT
    except OverflowError:
        too_long = True
    if too_long:
        raise ValueError(f"longer than 10 years: {text!r}")
    return duration


def add_duration(t: datetime, d: Duration, tz: ZoneInfo, *, reading: datetime | None = None) -> datetime:
    """`t` plus `d`, with the calendar parts in `tz`'s local time (spec §2.2). Raises OverflowError past year 9999.

    The calendar parts start from `reading`, a naive wall-clock time, when `t` stands for another one than the clocks
    show at `t`: a day start that a DST gap moved to 01:00 stands for 00:00 (spec §2.3).
    """
    if d.calendar_part:
        local = reading if reading is not None else t.astimezone(tz).replace(tzinfo=None)
        local = _add_months(local, d.years * 12 + d.months) + timedelta(days=d.weeks * 7 + d.days)
        t = to_utc(local, tz)
    return t + timedelta(hours=d.hours, minutes=d.minutes, seconds=d.seconds)


def not_longer(a: Duration, b: Duration) -> bool:
    """Whether `a` is at most `b`, both added to 2001-01-01T00:00Z."""
    return add_duration(_REFERENCE, a, _UTC) <= add_duration(_REFERENCE, b, _UTC)


def _add_months(local: datetime, months: int) -> datetime:
    if not months:
        return local
    year, month = divmod(local.year * 12 + local.month - 1 + months, 12)
    if not 1 <= year <= 9999:
        raise OverflowError("date value out of range")
    return local.replace(year=year, month=month + 1, day=min(local.day, calendar.monthrange(year, month + 1)[1]))
