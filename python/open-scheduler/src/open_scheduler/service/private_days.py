"""Which of a quota's numbers tell about private bookings (M3 spec §4.5). A private booking type counts in it on some
days, always or from or until a day (M2 spec §6.1), and every number that says something of such a day tells:

- a period's, when it has such a day, and also when it holds what was left of an earlier period that tells. What is left
  goes on from period to period: more of a period's own days is left where the rest it began with was larger, and that
  depends on the private bookings before. So while the quota carries over, every period after the first one with such a
  day tells, also one that nothing was carried into: if it showed, it would say that nothing was left. Once it carries
  nothing over any more, they tell for as long as something carried over is valid. That goes for the whole quota:
  whether someone has something carried over depends on what they booked. A grant that somebody entered, and that is
  valid in more than one period, holds a rest too, and hides the later ones of whom it was entered for;
- a grant's: of the days it's valid on, and for a carry-over of the period it comes from;
- an own allowance's: of the current period and those to come. It says nothing of what was used, and may hold for years.

It's read from the quota, its types' privacy and, only where a private type doesn't count always, its grants: no booking
is looked at.
"""

import uuid
from collections.abc import Callable, Mapping, Sequence
from datetime import date, timedelta
from functools import cached_property, partial
from itertools import groupby
from typing import NamedTuple

from sqlalchemy import select

from ..engine.counted_days import ALWAYS, Span, Spans, overlap, union, within
from ..engine.quotas import QuotaPeriod, period_of
from ..schemas import QuotaGrantOut, QuotaOut
from ..storage.models import Quota, QuotaGrant
from ..storage.tenant import OSSession
from .access import private_types
from .convert import quota_out

__all__ = ["GrantDays", "PrivateDays", "grant_days", "period_days", "private_days"]

_DAY = timedelta(days=1)


class GrantDays(NamedTuple):
    carried_from: date | None
    valid_from: date
    valid_until: date | None

    @property
    def reach(self) -> Span:
        """The days it says something of."""
        return self.carried_from or self.valid_from, self.valid_until


def grant_days(grant: QuotaGrant | QuotaGrantOut) -> GrantDays:
    return GrantDays(grant.carried_from, grant.valid_from, grant.valid_until)


def period_days(quota: Quota, day: date) -> Span:
    """The first and the last day of the quota's period that contains `day`."""
    return period_of(day, QuotaPeriod(quota.period), quota.year_start_month) or (None, None)


def _types_counted(quota: QuotaOut) -> list[uuid.UUID]:
    """The types it counts on some day, also those that left it as of a day."""
    return list(dict.fromkeys([*quota.booking_type_ids, *(days.booking_type_id for days in quota.counted_days)]))


def private_days(s: OSSession, quota: Quota) -> "PrivateDays":
    """As the types' privacy is now, whoever asks."""
    return PrivateDays(s, quota_out(quota), partial(private_types, s))


class PrivateDays:
    """`private_types` tells which of some booking types are private now; it's asked, like the grants, only once a
    number is looked at."""

    def __init__(
        self, s: OSSession, quota: QuotaOut, private_types: Callable[[Sequence[uuid.UUID]], Mapping[uuid.UUID, bool]]
    ) -> None:
        self._s, self._quota, self._private_types = s, quota, private_types

    @cached_property
    def _days(self) -> Spans:
        private = self._private_types(_types_counted(self._quota))
        dated = {days.booking_type_id for days in self._quota.counted_days}
        if any(private.get(id, False) for id in self._quota.booking_type_ids if id not in dated):
            return ALWAYS
        return union(
            (days.counts_from, days.counts_until)
            for days in self._quota.counted_days
            if private.get(days.booking_type_id, False)
        )

    def within(self, other: "PrivateDays") -> bool:
        """Whether every day a private type counts on is one on which some private type counts in `other`."""
        return within(self._days, other._days)

    def count(self, days: Span) -> bool:
        """Whether a private type counts on one of `days`."""
        return overlap(self._days, days)

    def period(self, days: Span, subject: str | None = None) -> bool:
        """Whether the numbers of a period, or of several in a row, tell: the subject's, or anybody's without one."""
        everyone, own = self._told
        found = {everyone, *own.values()} if subject is None else {own.get(subject, everyone)}
        return any(overlap(told, days) for told in found)

    def grant(self, grant: GrantDays) -> bool:
        if self.count(grant.reach):
            return True
        return grant.carried_from is not None and overlap(self._told[0], (grant.carried_from, grant.valid_from - _DAY))

    def _whole(self, days: Span) -> Span:
        """The periods that `days` are in."""
        period, start_month = QuotaPeriod(self._quota.period), self._quota.year_start_month
        first, last = (None if day is None else period_of(day, period, start_month) for day in days)
        return first and first[0], last and last[1]

    @cached_property
    def _periods(self) -> Spans:
        """The days of the periods in which a private type counts."""
        return union(self._whole(days) for days in self._days)

    @property
    def carry_over_matters(self) -> bool:
        """Whether a period after the first one with private days has none itself, so that only carry-over hides it.
        Read from the quota alone, not from its grants."""
        return bool(self._periods) and self._periods[0][1] is not None

    @cached_property
    def _told(self) -> tuple[Spans, Mapping[str, Spans]]:
        """The days of the periods whose numbers tell: everybody's, and all those of the subjects with more."""
        told = self._periods
        if not self.carry_over_matters:
            return told, {}
        since = told[0][0]
        if self._quota.carry_over is not None:
            return ((since, None),), {}
        grants = select(QuotaGrant.valid_until).where(QuotaGrant.quota_id == self._quota.id).distinct()
        ends = self._s.scalars(grants.where(QuotaGrant.carried_from.is_not(None)))
        carried = [self._whole((since, end)) for end in ends if end is None or since is None or end >= since]
        everyone = union([*told, *carried])
        return everyone, self._entered(everyone)

    def _entered(self, everyone: Spans) -> Mapping[str, Spans]:
        """What the grants that somebody entered add to `everyone`, by subject. A deduction holds nothing that could be
        left. In the order they start, so that what one adds counts for those after it."""
        window = QuotaGrant.valid_from, QuotaGrant.valid_until
        entered = select(*window, QuotaGrant.subject).where(QuotaGrant.quota_id == self._quota.id)
        entered = entered.where(QuotaGrant.carried_from.is_(None), QuotaGrant.amount > 0).order_by(*window)
        found: dict[str, Spans] = {}
        for days, rows in groupby(self._s.execute(entered), key=lambda row: (row[0], row[1])):
            if self._whole(days) == self._whole((days[0], days[0])):
                continue  # it's gone with its period
            for *_, subject in rows:
                told = found.get(subject, everyone)
                since = _first_day(told, *days)
                if since is not None:
                    found[subject] = union([*told, self._whole((since, days[1]))])
        return found


def _first_day(spans: Spans, first: date, last: date | None) -> date | None:
    """The first day from `first` to `last` that is in `spans`."""
    found = (max(first, start or first) for start, end in spans if overlap([(start, end)], (first, last)))
    return next(found, None)
