"""What a visitor hears by email (M10 spec §6.5): the address to confirm, and what members did with their booking since.
An email has only our own words, the item, the organization, the times and the member's comment: never the name or the
note a visitor typed, so nobody can send a text of theirs to an address through a booking link. Only an address
somebody confirmed gets any but the first."""

import logging
import uuid
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any, Final

from sqlalchemy import select

from open_scheduler.hooks import VisitorEmail, VisitorHost, guest_user_id
from open_scheduler.notices.texts import render
from open_scheduler.plugins import EventHandler, Handling, JobKind, Running
from open_scheduler.service import SchedulerSession

from ...models import VisitRow
from ...texts import MESSAGES
from ..categories import EQUIPMENT
from .codes import address, read_code
from .visits import CONFIRM, FORGOTTEN

__all__ = ["event_handlers", "job_kinds"]

log = logging.getLogger(__name__)
HANDLER: Final = "products.visitors"
_HEARD: Final = ("approved", "declined", "cancelled", "updated", "deleted", "overdue")


def _send(
    session: SchedulerSession,
    visit_id: uuid.UUID,
    what: str,
    *,
    booking: Mapping[str, Any] | None = None,
    comment: str | None = None,
) -> None:
    """`booking`: as the event had it. The host is asked outside the read. After the host's key changed without the old
    one, nothing knows the visitor's address any more: the email goes without its button, but not one to confirm, which
    is nothing else."""
    host = session.visitor_host
    workspace_id = session.products.workspace_ids().get(EQUIPMENT)
    if host is None or workspace_id is None:
        return
    organization = host.visitor_organization(session.tenant_id)
    if organization is None or _taken_back(session, host, visit_id):
        return
    with session.read() as s:
        row = s.scalars(select(VisitRow).where(VisitRow.id == visit_id)).first()
        if row is None or row.email is None:
            return  # forgotten since
        code = read_code(session.secrets, row)
        if code is None:
            log.warning("a visitor's address can't be read with the host's key: the email (%s) goes without it", what)
            if what == "confirm":
                return
        when, items = (row.start_at, row.end_at), [row.resource_id]
        if booking is not None:
            when = _time(booking["start"]), _time(booking["end"])
            items = [uuid.UUID(str(a["resource_id"])) for a in booking["resources"]]
        named = session.resources.get_many(items)
        time_zone = session.workspaces.get(workspace_id).time_zone
        to, locale = row.email, row.locale
    values = {
        "item": ", ".join(named[id].name for id in items if id in named),
        "organization": organization,
        "comment": comment or "",
    }
    key = f"products.visitor.{what}"
    texts = render(key, MESSAGES, values, when, locale, time_zone)
    words = MESSAGES["de" if locale == "de" else "en"]
    action = "products.visitor.confirm.action" if what == "confirm" else "products.visitor.open"
    host.email_visitor(
        session.tenant_id,
        VisitorEmail(
            to=to,
            locale=locale,
            title=texts.title,
            lines=texts.lines,
            about=str(visit_id),
            action=words[action] if code is not None else None,
            url=host.visitor_url(address("visit", code)) if code is not None else None,
        ),
    )
    _taken_back(session, host, visit_id)  # forgotten while the host took it


def _taken_back(session: SchedulerSession, host: VisitorHost, visit_id: uuid.UUID) -> bool:
    """Whether the visitor was forgotten; then the host sends nothing that it has for them. Asked before an email too:
    the job's attempt before may have handed one over, and then found the host too busy to take it back."""
    with session.read() as s:
        still = s.scalars(select(VisitRow.id).where(VisitRow.id == visit_id, VisitRow.email.is_not(None))).first()
    if still is None:
        host.withdraw_visitor_emails(session.tenant_id, [str(visit_id)])
    return still is None


def _confirm(running: Running) -> None:
    """The email that asks to confirm, when one is due: an address that had several within the hour gets none, and none
    goes once Equipment is switched off."""
    visit_id, session = uuid.UUID(str(running.job.payload["visit_id"])), running.session
    host = session.visitor_host
    if host is None or not host.visitors_welcome(session.tenant_id, EQUIPMENT):
        return
    with session.read() as s:
        row = s.scalars(select(VisitRow).where(VisitRow.id == visit_id)).first()
        due = row is not None and row.emailed and row.booking_id is None
    if due:
        _send(session, visit_id, "confirm")


def _forget(running: Running) -> None:
    """An email the host was handed before the visitor's data was gone, and was too busy to take back right after."""
    host = running.session.visitor_host
    if host is not None:
        host.withdraw_visitor_emails(running.session.tenant_id, running.job.payload["visit_ids"])


def _tell(handling: Handling) -> None:
    """An event of a visitor's booking that a member made: the plugin doesn't hear its own, such as the visitor's
    cancelling."""
    event, session = handling.event, handling.session
    changes, action = event.changes or {}, event.type.partition(".")[2]
    with session.read() as s:
        row = s.scalars(select(VisitRow).where(VisitRow.booking_id == event.subject_id)).first()
        if row is None or row.confirmed_at is None or row.guest_id is None:
            return
        visit_id, guest = row.id, guest_user_id(row.guest_id)
    if action == "updated":
        if changes.get("booked_for") == guest:  # a member gave it to somebody else
            action = "cancelled"
        elif event.data.get("booked_for") != guest or not {"start", "end", "resources"} & changes.keys():
            return
    elif event.data.get("booked_for") != guest:
        return
    if action == "deleted":
        if event.data["status"] not in ("requested", "confirmed") or _time(event.data["end"]) <= session.now():
            return  # over, or called off before: they heard
        action = "cancelled"
    _send(session, visit_id, action, booking=event.data, comment=event.comment)


def _time(value: str) -> datetime:
    return datetime.fromisoformat(value)


def job_kinds() -> list[JobKind]:
    again = timedelta(minutes=1), timedelta(minutes=10), timedelta(hours=1)
    return [JobKind(CONFIRM, _confirm), JobKind(FORGOTTEN, _forget, retries=again)]


def event_handlers() -> list[EventHandler]:
    events = tuple(f"booking.{action}" for action in _HEARD)
    return [EventHandler(HANDLER, _tell, events=events, include_private=True)]
