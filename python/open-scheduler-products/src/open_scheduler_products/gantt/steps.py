"""Which of a person's changes of a Gantt plan their next undo or redo takes back (M12 spec §4.6), as their history
says. Reads no change's values, so that every answer of a plan can say whether there is one."""

from collections.abc import Iterator
from typing import Final, TypedDict

from sqlalchemy import Text, cast, false, func, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql import ColumnElement

from ..models import GanttChangeRow, GanttPlanRow
from .access import Role
from .reverse import Kind, Step, latest

__all__ = ["Takeable", "changed_something", "next_step", "of_settings", "takeable"]

_FIRST: Final = 4  # rows read at first: the one that is looked for is mostly among them
_SOME: Final = 50


class Takeable(TypedDict):
    can_undo: bool
    can_redo: bool


def changed_something() -> ColumnElement[bool]:
    """Of a change's row. As text, since each database has its own way to look into JSON, and its own order of keys."""
    nothing = ('{"tasks": {}, "links": {}}', '{"links": {}, "tasks": {}}')
    return cast(GanttChangeRow.before, Text).not_in(nothing)


def of_settings() -> ColumnElement[bool]:
    """Of a change's row: it changed the plan's settings. One from before there were any doesn't say."""
    return func.coalesce(GanttChangeRow.summary["settings"].as_boolean(), false())


def next_step(s: Session, plan: GanttPlanRow, user_id: str, role: Role, kind: Kind) -> Step | None:
    return latest(_steps(s, plan, user_id, role), kind)


def takeable(s: Session, plan: GanttPlanRow, user_id: str, role: Role) -> Takeable:
    """`can_undo` and `can_redo` as an answer says them: there is a change to take back, not that it will succeed."""
    may = role != "viewer" and not plan.archived
    undo, redo = (may and next_step(s, plan, user_id, role, kind) is not None for kind in ("undo", "redo"))
    return {"can_undo": undo, "can_redo": redo}


def _steps(s: Session, plan: GanttPlanRow, user_id: str, role: Role) -> Iterator[Step]:
    """A person's changes of the plan, the newest first, read a few at a time. Only a manager can take back a change of
    the settings, so for one who isn't any more it counts as left out."""
    mine = (
        select(
            GanttChangeRow.revision,
            GanttChangeRow.id,
            GanttChangeRow.kind,
            GanttChangeRow.undoes_id,
            changed_something(),
            GanttChangeRow.skipped if role == "manager" else or_(GanttChangeRow.skipped, of_settings()),
        )
        .where(GanttChangeRow.plan_id == plan.id, GanttChangeRow.user_id == user_id)
        .order_by(GanttChangeRow.revision.desc())
    )
    below, size = plan.revision + 1, _FIRST
    while rows := s.execute(mine.where(GanttChangeRow.revision < below).limit(size)).all():
        for revision, id, kind, undoes_id, changed, skipped in rows:
            yield Step(id, kind, undoes_id, not changed, skipped)
            below = revision
        size = _SOME
