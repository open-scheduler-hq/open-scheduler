"""Overdue loans (M8 spec §5.1; part D plan decisions 14–16): the `bookings.overdue` schedule announces, once, each
booking that is checked out, not returned and past its end.

Every five minutes the schedule queues one job in each tenant with a loan out and not yet announced. The job takes the
oldest ends first, at most `BATCH` a run (the next slot takes the rest), and for each sets `overdue_at` in a transaction
of its own, only if it is still out, unannounced and past its end, emitting `booking.overdue` as the system when it
did. The booking's `version` stays: nothing a client writes changed. Moving the end later clears `overdue_at`, so a
loan extended and late again is announced again.
"""

import uuid
from typing import Final

from sqlalchemy import Engine, Table, select, update

from ..plugins.declarations import Schedule
from ..storage.models import Booking
from . import events, jobs
from .convert import booking_out
from .event_facts import of_booking, pair
from .schedules import CORE_SCHEDULES

__all__ = ["BATCH", "OVERDUE", "tenants_with_overdue"]

OVERDUE: Final = "bookings.overdue"
BATCH = 500
"""Loans announced per run, oldest end first (decision 14)."""


def tenants_with_overdue(engine: Engine) -> list[str]:
    """The tenants with a loan out, not returned and not yet announced, whatever its end: the schedule gets no clock,
    so the job compares the ends with its own."""
    table: Table = Booking.__table__  # pyright: ignore[reportAssignmentType]
    with engine.connect() as connection:
        rows = connection.execute(
            select(table.c.tenant_id)
            .where(
                table.c.checked_out_at.is_not(None),
                table.c.returned_at.is_(None),
                table.c.overdue_at.is_(None),
            )
            .distinct()
        )
        return sorted(tenant for (tenant,) in rows)


def _due(running: jobs.Running) -> list[uuid.UUID]:
    now = running.ctx.now()
    with running.ctx.read() as s:
        return list(
            s.scalars(
                select(Booking.id)
                .where(
                    Booking.checked_out_at.is_not(None),
                    Booking.returned_at.is_(None),
                    Booking.overdue_at.is_(None),
                    Booking.end_at < now,
                )
                .order_by(Booking.end_at, Booking.id)
                .limit(BATCH)
            )
        )


def _run(running: jobs.Running) -> None:
    """Announce each loan due: one transaction per booking, so a failure keeps what was announced before it."""
    ctx = running.ctx
    for booking_id in _due(running):
        now = ctx.now()
        with ctx.write() as s:
            marked = s.execute(
                update(Booking)
                .where(
                    Booking.id == booking_id,
                    Booking.checked_out_at.is_not(None),
                    Booking.returned_at.is_(None),
                    Booking.overdue_at.is_(None),
                    Booking.end_at < now,
                )
                .values(overdue_at=now)
                .returning(Booking.id)
                .execution_options(synchronize_session=False)
            ).first()
            if marked is None:
                continue  # returned, extended or announced meanwhile
            booking = s.get(Booking, booking_id, populate_existing=True)
            assert booking is not None  # just marked, in this transaction
            # The data says `overdue` (decision 0's clock is the job's): a live client sees it at once.
            out = booking_out(booking, now=now)
            known = of_booking(s, booking)
            events.acted(s, "booking", "overdue", out, out, workspace_id=booking.workspace_id, facts=pair(known, known))


jobs.KINDS[OVERDUE] = jobs.Kind(_run)  # no retries: the next slot, five minutes on, takes what's left
CORE_SCHEDULES[OVERDUE] = Schedule(OVERDUE, OVERDUE, "PT5M", tenants=tenants_with_overdue)
