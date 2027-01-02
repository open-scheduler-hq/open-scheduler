"""Tells of a Gantt plan's changes (M12 spec §4.7): the event `products.gantt_plan_changed`, with the plan's id and its
`revision`. A new revision means tasks or links changed; the same one again, that what the plan says of itself did, or
who is in it, or that it's gone; with `views`, only its shared views did.

Who may see a plan hears of it, and nobody else. Whoever loses it hears that once: otherwise an open chart would stay
as it was."""

import uuid
from collections.abc import Iterable, Mapping
from typing import Any, Final

from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from open_scheduler.hooks import User
from open_scheduler.plugins import EventKind
from open_scheduler.service import SchedulerSession

from ..models import GanttMemberRow, GanttPlanRow
from .access import role_from

__all__ = ["PLAN_CHANGED", "announce", "event_kind", "hears"]

PLAN_CHANGED: Final = "products.gantt_plan_changed"


def event_kind() -> EventKind:
    return EventKind(PLAN_CHANGED, hears)


def announce(
    session: SchedulerSession,
    plan: GanttPlanRow,
    *,
    closed: bool = False,
    lost: Iterable[str] = (),
    views: bool = False,
) -> None:
    """Inside the write that changed `plan`. `closed`: it was open to everyone in the product until now, so they hear
    this last time. `lost`: accounts that had a place in it, and don't see it any more; each gets an event of its own,
    which tells nobody else. `views`: nothing but its shared views changed."""
    private = plan.access != "open"
    data: dict[str, str | int | bool | None] = {"revision": plan.revision, **({"views": True} if views else {})}
    session.announce(
        PLAN_CHANGED, plan.workspace_id, plan.id, data | ({"open": True} if closed else {}), private=private
    )
    for user_id in sorted(lost):
        session.announce(PLAN_CHANGED, plan.workspace_id, plan.id, data | {"user": user_id}, private=True)


def hears(
    read: Session, user: User, permissions: frozenset[str], subject_id: uuid.UUID, data: Mapping[str, Any]
) -> bool:
    """Whether `user` may hear of the change, by the rule of `access.py`. One statement reads the plan and their place
    in it, so it never pairs an old one with a new one."""
    if "workspace.view" not in permissions:
        return False
    if "user" in data:
        return data["user"] == user.id
    if data.get("open") is True:
        return True
    mine = and_(GanttMemberRow.plan_id == GanttPlanRow.id, GanttMemberRow.user_id == user.id)
    found = read.execute(
        select(GanttPlanRow.access, GanttMemberRow.role)
        .outerjoin(GanttMemberRow, mine)
        .where(GanttPlanRow.id == subject_id)
    ).first()
    admin = bool({"tenant.admin", "workspace.admin"} & permissions)
    if found is None:
        return admin  # deleted: whoever else saw it has an event of their own, or `open`
    return role_from(found[0], found[1], views=True, admin=admin) is not None
