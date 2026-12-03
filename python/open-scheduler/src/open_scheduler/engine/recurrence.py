"""Repeat rules and their occurrences (M2 spec §7.2).

A rule is a subset of an RFC 5545 `RRULE` value, read by `parse_rule`. `expand` turns a rule and a template (the first
occurrence's start and end) into occurrences. It walks the rule's periods (days, weeks, months or years) on local dates,
keeps the days every `BY` part allows, and turns each occurrence into UTC by §2.3 (a time inside a DST gap moves forward
by the gap; a time that occurs twice means the first).

The walk is ours rather than `dateutil.rrule`'s, which the tests check it against: dateutil scans every period up to the
year 9999 when a rule never matches (seconds for a daily rule), reads `BYDAY=MO,-1FR` as Mondays that are also the last
Friday, and cuts a weekly rule's first week at its start. Here every walk is bounded: 3 years to the first occurrence,
then 3 years and 500 occurrences.
"""

import calendar
import re
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from enum import StrEnum
from zoneinfo import ZoneInfo

from .localtime import to_utc

__all__ = [
    "MAX_OCCURRENCES",
    "MAX_SPAN_YEARS",
    "Frequency",
    "Occurrence",
    "RecurrenceRule",
    "RuleError",
    "SeriesEmpty",
    "SeriesTooLong",
    "expand",
    "expand_local",
    "parse_rule",
]

MAX_OCCURRENCES = 500
MAX_SPAN_YEARS = 3
MAX_INTERVAL = 999
# Occurrences become bookings, whose times stay within the years 2 to 9998 (part A).
_LAST_DAY = date(9998, 12, 31)
_LAST_MOMENT = datetime.combine(_LAST_DAY, time.max)

_WEEKDAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
_PARTS = ("FREQ", "UNTIL", "COUNT", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "WKST")
_UNTIL = re.compile(r"([0-9]{4})([0-9]{2})([0-9]{2})")
_DAY = re.compile(r"([+-]?[0-9]{1,2})?(MO|TU|WE|TH|FR|SA|SU)")


class Frequency(StrEnum):
    DAILY = "DAILY"
    WEEKLY = "WEEKLY"
    MONTHLY = "MONTHLY"
    YEARLY = "YEARLY"


class RuleError(ValueError):
    """A rule outside the allowed subset: `reason` (`syntax`, `unknown_part`, `duplicate_part`, `missing_part`,
    `invalid_value`, `not_allowed`) and `part`, the part's name (for `syntax`, the fragment; `RRULE` for the whole
    text)."""

    def __init__(self, reason: str, part: str) -> None:
        super().__init__(f"{reason}: {part}")
        self.reason = reason
        self.part = part


class SeriesTooLong(ValueError):
    """More than 500 occurrences, or one starting more than 3 years after the first (`series.too_long`)."""


class SeriesEmpty(ValueError):
    """No occurrence within 3 years of the start (`series.empty`)."""


@dataclass(frozen=True, slots=True)
class RecurrenceRule:
    """A parsed rule. `by_day` holds (ordinal or None, weekday 0 = Monday); lists are sorted, without repeats."""

    freq: Frequency
    interval: int = 1
    count: int | None = None
    until: date | None = None
    by_day: tuple[tuple[int | None, int], ...] = ()
    by_month_day: tuple[int, ...] = ()
    by_month: tuple[int, ...] = ()
    by_set_pos: tuple[int, ...] = ()
    week_start: int = 0

    @property
    def text(self) -> str:
        """The rule in upper case, its parts in RFC 5545's order, defaults (INTERVAL=1, WKST=MO) left out."""
        parts = [f"FREQ={self.freq.value}"]
        if self.until is not None:
            parts.append(f"UNTIL={self.until.year:04d}{self.until.month:02d}{self.until.day:02d}")
        else:
            parts.append(f"COUNT={self.count}")
        if self.interval != 1:
            parts.append(f"INTERVAL={self.interval}")
        if self.by_day:
            parts.append("BYDAY=" + ",".join(f"{'' if n is None else n}{_WEEKDAYS[d]}" for n, d in self.by_day))
        for name, values in (
            ("BYMONTHDAY", self.by_month_day),
            ("BYMONTH", self.by_month),
            ("BYSETPOS", self.by_set_pos),
        ):
            if values:
                parts.append(f"{name}=" + ",".join(map(str, values)))
        if self.week_start != 0:
            parts.append(f"WKST={_WEEKDAYS[self.week_start]}")
        return ";".join(parts)


def parse_rule(text: str) -> RecurrenceRule:
    """Read `text`; raise `RuleError` for anything outside the allowed parts (M2 spec §7.2). Names and values are
    case-insensitive (RFC 5545 §3.1)."""
    if not text or not text.isascii() or any(c.isspace() or not c.isprintable() for c in text):
        raise RuleError("syntax", "RRULE")
    values: dict[str, str] = {}
    for part in text.upper().split(";"):
        name, equals, value = part.partition("=")
        if not equals or not name or not value:
            raise RuleError("syntax", part)
        if name not in _PARTS:
            raise RuleError("unknown_part", name)
        if name in values:
            raise RuleError("duplicate_part", name)
        values[name] = value
    if "FREQ" not in values:
        raise RuleError("missing_part", "FREQ")
    try:
        freq = Frequency(values["FREQ"])
    except ValueError:
        raise RuleError("invalid_value", "FREQ") from None
    if "COUNT" not in values and "UNTIL" not in values:
        raise RuleError("missing_part", "COUNT")
    if "COUNT" in values and "UNTIL" in values:
        raise RuleError("not_allowed", "UNTIL")
    count = _number(values, "COUNT", digits=9, low=1, high=999_999_999)
    until = _date(values["UNTIL"]) if "UNTIL" in values else None
    interval = _number(values, "INTERVAL", digits=3, low=1, high=MAX_INTERVAL) or 1
    by_day = _days(values.get("BYDAY"), freq)
    by_month_day = _numbers(values, "BYMONTHDAY", digits=2, limit=31)
    if by_month_day and freq is Frequency.WEEKLY:
        raise RuleError("not_allowed", "BYMONTHDAY")
    by_month = _numbers(values, "BYMONTH", digits=2, limit=12, signed=False)
    by_set_pos = _numbers(values, "BYSETPOS", digits=3, limit=366)
    if by_set_pos and not (by_day or by_month_day or by_month):
        raise RuleError("not_allowed", "BYSETPOS")
    week_start = 0
    if "WKST" in values:
        if values["WKST"] not in _WEEKDAYS:
            raise RuleError("invalid_value", "WKST")
        week_start = _WEEKDAYS.index(values["WKST"])
    return RecurrenceRule(
        freq=freq,
        interval=interval,
        count=count,
        until=until,
        by_day=by_day,
        by_month_day=by_month_day,
        by_month=by_month,
        by_set_pos=by_set_pos,
        week_start=week_start,
    )


def _number(values: dict[str, str], name: str, *, digits: int, low: int, high: int) -> int | None:
    if name not in values:
        return None
    text = values[name]
    if not (text.isdigit() and len(text) <= digits and low <= int(text) <= high):
        raise RuleError("invalid_value", name)
    return int(text)


def _date(text: str) -> date:
    match = _UNTIL.fullmatch(text)
    if match is None:
        raise RuleError("invalid_value", "UNTIL")
    try:
        return date(int(match[1]), int(match[2]), int(match[3]))
    except ValueError:
        raise RuleError("invalid_value", "UNTIL") from None


def _numbers(values: dict[str, str], name: str, *, digits: int, limit: int, signed: bool = True) -> tuple[int, ...]:
    """A comma-separated list of non-zero numbers of at most `digits` digits within ±`limit` (only positive unless
    `signed`), sorted, once each."""
    if name not in values:
        return ()
    found: set[int] = set()
    for item in values[name].split(","):
        unsigned = item[1:] if signed and item[:1] in ("+", "-") else item
        if not (unsigned.isdigit() and len(unsigned) <= digits and 1 <= int(unsigned) <= limit):
            raise RuleError("invalid_value", name)
        found.add(-int(unsigned) if item.startswith("-") else int(unsigned))
    return tuple(sorted(found))


def _days(text: str | None, freq: Frequency) -> tuple[tuple[int | None, int], ...]:
    if text is None:
        return ()
    found: set[tuple[int | None, int]] = set()
    for item in text.split(","):
        match = _DAY.fullmatch(item)
        if match is None:
            raise RuleError("invalid_value", "BYDAY")
        ordinal = None if match[1] is None else int(match[1])
        if ordinal is not None and not 1 <= abs(ordinal) <= 53:
            raise RuleError("invalid_value", "BYDAY")
        found.add((ordinal, _WEEKDAYS.index(match[2])))
    if freq in (Frequency.DAILY, Frequency.WEEKLY) and any(n is not None for n, _ in found):
        raise RuleError("not_allowed", "BYDAY")
    return tuple(sorted(found, key=lambda day: (day[1], day[0] is not None, day[0] or 0)))


@dataclass(frozen=True, slots=True)
class Occurrence:
    """One occurrence, in UTC. `recurrence_id` is its start as the rule produced it."""

    recurrence_id: datetime
    start: datetime
    end: datetime


def expand(rule: RecurrenceRule, start: datetime, end: datetime, tz: ZoneInfo) -> list[Occurrence]:
    """The occurrences of `rule` for the template `start`–`end` (aware; `end` after `start`) in `tz` (M2 spec §7.2).

    The template's wall-clock times in `tz` set the pattern; the first occurrence is the first the rule gives at or
    after the template's local start. Raises `SeriesEmpty` when there is none within 3 years of the start, and
    `SeriesTooLong` for more than 500 occurrences, one starting more than 3 years after the first, or a `COUNT` that
    runs past the year 9998.
    """
    local_start = start.astimezone(tz).replace(tzinfo=None)
    local_length = end.astimezone(tz).replace(tzinfo=None) - local_start
    return expand_local(rule, local_start, local_length, end - start, tz)


def expand_local(
    rule: RecurrenceRule, local_start: datetime, local_length: timedelta, elapsed: timedelta, tz: ZoneInfo
) -> list[Occurrence]:
    """`expand` for a pattern given in wall-clock times: the naive `local_start` in `tz`, the local length, and the
    elapsed length an occurrence keeps where a DST gap would put its end before its start. A series that starts again
    from a date (M2 spec §7.4) keeps its wall-clock times this way even where that date's start falls in a gap."""
    until = _LAST_MOMENT if rule.until is None else min(datetime.combine(rule.until, time.max), _LAST_MOMENT)
    first = next(_starts(rule, local_start, min(until, _years_later(local_start))), None)
    if first is None:
        raise SeriesEmpty(f"the rule gives no occurrence within {MAX_SPAN_YEARS} years of the start")
    latest = _years_later(first)
    found: list[datetime] = []
    # Past `latest`, the walk goes on to the next match only, to tell "too long" from "done". For a rule that matched
    # once, the calendar's 400-year cycle bounds that at about 146,000 days; a dense rule matches in its next period.
    for local in _starts(rule, local_start, until):
        if local > latest or len(found) == MAX_OCCURRENCES:
            raise SeriesTooLong(f"at most {MAX_OCCURRENCES} occurrences within {MAX_SPAN_YEARS} years")
        found.append(local)
        if len(found) == rule.count:
            break
    else:
        if rule.count is not None:  # the calendar ended (the year 9998) before COUNT did
            raise SeriesTooLong(f"the series runs past {_LAST_DAY.year}")
    return [_occurrence(local, local_length, elapsed, tz) for local in found]


@dataclass(frozen=True, slots=True)
class _Filters:
    """What a day must be to match, with RFC 5545's defaults from the start filled in."""

    months: frozenset[int]
    month_days: frozenset[int]
    weekdays: frozenset[int]
    numbered: tuple[tuple[int, int], ...]  # (ordinal, weekday)


def _filters(rule: RecurrenceRule, start: date) -> _Filters:
    months, month_days = set(rule.by_month), set(rule.by_month_day)
    weekdays = {d for n, d in rule.by_day if n is None}
    numbered = tuple((n, d) for n, d in rule.by_day if n is not None)
    if not rule.by_day and not rule.by_month_day:  # the day comes from the start (RFC 5545 §3.3.10)
        if rule.freq is Frequency.YEARLY:
            months = months or {start.month}
            month_days = {start.day}
        elif rule.freq is Frequency.MONTHLY:
            month_days = {start.day}
        elif rule.freq is Frequency.WEEKLY:
            weekdays = {start.weekday()}
    return _Filters(frozenset(months), frozenset(month_days), frozenset(weekdays), numbered)


def _starts(rule: RecurrenceRule, start: datetime, stop: datetime) -> Iterator[datetime]:
    """The local start times the rule gives at or after `start` (naive, local), in order, up to `stop`. COUNT and UNTIL
    are the caller's."""
    filters = _filters(rule, start.date())
    for first, last in _periods(rule, start.date()):
        if first > stop.date():
            return
        for day in _matches(rule, filters, first, last):
            local = datetime.combine(day, start.time())
            if local > stop:
                return
            if local >= start:
                yield local


def _periods(rule: RecurrenceRule, start: date) -> Iterator[tuple[date, date]]:
    """The rule's periods (first and last day), every INTERVAL-th from the one holding `start`, up to the year 9998. A
    week begins on WKST."""
    if rule.freq is Frequency.YEARLY:
        for year in range(start.year, _LAST_DAY.year + 1, rule.interval):
            yield date(year, 1, 1), date(year, 12, 31)
    elif rule.freq is Frequency.MONTHLY:
        for index in range(start.year * 12 + start.month - 1, (_LAST_DAY.year + 1) * 12, rule.interval):
            year, month = divmod(index, 12)
            yield date(year, month + 1, 1), date(year, month + 1, calendar.monthrange(year, month + 1)[1])
    else:
        length = 1 if rule.freq is Frequency.DAILY else 7
        begin = start.toordinal() - (0 if length == 1 else (start.weekday() - rule.week_start) % 7)
        for ordinal in range(begin, _LAST_DAY.toordinal() + 1, length * rule.interval):
            yield date.fromordinal(ordinal), date.fromordinal(min(ordinal + length - 1, _LAST_DAY.toordinal()))


def _matches(rule: RecurrenceRule, filters: _Filters, first: date, last: date) -> list[date]:
    """The days of the period `first`–`last` that match, after BYSETPOS (which counts over the whole period)."""
    numbered = _numbered_days(rule, filters, first, last)
    kept: list[date] = []
    for ordinal in range(first.toordinal(), last.toordinal() + 1):
        day = date.fromordinal(ordinal)
        if filters.months and day.month not in filters.months:
            continue
        if filters.month_days and not _on_month_day(day, filters.month_days):
            continue
        if (filters.weekdays or filters.numbered) and day.weekday() not in filters.weekdays and day not in numbered:
            continue
        kept.append(day)
    if not rule.by_set_pos:
        return kept
    return sorted({kept[p - 1 if p > 0 else p] for p in rule.by_set_pos if -len(kept) <= p <= len(kept)})


def _on_month_day(day: date, month_days: frozenset[int]) -> bool:
    return day.day in month_days or day.day - calendar.monthrange(day.year, day.month)[1] - 1 in month_days


def _numbered_days(rule: RecurrenceRule, filters: _Filters, first: date, last: date) -> set[date]:
    """The days BYDAY's numbered entries name in a period: the nth weekday of the month (MONTHLY, or YEARLY with
    BYMONTH) or of the year (YEARLY)."""
    if not filters.numbered:
        return set()
    ranges = [(first, last)]
    if rule.freq is Frequency.YEARLY and filters.months:
        ranges = [
            (date(first.year, m, 1), date(first.year, m, calendar.monthrange(first.year, m)[1]))
            for m in sorted(filters.months)
        ]
    found: set[date] = set()
    for low, high in ranges:
        for n, weekday in filters.numbered:
            if n > 0:
                day = low + timedelta(days=(weekday - low.weekday()) % 7 + 7 * (n - 1))
            else:
                day = high - timedelta(days=(high.weekday() - weekday) % 7 + 7 * (-n - 1))
            if low <= day <= high:
                found.add(day)
    return found


def _years_later(local: datetime) -> datetime:
    """`local` plus 3 years in wall-clock time (February 29 becomes February 28); at most the end of the year 9998."""
    year = local.year + MAX_SPAN_YEARS
    if year > _LAST_DAY.year:
        return _LAST_MOMENT
    return local.replace(year=year, day=min(local.day, calendar.monthrange(year, local.month)[1]))


def _occurrence(local: datetime, local_length: timedelta, elapsed: timedelta, tz: ZoneInfo) -> Occurrence:
    start = to_utc(local, tz)
    end = to_utc(local + local_length, tz)
    if end <= start:  # a DST gap moved the start past the end: keep the template's elapsed length
        end = start + elapsed
    return Occurrence(recurrence_id=start, start=start, end=end)
