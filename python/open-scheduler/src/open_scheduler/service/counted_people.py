"""Whom a write will count in a quota per group (M8 spec §14.9), read before it begins so that the host can be asked
first about their groups, and for the names of the groups a refusal or a dry run may tell of (`AskedGroups`). Where no
such quota counts the booking, that's nobody and nothing, at the price of one query.

They read as the write will, but check nothing: what isn't there names nobody, and the write says so itself.
"""

import uuid
from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import select

from ..engine import ACTIVE_STATUSES
from ..engine.quotas import QuotaPer
from ..schemas import AllocationIn, BookingIn, BookingPatch, SeriesIn, SeriesPatch
from ..storage.models import Booking, BookingSeries, BookingType, Quota
from ..storage.tenant import OSSession
from . import access
from .person_groups import Counted

__all__ = ["of_bookings", "of_changed_booking", "of_changed_series", "of_new_booking", "of_shortened_booking"]

_ACTIVE = [status.value for status in ACTIVE_STATUSES]
_MOVES = frozenset({"start", "end", "resources", "booking_type_id", "booked_for"})  # what an update's check reads
_SERIES_MOVES = frozenset({"rule", "start", "end", "time_zone", "resources", "booked_for"})


def _counting_groups(s: OSSession, type_ids: Iterable[uuid.UUID]) -> set[str]:
    """The groups of the quotas per group that count bookings of one of these types, on some days at least."""
    ids = set(type_ids)
    of = select(BookingType.workspace_id).where(BookingType.id.in_(ids))
    rows = s.execute(
        select(Quota.booking_type_ids, Quota.counted_days, Quota.group_ids).where(
            Quota.per == QuotaPer.GROUP.value, Quota.prototype.is_(False), Quota.workspace_id.in_(of)
        )
    )
    wanted = {str(id) for id in ids}
    return {group for types, days, groups in rows if wanted.intersection([*types, *days]) for group in groups}


def of_new_booking(s: OSSession, data: BookingIn | SeriesIn, creator: str) -> Counted:
    groups = _counting_groups(s, [data.booking_type_id])
    if not groups:
        return Counted()
    if "booked_for" in data.model_fields_set:
        return Counted([data.booked_for], groups)
    return Counted([access.default_booked_for(s, [a.resource_id for a in data.resources], creator)], groups)


def of_changed_booking(s: OSSession, id: uuid.UUID, patch: BookingPatch, *, dry_run: bool) -> Counted:
    """`dry_run`: it shows what the booking uses though nothing it counts by changes."""
    changes = patch.changes()
    moves = bool(_MOVES & changes.keys())
    booking = s.get(Booking, id) if moves or dry_run else None
    if booking is None:
        return Counted()
    groups = _counting_groups(s, [changes.get("booking_type_id", booking.booking_type_id)])
    return Counted(_followed(s, [booking], patch.resources, changes) if groups and moves else (), groups)


def of_changed_series(s: OSSession, id: uuid.UUID, patch: SeriesPatch, now: datetime) -> Counted:
    """Of the series and its occurrences to come: one given to someone else on its own keeps them."""
    changes = patch.changes()
    series = s.get(BookingSeries, id) if _SERIES_MOVES & changes.keys() else None
    if series is None:
        return Counted()
    statement = select(Booking).where(Booking.series_id == id, Booking.start_at > now, Booking.status.in_(_ACTIVE))
    dates = list(s.scalars(statement))
    groups = _counting_groups(s, [series.booking_type_id, *(b.booking_type_id for b in dates)])
    return Counted(_followed(s, [series, *dates], patch.resources, changes) if groups else (), groups)


def of_shortened_booking(s: OSSession, id: uuid.UUID, end: datetime) -> Counted:
    """Of a booking that ends at `end` from now on, if that's earlier."""
    booking = s.get(Booking, id)
    if booking is None or booking.end_at <= end or not _counting_groups(s, [booking.booking_type_id]):
        return Counted()
    return Counted([booking.booked_for])


def of_bookings(
    s: OSSession, workspace_id: uuid.UUID, type_ids: Iterable[uuid.UUID], *, ending_after: datetime | None = None
) -> Counted:
    """Of every active booking of these types, as a quota that counts them again reads them."""
    statement = select(Booking.booked_for).where(
        Booking.workspace_id == workspace_id, Booking.booking_type_id.in_(list(type_ids)), Booking.status.in_(_ACTIVE)
    )
    if ending_after is not None:
        statement = statement.where(Booking.end_at > ending_after)
    return Counted(list(s.scalars(statement.distinct().order_by(Booking.booked_for))))


def _followed(
    s: OSSession,
    rows: Sequence[Booking | BookingSeries],
    resources: Sequence[AllocationIn] | None,
    changes: Mapping[str, Any],
) -> list[str | None]:
    """Whom each row is for after the change (M3 spec §2.2): the one sent, else it follows the resources."""
    if "booked_for" in changes:
        return [changes["booked_for"]]
    if resources is None:
        return [row.booked_for for row in rows]
    after = [a.resource_id for a in resources]
    held = [(row.booked_for, [a.resource_id for a in row.allocations]) for row in rows]
    users = access.users_of(s, {*after, *(id for _, before in held for id in before)})
    return [access.followed_booked_for(person, before, after, users) for person, before in held]
