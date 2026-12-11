"""How a booking is shown to a person through MCP and in proposals (M9 spec §5.3, §2.8; part D plan, decision 8). A
booking of a private type always comes in the private shape, `{id, start, end, resources, label, status, private}`,
its label the type's private label or "Private", even to someone who may see its details: an assistant's answers
leave the server."""

import uuid
from datetime import datetime
from typing import Final, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel

from open_scheduler.engine import ACTIVE_STATUSES
from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.schemas import BookingOut, BookingTypeOut
from open_scheduler.service import SchedulerSession

__all__ = ["PRIVATE", "NamedOut", "PrivateBookingOut", "ShownBookingOut", "active", "resource_names", "shown_booking"]

PRIVATE: Final = "Private"


class NamedOut(BaseModel):
    id: str
    name: str


class PrivateBookingOut(BaseModel):
    """A booking of a private type: when and on what, nothing of why."""

    id: str
    start: datetime
    end: datetime
    resources: list[NamedOut]
    label: str
    status: str
    private: Literal[True] = True


class ShownBookingOut(BaseModel):
    """A booking as the person may see it: its type's name as `label`, and its description."""

    id: str
    booking_type_id: str
    label: str
    start: datetime
    end: datetime
    resources: list[NamedOut]
    status: str
    tentative: bool
    description: str | None
    private: Literal[False] = False


def active(booking: BookingOut) -> bool:
    return booking.status in {status.value for status in ACTIVE_STATUSES}


def resource_names(session: SchedulerSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    """The resources' names as the person may read them; one they may not read is named by nothing."""
    names: dict[uuid.UUID, str] = {}
    for id in dict.fromkeys(ids):
        try:
            names[id] = session.resources.get(id).name
        except (NotFound, Forbidden):
            names[id] = ""
    return names


def shown_booking(
    session: SchedulerSession, booking: BookingOut, kind: BookingTypeOut, zone: ZoneInfo
) -> PrivateBookingOut | ShownBookingOut:
    """The booking in the private shape when its type is private, else as the person sees it; times in `zone`."""
    ids = [allocation.resource_id for allocation in booking.resources]
    names = resource_names(session, ids)
    resources = [NamedOut(id=str(id), name=names[id]) for id in dict.fromkeys(ids)]
    start, end = booking.start.astimezone(zone), booking.end.astimezone(zone)
    if kind.privacy == "private":
        label = kind.private_label or PRIVATE
        return PrivateBookingOut(
            id=str(booking.id),
            start=start,
            end=end,
            resources=resources,
            label=label,
            status=booking.status,
            private=True,
        )
    return ShownBookingOut(
        id=str(booking.id),
        booking_type_id=str(booking.booking_type_id),
        label=kind.name,
        start=start,
        end=end,
        resources=resources,
        status=booking.status,
        tentative=booking.tentative,
        description=booking.description,
        private=False,
    )
