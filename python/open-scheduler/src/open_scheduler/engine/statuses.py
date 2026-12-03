"""How a booking's status changes (spec §5.2). Plain functions; the service asks them and enforces the answers."""

from enum import StrEnum

from .types import BookingStatus

__all__ = ["Approval", "StatusAction", "approve_needed", "initial_status", "transition", "updated_status"]


class Approval(StrEnum):
    """Whether a booking type's bookings wait for someone's decision."""

    NONE = "none"
    REQUIRED = "required"


class StatusAction(StrEnum):
    APPROVE = "approve"
    DECLINE = "decline"
    CANCEL = "cancel"


_TRANSITIONS: dict[StatusAction, tuple[frozenset[BookingStatus], BookingStatus]] = {
    StatusAction.APPROVE: (frozenset({BookingStatus.REQUESTED}), BookingStatus.CONFIRMED),
    StatusAction.DECLINE: (frozenset({BookingStatus.REQUESTED}), BookingStatus.DECLINED),
    StatusAction.CANCEL: (frozenset({BookingStatus.REQUESTED, BookingStatus.CONFIRMED}), BookingStatus.CANCELLED),
}


def initial_status(approval: Approval) -> BookingStatus:
    """A new booking's status when the request doesn't choose one."""
    return BookingStatus.REQUESTED if approval is Approval.REQUIRED else BookingStatus.CONFIRMED


def updated_status(stored: BookingStatus, approval: Approval, *, changed: bool, type_changed: bool) -> BookingStatus:
    """An updated booking's status when the request doesn't choose one.

    `approval` is the new type's; `changed` means the times, resources, amounts or type change. A type change to a
    type without approval confirms a request; a change to a confirmed booking whose type needs approval makes it a
    request again; anything else keeps the status.
    """
    if type_changed and approval is Approval.NONE and stored is BookingStatus.REQUESTED:
        return BookingStatus.CONFIRMED
    if changed and approval is Approval.REQUIRED and stored is BookingStatus.CONFIRMED:
        return BookingStatus.REQUESTED
    return stored


def approve_needed(default: BookingStatus, chosen: BookingStatus) -> bool:
    """Whether the status a request chose needs `booking.approve`: confirming what would otherwise wait for a
    decision. Nothing is confirmed unless someone asks for it."""
    return chosen is BookingStatus.CONFIRMED and default is BookingStatus.REQUESTED


def transition(action: StatusAction, current: BookingStatus) -> BookingStatus | None:
    """The status `action` leads to from `current`, or None when it can't start there."""
    starts, target = _TRANSITIONS[action]
    return target if current in starts else None
