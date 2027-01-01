"""A plan's dates and times as the whole numbers it keeps and calculates with (M12 spec §4.1, §4.3): a day plan's
days, counted from the year 1 as Python counts them (`date.toordinal`), and a time plan's minutes since 1970 UTC.
Minutes of UTC are real time, so a length is the same across a clock change; the API's time zone is only for showing.
Lengths, lags and ends are exclusive and in the same units."""

import re
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Final, Literal

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import ValidationFailed

__all__ = [
    "FIRST_DAY",
    "LAST_DAY",
    "STEP",
    "Unit",
    "edges",
    "from_day",
    "from_minute",
    "minute_of",
    "number_of",
    "shown",
    "shown_last_day",
    "to_day",
    "to_minute",
]

Unit = Literal["day", "time"]
Path = Sequence[str | int]

FIRST_DAY: Final = date(1970, 1, 1)
LAST_DAY: Final = date(2199, 12, 31)
STEP: Final = 5
"""A time plan's step, in minutes."""

_EPOCH: Final = datetime(1970, 1, 1, tzinfo=UTC)
_END: Final = datetime(2200, 1, 1, tzinfo=UTC)  # the last day's exclusive end
_DAY: Final = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)


def _refuse(path: Path, detail: str, *, code: str = "value.invalid", **params: object) -> ValidationFailed:
    return ValidationFailed([Issue(code, tuple(path), params)], detail)


def _outside(path: Path) -> ValidationFailed:
    bounds = {"min": FIRST_DAY.isoformat(), "max": LAST_DAY.isoformat()}
    return _refuse(path, "a plan's dates are 1970 to 2199", reason="date_range", **bounds)


def to_day(day: date, *, path: Path = ()) -> int:
    """The day's number; 422 `value.invalid` at `path` for one outside 1970 to 2199."""
    if isinstance(day, datetime):  # a `date` to Python, whose time would be lost
        raise _refuse(path, "a date without a time is expected", reason="date")
    if not FIRST_DAY <= day <= LAST_DAY:
        raise _outside(path)
    return day.toordinal()


def from_day(number: int) -> date:
    return date.fromordinal(number)


def to_minute(when: datetime, *, path: Path = (), end: bool = False) -> int:
    """The time's minute; 422 at `path`: `time.missing_offset` for a time without an offset, `value.invalid` for one
    off the 5-minute step or outside 1970 to 2199 (UTC). `end`: an exclusive end, which may be the first moment after
    these years but not their first one."""
    if when.utcoffset() is None:
        raise _refuse(path, "a time needs its offset", code="time.missing_offset")
    if not FIRST_DAY.year - 1 <= when.year <= _END.year:  # far years can't be turned into UTC at all
        raise _outside(path)
    at = when.astimezone(UTC)
    if not (_EPOCH < at <= _END if end else _EPOCH <= at < _END):
        raise _outside(path)
    minutes, rest = divmod(at - _EPOCH, timedelta(minutes=1))
    if rest or minutes % STEP:
        raise _refuse(path, f"a plan's times go in steps of {STEP} minutes", reason="time_step", minutes=STEP)
    return minutes


def minute_of(now: datetime) -> int:
    """The last step that `now` has reached: what ends by it is over."""
    return to_minute(now.replace(minute=now.minute - now.minute % STEP, second=0, microsecond=0))


def from_minute(number: int) -> datetime:
    return _EPOCH + timedelta(minutes=number)


def number_of(unit: Unit, text: str, *, path: Path, end: bool = False) -> int:
    """What the API got as a date (a day plan: `2027-03-10`) or a time (a time plan: ISO 8601 with its offset), as the
    plan's number; 422 at `path` for anything else. `end`: an exclusive end, which may be the day after the last day
    but not the first day; for times as in `to_minute`."""
    if unit == "time":
        try:
            when = datetime.fromisoformat(text)
        except ValueError:
            when = None
        if when is None or "T" not in text:
            raise _refuse(path, "a time such as 2027-03-10T09:00:00Z is expected", reason="datetime")
        return to_minute(when, path=path, end=end)
    try:
        day = date.fromisoformat(text) if _DAY.fullmatch(text) else None
    except ValueError:
        day = None
    if day is None:
        raise _refuse(path, "a date such as 2027-03-10 is expected", reason="date")
    if not end:
        return to_day(day, path=path)
    if day <= FIRST_DAY:
        raise _outside(path)
    return to_day(day - timedelta(days=1), path=path) + 1


def edges(unit: Unit) -> tuple[int, int]:
    """The first number a plan can have, and the last exclusive end: 1970 to 2199."""
    if unit == "day":
        return FIRST_DAY.toordinal(), LAST_DAY.toordinal() + 1
    return 0, (_END - _EPOCH) // timedelta(minutes=1)


def shown(unit: Unit, number: int | None) -> str | None:
    """A plan's number as the API answers it: a day plan's date, a time plan's time in UTC (`…Z`)."""
    if number is None:
        return None
    return from_day(number).isoformat() if unit == "day" else f"{from_minute(number):%Y-%m-%dT%H:%M:%SZ}"


def shown_last_day(unit: Unit, end: int | None, start: int | None = None) -> str | None:
    """The last day before a day plan's exclusive end, which people read as the end; a time plan has none. Not before
    `start`: a milestone at the start of its day ends there, and is on that day all the same."""
    if unit != "day" or end is None:
        return None
    return from_day(end - 1 if start is None else max(end - 1, start)).isoformat()
