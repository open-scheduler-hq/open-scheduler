"""Loads a Gantt plan's tasks, links and periods into memory, finds what became different, and saves that (M12 spec
§4.3): only the rows that changed, with one statement for many.

Whoever saves has locked the plan's row (`plan_check`), and every write of a task or a link does, so what was loaded is
what is there."""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Any, Final, TypeVar, cast

from sqlalchemy import ColumnElement, Row, delete, literal, null, select, union_all, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from open_scheduler.engine.network import Direction
from open_scheduler.service.batches import in_batches
from open_scheduler.storage.db import violated

from ..models import GanttLinkRow, GanttPeriodRow, GanttPlanRow, GanttTaskRow
from .ops import IdTaken
from .settings import PlanSettings, settings_of
from .state import TASK_COLUMNS, Link, Period, PlanState, Task, TaskRow, Totals, Values, values_of
from .totals import add_up
from .units import Unit

__all__ = ["Difference", "Snapshot", "compare", "flush_new", "load", "save", "snapshot"]

_Row = TypeVar("_Row", Task, Link, Period)
_Stored = type[GanttTaskRow | GanttLinkRow | GanttPeriodRow]

GAP: Final = 1024
"""Between the positions of two neighbours, so that a task put between them changes no row but its own."""
_FAR: Final = 2**30  # half of what the column holds

# What the calculation, or a new neighbour, changes in a task nobody touched.
_CALCULATED: Final = (
    "position",
    "duration",
    "progress",
    "start",
    "finish",
    "slack",
    "critical",
    "held_by",
    "held_link_id",
)


# The task's columns that a link's own travel in, of the same types.
_LINK_AS: Final = {
    "parent_id": "source_id",
    "held_link_id": "target_id",
    "held_by": "type",
    "duration": "lag",
    "critical": "broken",
}


def _rows(s: Session, plan_id: uuid.UUID) -> tuple[list[Row[Any]], list[Row[Any]]]:
    """The plan's tasks and its links, read by one statement: between two, somebody could add a task with a link to it,
    and only the link would be seen."""
    columns: list[ColumnElement[Any]] = [getattr(GanttTaskRow, name) for name in TASK_COLUMNS]
    as_task: list[ColumnElement[Any]] = [GanttLinkRow.__table__.c.id]
    for name in TASK_COLUMNS[1:]:
        as_task.append(getattr(GanttLinkRow, _LINK_AS[name]) if name in _LINK_AS else null())
    both = union_all(
        select(*columns, literal(0).label("is_link")).where(GanttTaskRow.plan_id == plan_id),
        select(*as_task, literal(1)).where(GanttLinkRow.plan_id == plan_id),
    )
    tasks, links = list[Row[Any]](), list[Row[Any]]()
    for row in s.execute(both):
        (links if row.is_link else tasks).append(row)
    return tasks, links


def load(s: Session, plan: GanttPlanRow) -> PlanState:
    """The plan in memory; its tasks and links are from one moment. `plan` was read before them, and the periods after:
    without the plan's lock, look at its revision again."""
    state = PlanState(
        unit=cast(Unit, plan.unit),
        direction=cast(Direction, plan.direction),
        anchor=plan.anchor,
        settings=settings_of(plan.settings),
        start=plan.start,
        finish=plan.finish,
        progress=plan.progress,
    )
    rows, links = _rows(s, plan.id)
    rows.sort(key=lambda row: (row.position, row.id))
    for row in rows:
        values = dict(zip(TASK_COLUMNS, row[: len(TASK_COLUMNS)], strict=True))
        del values["parent_id"]
        state.tasks[row.id] = Task(**values)
    for row in rows:
        task = state.tasks[row.id]
        if row.parent_id is not None:
            task.parent = state.tasks[row.parent_id]
        state.siblings(task.parent).append(task)
    for row in sorted(links, key=lambda row: row.id):
        values = {ours: getattr(row, theirs) for theirs, ours in _LINK_AS.items()}
        source, target = state.tasks[values["source_id"]], state.tasks[values["target_id"]]
        link = Link(row.id, source, target, values["type"], values["lag"], values["broken"])
        state.add_link(link)
    for row in s.scalars(select(GanttPeriodRow).where(GanttPeriodRow.plan_id == plan.id)):
        state.periods[row.id] = Period(row.id, row.name, row.color, row.start, row.finish)
    add_up(state)
    return state


@dataclass(frozen=True, slots=True)
class Snapshot:
    """What a plan was before it was changed in memory."""

    tasks: Mapping[uuid.UUID, TaskRow]
    groups: frozenset[uuid.UUID]
    after: Mapping[uuid.UUID, uuid.UUID | None]  # the task above it among its siblings
    links: Mapping[uuid.UUID, tuple[dict[str, Any], bool]]  # its values, and whether it was broken
    plan: dict[str, Any]
    settings: PlanSettings
    periods: Mapping[uuid.UUID, Values]
    totals: Mapping[uuid.UUID, Totals]  # of the groups that have some


def snapshot(state: PlanState) -> Snapshot:
    return Snapshot(
        tasks={task.id: task.row() for task in state.walk()},  # each before those below it, as the history lists them
        groups=frozenset(task.id for task in state.tasks.values() if task.children),
        after=_after(state),
        links={link.id: (link.values(), link.broken) for link in state.links.values()},
        plan=_plan_values(state),
        settings=state.settings,
        periods={period.id: period.values() for period in state.periods.values()},
        totals={task.id: task.totals for task in state.tasks.values() if task.totals},
    )


def _plan_values(state: PlanState) -> dict[str, Any]:
    return {"direction": state.direction, "anchor": state.anchor}


def _after(state: PlanState) -> dict[uuid.UUID, uuid.UUID | None]:
    found: dict[uuid.UUID, uuid.UUID | None] = {}
    for siblings in (state.top, *(task.children for task in state.tasks.values())):
        if siblings:
            found[siblings[0].id] = None
            found.update((below.id, above.id) for above, below in pairwise(siblings))
    return found


@dataclass(slots=True)
class Difference:
    """What a change did. `touched` and `touched_links` are what people changed, added and deleted ones included, in
    `before` and `after` with all their values (the plan's history); the others were only moved by the calculation.
    `totalled`: the groups of which only the totals are different, which aren't stored."""

    added: list[Task] = field(default_factory=list[Task])
    changed: list[Task] = field(default_factory=list[Task])
    deleted: list[uuid.UUID] = field(default_factory=list[uuid.UUID])
    links_added: list[Link] = field(default_factory=list[Link])
    links_changed: list[Link] = field(default_factory=list[Link])
    links_deleted: list[uuid.UUID] = field(default_factory=list[uuid.UUID])
    periods_added: list[Period] = field(default_factory=list[Period])
    periods_changed: list[Period] = field(default_factory=list[Period])
    periods_deleted: list[uuid.UUID] = field(default_factory=list[uuid.UUID])
    totalled: list[Task] = field(default_factory=list[Task])
    touched: set[uuid.UUID] = field(default_factory=set[uuid.UUID])
    touched_links: set[uuid.UUID] = field(default_factory=set[uuid.UUID])
    seated: set[uuid.UUID] = field(default_factory=set[uuid.UUID])  # those that people gave another place
    before: dict[str, Any] = field(default_factory=lambda: {"tasks": {}, "links": {}})
    after: dict[str, Any] = field(default_factory=lambda: {"tasks": {}, "links": {}})


def compare(state: PlanState, was: Snapshot, moved: set[uuid.UUID]) -> Difference:
    """What became different since `was`; `moved` are the tasks that got another place in the tree. Gives those places
    their positions, and each task that a person changed its next version."""
    for siblings in (state.top, *(task.children for task in state.tasks.values())):
        _number(siblings)
    found = Difference()
    after = _after(state)
    found.seated = _seated(state, was, moved)

    def touch(id: uuid.UUID, old: dict[str, Any] | None, new: dict[str, Any] | None) -> None:
        found.touched.add(id)
        for side, values, places in ((found.before, old, was.after), (found.after, new, after)):
            above = places.get(id)
            place = {"after_id": str(above) if above is not None else None}
            side["tasks"][str(id)] = None if values is None else {**values, **place}

    for task in state.walk():
        old = was.tasks.get(task.id)
        if old is None:
            found.added.append(task)
            touch(task.id, None, values_of(task.row(), group=task.group))
            continue
        row = task.row()
        regrouped = task.group != (task.id in was.groups)
        if row == old and not regrouped and task.id not in moved:
            if task.totals != was.totals.get(task.id, {}):
                found.totalled.append(task)
            continue
        before, now = values_of(old, group=task.id in was.groups), values_of(row, group=task.group)
        if before != now or regrouped or task.id in found.seated:
            task.version += 1
            touch(task.id, before, now)
        if task.id in found.touched or row != old:
            found.changed.append(task)
        elif task.totals != was.totals.get(task.id, {}):
            found.totalled.append(task)
    for id, row in was.tasks.items():
        if id not in state.tasks:
            found.deleted.append(id)
            touch(id, values_of(row, group=id in was.groups), None)
    _compare_links(state, was, found)
    _compare_periods(state, was, found)
    if (plan := _plan_values(state)) != was.plan:
        found.before["plan"], found.after["plan"] = was.plan, plan
    if state.settings != was.settings:
        old, now = was.settings.stored(), state.settings.stored()
        if parts := [part for part in now if old[part] != now[part]]:
            found.before["settings"] = {part: old[part] for part in parts}
            found.after["settings"] = {part: now[part] for part in parts}
    return found


def _seated(state: PlanState, was: Snapshot, moved: set[uuid.UUID]) -> set[uuid.UUID]:
    """Of the `moved` tasks those whose neighbours or parent aren't the ones from before. All of them, also one that
    stands after the same task as before because both moved: without it the old order couldn't be found again."""
    if not moved:
        return set()
    before: dict[uuid.UUID | None, list[uuid.UUID]] = {}
    for id, row in was.tasks.items():
        before.setdefault(row[1], []).append(id)  # its parent
    found: set[uuid.UUID] = set()
    for parent, siblings in ((None, state.top), *((task.id, task.children) for task in state.tasks.values())):
        here = {task.id for task in siblings if task.id in moved and task.id in was.tasks}
        if here and [task.id for task in siblings] != before.get(parent):
            found |= here
    return found


def _compare_links(state: PlanState, was: Snapshot, found: Difference) -> None:
    def touch(id: uuid.UUID, old: dict[str, Any] | None, new: dict[str, Any] | None) -> None:
        found.touched_links.add(id)
        found.before["links"][str(id)], found.after["links"][str(id)] = old, new

    for link in state.links.values():
        values = link.values()
        old = was.links.get(link.id)
        if old is None:
            found.links_added.append(link)
            touch(link.id, None, values)
        elif old != (values, link.broken):
            found.links_changed.append(link)
            if old[0] != values:
                touch(link.id, old[0], values)
    for id, (values, _) in was.links.items():
        if id not in state.links:
            found.links_deleted.append(id)
            touch(id, values, None)


def _compare_periods(state: PlanState, was: Snapshot, found: Difference) -> None:
    before: dict[str, Values | None] = {}
    after: dict[str, Values | None] = {}
    for period in state.periods.values():
        values, old = period.values(), was.periods.get(period.id)
        if values != old:
            (found.periods_added if old is None else found.periods_changed).append(period)
            before[str(period.id)], after[str(period.id)] = old, values
    for id, old in was.periods.items():
        if id not in state.periods:
            found.periods_deleted.append(id)
            before[str(id)], after[str(id)] = old, None
    if after:
        found.before["periods"], found.after["periods"] = before, after


def _number(siblings: list[Task]) -> None:
    """Give the tasks with a new place a position between their neighbours'; all of them new ones where there is no
    room."""
    at = 0
    low: int | None = None
    while at < len(siblings):
        position = siblings[at].position
        if position is not None:
            low = position
            at += 1
            continue
        end = next((n for n in range(at, len(siblings)) if siblings[n].position is not None), len(siblings))
        count, high = end - at, siblings[end].position if end < len(siblings) else None
        if high is None:
            low, step = low if low is not None else 0, GAP
        elif low is None:
            low, step = high - GAP * (count + 1), GAP
        else:
            step = min((high - low) // (count + 1), GAP)
        if not step or abs(low + step * count) > _FAR or abs(low) > _FAR:
            for n, task in enumerate(siblings):
                task.position = GAP * (n + 1)
            return
        for n in range(count):
            siblings[at + n].position = low + step * (n + 1)
        at = end


def save(s: Session, plan: GanttPlanRow, state: PlanState, found: Difference) -> None:
    """Write the difference, and the plan's own dates and settings. 409 `IdTaken` for a new id that another plan or
    organization has: ids are unique in all of them."""
    _delete(s, GanttLinkRow, found.links_deleted)
    _delete(s, GanttTaskRow, found.deleted)
    touched = [task for task in found.changed if task.id in found.touched]
    _update(s, GanttTaskRow, [_columns(task, TASK_COLUMNS) for task in touched])
    others = [task for task in found.changed if task.id not in found.touched]
    _update(s, GanttTaskRow, [_columns(task, ("id", *_CALCULATED)) for task in others])
    _update(s, GanttLinkRow, [_link_columns(link) for link in found.links_changed])
    _delete(s, GanttPeriodRow, found.periods_deleted)
    _update(s, GanttPeriodRow, [{"id": period.id, **period.values()} for period in found.periods_changed])
    if "settings" in found.after:
        plan.settings = state.settings.stored()
    for name in ("direction", "anchor", "start", "finish", "progress"):
        setattr(plan, name, getattr(state, name))
    # In the order of their ids, so that two changes with the same ones wait for each other, not both for the other.
    flush_new(s, [GanttTaskRow(plan_id=plan.id, **_columns(task, TASK_COLUMNS)) for task in _by_id(found.added)])
    flush_new(s, [GanttLinkRow(plan_id=plan.id, **_link_columns(link)) for link in _by_id(found.links_added)])
    periods = _by_id(found.periods_added)
    flush_new(s, [GanttPeriodRow(id=period.id, plan_id=plan.id, **period.values()) for period in periods])


def flush_new(s: Session, rows: list[Any]) -> None:
    """Insert rows whose ids a client made; 409 `IdTaken` where one exists, whoever's it is."""
    s.add_all(rows)
    try:
        s.flush()
    except IntegrityError as error:
        name = violated(error)  # PostgreSQL's; SQLite names the column
        if name.startswith("pk_") if name is not None else str(error.orig).endswith(".id"):
            raise IdTaken from error
        raise


def _by_id(rows: list[_Row]) -> list[_Row]:
    return sorted(rows, key=lambda row: row.id)


def _columns(task: Task, names: tuple[str, ...]) -> dict[str, Any]:
    values: dict[str, Any] = dict(zip(TASK_COLUMNS, task.row(), strict=True))
    return {name: values[name] for name in names}


def _link_columns(link: Link) -> dict[str, Any]:
    return {
        "id": link.id,
        "source_id": link.source.id,
        "target_id": link.target.id,
        "type": link.type,
        "lag": link.lag,
        "broken": link.broken,
    }


def _update(s: Session, model: _Stored, rows: list[dict[str, Any]]) -> None:
    """Many rows by their ids, in one statement sent with all of them. The tenant filter doesn't reach this kind; the
    ids are those that were loaded through it."""
    if rows:
        s.execute(update(model), sorted(rows, key=lambda row: row["id"]))


def _delete(s: Session, model: _Stored, ids: list[uuid.UUID]) -> None:
    for some in in_batches(ids):
        s.execute(delete(model).where(model.id.in_(some)).execution_options(synchronize_session=False))
