"""Quotas and allowances (spec §6): periods, buckets, the date-by-date allocation, the check and balances.

Plain functions over local dates in the workspace's zone. What a booking uses comes from `usage.booking_usage`; the
service stores it and passes it back in here.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from enum import StrEnum

from .rules import OnViolation

__all__ = ["QUANTUM", "Period", "QuotaPer", "QuotaPeriod", "QuotaSpec", "QuotaUnit", "period_of"]

QUANTUM = Decimal("0.0001")  # usage and balances keep 4 decimal places (NUMERIC(12,4))
Period = tuple[date, date]  # the first and the last date, both included


class QuotaUnit(StrEnum):
    DAYS = "days"
    HOURS = "hours"
    WORKING_HOURS = "working_hours"
    BOOKINGS = "bookings"


class QuotaPer(StrEnum):
    """Whose balance a booking uses: each of its resources, its creator, or the workspace's one."""

    RESOURCE = "resource"
    USER = "user"
    WORKSPACE = "workspace"


class QuotaPeriod(StrEnum):
    YEAR = "year"
    QUARTER = "quarter"
    MONTH = "month"
    WEEK = "week"
    DAY = "day"
    NONE = "none"


@dataclass(frozen=True, slots=True)
class QuotaSpec:
    """A quota as the engine sees it (spec §6.1). `allowance` None: each subject has only what grants give."""

    id: str
    name: str
    booking_type_ids: frozenset[str]
    unit: QuotaUnit
    per: QuotaPer
    period: QuotaPeriod
    year_start_month: int = 1
    allowance: Decimal | None = None
    on_exceed: OnViolation = OnViolation.REJECT


def period_of(day: date, period: QuotaPeriod, year_start_month: int = 1) -> Period | None:
    """The period that contains `day`: years and quarters start on the 1st of `year_start_month` (and every third
    month after it); weeks run Monday to Sunday. None for `none`, which has one period for all time."""
    if not 1 <= year_start_month <= 12:
        raise ValueError(f"year_start_month must be 1–12, not {year_start_month}")
    match period:
        case QuotaPeriod.NONE:
            return None
        case QuotaPeriod.DAY:
            return day, day
        case QuotaPeriod.WEEK:
            first = day - timedelta(days=day.weekday())
            return first, first + timedelta(days=6)
        case QuotaPeriod.MONTH:
            return _months(date(day.year, day.month, 1), 1)
        case QuotaPeriod.QUARTER | QuotaPeriod.YEAR:
            length = 3 if period is QuotaPeriod.QUARTER else 12
            months_in = (day.month - year_start_month) % 12 // length * length  # months from the year's start
            month = (year_start_month - 1 + months_in) % 12 + 1
            return _months(date(day.year if month <= day.month else day.year - 1, month, 1), length)


def _months(first: date, count: int) -> Period:
    """`count` months from the 1st `first`, as a period."""
    index = first.year * 12 + first.month - 1 + count
    return first, date(index // 12, index % 12 + 1, 1) - timedelta(days=1)
