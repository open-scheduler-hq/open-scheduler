"""Which of a quota's numbers tell about private bookings (M3 spec §4.5). A private booking type counts in it on some
days, always or from or until a day (M2 spec §6.1), and every number that says something of such a day tells:

- a period's, when it has such a day, and also when a grant valid in it holds what was left of one: carried over from
  its period, or valid on it too. A rest is carried on with the period it runs out with, and tells on in the next one;
- a grant's: of the days it's valid on, and for a carry-over of the period it comes from;
- an own allowance's: of the current period and those to come. It says nothing of what was used, and may hold for years.

It's read from the quota, its types' privacy and, only where a private type doesn't count always, its grants: no booking
is looked at.
"""

import uuid
from collections.abc import Callable, Mapping, Sequence
from datetime import date, timedelta
from functools import cached_property, partial
from typing import NamedTuple

from sqlalchemy import or_, select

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

    def period(self, days: Span) -> bool:
        """Whether the numbers of a period, or of several in a row, tell."""
        first, last = days
        if self.count(days):
            return True
        if first is None or not self.count((None, first - _DAY)):
            return False  # no private day, or only later ones, which no earlier balance knows of
        return any(
            overlap([(grant.valid_from, grant.valid_until)], (first, last))
            and (self._carried_on(grant) or self.count((grant.reach[0], first - _DAY)))
            for grant in self._grants
        )

    def grant(self, grant: GrantDays) -> bool:
        return self.count(grant.reach) or (bool(self._days) and self._carried_on(grant))

    def _carried_on(self, grant: GrantDays) -> bool:
        """Whether it was carried over from a period with which a grant that tells ran out: with its rest."""
        return grant.carried_from is not None and grant.valid_from - _DAY in self._ends

    @cached_property
    def _grants(self) -> list[GrantDays]:
        """The days of every grant that can hold a rest, a deduction doesn't; oldest first, and those alike once."""
        columns = (QuotaGrant.carried_from, QuotaGrant.valid_from, QuotaGrant.valid_until)
        rows = self._s.execute(
            select(*columns)
            .where(
                QuotaGrant.quota_id == self._quota.id, or_(QuotaGrant.carried_from.is_not(None), QuotaGrant.amount > 0)
            )
            .distinct()
            .order_by(QuotaGrant.valid_from)
        )
        return [GrantDays(*row) for row in rows]

    @cached_property
    def _ends(self) -> set[date]:
        """The last days of the grants that tell. A carry-over starts after the grants whose rest it holds end."""
        found: set[date] = set()
        for grant in self._grants:
            on = grant.carried_from is not None and grant.valid_from - _DAY in found
            if grant.valid_until is not None and (on or self.count(grant.reach)):
                found.add(grant.valid_until)
        return found
