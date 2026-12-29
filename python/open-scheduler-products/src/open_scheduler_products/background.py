"""The plugin's background work for People (M10 spec §4.1, §4.2): its event handler, which brings in step and links
what the core API changed, whoever changed it; the nightly check, which repairs what drifted and links who it can;
and the linking jobs the app queues."""

import uuid
from contextlib import suppress
from decimal import Decimal
from typing import Final

from sqlalchemy import delete, select
from sqlalchemy.engine import Engine

from open_scheduler.errors import InUse
from open_scheduler.plugins import EventHandler, Handling, JobKind, Running, Schedule
from open_scheduler.service import SchedulerSession

from . import linking
from .equipment.categories import delete_item_rows
from .equipment.hours import delete_own_calendar
from .equipment.limits import prune_item
from .equipment.visitors.links import drop_links_of
from .leave.allowances import (
    LEAVE,
    NEW_ALLOWANCE,
    drop_quota,
    hold_allowances,
    leave_quotas,
    seed_defaults,
    sync_allowances,
)
from .leave.counting import follow_type_name
from .linking import link_people
from .models import DirectoryRow, PersonCapacityRow
from .planning.access import PLANNING
from .planning.capacity import follow_plan_day, follow_working_day
from .planning.projects import adopt_projects, prune_project
from .planning.roles import give_role_type_its_week
from .sync import (
    CHECK,
    HANDLER,
    check_people,
    hold_trees,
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
    if event.type == "resource.deleted":
        delete_item_rows(session, event.subject_id)  # an item of Equipment, or nothing to do
        drop_links_of(session, event.subject_id)
        prune_item(session, event.subject_id)  # out of the rules limited to it
        with suppress(InUse):  # an admin gave its hours to another resource, which keeps them
            delete_own_calendar(session, event.subject_id)
    elif event.type == "resource.updated" and "resource_type_id" in (event.changes or {}):
        moved = event.data.get("resource_type_id")  # an item moved to another category, or out of Equipment
        prune_item(session, event.subject_id, kept=uuid.UUID(str(moved)) if moved else None)
    elif event.type == "booking_type.deleted":
        prune_project(session, event.subject_id)  # a project's row goes with it (M10 spec §7.1)
    elif event.type in ("booking_type.created", "booking_type.updated"):
        _project_made(handling)
    kind = _person_type(session)
    if kind is None:
        return
    subject, data = event.subject_id, event.data
    if event.type.startswith("resource_type."):
        if subject == kind:
            sync_trees(session, [])
    elif event.type == "resource.deleted":
        with session.write() as s:
            hold_trees(session)  # the directory and the trees, before the lock on every calendar
            for calendar in session.calendars.list(external_id=own_calendar_external_id(subject), limit=1).items:
                session.calendars.delete(calendar.id)
            s.execute(delete(PersonCapacityRow).where(PersonCapacityRow.person_id == subject))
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
                hold_trees(session)  # the trees, then the quotas, before `sync_person` may write the person's row:
                hold_allowances(session)  # booking writes lock them in that order
                sync_person(session, subject)
                sync_trees(session, [subject])
                sync_allowances(session, [subject])
            if event.type == "resource.created" or "fields" in (event.changes or {}):
                link_people(session, [subject])  # outside the write: the host is asked
    elif event.type.startswith("workspace.") and any(w.id == subject for w in session.products.workspaces()):
        sync_trees(session, None)
    elif event.type.startswith(("quota.", "booking_type.")):
        _leave_settings_changed(handling)


def _project_made(handling: Handling) -> None:
    """A booking type of the kind `project` made or retyped in the plan under Advanced gets its row and client."""
    event, session = handling.event, handling.session
    plan = session.products.workspace_ids().get(PLANNING)
    if plan is not None and str(event.workspace_id) == str(plan) and event.data.get("kind") == "project":
        adopt_projects(session, plan)


QUOTA_KEYS: Final = frozenset({"booking_type_ids", "per", "prototype", "year_start_month"})
"""A quota's fields that decide whether it is a leave quota, and its leave years."""


def _leave_settings_changed(handling: Handling) -> None:
    """A Leave quota added (its defaults: its allowance at every location), deleted (its rows go), or changed in what
    makes it a leave quota, or a type's kind changed: the allowances follow (M10 spec §5.2). Any other change (a name,
    a color, carry-over) leaves them be; an allowance named after its only type is renamed with it."""
    event, session = handling.event, handling.session
    leave = session.products.workspace_ids().get(LEAVE)
    if leave is None or str(event.workspace_id) != str(leave):
        return
    if event.type == "quota.deleted":
        with session.write() as s:
            drop_quota(s, event.subject_id)
        return
    changed = set(event.changes or {})
    if event.type == "quota.created":
        allowance = event.data.get("allowance")
        if allowance is not None and any(q.id == event.subject_id for q in leave_quotas(session)):
            seed_defaults(session, event.subject_id, Decimal(str(allowance)))
        sync_allowances(session, quota_ids=[event.subject_id])
    elif event.type == "quota.updated" and changed & QUOTA_KEYS:
        sync_allowances(session, quota_ids=[event.subject_id])
    elif event.type == "booking_type.updated":
        if "name" in changed:
            follow_type_name(session, event.subject_id, (event.changes or {})["name"], event.data.get("name"))
        if "kind" in changed:
            sync_allowances(session)


def _run_check(running: Running) -> None:
    plan = running.session.products.workspace_ids().get(PLANNING)
    if plan is not None:
        adopt_projects(running.session, plan)  # a project whose event was missed
    if check_people(running.session) is not None:
        sync_allowances(running.session)  # a default or a move whose change missed its event
        follow_working_day(running.session)  # a calendar edited under Advanced, a week whose first day arrived
        give_role_type_its_week(running.session)  # the Role type's week cleared under Advanced
        follow_plan_day(running.session)  # the first location's: edited under Advanced, a week whose first day arrived
        link_people(running.session)  # emails verified without the app saying so


def _run_new_allowance(running: Running) -> None:
    """Everybody's own row of an allowance Leave made: the plugin doesn't hear its own `quota.created`."""
    sync_allowances(running.session, quota_ids=[uuid.UUID(str(running.job.payload["quota_id"]))])


def _tenants(engine: Engine) -> list[str]:
    """The tenants with People: those with a directory row."""
    with engine.connect() as connection:
        return sorted(connection.scalars(select(DirectoryRow.tenant_id).distinct()))


def job_kinds() -> list[JobKind]:
    return [
        JobKind(CHECK, _run_check, lane=lambda payload: linking.LANE),
        JobKind(NEW_ALLOWANCE, _run_new_allowance, lane=lambda payload: linking.LANE),
        *linking.job_kinds(),
    ]


def schedules() -> list[Schedule]:
    return [Schedule(CHECK, CHECK, "P1D", tenants=_tenants)]


def event_handlers() -> list[EventHandler]:
    events = ("resource.*", "resource_type.*", "workspace.*", "quota.*", "booking_type.*")
    return [EventHandler(HANDLER, _handle, events=events, include_private=True)]
