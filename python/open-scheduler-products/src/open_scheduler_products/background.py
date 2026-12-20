"""The plugin's background work for People (M10 spec §4.1, §4.2): its event handler, which brings in step and links
what the core API changed, whoever changed it; the nightly check, which repairs what drifted and links who it can;
and the linking jobs the app queues."""

import uuid

from sqlalchemy import select
from sqlalchemy.engine import Engine

from open_scheduler.plugins import EventHandler, Handling, JobKind, Running, Schedule
from open_scheduler.service import SchedulerSession

from . import linking
from .linking import link_people
from .models import DirectoryRow
from .sync import (
    CHECK,
    HANDLER,
    check_people,
    mark_former,
    own_calendar_external_id,
    sync_person,
    sync_trees,
    today_at,
)

__all__ = ["event_handlers", "job_kinds", "schedules"]


def _person_type(session: SchedulerSession) -> uuid.UUID | None:
    with session.read() as s:
        return s.scalars(select(DirectoryRow.person_type_id)).first()


def _first_location(session: SchedulerSession) -> uuid.UUID | None:
    with session.read() as s:
        return s.scalars(select(DirectoryRow.first_location_id)).first()


def _handle(handling: Handling) -> None:
    """Bring in step what an event changed (M10 spec §4.1): a person, the Person type, a People workspace."""
    event, session = handling.event, handling.session
    kind = _person_type(session)
    if kind is None:
        return
    subject, data = event.subject_id, event.data
    if event.type.startswith("resource_type."):
        if subject == kind:
            sync_trees(session, [])
    elif event.type == "resource.deleted":
        with session.write():
            for calendar in session.calendars.list(external_id=own_calendar_external_id(subject), limit=1).items:
                session.calendars.delete(calendar.id)
            sync_trees(session, [])
    elif event.type.startswith("resource."):
        before = (event.changes or {}).get("resource_type_id")
        if str(data.get("resource_type_id")) == str(kind) or str(before) == str(kind):
            changes = event.changes or {}
            if event.type == "resource.updated" and "name" in changes and changes["name"] is None:
                # an anonymize, which forgets what was before (a name is never null): former staff from now on
                mark_former(session, subject, today_at(session, _first_location(session)))
                return
            with session.write():
                sync_person(session, subject)
                sync_trees(session, [subject])
            if event.type == "resource.created" or "fields" in (event.changes or {}):
                link_people(session, [subject])  # outside the write: the host is asked
    elif event.type.startswith("workspace.") and any(w.id == subject for w in session.products.workspaces()):
        sync_trees(session, None)


def _run_check(running: Running) -> None:
    if check_people(running.session) is not None:
        link_people(running.session)  # emails verified without the app saying so


def _tenants(engine: Engine) -> list[str]:
    """The tenants with People: those with a directory row."""
    with engine.connect() as connection:
        return sorted(connection.scalars(select(DirectoryRow.tenant_id).distinct()))


def job_kinds() -> list[JobKind]:
    return [JobKind(CHECK, _run_check, lane=lambda payload: linking.LANE), *linking.job_kinds()]


def schedules() -> list[Schedule]:
    return [Schedule(CHECK, CHECK, "P1D", tenants=_tenants)]


def event_handlers() -> list[EventHandler]:
    events = ("resource.*", "resource_type.*", "workspace.*")
    return [EventHandler(HANDLER, _handle, events=events, include_private=True)]
