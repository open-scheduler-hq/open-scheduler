"""Equipment's daily reminders (M10 spec §6.4), one job a day: each loan that is out and due the next working day, to
the person who has it, once per due time; each qualification that ends within 30 days, to its person, once per end, and
one summary of them to Equipment's admins."""

import uuid
from collections.abc import Sequence
from datetime import date, datetime, timedelta
from typing import Final
from zoneinfo import ZoneInfo

from sqlalchemy import delete, or_, select
from sqlalchemy.engine import Engine

from open_scheduler.plugins import JobKind, NoticeContext, NoticeDraft, NoticeKind, Running, Schedule
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Booking

from ..daily import MOST, own_reminder, resource_names, tenants_with, working_days_between
from ..models import EquipmentReminderRow, QualificationRow
from .categories import EQUIPMENT, lock_qualifications

__all__ = ["REMIND", "job_kinds", "notice_kinds", "schedules"]

REMIND: Final = "products.equipment_reminders"
RETURN_DUE: Final = "products.equipment_return_due"
EXPIRING: Final = "products.qualification_expiring"
SUMMARY: Final = "products.qualifications_expiring"
AHEAD: Final = timedelta(days=30)  # how long before its end a qualification is reminded of
LOOK: Final = timedelta(days=5)  # the next working day is never further away
KEEP: Final = timedelta(days=90)  # how long a sent reminder is remembered after its loan was due
ABOUT_SUMMARY: Final = "summary"


# --- the notices ------------------------------------------------------------------------------------------------------


def _is_equipments(context: NoticeContext) -> bool:
    event = context.event
    return own_reminder(event) and event.workspace_id == context.session.products.workspace_ids().get(EQUIPMENT)


def _return_due(context: NoticeContext) -> Sequence[NoticeDraft]:
    """To the person the loan is for, else who made it; never the desk that made it for them."""
    event = context.event
    person = event.data.get("booked_for") or event.data.get("created_by")
    if not _is_equipments(context) or not isinstance(person, str):
        return []
    values = {"resource": resource_names(context)}
    return [NoticeDraft("booking", event.subject_id, (person,), values=values)]


def _expiring(context: NoticeContext) -> Sequence[NoticeDraft]:
    about = context.about or ""
    if not _is_equipments(context) or about.startswith(ABOUT_SUMMARY):
        return []
    session = context.session
    with session.read() as s:
        row = s.scalars(select(QualificationRow).where(QualificationRow.id == uuid.UUID(about))).first()
        if row is None or row.valid_until is None:
            return []  # taken away, or made good for ever, since
        user_id, kind, target, until = row.user_id, row.target_kind, row.target_id, row.valid_until
    name = session.resource_types.get(target).name if kind == "category" else session.resources.get(target).name
    values = {"item": name, "until": until.isoformat()}
    return [NoticeDraft("workspace", context.event.subject_id, (user_id,), values=values)]


def _summary(context: NoticeContext) -> Sequence[NoticeDraft]:
    kind, _, rest = (context.about or "").partition(":")
    if not _is_equipments(context) or kind != ABOUT_SUMMARY:
        return []
    count, _, first = rest.partition(":")
    values = {"count": count, "until": first}
    return [NoticeDraft("workspace", context.event.subject_id, ("admins",), values=values)]


def notice_kinds() -> list[NoticeKind]:
    reminded = ("workspace.reminded",)
    return [
        NoticeKind(RETURN_DUE, ("booking.reminded",), _return_due, email_default=True, values=("resource",)),
        NoticeKind(EXPIRING, reminded, _expiring, email_default=True, values=("item", "until"), date_values=("until",)),
        NoticeKind(SUMMARY, reminded, _summary, email_default=True, values=("count", "until"), date_values=("until",)),
    ]


# --- the job ----------------------------------------------------------------------------------------------------------


def _due(end: datetime, zone: ZoneInfo) -> date:
    """The day a loan is due: one that ends at midnight, the day before."""
    return (end - timedelta(microseconds=1)).astimezone(zone).date()


def remind_returns(session: SchedulerSession, workspace_id: uuid.UUID, zone: ZoneInfo) -> None:
    now = session.now()
    today = now.astimezone(zone).date()
    with session.write() as s:
        s.execute(delete(EquipmentReminderRow).where(EquipmentReminderRow.due_at < now - KEEP))
        out = s.execute(
            select(Booking.id, Booking.end_at, Booking.checked_out_at)
            .outerjoin(
                EquipmentReminderRow,
                (EquipmentReminderRow.booking_id == Booking.id) & (EquipmentReminderRow.due_at == Booking.end_at),
            )
            .where(
                Booking.workspace_id == workspace_id,
                Booking.status == "confirmed",
                Booking.checked_out_at.is_not(None),
                Booking.returned_at.is_(None),
                Booking.end_at > now,  # past its end it's overdue, which has a notice of its own
                Booking.end_at <= now + LOOK,
                EquipmentReminderRow.id.is_(None),
            )
            .order_by(Booking.end_at, Booking.id)
        ).all()
        reminded = 0
        for booking_id, end, checked_out_at in out:
            due = _due(end, zone)
            handed_out_today = checked_out_at is not None and checked_out_at.astimezone(zone).date() == today
            if working_days_between(today, due) > 1 or (due == today and handed_out_today):
                continue
            session.bookings.remind(booking_id)
            s.add(EquipmentReminderRow(booking_id=booking_id, due_at=end))
            reminded += 1
            if reminded >= MOST:
                break


def remind_expiring(session: SchedulerSession, workspace_id: uuid.UUID, zone: ZoneInfo) -> None:
    """In one write, so the summary counts exactly those reminded."""
    today = session.now().astimezone(zone).date()
    due = (
        QualificationRow.valid_until.between(today, today + AHEAD),
        or_(
            QualificationRow.reminded_until.is_(None),
            QualificationRow.reminded_until != QualificationRow.valid_until,
        ),
    )
    with session.write() as s:
        # Only those it holds, or one that becomes due meanwhile would be written without being held.
        held = sorted((until, id) for id, until in lock_qualifications(s, *due) if until is not None)
        first = select(QualificationRow).where(QualificationRow.id.in_([id for _, id in held[:MOST]]))
        rows = list(s.scalars(first.order_by(QualificationRow.valid_until, QualificationRow.id)))
        for row in rows:
            session.workspaces.remind(workspace_id, about=str(row.id))
            row.reminded_until = row.valid_until
        if rows and rows[0].valid_until is not None:
            about = f"{ABOUT_SUMMARY}:{len(rows)}:{rows[0].valid_until.isoformat()}"
            session.workspaces.remind(workspace_id, about=about)


def _run(running: Running) -> None:
    session = running.session
    workspace_id = session.products.workspace_ids().get(EQUIPMENT)
    if workspace_id is None:
        return
    zone = ZoneInfo(session.workspaces.get(workspace_id).time_zone)
    remind_returns(session, workspace_id, zone)
    remind_expiring(session, workspace_id, zone)


def _tenants(engine: Engine) -> list[str]:
    """The tenants with Equipment."""
    return tenants_with(engine, EQUIPMENT)


def job_kinds() -> list[JobKind]:
    return [JobKind(REMIND, _run)]


def schedules() -> list[Schedule]:
    return [Schedule(REMIND, REMIND, "P1D", tenants=_tenants)]
