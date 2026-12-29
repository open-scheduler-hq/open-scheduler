"""Planning's open roles (M10 spec §7.1): resources of the Role type under the plan's "Open roles" group, which
planners, and those who arrange People's teams, add and remove. Each change is one write, made as the plugin after
`roles_check`: a role and its node together. A role works the first location's week (its calendar), so its hours
count as a person's do. People's sync never moves them: they aren't people, and their group is no team's."""

import uuid
from datetime import date
from typing import Annotated, Final

from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from open_scheduler.engine import ACTIVE_STATUSES
from open_scheduler.errors import NotFound, SchedulerError
from open_scheduler.schemas import (
    NodeIn,
    Number,
    ResourceIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypeOut,
    ResourceTypePatch,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key
from open_scheduler.storage.models import (
    Booking,
    BookingResource,
    BookingSeriesResource,
    Resource,
    ResourceType,
    WorkspaceNode,
)

from ..leave.presets import fold
from ..models import DirectoryRow, TeamNodeRow
from .access import PLANNING, ROLE_TYPE_ID, PlanningContext, PlanningMissing, plan_row, read_plan_row
from .capacity import hold_quotas, recount_budgets

__all__ = [
    "OPEN_ROLES",
    "NotARole",
    "RoleIn",
    "RoleInUse",
    "RoleOut",
    "RolePatch",
    "add_role",
    "change_role",
    "ensure_group",
    "give_role_type_its_week",
    "list_roles",
    "move_open_roles",
    "open_roles_node",
    "remove_role",
    "role_type",
]

OPEN_ROLES: Final = {"en": "Open roles", "de": "Offene Stellen"}
"""The group's label, in People's language ("Rolle" would be a permission role in German)."""
RoleName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
_PAGE: Final = 500


class NotARole(NotFound):
    default_code = "products.not_a_role"


class RoleInUse(SchedulerError):
    """An open role with allocations still to come stays: swap a person in first, or remove those allocations."""

    status = 409
    default_code = "products.role_in_use"


class RoleIn(BaseModel):
    """A role has no hours of its own: it works the plan's day (the Role type's default capacity, spec §7.1)."""

    model_config = ConfigDict(extra="forbid")

    name: RoleName


class RolePatch(BaseModel):
    """Left out (or null), the name stays as it is."""

    model_config = ConfigDict(extra="forbid")

    name: RoleName | None = None


class RoleOut(BaseModel):
    """An open role: its hours a day (`capacity`: the plan's day, the Role type's default, read-only), the last day
    it shows (`active_until`, set when it was removed with only past allocations), and its node in the plan's tree
    (null when an admin took it out under Advanced)."""

    id: uuid.UUID
    name: str
    capacity: Number
    active_until: date | None
    node_id: uuid.UUID | None


def role_type(session: SchedulerSession) -> ResourceTypeOut:
    """The Role type; 409 `products.planning_missing` when it's gone."""
    found = session.resource_types.list(external_id=ROLE_TYPE_ID, limit=1).items
    if not found:
        raise PlanningMissing("the plan's Role type is gone: add Resource planning again")
    return found[0]


def _language(s: Session) -> str:
    row = s.scalars(select(DirectoryRow.language)).first()
    return "de" if row == "de" else "en"


def open_roles_node(s: Session, workspace_id: uuid.UUID) -> uuid.UUID | None:
    """The plan's "Open roles" group as the plugin recorded it, while it is a group of the plan's tree. A read: it
    makes nothing."""
    row = read_plan_row(s, workspace_id)
    recorded = None if row is None else row.open_roles_node_id
    if recorded is None:
        return None
    node = s.get(WorkspaceNode, recorded)
    if node is None or node.workspace_id != workspace_id or node.resource_id is not None:
        return None
    return node.id


def ensure_group(session: SchedulerSession, s: Session, workspace_id: uuid.UUID) -> uuid.UUID:
    """The "Open roles" group, recorded in the plan's row: the recorded one; else a root group with its label (in
    either language), which an earlier write or the template made, and which isn't a team's (People's sync records
    those: a team may be called "Open roles"); else a new one, in People's language. Inside a write."""
    found = open_roles_node(s, workspace_id)
    if found is not None:
        return found
    labels = {fold(label) for label in OPEN_ROLES.values()}
    teams = set(s.scalars(select(TeamNodeRow.node_id).where(TeamNodeRow.workspace_id == workspace_id)))
    roots = [
        n
        for n in session.nodes.list(workspace_id)
        if n.resource_id is None and n.parent_id is None and n.id not in teams
    ]
    adopted = next((n.id for n in roots if n.label is not None and fold(n.label) in labels), None)
    if adopted is None:
        adopted = session.nodes.create(workspace_id, NodeIn(label=OPEN_ROLES[_language(s)])).id
    plan_row(s, workspace_id).open_roles_node_id = adopted
    s.flush()
    return adopted


def _first_location(s: Session) -> uuid.UUID | None:
    return s.scalars(select(DirectoryRow.first_location_id)).first()


def give_role_type_its_week(session: SchedulerSession) -> bool:
    """The daily check's, as the plugin: a Role type without a calendar (cleared under Advanced) gets the first
    location's again, as setup gave it (a role works the first location's week), and the budgets that count an
    allocation of an open role working the type's week are counted again from their first day, which counted it
    round the clock. Without Planning, its Role type or a first location, nothing. Whether it gave one."""
    if session.products.workspace_ids().get(PLANNING) is None:
        return False
    with session.write() as s:
        found = session.resource_types.list(external_id=ROLE_TYPE_ID, limit=1).items
        location = _first_location(s)
        if not found or found[0].calendar_id is not None or location is None:
            return False
        kind = found[0]
        roles = set(
            s.scalars(select(Resource.id).where(Resource.resource_type_id == kind.id, Resource.calendar_id.is_(None)))
        )
        hold_quotas(session, roles)  # booking writes lock quotas before resources: so does this write
        session.resource_types.update(kind.id, ResourceTypePatch(calendar_id=location))
        recount_budgets(session, roles)
        return True


def move_open_roles(session: SchedulerSession, old: uuid.UUID, new: uuid.UUID | None) -> bool:
    """A location's calendar, `old`, is going: the Role type and the open roles working it (closed ones too, which
    keep their history) work `new` from now on, the first location's (a role works the first location's week), as the
    session's user (the plugin). With Planning or without it (its Role type and open roles stay when it's removed).
    Inside a write that holds the quotas counting their allocations (`hold_quotas` with `open_roles`). Whether any
    moved."""
    with session.write() as s:
        kind = s.scalars(select(ResourceType).where(ResourceType.external_id == ROLE_TYPE_ID)).first()
        if kind is None:
            return False
        roles = list(
            s.scalars(
                select(Resource.id)
                .where(Resource.resource_type_id == kind.id, Resource.calendar_id == old)
                .order_by(Resource.id)
            )
        )
        moved = kind.calendar_id == old
        if moved:
            session.resource_types.update(kind.id, ResourceTypePatch(calendar_id=new))
        for role in roles:
            session.resources.update(role, ResourcePatch(calendar_id=new))
        return moved or bool(roles)


def _nodes_of(s: Session, workspace_id: uuid.UUID) -> dict[uuid.UUID, uuid.UUID]:
    """The plan's node of each resource in its tree, the first by position."""
    found: dict[uuid.UUID, uuid.UUID] = {}
    rows = s.execute(
        select(WorkspaceNode.resource_id, WorkspaceNode.id)
        .where(WorkspaceNode.workspace_id == workspace_id, WorkspaceNode.resource_id.is_not(None))
        .order_by(WorkspaceNode.position, WorkspaceNode.id)
    )
    for resource_id, node_id in rows:
        if resource_id is not None:
            found.setdefault(resource_id, node_id)
    return found


def _out(role: ResourceOut, nodes: dict[uuid.UUID, uuid.UUID]) -> RoleOut:
    return RoleOut(
        id=role.id, name=role.name, capacity=role.capacity, active_until=role.active_until, node_id=nodes.get(role.id)
    )


def list_roles(session: SchedulerSession, context: PlanningContext) -> list[RoleOut]:
    """Every open role, by name ignoring case and accents, then as written, then by id."""
    kind = role_type(session)
    found: list[ResourceOut] = []
    cursor: str | None = None
    while True:
        page = session.resources.list(resource_type_id=kind.id, limit=_PAGE, cursor=cursor)
        found.extend(page.items)
        cursor = page.next_cursor
        if cursor is None:
            break
    with session.read() as s:
        nodes = _nodes_of(s, context.workspace_id)
    found.sort(key=lambda role: (name_key(role.name), role.name, str(role.id)))
    return [_out(role, nodes) for role in found]


def _role(session: SchedulerSession, kind: ResourceTypeOut, role_id: uuid.UUID) -> ResourceOut:
    try:
        found = session.resources.get(role_id)
    except NotFound:
        raise NotARole("there's no such open role") from None
    if found.resource_type_id != kind.id:
        raise NotARole("there's no such open role")
    return found


def add_role(session: SchedulerSession, context: PlanningContext, data: RoleIn) -> RoleOut:
    """A new open role under the "Open roles" group (made again if an admin removed it), working the first
    location's week, as the plugin after `roles_check`."""
    kind = role_type(session)
    with session.write() as s, session.as_plugin():
        # before the location's calendar: a new person's write holds the tree and then locks every calendar
        session.nodes.hold([context.workspace_id])
        given: dict[str, object] = {}  # its capacity: the type's default, the plan's day
        if (location := _first_location(s)) is not None:
            given["calendar_id"] = location
        made = session.resources.create(
            ResourceIn.model_validate({"resource_type_id": kind.id, "name": data.name, **given})
        )
        group = ensure_group(session, s, context.workspace_id)
        node = session.nodes.create(context.workspace_id, NodeIn(parent_id=group, resource_id=made.id))
        return _out(made, {made.id: node.id})


def change_role(session: SchedulerSession, context: PlanningContext, role_id: uuid.UUID, patch: RolePatch) -> RoleOut:
    """Rename an open role, as the plugin after `roles_check`."""
    kind = role_type(session)
    with session.write() as s:
        role = _role(session, kind, role_id)
        if patch.name is not None and patch.name != role.name:
            with session.as_plugin():
                role = session.resources.update(role_id, ResourcePatch(name=patch.name))
        return _out(role, _nodes_of(s, context.workspace_id))


def _ahead(s: Session, role_id: uuid.UUID, now: object) -> int:
    """The role's allocations, active, that end after `now` (a series' occurrences among them)."""
    found = s.scalar(
        select(func.count(Booking.id))
        .join(BookingResource, BookingResource.booking_id == Booking.id)
        .where(
            BookingResource.resource_id == role_id,
            Booking.status.in_([status.value for status in ACTIVE_STATUSES]),
            Booking.end_at > now,
        )
    )
    return int(found or 0)


def _named(s: Session, role_id: uuid.UUID) -> bool:
    """Whether any booking or series names the role: the core keeps a resource they name."""
    booked = s.scalar(select(BookingResource.id).where(BookingResource.resource_id == role_id).limit(1))
    series = s.scalar(select(BookingSeriesResource.id).where(BookingSeriesResource.resource_id == role_id).limit(1))
    return booked is not None or series is not None


def remove_role(session: SchedulerSession, context: PlanningContext, role_id: uuid.UUID) -> RoleOut | None:
    """Remove an open role, as the plugin after `roles_check` (M10 spec §3.15): 409 `products.role_in_use` with how
    many allocations it has still to come; with past ones only, it's closed (shown until today, its node and history
    kept) and returned; with none, it's deleted with its nodes (None)."""
    kind = role_type(session)
    with session.write() as s:
        role = _role(session, kind, role_id)
        ahead = _ahead(s, role_id, session.now())
        if ahead:
            raise RoleInUse("the open role has allocations to come", params={"allocations": ahead})
        with session.as_plugin():
            if not _named(s, role_id):
                session.resources.delete(role_id)
                return None
            today = session.now().astimezone(context.zone).date()
            if role.active_until is None or role.active_until > today:
                role = session.resources.update(role_id, ResourcePatch(active_until=today))
        return _out(role, _nodes_of(s, context.workspace_id))
