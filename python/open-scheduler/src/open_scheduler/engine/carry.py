"""Carry-over (M8 spec §4.2): what's left of the buckets that end with a period, as one grant in the next.

Plain functions. The service runs them for every subject of a quota with `carry_over`, keeps one grant per quota,
subject and period, and updates it while it's valid.
"""

from collections.abc import Mapping, Sequence
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from .durations import parse_duration
from .prorate import Employment
from .quotas import (
    QUANTUM,
    AllowanceSpec,
    CarryOver,
    GrantSpec,
    Period,
    QuotaSpec,
    allocate,
    buckets,
    combined,
    deductions,
)

__all__ = ["CarryOver", "carried", "carry_valid_until", "check_expiry"]


def carried(
    quota: QuotaSpec,
    allowances: Sequence[AllowanceSpec],
    grants: Sequence[GrantSpec],
    usage: Mapping[date, Decimal],
    period: Period,
    employment: Employment | None = None,
) -> Decimal:
    """What a subject carries out of `period`: what's left of the buckets that end with it (its allowance, pro-rated,
    and every grant whose last day is the period's last) once `usage` and the deductions up to the period's end are
    taken, date by date, from the bucket that runs out first (M2 spec §6.3). Capped at the quota's `max`; never
    below 0. Grants that last beyond the period aren't carried: they're still valid on their own."""
    used = {day: amount for day, amount in combined(usage, deductions(grants)).items() if day <= period[1]}
    found = buckets(quota, allowances, grants, [*used, period[0]], employment)
    left = allocate(used, found).left
    total = sum(
        (
            left[index]
            for index, bucket in enumerate(found)
            if bucket.last == period[1] and (bucket.kind == "grant" or bucket.first == period[0])
        ),
        Decimal(0),
    )
    cap = quota.carry_over.max if quota.carry_over is not None else None
    if cap is not None:
        total = min(total, cap)
    return max(Decimal(0), total).quantize(QUANTUM, rounding=ROUND_HALF_UP)


def check_expiry(text: str) -> None:
    """Raise ValueError unless `text` is an `expires_after`: an ISO 8601 period of date parts only (years, months,
    weeks, days), at least one day long."""
    duration = parse_duration(text)
    if "T" in text:
        raise ValueError(f"only years, months, weeks and days: {text!r}")
    if not (duration.years or duration.months or duration.weeks or duration.days):
        raise ValueError(f"at least one day: {text!r}")


def carry_valid_until(period: Period, expires_after: str | None) -> date | None:
    """The last day a carry-over out of `period` is valid: `expires_after` from the next period's first day, minus a
    day; None without an expiry. A month from January 31 ends on the last day of February."""
    if expires_after is None:
        return None
    duration = parse_duration(expires_after)
    first = period[1] + timedelta(days=1)
    months = first.year * 12 + first.month - 1 + duration.years * 12 + duration.months
    year, month = divmod(months, 12)
    day = min(first.day, _days_in(year, month + 1))
    moved = date(year, month + 1, day) + timedelta(days=duration.weeks * 7 + duration.days)
    return moved - timedelta(days=1)


def _days_in(year: int, month: int) -> int:
    following = date(year + month // 12, month % 12 + 1, 1)
    return (following - timedelta(days=1)).day
