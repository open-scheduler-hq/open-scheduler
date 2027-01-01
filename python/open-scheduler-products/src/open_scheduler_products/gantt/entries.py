"""A Gantt plan's history for people to read (M12 spec §4.6): who changed what and when, the newest first, as codes and
values, so that each reader's page says it in their language. Dates are as in the rest of the API."""

import uuid
from collections.abc import Iterable, Iterator, Mapping, Sequence
from datetime import datetime
from typing import Any, Final, Literal, cast

from pydantic import BaseModel
from sqlalchemy import Text, or_, select
from sqlalchemy import cast as sql_cast
from sqlalchemy.orm import Session
from sqlalchemy.sql import ColumnElement

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import ValidationFailed
from open_scheduler.service import SchedulerSession
from open_scheduler.service.batches import in_batches

from ..models import GanttChangeRow, GanttTaskRow
from .access import PlanAccess
from .members import names_of
from .state import Values
from .steps import changed_something
from .units import Unit, shown, shown_last_day
from .whole import one_moment

__all__ = ["MAX_ENTRIES", "GanttHistoryPage", "list_history", "one_by_one"]

MAX_ENTRIES: Final = 100
_LISTED: Final = 50  # tasks, and links, of one entry
_NOTE: Final = 200  # characters of a note

# What a group takes from its tasks: when a task becomes one, only that is said.
_OF_A_TASK: Final = ("milestone", "milestone_at", "duration", "fixed", "unscheduled", "status", "progress", "start")
_OWN_DATES: Final = ("not_before", "not_after")

Did = Literal["added", "changed", "deleted"]


class NamedTask(BaseModel):
    """`name`: null for a task whose name the history doesn't say any more."""

    id: uuid.UUID
    name: str | None


class FieldChange(BaseModel):
    """One value. `field` of a task: as in `TaskOut`, but `parent` (a task's id and name, null: the top) for its group,
    `group` (true once it has tasks below it; what it loses or gets by that isn't listed), `start` only where the task
    is fixed or started, and for its own date `not_before` (a day or time) or, in a backward plan, `not_after`, a day
    plan's last day or a time plan's end. `deadline` is a day plan's last day, as everywhere. A `note` is cut after 200
    characters. Of a link: `type`, `lag`. Of the plan: `direction`, and `start` or, in a backward plan, `last_day` (a
    time plan: `end`)."""

    field: str
    before: Any
    after: Any


class TaskEntry(BaseModel):
    """`name`: as it was called after the change. `moved`: it was given another place, in another group (then `fields`
    has `parent`) or among its neighbours. `fields` is for changed ones."""

    id: uuid.UUID
    name: str
    change: Did
    moved: bool
    fields: list[FieldChange]


class LinkEntry(BaseModel):
    id: uuid.UUID
    source: NamedTask
    target: NamedTask
    change: Did
    fields: list[FieldChange]


class TakenBack(BaseModel):
    """`revision`: null once the history doesn't have that change any more."""

    id: uuid.UUID
    revision: int | None


class HistoryEntry(BaseModel):
    """One change. `user_name`: null for a former user. `user_id` is for the plan's managers, null for anyone else;
    `own`: the caller made it. `undoes`: what an `undo` or a `redo` took back. At most 50 tasks and 50 links are listed;
    `task_count` and `link_count` say how many the change had, also in the history of one task. What only moved with
    them, by the links, isn't counted."""

    id: uuid.UUID
    revision: int
    created_at: datetime
    kind: Literal["edit", "undo", "redo"]
    undoes: TakenBack | None
    user_id: str | None
    user_name: str | None
    own: bool
    tasks: list[TaskEntry]
    task_count: int
    links: list[LinkEntry]
    link_count: int
    plan: list[FieldChange]


class GanttHistoryPage(BaseModel):
    items: list[HistoryEntry]
    next_cursor: str | None = None


def list_history(
    session: SchedulerSession, plan_id: uuid.UUID, *, task: uuid.UUID | None, cursor: str | None, limit: int
) -> GanttHistoryPage:
    """A page of the plan's history, for anyone who sees the plan; with `task` only what happened to this one and its
    links."""
    below = _cursor(cursor) if cursor is not None else None

    def read(s: Session, access: PlanAccess) -> tuple[GanttHistoryPage, list[str | None]]:
        return _page(s, access, session.user.id, task, below, limit)

    page, users = one_moment(session, plan_id, read)
    names = names_of(session, users)  # the host may be asked, so not while reading
    for entry, user_id in zip(page.items, users, strict=True):
        entry.user_name = names.get(user_id or "")
    return page


def one_by_one(s: Session, ids: Iterable[uuid.UUID]) -> Iterator[GanttChangeRow]:
    """These changes, each let go before the next is read: one that deleted a large group is large itself."""
    for id in ids:
        row = s.get(GanttChangeRow, id)
        if row is not None:  # else it was dropped from the history just now
            yield row
            s.expunge(row)


def _cursor(value: str) -> int:
    if value.isascii() and value.isdigit() and len(value) < 10:
        return int(value)
    raise ValidationFailed([Issue("value.invalid", ("cursor",), {"reason": "cursor"})])


def _about(task: uuid.UUID) -> ColumnElement[bool]:
    """Of a change's row: the task or a link of it is in it. Searched as text, which both databases write alike: an id
    before a colon is what changed, and anywhere else it's the parent or the neighbour of something."""
    before, after = sql_cast(GanttChangeRow.before, Text), sql_cast(GanttChangeRow.after, Text)
    ends = [f'%"{end}": "{task}"%' for end in ("source_id", "target_id")]
    return or_(after.like(f'%"{task}":%'), *(side.like(end) for side in (after, before) for end in ends))


def _page(
    s: Session, access: PlanAccess, me: str, task: uuid.UUID | None, below: int | None, limit: int
) -> tuple[GanttHistoryPage, list[str | None]]:
    plan = access.plan
    query = select(GanttChangeRow.id, GanttChangeRow.revision, GanttChangeRow.undoes_id)
    query = query.where(GanttChangeRow.plan_id == plan.id, changed_something())
    if below is not None:
        query = query.where(GanttChangeRow.revision < below)
    if task is not None:
        query = query.where(_about(task))
    # One more than the page says whether there is another.
    found = s.execute(query.order_by(GanttChangeRow.revision.desc()).limit(limit + 1)).all()
    rows = found[:limit]
    following = str(rows[-1].revision) if len(found) > limit else None
    teller = _Teller(cast(Unit, plan.unit), str(task) if task is not None else None)
    taken = {row.undoes_id for row in rows if row.undoes_id is not None}
    known = select(GanttChangeRow.id, GanttChangeRow.revision).where(
        GanttChangeRow.plan_id == plan.id, GanttChangeRow.id.in_(taken)
    )
    revisions = {id: revision for id, revision in s.execute(known)}
    items: list[HistoryEntry] = []
    users: list[str | None] = []
    for row in one_by_one(s, (row.id for row in rows)):
        users.append(row.user_id)
        items.append(
            HistoryEntry.model_validate(
                {
                    "id": row.id,
                    "revision": row.revision,
                    "created_at": row.created_at,
                    "kind": row.kind,
                    "undoes": {"id": row.undoes_id, "revision": revisions.get(row.undoes_id)}
                    if row.undoes_id
                    else None,
                    "user_id": row.user_id if access.role == "manager" else None,
                    "user_name": None,
                    "own": row.user_id == me,
                    **teller.tell(row),
                }
            )
        )
    _name(s, plan.id, [row.id for row in rows], items)
    return GanttHistoryPage(items=items, next_cursor=following), users


def _name(s: Session, plan_id: uuid.UUID, changes: Sequence[uuid.UUID], items: Sequence[HistoryEntry]) -> None:
    """Names for the groups and the links' ends that the page shows: as they are now, or else as its changes last knew
    them."""
    wanted: list[NamedTask] = []
    for entry in items:
        wanted += [end for link in entry.links for end in (link.source, link.target)]
        for field in (field for task in entry.tasks for field in task.fields if field.field == "parent"):
            for side in ("before", "after"):
                if getattr(field, side) is not None:
                    named = NamedTask.model_validate(getattr(field, side))
                    setattr(field, side, named)
                    wanted.append(named)
    ids = {str(named.id) for named in wanted}
    found: dict[str, str] = {}
    for some in in_batches([uuid.UUID(id) for id in ids]):
        here = GanttTaskRow.plan_id == plan_id  # a deleted one's id may have been used in another plan since
        now = select(GanttTaskRow.id, GanttTaskRow.name).where(here, GanttTaskRow.id.in_(some))
        found |= {str(id): name for id, name in s.execute(now)}
    gone = ids - found.keys()
    for row in one_by_one(s, changes) if gone else ():  # the newest first
        for side in (row.after, row.before):
            for id in gone & side["tasks"].keys():
                if side["tasks"][id] is not None:
                    found.setdefault(id, side["tasks"][id]["name"])
        gone -= found.keys()
        if not gone:
            break
    for named in wanted:
        named.name = found.get(str(named.id))


class _Teller:
    def __init__(self, unit: Unit, only: str | None) -> None:
        self.unit: Unit = unit
        self.only = only

    def tell(self, row: GanttChangeRow) -> dict[str, Any]:
        after = row.summary["direction"]
        before = row.before["plan"]["direction"] if "plan" in row.before else after
        seated = set(row.summary["seated"])
        tasks: list[dict[str, Any]] = []
        task_count = 0
        for id in row.summary["tasks"]:  # as the table showed them
            old, new = row.before["tasks"][id], row.after["tasks"][id]
            fields: list[dict[str, Any]] = []
            # Compared as stored first, since a change may have thousands of tasks, of which few are listed.
            if old and new and any(old[name] != new[name] for name in old if name != "after_id"):
                fields = _different(self._task(old, before), self._task(new, after))
                turned = before != after and id not in row.summary["dated"]
                if (
                    turned and old["bound"] is not None and new["bound"] is not None
                ):  # the same date, now the other edge
                    fields = [each for each in fields if each["field"] not in _OWN_DATES]
            if not (fields or id in seated or not (old and new)):
                continue
            task_count += 1
            if id == self.only if self.only is not None else len(tasks) < _LISTED:
                name = (new or old)["name"]
                did = _did(old, new)
                tasks.append({"id": id, "name": name, "change": did, "moved": id in seated, "fields": fields})
        links: list[dict[str, Any]] = []
        for id in row.summary["links"]:
            old, new = row.before["links"][id], row.after["links"][id]
            ends = {end: _named((new or old)[f"{end}_id"]) for end in ("source", "target")}
            names = ("type", "lag")
            fields = _different({n: old[n] for n in names}, {n: new[n] for n in names}) if old and new else []
            if self.only is None or self.only in (ends["source"]["id"], ends["target"]["id"]):
                links.append({"id": id, **ends, "change": _did(old, new), "fields": fields})
        plan = _different(self._plan(row.before["plan"]), self._plan(row.after["plan"])) if "plan" in row.after else []
        return {
            "tasks": tasks,
            "task_count": task_count,
            "links": links[:_LISTED],
            "link_count": len(row.summary["links"]),
            "plan": plan,
        }

    def _task(self, values: Values | None, direction: str) -> dict[str, Any]:
        """A task's values as people read them."""
        if values is None:
            return {}
        unit: Unit = self.unit
        group, bound = values["duration"] is None, values["bound"]
        note, deadline = values["note"], values["deadline"]
        said: dict[str, Any] = {
            "name": values["name"],
            "note": note if len(note) <= _NOTE else f"{note[:_NOTE]}…",
            "parent": _named(values["parent_id"]) if values["parent_id"] is not None else None,
            "group": group,
            "color": values["color"],
            "parked": values["parked"],
            "deadline": shown(unit, deadline - int(unit == "day") if deadline is not None else None),
        }
        if not group:
            said |= {name: values[name] for name in _OF_A_TASK} | {"start": shown(unit, values["start"])}
            said["not_before"] = shown(unit, bound) if direction == "forward" else None
            said["not_after"] = self._last(bound) if direction == "backward" else None
        return said

    def _last(self, end: int | None) -> str | None:
        return shown_last_day(self.unit, end) if self.unit == "day" else shown(self.unit, end)

    def _plan(self, values: Values) -> dict[str, Any]:
        forward = values["direction"] == "forward"
        return {
            "direction": values["direction"],
            "start": shown(self.unit, values["anchor"]) if forward else None,
            "last_day" if self.unit == "day" else "end": None if forward else self._last(values["anchor"]),
        }


def _named(id: str) -> dict[str, Any]:
    """A task by its id; `_name` gives it its name, once it's known that the page shows it."""
    return {"id": id, "name": None}


def _did(old: Values | None, new: Values | None) -> Did:
    return "added" if old is None else "deleted" if new is None else "changed"


def _different(old: Mapping[str, Any], new: Mapping[str, Any]) -> list[dict[str, Any]]:
    both: Iterable[str] = (name for name in old if name in new)  # a group's and a task's have only some in common
    return [{"field": name, "before": old[name], "after": new[name]} for name in both if old[name] != new[name]]
