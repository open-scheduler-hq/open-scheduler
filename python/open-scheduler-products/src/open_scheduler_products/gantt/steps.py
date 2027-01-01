"""Which of a person's changes of a Gantt plan their next undo or redo takes back (M12 spec §4.6), as their history
says. Reads no change's values, so that every answer of a plan can say whether there is one."""

from collections.abc import Iterator
from typing import Final, TypedDict

from sqlalchemy import Text, cast, select
from sqlalchemy.orm import Session
from sqlalchemy.sql import ColumnElement

from ..models import GanttChangeRow, GanttPlanRow
from .access import Role
from .reverse import Kind, Step, latest

__all__ = ["Takeable", "changed_something", "next_step", "takeable"]

_FIRST: Final = 4  # rows read at first: the one that is looked for is mostly among them
_SOME: Final = 50


class Takeable(TypedDict):
    can_undo: bool
    can_redo: bool


def changed_something() -> ColumnElement[bool]:
    """Of a change's row. As text, since each database has its own way to look into JSON, and its own order of keys."""
    nothing = ('{"tasks": {}, "links": {}}', '{"links": {}, "tasks": {}}')
    return cast(GanttChangeRow.before, Text).not_in(nothing)


def next_step(s: Session, plan: GanttPlanRow, user_id: str, kind: Kind) -> Step | None:
    return latest(_steps(s, plan, user_id), kind)


def takeable(s: Session, plan: GanttPlanRow, user_id: str, role: Role) -> Takeable:
    """`can_undo` and `can_redo` as an answer says them: there is a change to take back, not that it will succeed."""
    may = role != "viewer" and not plan.archived
    undo, redo = (may and next_step(s, plan, user_id, kind) is not None for kind in ("undo", "redo"))
    return {"can_undo": undo, "can_redo": redo}


def _steps(s: Session, plan: GanttPlanRow, user_id: str) -> Iterator[Step]:
    """A person's changes of the plan, the newest first, read a few at a time."""
    mine = (
        select(
            GanttChangeRow.revision,
            GanttChangeRow.id,
            GanttChangeRow.kind,
            GanttChangeRow.undoes_id,
            changed_something(),
            GanttChangeRow.skipped,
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
