"""Leave's reminder (M10 spec §5.4): once a day, each request that has waited more than three working days (Monday to
Friday, in the Leave workspace's time zone) at its current approval stage reminds that stage's approvers, once per
stage. The job calls `bookings.remind`, whose `booking.reminded` event the notice kind turns into the notice; a stage
counts from its last change in the booking's history (the request, or the previous stage's approval)."""

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Final
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.engine import Engine

from open_scheduler.plugins import JobKind, NoticeContext, NoticeDraft, NoticeKind, Running, Schedule
from open_scheduler.schemas import BookingOut
from open_scheduler.service import SchedulerSession

from ..daily import MOST, own_reminder, resource_names, tenants_with, working_days_between
from ..models import LeaveReminderRow
from .allowances import LEAVE

__all__ = ["REMIND", "WAITING", "job_kinds", "notice_kinds", "schedules"]

WAITING: Final = "products.leave_waiting"
REMIND: Final = "products.leave_reminders"
WAIT_DAYS: Final = 3


def _make(context: NoticeContext) -> Sequence[NoticeDraft]:
    """Leave's own reminders only: from this plugin, about a booking in the Leave workspace."""
    event = context.event
    if not own_reminder(event):
        return []
    leave = context.session.products.workspace_ids().get(LEAVE)
    if leave is None or event.workspace_id != leave:
        return []
    values = {"person": resource_names(context)}  # who asks: a name, never a private field (NoticeDraft's rule)
    return [NoticeDraft("booking", event.subject_id, ("approvers",), values=values)]


def notice_kinds() -> list[NoticeKind]:
    return [NoticeKind(WAITING, ("booking.reminded",), _make, email_default=True, values=("person",))]


def _requested(session: SchedulerSession, workspace_id: uuid.UUID) -> list[BookingOut]:
    found: list[BookingOut] = []
    cursor: str | None = None
    while True:
        page = session.bookings.list(workspace_id, statuses=["requested"], limit=100, cursor=cursor)
        found.extend(page.items)
        cursor = page.next_cursor
        if cursor is None:
            return found


def _stage_began(session: SchedulerSession, booking: BookingOut) -> datetime:
    changes = session.bookings.history(booking.id, limit=100).items
    return max((c.created_at for c in changes), default=booking.created_at)


def remind_waiting(session: SchedulerSession) -> int:
    """Remind the approvers of each request waiting too long at its stage; how many were reminded."""
    leave = session.products.workspace_ids().get(LEAVE)
    if leave is None:
        return 0
    zone = ZoneInfo(session.workspaces.get(leave).time_zone)
    today = session.now().astimezone(zone).date()
    with session.read() as s:
        done = {(r.booking_id, r.stage) for r in s.scalars(select(LeaveReminderRow))}
    reminded = 0
    for booking in _requested(session, leave):
        stage = booking.approval_stage or ""
        if (booking.id, stage) in done:
            continue
        began = _stage_began(session, booking).astimezone(zone).date()
        if working_days_between(began, today) <= WAIT_DAYS:
            continue
        with session.write() as s:
            session.bookings.remind(booking.id)
            s.add(LeaveReminderRow(booking_id=booking.id, stage=stage, reminded_at=session.now()))
        reminded += 1
        if reminded >= MOST:
            break
    return reminded


def _run(running: Running) -> None:
    remind_waiting(running.session)


def _tenants(engine: Engine) -> list[str]:
    """The tenants with Leave."""
    return tenants_with(engine, LEAVE)


def job_kinds() -> list[JobKind]:
    return [JobKind(REMIND, _run)]


def schedules() -> list[Schedule]:
    return [Schedule(REMIND, REMIND, "P1D", tenants=_tenants)]
