"""Stored quota usage (M2 spec §6.2) and the inputs of the quota check (§6.4).

`Usage` maps quota id → subject → local date → amount. A booking's rows are written when it's created and rewritten
when its times, resources, type or status change, with the calendars of that moment, and for a quota per group with
its person's groups of that moment (M8 spec §14.9); declining, cancelling or deleting it drops them. A quota's rows are
rewritten when its types or groups change, and on `recompute`. A type that joined or left the quota as of a day has rows
only on the days it counts (`Quota.counted_days`): `booking_usage` sees to it, for all of these.

Locks: a booking write locks the quotas it touches after the booking's row and before the resources'
(`lock_booking_quotas`); quota, grant and allowance writes lock their quota's row. So everything that reads or writes
a quota's usage takes turns (M2 spec §8.3). Which quotas count a type stays put during a booking write: the write holds
the workspace's quota counting shared, and a quota write that adds a type to a quota holds it exclusive.

A quota per group reads less: its people together use it all day, for years, so a check and a balance read only the
dates their answer can depend on (`dates_in_play`, M8 spec §14.9). The other quotas read all a subject ever used.
"""

import uuid
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, Select, and_, case, delete, false, func, or_, select
from sqlalchemy.orm import selectinload

from ..engine import ACTIVE_STATUSES, Allocation, Blocks, BookingSpec, BookingStatus, OnConflict
from ..engine.calendars import Calendar
from ..engine.counted_days import Span
from ..engine.localtime import at, zone
from ..engine.prorate import Employment, ProRate
from ..engine.quotas import (
    AllowanceSpec,
    CarryOver,
    GrantSpec,
    QuotaCheck,
    QuotaPer,
    QuotaPeriod,
    QuotaSpec,
    QuotaUnit,
    SubjectUsage,
    balance,
    buckets,
    by_period,
    dates_in_play,
    deductions,
)
from ..engine.rules import OnViolation
from ..engine.usage import booking_usage
from ..schemas import BalanceOut, ExpiringOut, ProRateIn, UsageOut
from ..storage import Database
from ..storage.models import Booking, BookingType, Quota, QuotaAllowance, QuotaGrant, QuotaUsage, Resource, Workspace
from ..storage.tenant import OSSession
from .calendars import resolved_calendars, resource_calendar_id
from .context import Context
from .convert import carry_over_in, counted_days_in
from .person_groups import PersonGroups, counted_groups

__all__ = [
    "QuotaLedger",
    "Usage",
    "add_usage",
    "allowance_specs",
    "counted_bookings",
    "drop_usage",
    "employments",
    "grant_specs",
    "lock_booking_quotas",
    "quota_checks",
    "quota_spec",
    "quotas_of",
    "recount",
    "resource_calendars",
    "stored_usage",
    "subject_balances",
    "usage_of",
    "usage_out",
    "write_usage",
]

Usage = dict[str, dict[str, dict[date, Decimal]]]

_BATCH = 500  # ids per IN list
_DAY = timedelta(days=1)
_NO_SYNC = {"synchronize_session": False}


def quotas_of(s: OSSession, workspace_id: uuid.UUID, type_ids: Iterable[uuid.UUID]) -> list[Quota]:
    """The workspace's quotas that count any of `type_ids`, on some days at least, in id order; never a prototype
    quota."""
    wanted = {str(id) for id in type_ids}
    rows = s.scalars(select(Quota).where(Quota.workspace_id == workspace_id).order_by(Quota.id))
    # A prototype quota counts nothing (M10 spec §3.6).
    return [quota for quota in rows if not quota.prototype and wanted.intersection(quota.counted_type_ids)]


def lock_booking_quotas(
    db: Database,
    s: OSSession,
    workspace_id: uuid.UUID,
    type_ids: Iterable[uuid.UUID],
    booking_ids: Iterable[uuid.UUID] = (),
) -> list[Quota]:
    """Lock, in id order, the quotas a booking write touches: those of `type_ids` (the old and the new type), plus
    those the bookings `booking_ids` have usage in. Returns them as they are once locked.

    First it holds the workspace's quota counting shared (`Database.lock_quota_counting`), so no quota starts
    counting one of these types until the write ends."""
    db.lock_quota_counting(s, workspace_id, exclusive=False)
    ids = {quota.id for quota in quotas_of(s, workspace_id, type_ids)}
    if booking_ids := list(booking_ids):
        used = select(QuotaUsage.quota_id).where(QuotaUsage.booking_id.in_(booking_ids)).distinct()
        ids.update(s.scalars(used))
    if not ids:
        return []
    db.lock_quotas(s, sorted(ids))
    statement = select(Quota).where(Quota.id.in_(ids)).order_by(Quota.id)
    return list(s.scalars(statement.execution_options(populate_existing=True)))


def quota_spec(quota: Quota) -> QuotaSpec:
    carry = carry_over_in(quota.carry_over)
    rule = quota.pro_rate
    return QuotaSpec(
        id=str(quota.id),
        name=quota.name,
        booking_type_ids=frozenset(quota.booking_type_ids),
        unit=QuotaUnit(quota.unit),
        per=QuotaPer(quota.per),
        period=QuotaPeriod(quota.period),
        year_start_month=quota.year_start_month,
        allowance=quota.allowance,
        on_exceed=OnViolation(quota.on_exceed),
        pro_rate=None if rule is None else ProRate(**ProRateIn.model_validate(rule).model_dump()),
        weight="share" if quota.weight == "share" else "time",
        carry_over=None if carry is None else CarryOver(carry.max, carry.expires_after),
        balances="own" if quota.balances == "own" else "everyone",
        group_ids=frozenset(quota.group_ids),
        counted_days=counted_days_in(quota.counted_days),
    )


def counted_bookings(quota: Quota, tz: ZoneInfo, type_ids: Iterable[str] | None = None) -> Select[uuid.UUID]:
    """The ids of the bookings of `type_ids` (None: of every type the quota counts on some day) in its workspace that
    lie on a day their type counts."""
    spec = quota_spec(quota)
    counted: list[ColumnElement[bool]] = [
        and_(Booking.booking_type_id == uuid.UUID(id), *_within(span, tz))
        for id in (quota.counted_type_ids if type_ids is None else sorted(type_ids))
        for span in spec.days_of(id)
    ]
    return select(Booking.id).where(Booking.workspace_id == quota.workspace_id, or_(false(), *counted))


def _within(days: Span, tz: ZoneInfo) -> list[ColumnElement[bool]]:
    first, last = days
    after = [] if first is None else [Booking.end_at > at(first, 0, tz)]
    return [*after, *([] if last is None else [Booking.start_at < at(last + _DAY, 0, tz)])]


def usage_of(
    quotas: Sequence[QuotaSpec],
    booking: BookingSpec,
    calendars: Mapping[str, Calendar | None],
    tz: ZoneInfo,
    capacities: Mapping[str, Decimal] | None,
    people: PersonGroups,
) -> Usage:
    """What `booking` would use of each of `quotas`; quotas it doesn't use are left out. `capacities`, by resource id,
    weigh quotas counted by share (M8 spec §4.4); `people` say the groups of whom it's for to quotas per group."""
    found: Usage = {}
    for quota in quotas:
        groups = counted_groups(quota, [booking], people).get(booking.id)
        if subjects := booking_usage(quota, booking, calendars, tz, capacities=capacities, groups=groups):
            found[quota.id] = subjects
    return found


def employments(s: OSSession, quota: QuotaSpec, subjects: Sequence[str]) -> dict[str, Employment]:
    """The employments of the subjects of a quota that pro-rates (M8 spec §4.3): each resource's
    start and end fields (a value that isn't a date is no bound) and its calendar's week patterns. A resource whose
    type has neither field is left out: it counts as employed the whole period, full time. None for other quotas."""
    rule = quota.pro_rate
    if rule is None or quota.per is not QuotaPer.RESOURCE or not subjects:
        return {}
    ids: list[uuid.UUID] = []
    for subject in subjects:
        try:
            ids.append(uuid.UUID(subject))
        except ValueError:
            continue
    resources = list(
        s.scalars(select(Resource).where(Resource.id.in_(ids)).options(selectinload(Resource.resource_type)))
    )
    wanted = {rule.start_field, rule.end_field} - {None}
    kept = [r for r in resources if wanted & {d.get("key") for d in r.resource_type.field_defs}]
    calendars = resource_calendars(s, {r.id for r in kept})
    found: dict[str, Employment] = {}
    for resource in kept:
        calendar = calendars.get(str(resource.id))
        found[str(resource.id)] = Employment(
            start=_field_date(resource.fields, rule.start_field),
            end=_field_date(resource.fields, rule.end_field),
            weeks=() if calendar is None else calendar.weeks,
        )
    return found


def _field_date(values: Mapping[str, Any], key: str | None) -> date | None:
    """A date field's value; anything else, or a field without a value, is no bound."""
    value = None if key is None else values.get(key)
    if not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def stored_usage(s: OSSession, booking_id: uuid.UUID) -> Usage:
    """The booking's usage rows."""
    usage: Usage = {}
    rows = s.execute(
        select(QuotaUsage.quota_id, QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount).where(
            QuotaUsage.booking_id == booking_id
        )
    )
    for quota_id, subject, day, amount in rows:
        days = usage.setdefault(str(quota_id), {}).setdefault(subject, {})
        days[day] = days.get(day, Decimal(0)) + amount
    return usage


def grant_specs(s: OSSession, quota_id: uuid.UUID, subjects: Sequence[str]) -> dict[str, list[GrantSpec]]:
    """The subjects' grants, oldest first."""
    found: dict[str, list[GrantSpec]] = {subject: [] for subject in subjects}
    rows = s.scalars(
        select(QuotaGrant)
        .where(QuotaGrant.quota_id == quota_id, QuotaGrant.subject.in_(subjects))
        .order_by(QuotaGrant.id)
    )
    for grant in rows:
        found[grant.subject].append(
            GrantSpec(grant.amount, grant.valid_from, grant.valid_until, carried=grant.carried_from is not None)
        )
    return found


def allowance_specs(s: OSSession, quota_id: uuid.UUID, subjects: Sequence[str]) -> dict[str, list[AllowanceSpec]]:
    found: dict[str, list[AllowanceSpec]] = {subject: [] for subject in subjects}
    rows = s.scalars(
        select(QuotaAllowance).where(QuotaAllowance.quota_id == quota_id, QuotaAllowance.subject.in_(subjects))
    )
    for row in rows:
        found[row.subject].append(AllowanceSpec(row.amount, row.valid_from, row.pro_rate))
    return found


def quota_checks(s: OSSession, quotas: Sequence[QuotaSpec], booking_id: uuid.UUID, usage: Usage) -> list[QuotaCheck]:
    """What the quota check needs (M2 spec §6.4): for every subject the booking has before or after the change, the
    usage of the subject's other bookings plus its deductions, the booking's stored rows, `usage` (what it would use),
    and the subject's buckets over every date involved."""
    stored = stored_usage(s, booking_id)
    checks: list[QuotaCheck] = []
    for quota in quotas:
        before, after = stored.get(quota.id, {}), usage.get(quota.id, {})
        subjects = sorted(set(before) | set(after))
        if not subjects:
            continue
        quota_id = uuid.UUID(quota.id)
        grants = grant_specs(s, quota_id, subjects)
        allowances = allowance_specs(s, quota_id, subjects)
        changed = {subject: (*before.get(subject, {}), *after.get(subject, {})) for subject in subjects}
        others: dict[str, dict[date, Decimal]] = {}
        for dates, some in _by_dates(quota, grants, changed).items():
            others |= _others(s, quota_id, some, booking_id, dates)
        employed = employments(s, quota, subjects)
        found = [
            _subject_usage(
                quota,
                subject,
                others.get(subject, {}),
                _Inputs(grants[subject], allowances[subject], employed.get(subject)),
                before.get(subject, {}),
                after.get(subject, {}),
            )
            for subject in subjects
        ]
        checks.append(QuotaCheck(quota, tuple(found)))
    return checks


_Dates = tuple[date, date]  # the first and the last date whose usage is read, both included
_ALL: _Dates = (date.min, date.max)
_NONE: _Dates = (date.max, date.min)
_AHEAD = timedelta(days=400)  # how far on a series' ledger reads a group's usage at once


def _needed(quota: QuotaSpec, grants: Sequence[GrantSpec], changed: Iterable[date]) -> _Dates:
    """The dates whose usage a check needs when usage changes on `changed`, or a balance on a day of it: all, but for
    a quota per group those from the first to the last its answer can depend on. What lies between two ranges of
    `dates_in_play` is read along: more usage changes no answer."""
    ranges = dates_in_play(quota, grants, changed) if quota.per is QuotaPer.GROUP else None
    return (ranges[0][0], ranges[-1][1]) if ranges else _ALL


def _by_dates(
    quota: QuotaSpec, grants: Mapping[str, Sequence[GrantSpec]], changed: Mapping[str, Iterable[date]]
) -> dict[_Dates, list[str]]:
    """The subjects of `changed` by the dates needed for them: one query for those alike."""
    found: dict[_Dates, list[str]] = {}
    for subject, days in changed.items():
        found.setdefault(_needed(quota, grants[subject], days), []).append(subject)
    return found


def _dated(dates: _Dates) -> list[ColumnElement[bool]]:
    """The conditions for usage rows of `dates`; none for all."""
    return [] if dates == _ALL else [QuotaUsage.date >= dates[0], QuotaUsage.date <= dates[1]]


@dataclass(frozen=True, slots=True)
class _Inputs:
    """What a subject may use of a quota besides its usage: its grants, oldest first, its own allowances, and its
    employment when the quota pro-rates."""

    grants: list[GrantSpec]
    allowances: list[AllowanceSpec]
    employment: Employment | None


def _subject_usage(
    quota: QuotaSpec,
    subject: str,
    others: Mapping[date, Decimal],
    inputs: _Inputs,
    mine: Mapping[date, Decimal],
    candidate: Mapping[date, Decimal],
) -> SubjectUsage:
    """A subject's part of the check: `others`, its other bookings' usage, plus its deductions; `mine`, the booking's
    stored rows; `candidate`, what it would use; its buckets over every date involved."""
    theirs = dict(others)  # `combined(others, deductions)`, without walking every date
    for day, amount in deductions(inputs.grants).items():
        theirs[day] = theirs.get(day, Decimal(0)) + amount
    days = {*theirs, *mine, *candidate}
    available = buckets(quota, inputs.allowances, inputs.grants, days, employment=inputs.employment)
    return SubjectUsage(subject, theirs, mine, candidate, tuple(available))


_Days = dict[date, tuple[Decimal, int]]  # per date: the amount of some usage rows, and how many rows they are
_Rows = dict[str, dict[str, _Days]]  # a booking's usage rows: per quota id, subject and date


class QuotaLedger:
    """The quota side of the checks of a series' occurrences (M2 spec §6.4, §7.3), read once for the whole write.

    Each subject's usage, grants, allowances and employment are read the first time a check needs them; the usage is
    then kept as the write changes it (`written`), so a check reads nothing more and gets what `quota_checks` would
    read at that moment. Of a group's usage it reads the dates a check needs and a good year on, and again when a
    later occurrence needs more. The caller holds the quotas' locks (`lock_booking_quotas`) throughout, so nothing else
    changes them meanwhile. `bookings`: stored bookings the write checks as updates, whose rows are read together."""

    def __init__(self, s: OSSession, quotas: Sequence[QuotaSpec], bookings: Iterable[uuid.UUID] = ()) -> None:
        self._s = s
        self.quotas = list(quotas)
        self._unread = list(dict.fromkeys(bookings))
        self._rows: dict[uuid.UUID, _Rows] = {}  # the rows of the bookings checked or written, as they are now
        self._subjects: dict[tuple[str, str], _Subject] = {}

    def checks(self, booking_id: uuid.UUID, usage: Usage, *, stored: bool) -> list[QuotaCheck]:
        """`quota_checks(s, quotas, booking_id, usage)` as the write stands now. `stored`: whether the booking is
        stored (an update), else new (it has no rows)."""
        mine = self._stored(booking_id) if stored else self._rows.setdefault(booking_id, {})
        checks: list[QuotaCheck] = []
        for quota in self.quotas:
            before, after = mine.get(quota.id, {}), usage.get(quota.id, {})
            subjects = sorted(set(before) | set(after))
            if not subjects:
                continue
            self._read(quota, {who: (*before.get(who, {}), *after.get(who, {})) for who in subjects})
            found: list[SubjectUsage] = []
            for subject in subjects:
                held = self._subjects[quota.id, subject]
                days = before.get(subject, {})
                stored_days = {day: amount for day, (amount, _) in days.items()}
                found.append(
                    _subject_usage(quota, subject, held.others(days), held.inputs, stored_days, after.get(subject, {}))
                )
            checks.append(QuotaCheck(quota, tuple(found)))
        return checks

    def written(self, booking_id: uuid.UUID, usage: Usage) -> None:
        """The booking's rows are `usage` now (`write_usage`). A booking the ledger hasn't checked: what it had is
        unknown, so every subject is read again when next needed."""
        rows: _Rows = {
            quota_id: {who: {day: (amount, 1) for day, amount in days.items()} for who, days in subjects.items()}
            for quota_id, subjects in usage.items()
        }  # `_rows` writes a row a date
        before = self._rows.get(booking_id)
        self._rows[booking_id] = rows
        if before is None:
            self._subjects.clear()
            return
        for change, sign in ((before, -1), (rows, 1)):
            for quota_id, subjects in change.items():
                for subject, days in subjects.items():
                    if (held := self._subjects.get((quota_id, subject))) is not None:
                        held.add(days, sign)

    def _stored(self, booking_id: uuid.UUID) -> _Rows:
        if booking_id not in self._rows:
            wanted = [booking_id, *(id for id in self._unread if id != booking_id and id not in self._rows)]
            self._unread = []
            for start in range(0, len(wanted), _BATCH):
                batch = wanted[start : start + _BATCH]
                for id in batch:
                    self._rows[id] = {}
                columns = (QuotaUsage.booking_id, QuotaUsage.quota_id, QuotaUsage.subject, QuotaUsage.date)
                rows = self._s.execute(select(*columns, QuotaUsage.amount).where(QuotaUsage.booking_id.in_(batch)))
                for id, quota_id, subject, day, amount in rows:
                    days = self._rows[id].setdefault(str(quota_id), {}).setdefault(subject, {})
                    had, count = days.get(day, (Decimal(0), 0))
                    days[day] = (had + amount, count + 1)
        return self._rows[booking_id]

    def _read(self, quota: QuotaSpec, changed: Mapping[str, Iterable[date]]) -> None:
        """Read what the ledger doesn't hold yet of what a check needs that changes usage on `changed`, by subject of
        `quota`: grants, allowances, employment, and the usage of every booking, as `_others` reads it. What the write
        has saved so far is among the rows, so dates read again are right too."""
        quota_id = uuid.UUID(quota.id)
        if missing := [subject for subject in changed if (quota.id, subject) not in self._subjects]:
            grants = grant_specs(self._s, quota_id, missing)
            allowances = allowance_specs(self._s, quota_id, missing)
            employed = employments(self._s, quota, missing)
            for subject in missing:
                inputs = _Inputs(grants[subject], allowances[subject], employed.get(subject))
                self._subjects[quota.id, subject] = _Subject(inputs)
        unread: dict[_Dates, list[str]] = {}
        for subject, days in changed.items():
            held = self._subjects[quota.id, subject]
            if held.dates != _ALL and not held.holds(needed := _needed(quota, held.inputs.grants, days)):
                unread.setdefault(held.with_more(needed), []).append(subject)
        for dates, subjects in unread.items():
            for subject in subjects:
                self._subjects[quota.id, subject].begin(dates)
            rows = self._s.execute(
                select(QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount, func.count())
                .where(QuotaUsage.quota_id == quota_id, QuotaUsage.subject.in_(subjects), *_dated(dates))
                .group_by(QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount)
            )
            for subject, day, amount, times in rows:
                self._subjects[quota.id, subject].add({day: (amount * times, times)}, 1)


@dataclass(slots=True)
class _Subject:
    """A quota's subject in a `QuotaLedger`: per date of `dates`, the amount of all its usage rows and how many rows
    they are. Other dates weren't read, so what the write changes on them is left for when they are."""

    inputs: _Inputs
    dates: _Dates = _NONE
    amounts: dict[date, Decimal] = field(default_factory=dict[date, Decimal])
    counts: dict[date, int] = field(default_factory=dict[date, int])

    def holds(self, dates: _Dates) -> bool:
        return self.dates[0] <= dates[0] and dates[1] <= self.dates[1]

    def with_more(self, dates: _Dates) -> _Dates:
        """The dates to read when `dates` are needed: with those held, and some ahead, as a series goes on."""
        ahead = _AHEAD if date.max - dates[1] > _AHEAD else date.max - dates[1]
        return min(self.dates[0], dates[0]), max(self.dates[1], dates[1] + ahead)

    def begin(self, dates: _Dates) -> None:
        """Empty, to be filled with the rows of `dates`."""
        self.dates, self.amounts, self.counts = dates, {}, {}

    def add(self, days: _Days, sign: int) -> None:
        first, last = self.dates
        for day, (amount, count) in days.items():
            if not first <= day <= last:
                continue
            left = self.counts.get(day, 0) + sign * count
            if left > 0:
                self.counts[day] = left
                self.amounts[day] = self.amounts.get(day, Decimal(0)) + (amount if sign > 0 else -amount)
            else:
                self.counts.pop(day, None)
                self.amounts.pop(day, None)

    def others(self, mine: _Days) -> dict[date, Decimal]:
        """The usage of every row but `mine`, a booking's: a date only those rows have is left out, as `_others`
        leaves it out."""
        found = dict(self.amounts)
        for day, (amount, count) in mine.items():
            if self.counts.get(day, 0) > count:
                found[day] -= amount
            else:
                found.pop(day, None)
        return found


def _others(
    s: OSSession, quota_id: uuid.UUID, subjects: Sequence[str], booking_id: uuid.UUID, dates: _Dates
) -> dict[str, dict[date, Decimal]]:
    """The subjects' usage from every other booking, per date of `dates`. The database counts the equal amounts of a
    date, so a project's budget with thousands of bookings reads a few rows a day: multiplied here, they stay exact,
    which a `sum()` over SQLite's text isn't."""
    found: dict[str, dict[date, Decimal]] = {}
    rows = s.execute(
        select(QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount, func.count())
        .where(QuotaUsage.quota_id == quota_id, QuotaUsage.subject.in_(subjects), QuotaUsage.booking_id != booking_id)
        .where(*_dated(dates))
        .group_by(QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount)
    )
    for subject, day, amount, times in rows:
        days = found.setdefault(subject, {})
        days[day] = days.get(day, Decimal(0)) + amount * times
    return found


def write_usage(s: OSSession, booking_id: uuid.UUID, usage: Usage) -> None:
    """Replace the booking's usage rows with `usage`."""
    drop_usage(s, booking_id)
    s.add_all(_rows(booking_id, usage))


def add_usage(s: OSSession, booking_id: uuid.UUID, usage: Usage) -> None:
    """Add a new booking's usage rows: it has none to replace."""
    s.add_all(_rows(booking_id, usage))


def drop_usage(s: OSSession, booking_id: uuid.UUID) -> None:
    """Delete the booking's usage rows. The caller holds the locks of the quotas they're in."""
    s.execute(delete(QuotaUsage).where(QuotaUsage.booking_id == booking_id).execution_options(**_NO_SYNC))


def _rows(booking_id: uuid.UUID, usage: Usage) -> list[QuotaUsage]:
    return [
        QuotaUsage(quota_id=uuid.UUID(quota_id), subject=subject, booking_id=booking_id, date=day, amount=amount)
        for quota_id, subjects in usage.items()
        for subject, days in subjects.items()
        for day, amount in days.items()
    ]


def usage_out(
    quotas: Sequence[QuotaSpec], usage: Usage, remaining: Callable[[str, str, tuple[date, date] | None], Decimal]
) -> list[UsageOut]:
    """`usage` per quota, subject and period, in that order; `remaining(quota_id, subject, period)`, what the
    subject has left in the period."""
    found: list[UsageOut] = []
    for quota in sorted(quotas, key=lambda quota: quota.id):
        for subject, days in sorted(usage.get(quota.id, {}).items()):
            periods = sorted(
                by_period(days, quota).items(), key=lambda item: date.min if item[0] is None else item[0][0]
            )
            found.extend(
                UsageOut(
                    quota_id=uuid.UUID(quota.id),
                    subject=subject,
                    period_start=None if period is None else period[0],
                    period_end=None if period is None else period[1],
                    amount=amount,
                    remaining=remaining(quota.id, subject, period),
                )
                for period, amount in periods
            )
    return found


def recount(
    ctx: Context,
    s: OSSession,
    quota: Quota,
    bookings: Select[uuid.UUID],
    *,
    subjects: Collection[str] | None = None,
    since: date | None = None,
) -> int:
    """Write what the active bookings among `bookings` use of `quota`, with today's calendars and, per group, the
    members the host last knew, replacing their rows: only those of `subjects` if given, and only those dated `since`
    or later if given. Returns how many bookings it counted. The caller holds the quota's lock."""
    workspace = s.get(Workspace, quota.workspace_id)
    assert workspace is not None  # a quota's workspace is a foreign key
    tz = zone(workspace.time_zone)
    spec, people = quota_spec(quota), PersonGroups(ctx, s)
    active = [status.value for status in ACTIVE_STATUSES]
    ids = list(s.scalars(bookings.where(Booking.status.in_(active)).order_by(Booking.id)))
    for start in range(0, len(ids), _BATCH):
        batch = ids[start : start + _BATCH]
        rows = s.execute(
            select(Booking, BookingType)
            .join(BookingType, BookingType.id == Booking.booking_type_id)
            .where(Booking.id.in_(batch))
            .options(selectinload(Booking.allocations))
        ).all()
        held = {a.resource_id for booking, _ in rows for a in booking.allocations}
        calendars = resource_calendars(s, held)
        capacities = _capacities(s, held) if spec.weight == "share" else None
        items = [_booking_spec(booking, booking_type) for booking, booking_type in rows]
        groups = counted_groups(spec, items, people)  # before their rows go, which may say it
        stale = delete(QuotaUsage).where(QuotaUsage.quota_id == quota.id, QuotaUsage.booking_id.in_(batch))
        if subjects is not None:
            stale = stale.where(QuotaUsage.subject.in_(list(subjects)))
        if since is not None:
            stale = stale.where(QuotaUsage.date >= since)
        s.execute(stale.execution_options(**_NO_SYNC))
        for (booking, _), item in zip(rows, items, strict=True):
            found = booking_usage(spec, item, calendars, tz, capacities=capacities, groups=groups.get(item.id))
            kept = {
                who: {day: amount for day, amount in days.items() if since is None or day >= since}
                for who, days in found.items()
                if subjects is None or who in subjects
            }
            s.add_all(_rows(booking.id, {spec.id: kept}))
    return len(ids)


def resource_calendars(s: OSSession, resource_ids: set[uuid.UUID]) -> dict[str, Calendar | None]:
    resources = list(
        s.scalars(select(Resource).where(Resource.id.in_(resource_ids)).options(selectinload(Resource.resource_type)))
    )
    uses = {resource.id: resource_calendar_id(resource) for resource in resources}
    resolved = resolved_calendars(s, {id for id in uses.values() if id is not None})
    return {str(resource): None if id is None else resolved.get(id) for resource, id in uses.items()}


def _capacities(s: OSSession, resource_ids: set[uuid.UUID]) -> dict[str, Decimal]:
    rows = s.execute(select(Resource.id, Resource.capacity).where(Resource.id.in_(resource_ids)))
    return {str(id): capacity for id, capacity in rows}


def _booking_spec(booking: Booking, booking_type: BookingType) -> BookingSpec:
    return BookingSpec(
        id=str(booking.id),
        workspace_id=str(booking.workspace_id),
        blocks=Blocks(booking_type.blocks),
        on_conflict=OnConflict(booking_type.on_conflict),
        start=booking.start_at,
        end=booking.end_at,
        allocations=tuple(Allocation(str(a.resource_id), a.amount) for a in booking.allocations),
        booking_type_id=str(booking.booking_type_id),
        created_by=booking.created_by,
        booked_for=booking.booked_for,
        status=BookingStatus(booking.status),
    )


def subject_balances(
    s: OSSession, quota: Quota, day: date, subjects: Sequence[str], *, now: datetime
) -> list[BalanceOut]:
    """The balances of `subjects` for the period that contains `day`, from the stored usage of active bookings
    (M2 spec §6.5); inside a write, they count its changes. Confirmed use counts as past once its booking has ended
    at `now` (M10 spec §3.10)."""
    if not subjects:
        return []
    spec = quota_spec(quota)
    active = [status.value for status in ACTIVE_STATUSES]
    booked: dict[str, dict[date, Decimal]] = {subject: {} for subject in subjects}
    requested: dict[str, dict[date, Decimal]] = {subject: {} for subject in subjects}
    ended: dict[str, dict[date, Decimal]] = {subject: {} for subject in subjects}
    over = case((Booking.end_at <= now, True), else_=False).label("ended")
    grants = grant_specs(s, quota.id, subjects)
    for dates, some in _by_dates(spec, grants, dict.fromkeys(subjects, (day,))).items():
        rows = s.execute(
            select(QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount, Booking.status, over, func.count())
            .join(Booking, Booking.id == QuotaUsage.booking_id)
            .where(QuotaUsage.quota_id == quota.id, QuotaUsage.subject.in_(some), Booking.status.in_(active))
            .where(*_dated(dates))
            .group_by(QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount, Booking.status, over)  # as in `_others`
        )
        for subject, when, amount, status, done, times in rows:
            if status == BookingStatus.REQUESTED.value:
                parts = (booked, requested)
            else:
                parts = (booked, ended) if done else (booked,)
            for totals in parts:
                totals[subject][when] = totals[subject].get(when, Decimal(0)) + amount * times
    allowances = allowance_specs(s, quota.id, subjects)
    employed = employments(s, spec, subjects)
    found: list[BalanceOut] = []
    for subject in subjects:
        result = balance(
            spec,
            day,
            booked[subject],
            requested[subject],
            allowances[subject],
            grants[subject],
            employment=employed.get(subject),
            ended=ended[subject],
        )
        found.append(
            BalanceOut(
                subject=subject,
                period_start=None if result.period is None else result.period[0],
                period_end=None if result.period is None else result.period[1],
                allowance=result.allowance,
                allowance_full=result.allowance_full,
                granted=result.granted,
                deducted=result.deducted,
                used=result.used,
                requested=result.requested,
                remaining=result.remaining,
                expiring=[ExpiringOut(amount=amount, on=on) for amount, on in result.expiring],
                carried_over=result.carried_over,
                used_past=result.used_past,
                used_future=result.used_future,
            )
        )
    return found
