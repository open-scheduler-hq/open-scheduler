"""Out of service at approval (M10 spec §6.2): which of some bookings can't take place as booked because an item of
it is out of service, some pieces or all, by a Maintenance booking of Equipment: at some moment of the booking, the
pieces out plus those the booking takes are more than the item has. Other bookings don't count: the capacity rules
decide those. Shown, not enforced: approvers decide. Asked as the caller, so a booking they may not view is left out, as
is one that doesn't exist, and neither is told apart. The bookings, their items and the outages are each read
together."""

import uuid
from collections.abc import Iterable, Sequence
from datetime import datetime
from decimal import Decimal
from typing import Final

from pydantic import BaseModel
from sqlalchemy import select

from open_scheduler.schemas import BookingOut
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Booking, BookingResource

from .categories import equipment_workspace_id, maintenance_type

__all__ = ["MAX_ASKED", "OutOfServiceIds", "out_of_service"]

MAX_ASKED: Final = 50

_Outage = tuple[uuid.UUID, datetime, datetime, Decimal | None]  # booking, start, end, pieces (None: all)


class OutOfServiceIds(BaseModel):
    """The ids asked, of bookings the caller may view, that an outage keeps from taking place as booked; in order."""

    booking_ids: list[uuid.UUID]


def _most_out(outages: Iterable[_Outage], capacity: Decimal, start: datetime, end: datetime) -> Decimal:
    """The most pieces out at once in `[start, end)`."""
    steps: dict[datetime, Decimal] = {}
    for _, a, b, amount in outages:
        if a < end and b > start:
            pieces = capacity if amount is None else amount
            steps[max(a, start)] = steps.get(max(a, start), Decimal(0)) + pieces
            steps[min(b, end)] = steps.get(min(b, end), Decimal(0)) - pieces
    level = most = Decimal(0)
    for at in sorted(steps):
        level += steps[at]
        most = max(most, level)
    return most


def _blocked(
    booking: BookingOut, outages: dict[uuid.UUID, list[_Outage]], capacities: dict[uuid.UUID, Decimal]
) -> bool:
    for allocation in booking.resources:
        capacity = capacities.get(allocation.resource_id)
        if capacity is None:
            continue
        taken = capacity if allocation.amount is None else allocation.amount
        others = [o for o in outages.get(allocation.resource_id, ()) if o[0] != booking.id]
        if others and _most_out(others, capacity, booking.start, booking.end) + taken > capacity:
            return True
    return False


def out_of_service(session: SchedulerSession, ids: Sequence[uuid.UUID]) -> OutOfServiceIds:
    with session.read() as s:
        workspace = equipment_workspace_id(session)
        maintenance = maintenance_type(session, workspace)
        if maintenance is None:
            return OutOfServiceIds(booking_ids=[])
        seen = session.bookings.get_many(ids)
        asked = [seen[id] for id in dict.fromkeys(ids) if id in seen]
        items = {allocation.resource_id for booking in asked for allocation in booking.resources}
        if not items:
            return OutOfServiceIds(booking_ids=[])
        start, end = min(b.start for b in asked), max(b.end for b in asked)
        outages: dict[uuid.UUID, list[_Outage]] = {}
        for item, id, a, b, amount in s.execute(
            select(BookingResource.resource_id, Booking.id, Booking.start_at, Booking.end_at, BookingResource.amount)
            .join(BookingResource, BookingResource.booking_id == Booking.id)
            .where(
                Booking.workspace_id == workspace,
                Booking.booking_type_id == maintenance,
                Booking.status == "confirmed",
                BookingResource.resource_id.in_(items),
                Booking.start_at < end,
                Booking.end_at > start,
            )
        ):
            outages.setdefault(item, []).append((id, a, b, amount))
        out = set(outages)
        capacities = {id: Decimal(r.capacity) for id, r in session.resources.get_many(out).items()} if out else {}
    return OutOfServiceIds(booking_ids=[b.id for b in asked if _blocked(b, outages, capacities)])
