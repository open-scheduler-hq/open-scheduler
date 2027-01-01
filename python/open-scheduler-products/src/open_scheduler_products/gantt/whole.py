"""A Gantt plan as its page opens it: with all its tasks and links (M12 spec §4.3)."""

import uuid
from collections.abc import Callable
from typing import TypeVar

from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.service import SchedulerSession

from ..models import GanttPlanRow
from .access import PlanAccess, plan_check
from .answers import LinkOut, TaskOut, links_out, tasks_out
from .members import names_of
from .plans import PlanOut, plan_out
from .steps import takeable
from .store import load

__all__ = ["PlanDetailOut", "get_plan", "one_moment"]

T = TypeVar("T")


class PlanDetailOut(PlanOut):
    """The whole plan: its tasks, each before those below it and in the order the table shows, and its links.
    `can_undo`, `can_redo`: as in `ChangeOut`."""

    can_undo: bool
    can_redo: bool
    tasks: list[TaskOut]
    links: list[LinkOut]


def one_moment(session: SchedulerSession, plan_id: uuid.UUID, read: Callable[[Session, PlanAccess], T]) -> T:
    """What `read` finds of a plan that the caller may see, all from one moment: several statements read it, so the
    revision is looked at again after them. Where the plan changes faster than it's read, its row is locked for the
    reading."""
    for _ in range(3):
        with session.read() as s:
            access = plan_check(session, plan_id, "viewer")
            revision = access.plan.revision
            found = read(s, access)
            now = s.scalars(select(GanttPlanRow.revision).where(GanttPlanRow.id == plan_id)).first()
        if now == revision:
            return found
    with session.write() as s:
        return read(s, plan_check(session, plan_id, "viewer", lock=True))


def get_plan(session: SchedulerSession, plan_id: uuid.UUID) -> PlanDetailOut:
    """The plan with its tasks and links."""
    out, owner = one_moment(session, plan_id, lambda s, found: _whole(s, found, session.user.id))
    out.owner_name = names_of(session, [owner]).get(owner or "")  # the host may be asked, so not while reading
    return out


def _whole(s: Session, found: PlanAccess, me: str) -> tuple[PlanDetailOut, str | None]:
    """The plan as the caller sees it, and its owner's account, which isn't told to everyone."""
    state = load(s, found.plan)
    head = dict(plan_out(found.plan, found.role))
    tasks, links = tasks_out(state, state.walk()), links_out(state.links.values())
    can = takeable(s, found.plan, me, found.role)
    return PlanDetailOut.model_construct(**head, **can, tasks=tasks, links=links), found.plan.owner_id
