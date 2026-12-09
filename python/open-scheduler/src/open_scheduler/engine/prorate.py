"""Pro-rating (M8 spec §4.3): a subject's allowance for a period, times the part of it they're employed and the
days a week they work, rounded.

Plain functions over local dates. The service reads a resource's start and end fields and its calendar's week
patterns into an `Employment`; `quotas.allowance_for` applies the rule.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, Decimal
from fractions import Fraction
from typing import Literal

from .calendars import WeekPattern

__all__ = [
    "PRO_RATE_BY",
    "PRO_RATE_ROUND",
    "Employment",
    "ProRate",
    "employed_share",
    "part_time_share",
    "pattern_on",
    "pro_rated",
]

PRO_RATE_BY = ("full_months", "months_15", "days")
PRO_RATE_ROUND = ("none", "up_half_day", "half_up_half_day", "half_or_more_up", "up_day")
By = Literal["full_months", "months_15", "days"]
Round = Literal["none", "up_half_day", "half_up_half_day", "half_or_more_up", "up_day"]
Period = tuple[date, date]
_QUANTUM = Decimal("0.0001")
_HALF = Decimal("0.5")


@dataclass(frozen=True, slots=True)
class ProRate:
    """How a quota pro-rates (spec §4.3): the resource's date fields for the start and end of employment (either may
    be None), how the employed share counts, the reference days a week for the part-time share (None: no part-time
    share), and the rounding."""

    start_field: str | None
    end_field: str | None
    by: By = "full_months"
    part_time_days: int | None = None
    round: Round = "half_or_more_up"


@dataclass(frozen=True, slots=True)
class Employment:
    """A subject's employment: its first and last day (None: no bound; an end before the start means none of it),
    and its calendar's week patterns, sorted by their date (the base pattern first)."""

    start: date | None
    end: date | None
    weeks: Sequence[WeekPattern] = ()


def _months(period: Period) -> list[Period]:
    """The calendar months that overlap `period`, each cut to the period."""
    found: list[Period] = []
    first = period[0]
    while first <= period[1]:
        next_month = date(first.year + first.month // 12, first.month % 12 + 1, 1)
        found.append((first, min(period[1], next_month - timedelta(days=1))))
        first = next_month
    return found


def _whole_month(month: Period) -> bool:
    return month[0].day == 1 and (month[1] + timedelta(days=1)).day == 1


def employed_share(period: Period, employment: Employment, by: By) -> Fraction:
    """The part of `period` inside the employment (spec §4.3): whole calendar months inside it over the period's
    months (`full_months`, BUrlG §5); months joined on or before the 15th or left on or after it, counted whole
    (`months_15`); or days employed over the period's days (`days`). Months that the period only partly covers count
    as months of the period only for `days`; month rules are for periods made of whole months."""
    start = employment.start or date.min
    end = employment.end or date.max
    if by == "days":
        first, last = max(period[0], start), min(period[1], end)
        employed = max(0, (last - first).days + 1)
        return Fraction(employed, (period[1] - period[0]).days + 1)
    months = [month for month in _months(period) if _whole_month(month)]
    if not months:
        return Fraction(1) if start <= period[0] and period[1] <= end else Fraction(0)
    counted = sum(1 for month in months if _counts(month, start, end, by))
    return Fraction(counted, len(months))


def _counts(month: Period, start: date, end: date, by: By) -> bool:
    if start > month[1] or end < month[0]:
        return False
    starts_in_time = start <= month[0] or (by == "months_15" and start.day <= 15)
    ends_in_time = end >= month[1] or (by == "months_15" and end.day >= 15)
    return starts_in_time and ends_in_time


def pattern_on(weeks: Sequence[WeekPattern], day: date) -> WeekPattern | None:
    """The week pattern in force on `day`: the last one whose date is on or before it, else the base pattern."""
    if not weeks:
        return None
    in_force = weeks[0]
    for week in weeks[1:]:
        if week.valid_from is not None and week.valid_from <= day:
            in_force = week
    return in_force


def part_time_share(period: Period, employment: Employment, days: int) -> Fraction:
    """The working days a week of the pattern in force on the later of the period's and the employment's first day,
    over `days`, at most 1. Without a pattern, or one without a working day, 1: the calendar says nothing about it."""
    first = max(period[0], employment.start or period[0])
    pattern = pattern_on(employment.weeks, first)
    working = 0 if pattern is None else sum(1 for hours in pattern.days if hours)
    if working == 0:
        return Fraction(1)
    return min(Fraction(1), Fraction(working, days))


def pro_rated(amount: Decimal, period: Period, employment: Employment, rule: ProRate) -> Decimal:
    """`amount` times the employed share and the part-time share, rounded as `rule` says, never more than `amount`.
    Both shares whole: `amount` as it is."""
    share = employed_share(period, employment, rule.by)
    if rule.part_time_days is not None:
        share *= part_time_share(period, employment, rule.part_time_days)
    if share >= 1:
        return amount
    exact = Decimal(share.numerator) * amount / Decimal(share.denominator)
    return min(amount, _rounded(exact, rule.round))


def _rounded(value: Decimal, rule: Round) -> Decimal:
    match rule:
        case "none":
            found = value
        case "up_half_day":
            found = (value * 2).to_integral_value(ROUND_CEILING) / 2
        case "half_up_half_day":
            found = (value * 2 + _HALF).to_integral_value(ROUND_FLOOR) / 2
        case "half_or_more_up":
            whole = value.to_integral_value(ROUND_FLOOR)
            found = whole + 1 if value - whole >= _HALF else value
        case "up_day":
            found = value.to_integral_value(ROUND_CEILING)
    return found.quantize(_QUANTUM, rounding=ROUND_HALF_UP)
