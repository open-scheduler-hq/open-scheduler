"""Checking out and returning (M8 spec §5.1): a state beside the approval status, on
bookings whose type says `handover` `staff` or `self`.

Both writes go through `authorize` with `booking.handover`, lock the booking's row as status actions do, bump its
version, add a history entry that keeps the status, and emit `booking.checked_out` or `booking.returned`. A return
before the end with `release` ends the booking there, rounded up to its type's grid; that skips the type's rules and
approval, and recounts the booking's quota usage, so a day given back counts again.
"""

import uuid
from datetime import datetime, timedelta
from typing import Literal

from sqlalchemy import select

from ..engine import BookingStatus
from ..engine.fields import Issue
from ..engine.localtime import zone
from ..engine.rules import Granularity, grid_step_after, round_up_to_grid
from ..errors import InvalidState, Stale, ValidationFailed
from ..schemas import BookingOut, to_json_value
from ..storage.models import Booking, Workspace
from ..storage.tenant import OSSession
from . import counted_people, events
from .booking_status import record_status
from .bookings import Bookings
from .context import Context, field_defs, get_or_404
from .convert import booking_out
from .event_facts import of_booking, pair
from .person_groups import AskedGroups, Counted
from .quota_usage import recount
from .visibility import Visibility

__all__ = ["Handover"]

_DRIFT = timedelta(minutes=1)  # `at` may be this far ahead of the clock (clocks drift; decision 4)
_AHEAD = timedelta(hours=24)  # a check-out at most a day before the start

Kind = Literal["check_out", "return"]


class Handover:
    """`session.handover`: check a booking out, and return it."""

    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def check_out(
        self,
        booking_id: uuid.UUID,
        *,
        comment: str | None = None,
        at: datetime | None = None,
        expected_version: int | None = None,
    ) -> BookingOut:
        """Check the booking out (`booking.handover`): it must be confirmed, not checked out or returned, and start
        at most a day after `at` (default now)."""
        return self._write(booking_id, "check_out", comment, at, False, expected_version)

    def return_(
        self,
        booking_id: uuid.UUID,
        *,
        comment: str | None = None,
        at: datetime | None = None,
        release: bool = False,
        expected_version: int | None = None,
    ) -> BookingOut:
        """Return a checked-out booking (`booking.handover`); with `release` before its end, end it there."""
        return self._write(booking_id, "return", comment, at, release, expected_version)

    def _write(
        self,
        booking_id: uuid.UUID,
        kind: Kind,
        comment: str | None,
        at: datetime | None,
        release: bool,
        expected_version: int | None,
    ) -> BookingOut:
        now = self._ctx.now()
        when = now if at is None else at
        asked = AskedGroups(
            self._ctx, lambda s: counted_people.of_shortened_booking(s, booking_id, when) if release else Counted()
        )
        with self._ctx.write() as s:
            asked.bring(s)
            booking = get_or_404(s, Booking, booking_id)
            visibility = Visibility(self._ctx, s)
            stored = booking_out(booking)
            visibility.require(stored)
            self._ctx.authorize("booking.handover", stored)
            booking, quotas = Bookings(self._ctx).lock_and_reread(s, booking, lock_quotas=release, lock_resources=False)
            if expected_version is not None and booking.version != expected_version:
                raise Stale(f"booking {booking_id} is at version {booking.version}, not {expected_version}")
            if kind == "check_out" and booking.booking_type.handover == "none":
                raise InvalidState(
                    f"booking type {booking.booking_type_id} has no handover", code="handover.off", params={}
                )
            if when > now + _DRIFT:
                raise ValidationFailed([Issue("value.invalid", ("at",), {"reason": "future"})])
            _check_state(booking, kind)
            if kind == "check_out" and booking.start_at - when > _AHEAD:
                raise InvalidState(
                    "a booking can be checked out at most a day before it starts",
                    code="handover.too_early",
                    params={"start": to_json_value(booking.start_at)},
                )
            if kind == "return" and booking.checked_out_at is not None and when < booking.checked_out_at:
                raise ValidationFailed([Issue("value.invalid", ("at",), {"reason": "before_check_out"})])
            before = booking_out(booking)
            user = self._ctx.user.id
            if kind == "check_out":
                booking.checked_out_at, booking.checked_out_by = when, user
            else:
                booking.returned_at, booking.returned_by = when, user
                if release and when < booking.end_at:
                    booking.end_at = _released_end(s, booking, when)
            booking.version += 1
            record_status(s, booking.id, BookingStatus(booking.status), user, comment, handover=kind)
            s.flush()
            if booking.end_at != before.end:
                one = select(Booking.id).where(Booking.id == booking.id)
                for quota in quotas:
                    recount(self._ctx, s, quota, one)
            after = booking_out(booking)
            known = of_booking(s, booking)
            events.acted(
                s,
                "booking",
                "checked_out" if kind == "check_out" else "returned",
                before,
                after,
                workspace_id=booking.workspace_id,
                facts=pair(known, known),
                comment=comment,
            )
            return visibility.redacted(booking_out(booking, now=now), field_defs(booking.booking_type.field_defs))


def _check_state(booking: Booking, kind: Kind) -> None:
    """409 `handover.state`: a check-out needs a confirmed booking that isn't out or back; a return, one that's out."""
    state: str | None = None
    if kind == "check_out":
        if booking.status != BookingStatus.CONFIRMED.value:
            state = booking.status
        elif booking.returned_at is not None:
            state = "returned"
        elif booking.checked_out_at is not None:
            state = "checked_out"
    elif booking.returned_at is not None:
        state = "returned"
    elif booking.checked_out_at is None:
        state = "not_checked_out"
    if state is not None:
        raise InvalidState(
            f"booking {booking.id} can't be handed over: {state}", code="handover.state", params={"state": state}
        )


def _released_end(s: OSSession, booking: Booking, when: datetime) -> datetime:
    """The return rounded up to the type's grid in the workspace's zone, at least one grid step after the start, at
    most the current end (decision 8)."""
    workspace = s.get(Workspace, booking.workspace_id)
    assert workspace is not None  # a booking's workspace is a foreign key
    tz = zone(workspace.time_zone)
    booking_type = booking.booking_type
    grid = Granularity(booking_type.granularity)
    rounded = round_up_to_grid(when, grid, booking_type.minute_step, tz)
    floor = grid_step_after(booking.start_at, grid, booking_type.minute_step, tz)
    return min(max(rounded, floor), booking.end_at)
