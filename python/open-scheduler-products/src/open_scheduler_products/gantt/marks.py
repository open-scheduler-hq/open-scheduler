"""What the list of Gantt plans says of each beside its own row (M12 spec §5.1): its next milestone, and how many of
its tasks are late."""

import uuid
from collections.abc import Collection
from dataclasses import dataclass

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session, aliased
from sqlalchemy.sql import ColumnElement

from open_scheduler.service import SchedulerSession

from ..models import GanttMemberRow, GanttPlanRow, GanttTaskRow
from .access import GanttContext, role_from
from .units import minute_of, to_day

__all__ = ["Marks", "Next", "marks_of"]


@dataclass(frozen=True)
class Next:
    """A milestone that isn't reached yet."""

    id: uuid.UUID
    name: str
    start: int
    finish: int


@dataclass
class Marks:
    next: Next | None = None
    late: int = 0


def marks_of(
    session: SchedulerSession, s: Session, context: GanttContext, plans: Collection[uuid.UUID]
) -> dict[uuid.UUID, Marks]:
    """Of these plans, as far as the caller may see them at this moment: they were read by a statement before, and one
    may have been restricted since. Late is what isn't finished and is over or ends after its deadline; a group
    counts only by its own deadline, as its tasks are counted themselves. The pages mark the same ones (`words.ts`)."""
    if not plans:
        return {}
    found = {id: Marks() for id in plans}
    mine = and_(GanttMemberRow.plan_id == GanttPlanRow.id, GanttMemberRow.user_id == session.user.id)
    seen = (
        select(GanttPlanRow.id, GanttPlanRow.access, GanttMemberRow.role)
        .outerjoin(GanttMemberRow, mine)
        .join(GanttTaskRow, GanttTaskRow.plan_id == GanttPlanRow.id)
        .where(GanttPlanRow.id.in_(plans), GanttTaskRow.finish.is_not(None), GanttTaskRow.progress < 100)
    )
    below = aliased(GanttTaskRow)
    leaf = ~select(below.id).where(below.plan_id == GanttTaskRow.plan_id, below.parent_id == GanttTaskRow.id).exists()
    now = case((GanttPlanRow.unit == "day", to_day(context.today)), else_=minute_of(session.now()))
    # A milestone at the start of its day is on that day: a deadline the day before is missed.
    opens = and_(GanttPlanRow.unit == "day", GanttTaskRow.milestone.is_(True), GanttTaskRow.milestone_at == "start")
    ends = GanttTaskRow.finish + case((opens, 1), else_=0)
    late: ColumnElement[bool] = or_(ends > GanttTaskRow.deadline, and_(GanttTaskRow.finish <= now, leaf))
    counted = seen.add_columns(func.count()).where(late)
    counted = counted.group_by(GanttPlanRow.id, GanttPlanRow.access, GanttMemberRow.role)
    for id, access, listed, count in s.execute(counted):
        if role_from(access, listed, views=True, admin=context.admin) is not None:
            found[id].late = count
    place = func.row_number().over(
        partition_by=GanttTaskRow.plan_id, order_by=(GanttTaskRow.finish, GanttTaskRow.start, GanttTaskRow.id)
    )
    milestones = seen.add_columns(
        GanttTaskRow.id.label("task"), GanttTaskRow.name, GanttTaskRow.start, GanttTaskRow.finish, place.label("place")
    )
    first = milestones.where(GanttTaskRow.milestone.is_(True)).subquery()
    for id, access, listed, task, name, start, finish, _ in s.execute(select(first).where(first.c.place == 1)):
        if role_from(access, listed, views=True, admin=context.admin) is not None:
            found[id].next = Next(task, name, start, finish)
    return found
