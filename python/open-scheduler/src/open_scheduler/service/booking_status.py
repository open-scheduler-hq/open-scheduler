"""Booking statuses (M2 spec §5): the history, which permission each action needs, and the 409s."""

import uuid
from collections.abc import Sequence

from sqlalchemy import Select, delete

from ..engine import ACTIVE_STATUSES, BookingStatus
from ..engine.statuses import StatusAction
from ..errors import InvalidState
from ..storage.models import Booking, BookingStatusChange
from ..storage.tenant import OSSession

__all__ = ["PERMISSIONS", "TARGETS", "drop_history", "ensure_active", "invalid_transition", "record_status"]

PERMISSIONS = {
    StatusAction.APPROVE: "booking.approve",
    StatusAction.DECLINE: "booking.approve",
    StatusAction.CANCEL: "booking.cancel",
}
TARGETS = {
    StatusAction.APPROVE: BookingStatus.CONFIRMED,
    StatusAction.DECLINE: BookingStatus.DECLINED,
    StatusAction.CANCEL: BookingStatus.CANCELLED,
}


def record_status(
    s: OSSession, booking_id: uuid.UUID, status: BookingStatus, user_id: str | None, comment: str | None = None
) -> None:
    """Add a history entry, in the transaction that sets the status (M2 spec §5.3)."""
    s.add(BookingStatusChange(booking_id=booking_id, status=status.value, comment=comment, user_id=user_id))


def ensure_active(booking: Booking) -> None:
    """Declined and cancelled bookings can only be deleted: 409 `booking.inactive`."""
    if booking.status not in ACTIVE_STATUSES:
        raise InvalidState(
            f"booking {booking.id} is {booking.status}; it can only be deleted",
            code="booking.inactive",
            params={"status": booking.status},
        )


def invalid_transition(booking: Booking, action: StatusAction) -> InvalidState:
    """409 `booking.invalid_transition`: `action` doesn't start from the booking's status."""
    target = TARGETS[action].value
    return InvalidState(
        f"a {booking.status} booking can't become {target}",
        code="booking.invalid_transition",
        params={"from": booking.status, "to": target},
    )


def drop_history(s: OSSession, booking_ids: Select[uuid.UUID] | Sequence[uuid.UUID]) -> None:
    """Delete the history of these bookings (a booking's delete takes its history with it)."""
    statement = delete(BookingStatusChange).where(BookingStatusChange.booking_id.in_(booking_ids))
    s.execute(statement.execution_options(synchronize_session=False))
