"""Local wall-clock time in IANA time zones (spec §2.1, §2.3).

A single local time becomes a UTC time with `to_utc`: a time inside a DST gap moves forward by the gap, and a time
that occurs twice means the first one. That's `zoneinfo` with `fold=0`, and what RFC 5545 prescribes.

An interval of local times (working hours, a day) runs from the first moment the clocks show its start to the first
moment they show its end (`reach`). Inside a gap, that's the moment the clocks jump, so hours that lie inside a gap
are empty, and hours that end inside one end at the jump. Outside gaps, `reach` and `to_utc` agree.
"""

from datetime import UTC, date, datetime, time, timedelta
from functools import lru_cache
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones

__all__ = [
    "MINUTES_PER_DAY",
    "UnknownZone",
    "at",
    "local_date",
    "local_interval",
    "local_minute",
    "reach",
    "to_utc",
    "zone",
]

MINUTES_PER_DAY = 1440
MAX_ZONE_LENGTH = 64
_SECOND = timedelta(seconds=1)


class UnknownZone(ValueError):
    """Not an IANA time zone that `zoneinfo` knows (spec §2.1: `time.unknown_zone`)."""


@lru_cache(maxsize=1)
def _known_zones() -> frozenset[str]:
    return frozenset(available_timezones())


@lru_cache(maxsize=1024)
def zone(name: str) -> ZoneInfo:
    """The zone called `name`, e.g. `Europe/Berlin`. Raises `UnknownZone` for anything else.

    Names must match exactly: on a case-insensitive file system `ZoneInfo` also loads `europe/berlin`, which another
    server would refuse, so only the names `zoneinfo` lists are accepted.
    """
    if not 0 < len(name) <= MAX_ZONE_LENGTH or name != name.strip() or name not in _known_zones():
        raise UnknownZone(name)
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError) as error:  # ValueError: not a normalized key, e.g. "../etc"
        raise UnknownZone(name) from error


def to_utc(local: datetime, tz: ZoneInfo) -> datetime:
    """A naive wall-clock time in `tz` as an aware UTC time (gap → forward, repeated → first)."""
    return local.replace(tzinfo=tz, fold=0).astimezone(UTC)


def reach(local: datetime, tz: ZoneInfo) -> datetime:
    """The first moment the clocks in `tz` show the naive wall-clock time `local` or later, in UTC.

    For a time inside a DST gap, that's the moment the clocks jump; for a time that occurs twice, its first occurrence.
    """
    forward = to_utc(local, tz)
    if forward.astimezone(tz).replace(tzinfo=None) == local:
        return forward
    # Inside a gap. Read with the offset after the jump (fold=1), `local` lands before the jump; read with the offset
    # before it (fold=0), after. Search between the two for the first moment with the later offset.
    later = forward.astimezone(tz).utcoffset()
    low, high = local.replace(tzinfo=tz, fold=1).astimezone(UTC), forward
    while high - low > _SECOND:
        middle = (low + (high - low) / 2).replace(microsecond=0)
        if not low < middle < high:
            break
        if middle.astimezone(tz).utcoffset() == later:
            high = middle
        else:
            low = middle
    return high


def at(day: date, minute: int, tz: ZoneInfo) -> datetime:
    """The first moment of minute `minute` (0–1440) of the local date `day`, in UTC; 1440 is the next day's 00:00.

    Where a day has no 00:00 (clocks jump at midnight), the day starts when they jump, at 01:00.
    """
    if not 0 <= minute <= MINUTES_PER_DAY:
        raise ValueError(f"minute must be 0–{MINUTES_PER_DAY}, not {minute}")
    return reach(datetime.combine(day, time()) + timedelta(minutes=minute), tz)


def local_interval(day: date, start: int, end: int, tz: ZoneInfo) -> tuple[datetime, datetime] | None:
    """Minutes `start`–`end` of the local date `day` as a UTC interval; None when it's empty (inside one gap)."""
    first, last = at(day, start, tz), at(day, end, tz)
    return (first, last) if first < last else None


def local_date(t: datetime, tz: ZoneInfo) -> date:
    """The local date of the aware time `t` in `tz`."""
    return t.astimezone(tz).date()


def local_minute(t: datetime, tz: ZoneInfo) -> tuple[date, int, bool]:
    """The local date of `t`, its minute of the day, and whether it's a whole minute (no seconds)."""
    local = t.astimezone(tz)
    return local.date(), local.hour * 60 + local.minute, local.second == 0 and local.microsecond == 0
