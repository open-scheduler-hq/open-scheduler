"""An item as its page shows it (M10 spec §6.2, §6.3), for everyone who may view Equipment: its category, whether it
needs a qualification and whether the caller holds one today, and what of it is out of service now or later, with the
desk's note, which everyone who can see the item reads."""

import uuid
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel
from sqlalchemy import select

from open_scheduler.engine.localtime import zone
from open_scheduler.schemas import Amount
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Booking, BookingResource

from ..models import EquipmentItemRow, QualificationRow
from .categories import equipment_workspace_id, item_of, maintenance_type
from .outages import UNTIL_REOPENED
from .qualifications import today_in

__all__ = ["ItemOut", "OutOfServiceOut", "item_page"]


class OutOfServiceOut(BaseModel):
    booking_id: uuid.UUID
    start: datetime
    end: datetime
    until_reopened: bool
    amount: Amount  # how many of its units
    note: str | None


class ItemOut(BaseModel):
    category_id: uuid.UUID
    qualification_required: bool  # by its own mark or its category's
    qualified: bool  # the caller holds a qualification for it, or for its category, that covers today
    out_of_service: list[OutOfServiceOut]  # now or later, by start


def item_page(session: SchedulerSession, resource_id: uuid.UUID) -> ItemOut:
    workspace = session.workspaces.get(equipment_workspace_id(session))  # needs workspace.view
    item, category = item_of(session, resource_id)
    maintenance = maintenance_type(session, workspace.id)
    now = session.now()
    today = today_in(now, zone(workspace.time_zone))
    with session.read() as s:
        marked = s.scalar(select(EquipmentItemRow.id).where(EquipmentItemRow.resource_id == item.id)) is not None
        held = s.scalars(
            select(QualificationRow.valid_until).where(
                QualificationRow.user_id == session.user.id,
                QualificationRow.target_id.in_([item.id, item.resource_type_id]),
            )
        )
        qualified = any(until is None or until >= today for until in held)
        out: list[OutOfServiceOut] = []
        if maintenance is not None:
            rows = s.execute(
                select(Booking, BookingResource.amount)
                .join(BookingResource, BookingResource.booking_id == Booking.id)
                .where(
                    BookingResource.resource_id == item.id,
                    Booking.workspace_id == workspace.id,
                    Booking.booking_type_id == maintenance,
                    Booking.status == "confirmed",
                    Booking.end_at > now,
                )
                .order_by(Booking.start_at, Booking.id)
            )
            out = [
                OutOfServiceOut(
                    booking_id=booking.id,
                    start=booking.start_at,
                    end=booking.end_at,
                    until_reopened=booking.end_at - booking.start_at >= UNTIL_REOPENED,
                    amount=Decimal(item.capacity) if amount is None else amount,
                    note=booking.description,
                )
                for booking, amount in rows
            ]
    return ItemOut(
        category_id=item.resource_type_id,
        qualification_required=marked or category.qualification_required,
        qualified=qualified,
        out_of_service=out,
    )
