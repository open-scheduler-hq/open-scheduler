"""Planning's routes under `/v1/plugins/products/planning` (M10 spec §7): the plan as its members see it, and its
projects, clients, open roles and settings, each write one transaction. Allocating uses the core's bookings API."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from open_scheduler.plugins import Session
from open_scheduler.schemas import Amount, Number
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Resource

from ..models import DirectoryRow, PlanningPlanRow
from .access import (
    PLAN_ACTION,
    ROLES_ACTION,
    PlanningContext,
    allowed,
    plan_context,
    planner_check,
    roles_check,
)
from .clients import ClientIn, ClientOut, ClientPatch, add_client, change_client, client_out, clients, remove_client
from .hours import hours_routes
from .projects import (
    ProjectIn,
    ProjectOut,
    ProjectPatch,
    change_project,
    make_project,
    projects,
    set_default_allocation,
)
from .roles import (
    RoleIn,
    RoleOut,
    RolePatch,
    add_role,
    change_role,
    list_roles,
    open_roles_node,
    remove_role,
    role_type,
)
from .swap import swap_routes

__all__ = ["PlanWorkspaceOut", "PlanningCan", "PlanningOut", "SettingsIn", "planning_routes", "planning_state"]


class PlanWorkspaceOut(BaseModel):
    """The plan's workspace: its days and times are its zone's, its weeks start on `week_start` (1 Monday … 7
    Sunday)."""

    id: uuid.UUID
    name: str
    time_zone: str
    week_start: int


class PlanningCan(BaseModel):
    """What the caller may do, a hint for what a UI shows; each request decides. `plan`: projects, clients, allocating
    and the settings; `roles`: open roles; `reports`: the reports."""

    plan: bool
    roles: bool
    reports: bool


class PlanningOut(BaseModel):
    """The plan as its members see it (M10 spec §7): its workspace, what the caller may do, its project prototype, its
    "Open roles" group, the Role and Person types, the caller's own row (null when they're nobody's account in it),
    the hours of a working day (the first location's, the open roles' capacity), the hours a day a new project's
    allocation takes, and its clients, projects and open roles."""

    workspace: PlanWorkspaceOut
    can: PlanningCan
    prototype_id: uuid.UUID
    open_roles_node_id: uuid.UUID | None
    role_type_id: uuid.UUID | None
    person_type_id: uuid.UUID | None
    own_person_id: uuid.UUID | None
    hours_per_day: Number
    default_allocation: Number | None
    clients: list[ClientOut]
    projects: list[ProjectOut]
    roles: list[RoleOut]


class SettingsIn(BaseModel):
    """`default_allocation`: the hours a day an allocation of a new project takes; projects made before keep theirs."""

    model_config = ConfigDict(extra="forbid")

    default_allocation: Annotated[Amount, Field(le=24)]


def _own_person(session: SchedulerSession, person_type_id: uuid.UUID | None) -> uuid.UUID | None:
    if person_type_id is None:
        return None
    with session.read() as s:
        return s.scalars(
            select(Resource.id).where(Resource.resource_type_id == person_type_id, Resource.user_id == session.user.id)
        ).first()


def planning_state(session: SchedulerSession, context: PlanningContext) -> PlanningOut:
    """The plan as the caller sees it."""
    planner = allowed(session, PLAN_ACTION, context)
    roles = list_roles(session, context)
    kind = role_type(session)
    with session.read() as s:
        person_type_id = s.scalars(select(DirectoryRow.person_type_id)).first()
        row = s.scalars(select(PlanningPlanRow).where(PlanningPlanRow.workspace_id == context.workspace_id)).first()
        hours = row.hours_per_day if row is not None else kind.default_capacity
        state = PlanningOut(
            workspace=PlanWorkspaceOut(
                id=context.workspace.id,
                name=context.workspace.name,
                time_zone=context.workspace.time_zone,
                week_start=context.week_start,
            ),
            can=PlanningCan(plan=planner, roles=allowed(session, ROLES_ACTION, context), reports=planner),
            prototype_id=context.prototype.id,
            open_roles_node_id=open_roles_node(s, context.workspace_id),
            role_type_id=kind.id,
            person_type_id=person_type_id,
            own_person_id=None,
            hours_per_day=hours,
            default_allocation=context.prototype.default_amount,
            clients=[client_out(c) for c in clients(s, context.workspace_id)],
            projects=projects(s, context.workspace_id),
            roles=roles,
        )
    state.own_person_id = _own_person(session, person_type_id)
    return state


def planning_routes(found: APIRouter) -> None:
    @found.get("/planning")
    def get_planning(session: Session) -> PlanningOut:
        """The plan for anyone who may view it (`workspace.view`); 409 `products.planning_missing` without Planning."""
        return planning_state(session, plan_context(session))

    @found.post("/planning/clients", status_code=201)
    def post_client(session: Session, body: ClientIn) -> ClientOut:
        """Add a client (planners); 409 `products.client_name_taken` for a name another has, ignoring case."""
        with session.write():
            return add_client(session, planner_check(session), body)

    @found.patch("/planning/clients/{client_id}")
    def patch_client(session: Session, client_id: uuid.UUID, body: ClientPatch) -> ClientOut:
        """Rename a client, which renames its projects' category, or recolor it (planners)."""
        with session.write():
            return change_client(session, planner_check(session), client_id, body)

    @found.delete("/planning/clients/{client_id}", status_code=204)
    def delete_client(session: Session, client_id: uuid.UUID) -> Response:
        """Delete a client (planners): its projects go on without one."""
        with session.write():
            remove_client(session, planner_check(session), client_id)
        return Response(status_code=204)

    @found.post("/planning/projects", status_code=201)
    def post_project(session: Session, body: ProjectIn) -> ProjectOut:
        """Make a project (planners): a copy of the plan's prototype, with its client's name as its category and its
        color unless another is given, a budget copied from the budget prototype when `budget_hours` is given, and
        its dates and status; 409 `products.project_name_taken`."""
        with session.write():
            return make_project(session, planner_check(session), body)

    @found.patch("/planning/projects/{booking_type_id}")
    def patch_project(session: Session, booking_type_id: uuid.UUID, body: ProjectPatch) -> ProjectOut:
        """Change a project (planners): name, color, client, dates, status, archived, and its budget (a number sets
        it, null removes it). There's no delete: archive it."""
        with session.write():
            return change_project(session, planner_check(session), booking_type_id, body)

    @found.post("/planning/roles", status_code=201)
    def post_role(session: Session, body: RoleIn) -> RoleOut:
        """Add an open role under "Open roles" (planners, and those who arrange People's teams)."""
        with session.write():
            return add_role(session, roles_check(session), body)

    @found.patch("/planning/roles/{role_id}")
    def patch_role(session: Session, role_id: uuid.UUID, body: RolePatch) -> RoleOut:
        """Rename an open role (its hours a day are the plan's: it has none of its own)."""
        with session.write():
            return change_role(session, roles_check(session), role_id, body)

    @found.delete("/planning/roles/{role_id}", status_code=204)
    def delete_role(session: Session, role_id: uuid.UUID) -> Response:
        """Remove an open role: 409 `products.role_in_use {allocations}` while it has allocations to come; with past
        ones only it's closed (shown until today, its history kept); with none it's deleted."""
        with session.write():
            remove_role(session, roles_check(session), role_id)
        return Response(status_code=204)

    @found.put("/planning/settings")
    def put_settings(session: Session, body: SettingsIn) -> PlanningOut:
        """The hours a day an allocation of a new project takes (planners)."""
        with session.write():
            context = planner_check(session)
            set_default_allocation(session, context, body.default_allocation)
            return planning_state(session, plan_context(session))

    # Task 2 (swap, planned hours) adds its routes here: one line each.
    swap_routes(found)
    hours_routes(found)
