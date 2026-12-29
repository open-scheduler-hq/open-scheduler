"""Quotas and allowances (spec §6): periods, buckets, the date-by-date allocation, the check and balances.

Plain functions over local dates in the workspace's zone. What a booking uses comes from `usage.booking_usage`; the
service stores it and passes it back in here.
"""

import heapq
from bisect import bisect_right
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal
from enum import StrEnum
from typing import Literal

from .counted_days import ALWAYS, Spans
from .prorate import Employment, ProRate, pro_rated
from .rules import OnViolation

__all__ = [
    "QUANTUM",
    "Allocation",
    "AllowanceSpec",
    "Balance",
    "Bucket",
    "CarryOver",
    "GrantSpec",
    "Period",
    "QuotaCheck",
    "QuotaPer",
    "QuotaPeriod",
    "QuotaSpec",
    "QuotaUnit",
    "QuotaViolation",
    "SubjectUsage",
    "allocate",
    "allowance_for",
    "balance",
    "buckets",
    "by_period",
    "check_quota",
    "combined",
    "dates_in_play",
    "deductions",
    "full_allowance_for",
    "period_of",
]

QUANTUM = Decimal("0.0001")  # usage and balances keep 4 decimal places (NUMERIC(12,4))
Period = tuple[date, date]  # the first and the last date, both included
_DAY = timedelta(days=1)


class QuotaUnit(StrEnum):
    DAYS = "days"
    HOURS = "hours"
    WORKING_HOURS = "working_hours"
    BOOKINGS = "bookings"


class QuotaPer(StrEnum):
    """Whose balance a booking uses: each of its resources, the user it's for, every group of that user the quota
    covers, or the workspace's one."""

    RESOURCE = "resource"
    USER = "user"
    GROUP = "group"
    WORKSPACE = "workspace"


class QuotaPeriod(StrEnum):
    YEAR = "year"
    QUARTER = "quarter"
    MONTH = "month"
    WEEK = "week"
    DAY = "day"
    NONE = "none"


@dataclass(frozen=True, slots=True)
class CarryOver:
    """What's left of a period carried into the next (M8 spec §4.2): at most `max` (None: all of it), valid for
    `expires_after` (an ISO 8601 period of years, months, weeks or days; None: without end)."""

    max: Decimal | None = None
    expires_after: str | None = None


@dataclass(frozen=True, slots=True)
class QuotaSpec:
    """A quota as the engine sees it (spec §6.1; M8 spec §4.2–§4.5). `allowance` None: each subject has only what
    grants give. `pro_rate`: how a resource's allowance shrinks with its employment; `weight`: whether hours count a
    booking's share of each resource's capacity; `carry_over`: what's left of a period that moves into the next;
    `balances`: who may read a subject's balance; `group_ids`: the groups a quota `per: group` covers; `counted_days`:
    the days a type counts on, for one that doesn't always, also of types that are no longer in `booking_type_ids`."""

    id: str
    name: str
    booking_type_ids: frozenset[str]
    unit: QuotaUnit
    per: QuotaPer
    period: QuotaPeriod
    year_start_month: int = 1
    allowance: Decimal | None = None
    on_exceed: OnViolation = OnViolation.REJECT
    pro_rate: ProRate | None = None
    weight: Literal["time", "share"] = "time"
    carry_over: CarryOver | None = None
    balances: Literal["everyone", "own"] = "everyone"
    group_ids: frozenset[str] = frozenset()
    counted_days: Mapping[str, Spans] = field(default_factory=dict[str, Spans])

    def days_of(self, booking_type_id: str) -> Spans:
        """The days on which bookings of the type count; none for a type the quota never counted."""
        always = ALWAYS if booking_type_id in self.booking_type_ids else ()
        return self.counted_days.get(booking_type_id, always)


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


# --- allowances, grants and buckets (spec §6.3) -------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class AllowanceSpec:
    """A subject's own allowance per period, from the period that contains `valid_from` on. `pro_rate` False: taken
    as it is, even when the quota pro-rates (M8 spec §4.3)."""

    amount: Decimal
    valid_from: date
    pro_rate: bool = True


@dataclass(frozen=True, slots=True)
class GrantSpec:
    """Extra amount usable from `valid_from` to `valid_until` (both included; None never ends). A negative amount is
    a deduction: it uses its amount on `valid_from`, the way a booking would. `carried`: it carries what was left of
    the period before (M8 spec §4.2)."""

    amount: Decimal
    valid_from: date
    valid_until: date | None = None
    carried: bool = False


@dataclass(frozen=True, slots=True)
class Bucket:
    """An amount usable on the dates `first` to `last` (both included; None: no limit on that side)."""

    amount: Decimal
    first: date | None
    last: date | None
    kind: Literal["allowance", "grant"]
    order: int = 0  # among grants: older first

    def valid_on(self, day: date) -> bool:
        return (self.first is None or self.first <= day) and (self.last is None or day <= self.last)

    def overlaps(self, period: Period | None) -> bool:
        if period is None:
            return True
        return (self.first is None or self.first <= period[1]) and (self.last is None or period[0] <= self.last)


def _own_row(allowances: Sequence[AllowanceSpec], period: Period | None) -> AllowanceSpec | None:
    rows = [row for row in allowances if period is None or row.valid_from <= period[1]]
    return max(rows, key=lambda row: row.valid_from) if rows else None


def full_allowance_for(quota: QuotaSpec, allowances: Sequence[AllowanceSpec], period: Period | None) -> Decimal | None:
    """A subject's allowance for `period` before pro-rating: its own row with the latest `valid_from` whose period
    starts no later than this one (for `none`: its latest row), else the quota's."""
    row = _own_row(allowances, period)
    return quota.allowance if row is None else row.amount


def allowance_for(
    quota: QuotaSpec,
    allowances: Sequence[AllowanceSpec],
    period: Period | None,
    employment: Employment | None = None,
) -> Decimal | None:
    """A subject's allowance for `period`: the full allowance, pro-rated by `employment` when the quota pro-rates,
    the subject has an employment, and its own row (if that's where the amount comes from) doesn't say otherwise
    (M8 spec §4.3)."""
    full = full_allowance_for(quota, allowances, period)
    row = _own_row(allowances, period)
    if full is None or quota.pro_rate is None or employment is None or period is None or (row and not row.pro_rate):
        return full
    return pro_rated(full, period, employment, quota.pro_rate)


def buckets(
    quota: QuotaSpec,
    allowances: Sequence[AllowanceSpec],
    grants: Sequence[GrantSpec],
    days: Iterable[date],
    employment: Employment | None = None,
) -> list[Bucket]:
    """The allowance of every period that contains one of `days` (pro-rated by `employment`), then every grant with a
    positive amount, in the order given (oldest first)."""
    ordered = sorted(set(days))
    periods: list[Period | None] = []  # in date order, each looked up once: the next is after the last one's end
    index = 0
    while index < len(ordered):
        period = period_of(ordered[index], quota.period, quota.year_start_month)
        periods.append(period)
        index = len(ordered) if period is None else bisect_right(ordered, period[1], index)
    found: list[Bucket] = []
    for period in periods:
        amount = allowance_for(quota, allowances, period, employment)
        if amount is not None and amount > 0:
            first, last = (None, None) if period is None else period
            found.append(Bucket(amount, first, last, "allowance"))
    found.extend(
        Bucket(grant.amount, grant.valid_from, grant.valid_until, "grant", index)
        for index, grant in enumerate(grants)
        if grant.amount > 0
    )
    return found


def deductions(grants: Sequence[GrantSpec]) -> dict[date, Decimal]:
    """Negative grants as usage on their `valid_from`."""
    return combined(*({grant.valid_from: -grant.amount} for grant in grants if grant.amount < 0))


def combined(*parts: Mapping[date, Decimal]) -> dict[date, Decimal]:
    """Usage per date, summed over `parts`."""
    total: dict[date, Decimal] = {}
    for part in parts:
        for day, amount in part.items():
            total[day] = total.get(day, Decimal(0)) + amount
    return total


# --- the allocation -----------------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Allocation:
    """`over`: per date, the usage no bucket could take; `left`: what each bucket still holds, in the order given."""

    over: Mapping[date, Decimal]
    left: tuple[Decimal, ...]


def _key(bucket: Bucket) -> tuple[date, date, int, int]:
    """Which valid bucket a date takes from first: the one that runs out first, then the one that started first,
    then the allowance before grants, then older grants (spec §6.3)."""
    return (bucket.last or date.max, bucket.first or date.min, 0 if bucket.kind == "allowance" else 1, bucket.order)


def allocate(usage: Mapping[date, Decimal], buckets: Sequence[Bucket]) -> Allocation:
    """Take each date's usage, in date order, from the valid buckets that run out first; one date may take from
    several. A sweep with a heap: O((dates + buckets) log buckets)."""
    left = [bucket.amount for bucket in buckets]
    starting = sorted(range(len(buckets)), key=lambda index: buckets[index].first or date.min)
    ready: list[tuple[tuple[date, date, int, int], int]] = []
    over: dict[date, Decimal] = {}
    next_start = 0
    for day in sorted(usage):
        need = usage[day]
        if need <= 0:
            continue
        while next_start < len(starting) and (buckets[starting[next_start]].first or date.min) <= day:
            index = starting[next_start]
            heapq.heappush(ready, (_key(buckets[index]), index))
            next_start += 1
        while need > 0 and ready:
            _, index = ready[0]
            if not buckets[index].valid_on(day) or left[index] <= 0:  # ran out of dates or of amount
                heapq.heappop(ready)
                continue
            taken = min(need, left[index])
            left[index] -= taken
            need -= taken
        if need > 0:
            over[day] = need
    return Allocation(over, tuple(left))


def by_period(amounts: Mapping[date, Decimal], quota: QuotaSpec) -> dict[Period | None, Decimal]:
    """Amounts per date, summed per period of `quota`. A date in the period of the date before it doesn't look its
    period up again, so dates in order look up each period once."""
    total: dict[Period | None, Decimal] = {}
    period: Period | None = None
    known = False
    for day, amount in amounts.items():
        if not known or (period is not None and not period[0] <= day <= period[1]):
            period, known = period_of(day, quota.period, quota.year_start_month), True
        total[period] = total.get(period, Decimal(0)) + amount
    return total


def _in(day: date, period: Period | None) -> bool:
    return period is None or period[0] <= day <= period[1]


# --- the check (spec §6.4) ----------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class SubjectUsage:
    """One subject of a quota, as a booking write sees it: `others`, the usage of its other bookings and its
    deductions; `stored`, this booking's stored usage; `candidate`, what the booking would use; `buckets`, what the
    subject may use on the dates involved."""

    subject: str
    others: Mapping[date, Decimal]
    stored: Mapping[date, Decimal]
    candidate: Mapping[date, Decimal]
    buckets: tuple[Bucket, ...]


@dataclass(frozen=True, slots=True)
class QuotaCheck:
    """A quota of the booking's old or new type, with every subject the booking has before or after the change."""

    quota: QuotaSpec
    subjects: tuple[SubjectUsage, ...]


@dataclass(frozen=True, slots=True)
class QuotaViolation:
    """`quota.exceeded` for one subject: `params` has `quota_id`, `name`, `subject`, `unit`, `period_start`,
    `period_end` (None for `period: none`), `available` and `used`."""

    subject: str
    reject: bool
    params: Mapping[str, object]


def check_quota(check: QuotaCheck) -> list[QuotaViolation]:
    """Per subject: the first period whose amount over quota the change raises (spec §6.4).

    Only the dates the change can reach are allocated (`_Reach`): every other date takes from buckets that none of
    those is valid on, so it takes the same amounts before and after the change, and a period's amount over quota
    changes by what its dates in reach leave over. A series checks each occurrence against everything stored before
    it, so this keeps each check to the periods it touches."""
    quota = check.quota
    found: list[QuotaViolation] = []
    for subject in check.subjects:
        reach = _Reach.of((*subject.stored, *subject.candidate), subject.buckets)
        others, held = reach.within(subject.others), reach.buckets(subject.buckets)
        over_before = by_period(allocate(_plus(others, subject.stored), held).over, quota)
        over_after = by_period(allocate(_plus(others, subject.candidate), held).over, quota)
        raised = [period for period, amount in over_after.items() if amount > over_before.get(period, Decimal(0))]
        if not raised:
            continue
        period = min(raised, key=lambda item: date.min if item is None else item[0])
        params: dict[str, object] = {
            "quota_id": quota.id,
            "name": quota.name,
            "subject": subject.subject,
            "unit": quota.unit.value,
            "period_start": None if period is None else period[0],
            "period_end": None if period is None else period[1],
            "available": sum((b.amount for b in subject.buckets if b.overlaps(period)), Decimal(0)),
            "used": _total(subject.others, period) + _total(subject.candidate, period),  # every date of the period
        }
        found.append(QuotaViolation(subject.subject, quota.on_exceed is OnViolation.REJECT, params))
    return found


def _plus(base: Mapping[date, Decimal], more: Mapping[date, Decimal]) -> dict[date, Decimal]:
    """`combined(base, more)`, for a small `more`."""
    total = dict(base)
    for day, amount in more.items():
        total[day] = total.get(day, Decimal(0)) + amount
    return total


def _total(amounts: Mapping[date, Decimal], period: Period | None) -> Decimal:
    return sum((amount for day, amount in amounts.items() if _in(day, period)), Decimal(0))


@dataclass(frozen=True, slots=True)
class _Reach:
    """The dates a change can move usage on, as ranges in date order, apart (first and last dates included): the
    dates it changes, then every date of each bucket valid on one of those, and so on. `everything`: no bound."""

    ranges: tuple[tuple[date, date], ...]
    everything: bool = False

    @classmethod
    def of(cls, changed: Iterable[date], found: Sequence[Bucket]) -> "_Reach":
        ranges = _joined([(day, day) for day in sorted(set(changed))])
        spans = [(b.first or date.min, b.last or date.max) for b in found]
        spans = [(first, last) for first, last in spans if first <= last]  # one valid on no date reaches nothing
        reach = cls(tuple(ranges))
        while joining := [span for span in spans if reach.meets(*span) and not reach.holds(*span)]:
            reach = cls(tuple(_joined([*reach.ranges, *joining])))
        if reach.ranges and reach.ranges[0][0] == date.min and reach.ranges[0][1] == date.max:
            return cls((), everything=True)
        return reach

    def within(self, amounts: Mapping[date, Decimal]) -> Mapping[date, Decimal]:
        if self.everything:
            return amounts
        if len(self.ranges) == 1:
            first, last = self.ranges[0]
            return {day: amount for day, amount in amounts.items() if first <= day <= last}
        return {day: amount for day, amount in amounts.items() if self.meets(day, day)}

    def buckets(self, found: Sequence[Bucket]) -> Sequence[Bucket]:
        if self.everything:
            return found
        return [b for b in found if (b.first or date.min) <= (b.last or date.max) and self.meets(b.first, b.last)]

    def _range(self, day: date) -> tuple[date, date] | None:
        """The last range that starts on or before `day`."""
        index = bisect_right(self.ranges, (day, date.max)) - 1
        return self.ranges[index] if index >= 0 else None

    def meets(self, first: date | None, last: date | None) -> bool:
        """Whether a range of the reach has a date from `first` to `last` (None: no bound)."""
        last = last or date.max
        found = self._range(last)
        return found is not None and (first or date.min) <= found[1]

    def holds(self, first: date, last: date) -> bool:
        found = self._range(first)
        return found is not None and last <= found[1]


def dates_in_play(
    quota: QuotaSpec, grants: Sequence[GrantSpec], changed: Iterable[date]
) -> tuple[tuple[date, date], ...] | None:
    """The dates whose usage can matter to `check_quota` when usage on `changed` changes, or to `balance` on a day of
    `changed`, as ranges in date order, apart; None: every date.

    The whole periods of `changed`, with every positive grant valid on one of their dates, the whole periods of its
    dates, and so on. It holds every reach the check can come to (`_Reach`), whichever periods have usage: a reach
    grows by allowances, each a whole period, and by those grants. Usage outside takes from none of the buckets inside,
    so leaving it unread changes neither what's over quota nor what's left; and the numbers a violation says are of a
    whole period inside. A quota without periods has one balance for all time: every date."""
    if quota.period is QuotaPeriod.NONE:
        return None

    def whole(first: date, last: date) -> tuple[date, date]:
        return _period_edge(quota, first, 0), _period_edge(quota, last, 1)

    spans = [(grant.valid_from, grant.valid_until or date.max) for grant in grants if grant.amount > 0]
    spans = [(first, last) for first, last in spans if first <= last]
    reach = _Reach(tuple(_joined(whole(day, day) for day in set(changed))))
    while joining := [span for span in spans if reach.meets(*span) and not reach.holds(*span)]:
        reach = _Reach(tuple(_joined([*reach.ranges, *(whole(*span) for span in joining)])))
    return reach.ranges


def _period_edge(quota: QuotaSpec, day: date, edge: int) -> date:
    """The first (0) or last (1) date of the period of `day`; `day` itself where the calendar ends inside it."""
    try:
        period = period_of(day, quota.period, quota.year_start_month)
    except (OverflowError, ValueError):
        return day if edge == 0 else date.max
    return day if period is None else period[edge]


def _joined(ranges: Iterable[tuple[date, date]]) -> list[tuple[date, date]]:
    """`ranges` in date order, those that overlap or follow each other made one."""
    found: list[tuple[date, date]] = []
    for first, last in sorted(ranges):
        if found and (found[-1][1] == date.max or first <= found[-1][1] + _DAY):
            found[-1] = (found[-1][0], max(found[-1][1], last))
        else:
            found.append((first, last))
    return found


# --- balances (spec §6.5) -----------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Balance:
    """A subject's balance for the period that contains a date. `expiring`: (amount, last date) of what's left in
    buckets that run out before the period ends. `carried_over`: the part of `granted` carried from the period
    before; `used_past` and `used_future`: the confirmed part of `used` (`used − requested`), by whether its booking
    had ended (M10 spec §3.10)."""

    period: Period | None
    allowance: Decimal | None
    allowance_full: Decimal | None
    granted: Decimal
    deducted: Decimal
    used: Decimal
    requested: Decimal
    remaining: Decimal
    expiring: tuple[tuple[Decimal, date], ...]
    carried_over: Decimal = Decimal(0)
    used_past: Decimal = Decimal(0)
    used_future: Decimal = Decimal(0)


def balance(
    quota: QuotaSpec,
    day: date,
    booked: Mapping[date, Decimal],
    requested: Mapping[date, Decimal],
    allowances: Sequence[AllowanceSpec],
    grants: Sequence[GrantSpec],
    employment: Employment | None = None,
    ended: Mapping[date, Decimal] | None = None,
) -> Balance:
    """`booked`: the usage of the subject's bookings, `requested` the part of it still waiting for a decision, `ended`
    the part of the confirmed rest whose bookings have ended.

    `remaining` is what the buckets valid on `day` still hold after all usage up to the period's end, minus what's
    over quota in the period.
    """
    period = period_of(day, quota.period, quota.year_start_month)
    usage = combined(booked, deductions(grants))
    if period is not None:
        usage = {when: amount for when, amount in usage.items() if when <= period[1]}
    found = buckets(quota, allowances, grants, [*usage, day], employment)
    allocated = allocate(usage, found)
    over = sum((amount for when, amount in allocated.over.items() if _in(when, period)), Decimal(0))
    valid = [index for index, bucket in enumerate(found) if bucket.valid_on(day)]
    expiring = sorted(
        (allocated.left[index], last)
        for index in valid
        if (last := found[index].last) is not None
        and (period is None or last < period[1])
        and allocated.left[index] > 0
    )
    used = sum((amount for when, amount in booked.items() if _in(when, period)), Decimal(0))
    waiting = sum((amount for when, amount in requested.items() if _in(when, period)), Decimal(0))
    past = sum((amount for when, amount in (ended or {}).items() if _in(when, period)), Decimal(0))
    return Balance(
        period=period,
        allowance=allowance_for(quota, allowances, period, employment),
        allowance_full=full_allowance_for(quota, allowances, period),
        granted=sum((g.amount for g in grants if g.amount > 0 and _in(g.valid_from, period)), Decimal(0)),
        deducted=sum((-g.amount for g in grants if g.amount < 0 and _in(g.valid_from, period)), Decimal(0)),
        used=used,
        requested=waiting,
        remaining=sum((allocated.left[index] for index in valid), Decimal(0)) - over,
        expiring=tuple(sorted(expiring, key=lambda item: item[1])),
        carried_over=sum(
            (g.amount for g in grants if g.carried and g.amount > 0 and _in(g.valid_from, period)), Decimal(0)
        ),
        used_past=past,
        used_future=used - waiting - past,
    )
