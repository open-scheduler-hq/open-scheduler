"""Booking statuses (M2 spec §5): the history, which permission each action needs, and the 409s; and the occurrences
that cancelling or deleting takes out of their series (§7.4)."""

import uuid
from collections.abc import Iterable, Sequence
from datetime import datetime

from sqlalchemy import Select, delete, select

from ..engine import ACTIVE_STATUSES, BookingStatus
from ..engine.approval import ApprovalStage, next_stage, stage_at, stages_of
from ..engine.statuses import StatusAction, transition
from ..errors import InvalidState
from ..schemas import to_json_value
from ..storage.models import Booking, BookingSeries, BookingStatusChange, BookingType
from ..storage.tenant import OSSession
from . import events
from .convert import series_out
from .event_facts import of_series, pair

__all__ = [
    "DONE",
    "PERMISSIONS",
    "TARGETS",
    "add_excluded",
    "current_stage",
    "drop_history",
    "ensure_active",
    "exclude_occurrence",
    "invalid_transition",
    "record_status",
    "series_stages",
    "stage_step",
    "stale_stage",
    "type_stages",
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
    s: OSSession,
    booking_id: uuid.UUID,
    status: BookingStatus,
    user_id: str | None,
    comment: str | None = None,
    *,
    stage: str | None = None,
    on_behalf_of: str | None = None,
    handover: str | None = None,
) -> None:
    """Add a history entry, in the transaction that sets the status (M2 spec §5.3): `stage`, the approval stage the
    action was at, and `on_behalf_of`, whom a substitute acted for (M8 spec §3.1, §3.3); `handover`, a check-out or a
    return, which keeps the status (§5.1)."""
    s.add(
        BookingStatusChange(
            booking_id=booking_id,
            status=status.value,
            comment=comment,
            user_id=user_id,
            stage=stage,
            on_behalf_of=on_behalf_of,
            handover=handover,
        )
    )


def type_stages(booking_type: BookingType) -> tuple[ApprovalStage, ...]:
    """The type's approval stages as they count now (M8 spec §3.1): the implicit one without stages or approval."""
    return stages_of(booking_type.approval_stages, booking_type.approval)


def current_stage(booking: Booking) -> ApprovalStage | None:
    """The stage a request waits at: its stored key, or the first stage when the key is gone; None unless it's
    requested."""
    if booking.status != BookingStatus.REQUESTED.value:
        return None
    return stage_at(type_stages(booking.booking_type), booking.approval_stage)[1]


def stage_step(booking: Booking, action: StatusAction) -> tuple[BookingStatus, str | None, str | None]:
    """What `action` does to the booking (M8 spec §3.1): its new status, its new stage, and the stage it was at (for
    the history). Approving a stage before the last moves the request on, still `requested`; the last confirms it.
    `invalid_transition` when the action doesn't start from its status."""
    target = transition(action, BookingStatus(booking.status))
    if target is None:
        raise invalid_transition(booking, action)
    at = current_stage(booking)
    if action is StatusAction.APPROVE and at is not None:
        following = next_stage(type_stages(booking.booking_type), at.key)
        if following is not None:
            return BookingStatus.REQUESTED, following.key, at.key
    return target, None, None if at is None else at.key


def series_stages(
    s: OSSession,
    series_ids: Sequence[uuid.UUID],
    now: datetime,
    stages: Sequence[ApprovalStage] | None = None,
) -> dict[uuid.UUID, str | None]:
    """Each series' approval stage (M8 part B plan, decision 5): that of its earliest requested occurrence that hasn't
    started, the set approving the series acts on; None when it has none. One query for all of them. `stages`: the
    stages to place the occurrences' keys among instead of their type's, such as the type's before a change."""
    found: dict[uuid.UUID, str | None] = dict.fromkeys(series_ids)
    if not series_ids:
        return found
    rows = s.scalars(
        select(Booking)
        .where(
            Booking.series_id.in_(list(series_ids)),
            Booking.status == BookingStatus.REQUESTED.value,
            Booking.start_at > now,
        )
        .order_by(Booking.start_at, Booking.id)
    )
    for booking in rows:
        assert booking.series_id is not None
        if found[booking.series_id] is None:
            stage = current_stage(booking) if stages is None else stage_at(stages, booking.approval_stage)[1]
            found[booking.series_id] = None if stage is None else stage.key
    return found


def ensure_active(booking: Booking) -> None:
    """Declined and cancelled bookings can only be deleted: 409 `booking.inactive`."""
    if booking.status not in ACTIVE_STATUSES:
        raise InvalidState(
            f"booking {booking.id} is {booking.status}; it can only be deleted",
            code="booking.inactive",
            params={"status": booking.status},
        )


def is_out(booking: Booking) -> bool:
    """Checked out and not returned (M8 spec §5.1)."""
    return booking.checked_out_at is not None and booking.returned_at is None


def checked_out(booking: Booking, reason: str | None = None) -> InvalidState:
    """409 `booking.checked_out` (M8 spec §5.1): the booking is checked out; return it first. `reason`
    `needs_approval`: the change would need approval again, which a loan that's out can't wait for (part D plan
    decision 11)."""
    params: dict[str, object] = {"reason": reason} if reason else {}
    return InvalidState(
        f"booking {booking.id} is checked out; return it first", code="booking.checked_out", params=params
    )


def ensure_not_out(booking: Booking) -> None:
    """Refuse a cancel, decline or delete of a booking that's out (part D plan decision 11)."""
    if is_out(booking):
        raise checked_out(booking)


def invalid_transition(booking: Booking, action: StatusAction) -> InvalidState:
    """409 `booking.invalid_transition`: `action` doesn't start from the booking's status."""
    target = TARGETS[action].value
    return InvalidState(
        f"a {booking.status} booking can't become {target}",
        code="booking.invalid_transition",
        params={"from": booking.status, "to": target},
    )


def stale_stage(booking: Booking) -> InvalidState:
    """409 `booking.stale_stage` (M8 part B plan, decision 18): the request moved on to a stage the user may not
    approve while their action waited for its lock; nothing changed."""
    return InvalidState(
        "the request moved on to another approval stage",
        code="booking.stale_stage",
        params={"stage": booking.approval_stage},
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
