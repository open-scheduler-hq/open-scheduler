"""Booking statuses (M2 spec §5): the history, which permission each action needs, and the 409s; and the occurrences
that cancelling or deleting takes out of their series (§7.4)."""

import uuid
from collections.abc import Iterable, Sequence
from datetime import datetime

from sqlalchemy import Select, delete

from ..engine import ACTIVE_STATUSES, BookingStatus
from ..engine.statuses import StatusAction
from ..errors import InvalidState
from ..schemas import to_json_value
from ..storage.models import Booking, BookingSeries, BookingStatusChange
from ..storage.tenant import OSSession
from . import events
from .convert import series_out
from .event_facts import of_series, pair

__all__ = [
    "DONE",
    "PERMISSIONS",
    "TARGETS",
    "add_excluded",
    "drop_history",
    "ensure_active",
    "exclude_occurrence",
    "invalid_transition",
    "record_status",
]

PERMISSIONS = {
    StatusAction.APPROVE: "booking.approve",
    StatusAction.DECLINE: "booking.approve",
    StatusAction.CANCEL: "booking.cancel",
}
DONE = {StatusAction.APPROVE: "approved", StatusAction.DECLINE: "declined", StatusAction.CANCEL: "cancelled"}
"""Each action's event: `booking.<done>` and `series.<done>` (M3 spec §5.2)."""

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


def add_excluded(series: BookingSeries, recurrence_ids: Iterable[datetime]) -> bool:
    """Add occurrences to the series' `excluded`, which holds their `recurrence_id`s as UTC ISO strings in time order
    (parsed, since strings with and without microseconds don't sort by time). Returns whether it changed."""
    stored = {datetime.fromisoformat(text) for text in series.excluded}
    times = stored | set(recurrence_ids)
    if times == stored:
        return False
    series.excluded = [to_json_value(t) for t in sorted(times)]
    return True


def exclude_occurrence(s: OSSession, booking: Booking) -> None:
    """Take a cancelled or deleted occurrence out of its series: its `recurrence_id` joins `excluded`, and the series'
    version goes up if that changed it (M2 spec §7.4), and that's the series' own `series.updated`, after the booking's
    event (M3 spec §5.2). The caller locked the series row before the booking's."""
    if booking.series_id is None or booking.recurrence_id is None:
        return
    series = s.get(BookingSeries, booking.series_id, populate_existing=True)
    if series is None:
        return
    before = series_out(series)
    if add_excluded(series, [booking.recurrence_id]):
        series.version += 1
        s.flush()
        known = of_series(s, series)
        events.updated(
            s, "series", before, series_out(series), workspace_id=series.workspace_id, facts=pair(known, known)
        )
