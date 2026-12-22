"""Planning's context and its gates (M10 spec §7.1, §7.3).

A planner holds `booking_type.manage:project` in the plan; a workspace admin passes too. The plugin asks its own
actions (`..access`), so a route that passed may write as the plugin afterwards (spec §3.3):

- `products.planning_plan`: projects, clients, the default allocation, the reports;
- `products.planning_roles`: open roles, also for `products.people_manage_planning` in the organization (§4.1).

Both checks lock the plan's row (`osp_products_planning_plan`), so two planners' writes take turns and names stay
unique."""

import uuid
from collections import Counter
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Final
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.engine.calendars import Calendar as ResolvedCalendar
from open_scheduler.errors import Forbidden, SchedulerError
from open_scheduler.schemas import BookingTypeOut, WorkspaceOut
from open_scheduler.service import SchedulerSession
from open_scheduler.service.calendars import resolved_calendars
from open_scheduler.storage.models import Calendar
from open_scheduler.storage.tenant import OSSession
from open_scheduler.templates.week_start import first_weekday

from ..access import MANAGE_PROJECTS, PLANNING_PLAN, PLANNING_ROLES
from ..models import DirectoryRow, PlanningPlanRow

__all__ = [
    "BUDGET_ID",
    "DEFAULT_HOURS",
    "MANAGE_PROJECTS",
    "PLANNING",
    "PLAN_ACTION",
    "PROJECT_KIND",
    "PROTOTYPE_ID",
    "ROLES_ACTION",
    "ROLE_TYPE_ID",
    "PlanningContext",
    "PlanningMissing",
    "allowed",
    "day_length",
    "lock_plan",
    "plan_context",
    "plan_row",
    "planner_check",
    "planning_workspace_id",
    "read_plan_row",
    "roles_check",
    "week_start",
    "working_day",
]

PLANNING: Final = "products.planning"
PROJECT_KIND: Final = "project"
PROTOTYPE_ID: Final = "products.planning.project"
"""The external id of the plan's project prototype, which every project is copied from (spec §3.6)."""
BUDGET_ID: Final = "products.planning.budget"
"""The external id of the budget prototype: an hours quota every budget is copied from."""
ROLE_TYPE_ID: Final = "products.planning.role"
"""The external id of the Role type, whose resources are the open roles (spec §7.1)."""
PLAN_ACTION: Final = PLANNING_PLAN
ROLES_ACTION: Final = PLANNING_ROLES
DEFAULT_HOURS: Final = Decimal(8)
"""A working day's hours when the first location tells none."""


class PlanningMissing(SchedulerError):
    """Resource planning isn't added to the organization, or its project prototype is gone (deleted in Advanced)."""

    status = 409
    default_code = "products.planning_missing"


@dataclass(frozen=True)
class PlanningContext:
    """The plan as a route needs it: its workspace, its project prototype, and its weeks' first day."""

    workspace: WorkspaceOut
    prototype: BookingTypeOut
    week_start: int  # 1 Monday … 7 Sunday, as the core's utilization takes it

    @property
    def workspace_id(self) -> uuid.UUID:
        return self.workspace.id

    @property
    def zone(self) -> ZoneInfo:
        return ZoneInfo(self.workspace.time_zone)


def planning_workspace_id(session: SchedulerSession) -> uuid.UUID:
    """The plan's workspace id; 409 `products.planning_missing` without Planning."""
    found = session.products.workspace_ids().get(PLANNING)
    if found is None:
        raise PlanningMissing("Resource planning isn't added to this organization")
    return found


def week_start(session: SchedulerSession) -> int:
    """The first day of the organization's weeks, 1 Monday … 7 Sunday: its country's, the country of its first
    location's public holidays (the basics the organization gave, spec §8.1), whatever language it speaks; Monday, the
    core's default, without one (an English name says nothing of a country)."""
    with session.read() as s:
        row = s.scalars(select(DirectoryRow)).first()
        calendar = s.get(Calendar, row.first_location_id) if row is not None and row.first_location_id else None
        holidays = calendar.holidays if calendar is not None else []
        country = holidays[0].get("country") if holidays else None
        return first_weekday(f"und-{country}") + 1 if isinstance(country, str) and country else 1


def working_day(s: OSSession, calendar_id: uuid.UUID | None, day: date) -> Decimal:
    """The hours of a working day at a location (spec §7.1, the plan's hours a day), or a person's (§7.2): their
    calendar's `day_length`, inheritance resolved; 8 without a calendar."""
    calendar = resolved_calendars(s, [calendar_id]).get(calendar_id) if calendar_id is not None else None
    return day_length(calendar, day)


def day_length(calendar: ResolvedCalendar | None, day: date) -> Decimal:
    """A resolved calendar's working day: the most common length of the working days of its week in force on `day`,
    the longer on a tie; 8 without a calendar, a week or a working day."""
    if calendar is None or not calendar.weeks:
        return DEFAULT_HOURS
    in_force = calendar.weeks[0]  # sorted by their first day, the base pattern first
    for week in calendar.weeks[1:]:
        if week.valid_from is not None and week.valid_from <= day:
            in_force = week
    lengths = Counter(sum(h.end - h.start for h in hours) for hours in in_force.days)
    lengths.pop(0, None)
    if not lengths:
        return DEFAULT_HOURS
    minutes = max(lengths, key=lambda length: (lengths[length], length))
    return (Decimal(minutes) / 60).quantize(Decimal("0.0001"))


def plan_context(session: SchedulerSession) -> PlanningContext:
    """The plan for anyone who may view it (`workspace.view`: 403 or 404 otherwise, as the core answers); 409 without
    Planning or its prototype."""
    workspace = session.workspaces.get(planning_workspace_id(session))
    found = session.booking_types.list(workspace.id, external_id=PROTOTYPE_ID, limit=1).items
    if not found or not found[0].prototype or found[0].kind != PROJECT_KIND:
        raise PlanningMissing("the plan's project template is gone: add it again under Advanced")
    return PlanningContext(workspace, found[0], week_start(session))


def read_plan_row(s: Session, workspace_id: uuid.UUID) -> PlanningPlanRow | None:
    """The plan's row, if it has one, for a read: it makes nothing."""
    return s.scalars(select(PlanningPlanRow).where(PlanningPlanRow.workspace_id == workspace_id)).first()


def plan_row(s: Session, workspace_id: uuid.UUID, *, lock: bool = False) -> PlanningPlanRow:
    """The plan's row (PostgreSQL: locked `FOR UPDATE` with `lock`); made when it's missing, with 8 hours a day.
    Inside a write."""
    query = select(PlanningPlanRow).where(PlanningPlanRow.workspace_id == workspace_id)
    row = s.scalars(query.with_for_update() if lock else query).first()
    if row is None:
        row = PlanningPlanRow(workspace_id=workspace_id, hours_per_day=DEFAULT_HOURS)
        s.add(row)
        s.flush()
    return row


def lock_plan(s: Session, context: PlanningContext) -> PlanningPlanRow:
    """Lock the plan's row for the write that is running, so planning writes take turns."""
    return plan_row(s, context.workspace_id, lock=True)


def allowed(session: SchedulerSession, action: str, context: PlanningContext) -> bool:
    """Whether the caller may take one of Planning's actions: a hint for what a UI shows; each request decides."""
    try:
        session.authorize(action, context.prototype, workspace_id=context.workspace_id)
    except Forbidden:
        return False
    return True


def planner_check(session: SchedulerSession) -> PlanningContext:
    """The plan, once the caller may plan it (`booking_type.manage:project` there, or its admin); 403 otherwise. Call
    it inside `session.write()` before writing: it locks the plan's row, and `session.as_plugin()` may follow."""
    context = plan_context(session)
    session.authorize(PLAN_ACTION, context.prototype, workspace_id=context.workspace_id)
    with session.write() as s:
        lock_plan(s, context)
    return context


def roles_check(session: SchedulerSession) -> PlanningContext:
    """The plan, once the caller may arrange its open roles: a planner, or `products.people_manage_planning` in the
    organization; 403 otherwise. Call it inside `session.write()`, as `planner_check`."""
    context = plan_context(session)
    session.authorize(ROLES_ACTION, context.prototype, workspace_id=context.workspace_id)
    with session.write() as s:
        lock_plan(s, context)
    return context
