"""Who may see and change a Gantt plan (M12 spec §5.2): `plan_role` and `plan_check` are the only way to one.

The product comes first: an account that may not open it gets the core's 403 for any plan, there or not, before a plan
is looked for. In the product, a plan the caller has no role in is the same 404 `products.not_a_gantt_plan` as one that
isn't there and as another organization's. A role too low for a change is a 403: who gets it sees the plan anyway.

A change locks the plan's row, so the changes of one plan take turns. The role is asked before the lock, so nobody
waits for a plan they don't see (the wait would tell them it's there), and again after it: it may have been taken
meanwhile."""

import uuid
from dataclasses import dataclass
from datetime import date
from typing import Final, Literal
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.errors import Forbidden, NotFound, SchedulerError
from open_scheduler.schemas import WorkspaceOut
from open_scheduler.service import SchedulerSession

from ..access import GANTT_ADMIN, GANTT_NEW
from ..models import GanttMemberRow, GanttPlanRow

__all__ = [
    "GANTT",
    "GanttContext",
    "GanttMissing",
    "NotAPlan",
    "PlanAccess",
    "PlanNotAllowed",
    "Role",
    "gantt_context",
    "may_make",
    "plan_check",
    "plan_role",
    "role_for",
    "role_from",
]

GANTT: Final = "products.gantt"

Role = Literal["manager", "editor", "viewer"]
_RANK: Final[dict[Role, int]] = {"viewer": 1, "editor": 2, "manager": 3}


class GanttMissing(SchedulerError):
    """Gantt plans aren't added to the organization."""

    status = 409
    default_code = "products.gantt_missing"


class NotAPlan(NotFound):
    """No such plan, as far as the caller may know. It never carries a name."""

    default_code = "products.not_a_gantt_plan"


class PlanNotAllowed(Forbidden):
    """The caller sees the plan, but their role in it is too low."""

    default_code = "products.gantt_not_allowed"


@dataclass(frozen=True)
class GanttContext:
    """The product as a route needs it: its workspace, and whether the caller is its admin."""

    workspace: WorkspaceOut
    admin: bool
    today: date  # the organization's, not UTC's

    @property
    def workspace_id(self) -> uuid.UUID:
        return self.workspace.id


@dataclass(frozen=True)
class PlanAccess:
    """A plan that was checked, and the caller's role in it."""

    plan: GanttPlanRow
    role: Role
    context: GanttContext


def _allowed(session: SchedulerSession, action: str, workspace_id: uuid.UUID) -> bool:
    try:
        session.authorize(action, workspace_id=workspace_id)
    except Forbidden:
        return False
    return True


def gantt_context(session: SchedulerSession) -> GanttContext:
    """The product for anyone who may open it (`workspace.view`: 403 otherwise, as the core answers); 409
    `products.gantt_missing` where it isn't added."""
    found = session.products.workspace_ids().get(GANTT)
    if found is None:
        raise GanttMissing("Gantt plans aren't added to this organization")
    workspace = session.workspaces.get(found)
    return GanttContext(
        workspace=workspace,
        admin=_allowed(session, GANTT_ADMIN, found),
        today=session.now().astimezone(ZoneInfo(workspace.time_zone)).date(),
    )


def may_make(session: SchedulerSession, context: GanttContext) -> bool:
    """Whether the caller may make plans: a hint for what a UI shows; `make_plan` decides."""
    return _allowed(session, GANTT_NEW, context.workspace_id)


def role_from(access: str, listed: str | None, *, views: bool, admin: bool) -> Role | None:
    """The rule itself: without the product, nobody; its admins manage every plan; then the plan's own list; an open
    plan is there to look at for everyone in the product. Anything but "open" counts as restricted."""
    if not views:
        return None
    if admin:
        return "manager"
    if listed in _RANK:
        return listed
    return "viewer" if access == "open" else None


def role_for(s: Session, plan: GanttPlanRow, user_id: str, *, views: bool, admin: bool) -> Role | None:
    """`role_from` for an account, whose place in the plan it reads: for whoever isn't the session's user, such as a
    viewer of the live stream. `views`: may they open the product; `admin`: are they its admin."""
    mine = select(GanttMemberRow.role).where(GanttMemberRow.plan_id == plan.id, GanttMemberRow.user_id == user_id)
    return role_from(plan.access, s.scalars(mine).first(), views=views, admin=admin)


def plan_role(s: Session, session: SchedulerSession, plan: GanttPlanRow) -> Role | None:
    """The caller's role in the plan; None: to them it isn't there."""
    try:
        session.workspaces.get(plan.workspace_id)
    except (Forbidden, NotFound):
        return None
    admin = _allowed(session, GANTT_ADMIN, plan.workspace_id)
    return role_for(s, plan, session.user.id, views=True, admin=admin)


def plan_check(session: SchedulerSession, plan_id: uuid.UUID, need: Role, *, lock: bool = False) -> PlanAccess:
    """The plan, once the caller's role in it is at least `need`: 404 `products.not_a_gantt_plan` when it isn't there
    for them, 403 `products.gantt_not_allowed` for a lower role. Call it inside `session.read()` or, with `lock`,
    inside the `session.write()` that changes the plan: the plan's row stays locked until that write ends. After the
    wait for the lock, the plan and the caller's own role in it are read again. What the product's roles give them
    isn't: the library reads role assignments once an operation, so an admin's or a member's role taken away during
    the wait still counts for this one request."""
    context = gantt_context(session)
    with session.write() if lock else session.read() as s:
        query = select(GanttPlanRow).where(
            GanttPlanRow.id == plan_id, GanttPlanRow.workspace_id == context.workspace_id
        )
        found = _checked(s, session, context, s.scalars(query).first(), need)
        if lock:
            locked = query.with_for_update().execution_options(populate_existing=True)
            found = _checked(s, session, context, s.scalars(locked).first(), need)
        return found


def _checked(
    s: Session, session: SchedulerSession, context: GanttContext, plan: GanttPlanRow | None, need: Role
) -> PlanAccess:
    role = role_for(s, plan, session.user.id, views=True, admin=context.admin) if plan is not None else None
    if plan is None or role is None:
        raise NotAPlan("there's no such plan")
    if _RANK[role] < _RANK[need]:
        raise PlanNotAllowed(f"a plan's {need} may do this, and the caller is its {role}")
    return PlanAccess(plan, role, context)
