"""A Gantt plan's tasks, links and periods as the API answers them (M12 spec §4.3)."""

import uuid
from collections.abc import Iterable
from typing import Any, Literal

from pydantic import BaseModel

from .state import Link, Period, PlanState, Task
from .units import shown, shown_last_day

__all__ = ["LinkOut", "PeriodOut", "TaskOut", "links_out", "periods_out", "task_out", "tasks_out"]

Kind = Literal["fs", "ss", "ff", "sf"]


class TaskOut(BaseModel):
    """A task. Its dates are as the plan's: `end` is exclusive, `last_day` a day plan's. A day plan's milestone is on
    the day `start`, which is its `last_day` too; `end` is where it stands on that day: the next day for one at the
    `end` of it (`milestone_at`), the same for one at the `start`. An unscheduled or parked task has no dates, and
    neither has one in a parked group; but one that was fixed or started keeps its `start` there, for when it's back.

    `position` orders the tasks with the same `parent_id`; the numbers have gaps. `group`: it has tasks below it, from
    which its dates, `duration` and `progress` come; it has no `status`. `bound` is the task's own date: a forward
    plan's "not before", as a `start`, or a backward one's "not after", as an exclusive end, the end of its day for a
    milestone. `deadline`: the last day it should be finished on, or a time plan's time. `parked` is the task's own
    mark, not a group's above it.

    `held_by`: what holds the task where it is: the `plan`'s start or end, its `own_date`, a `link` (`held_link_id`),
    or that it is `fixed`, `started` or `finished`; null without dates, and for a group. `slack`: how far it can slip,
    in days or minutes, before the plan's end moves; null for a finished task. `critical`: not at all. `version`: what
    an operation on the task sends; it changes with what people change, not when its links move it.

    `fields`: the values of the plan's own fields, by their keys; one without a value isn't there. `totals`: what a
    group shows for its number fields, as the plan's settings say; a field of which no task in it has a value isn't
    there, and a task has none."""

    id: uuid.UUID
    parent_id: uuid.UUID | None
    position: int
    name: str
    note: str
    group: bool
    milestone: bool
    milestone_at: Literal["start", "end"]
    duration: int
    start: str | None
    end: str | None
    last_day: str | None
    bound: str | None
    fixed: bool
    unscheduled: bool
    parked: bool
    deadline: str | None
    status: str | None
    progress: int
    color: str | None
    slack: int | None
    critical: bool
    held_by: Literal["plan", "own_date", "link", "fixed", "started", "finished"] | None
    held_link_id: uuid.UUID | None
    version: int
    fields: dict[str, Any]
    totals: dict[str, int | float]


class LinkOut(BaseModel):
    """A link. `broken`: the dates don't keep it, since a task that is fixed, started or finished stands in its way."""

    id: uuid.UUID
    source_id: uuid.UUID
    target_id: uuid.UUID
    type: Kind
    lag: int
    broken: bool


class PeriodOut(BaseModel):
    """A marked period. `color`: null for the chart's own. `end` is exclusive, as everywhere; `last_day`: a day
    plan's."""

    id: uuid.UUID
    name: str
    color: str | None
    start: str
    end: str
    last_day: str | None


def task_out(state: PlanState, task: Task) -> TaskOut:
    """Without Pydantic's checks: a plan has thousands, and their values come from the plan itself."""
    unit = state.unit
    deadline = task.deadline - int(unit == "day") if task.deadline is not None else None
    return TaskOut.model_construct(
        id=task.id,
        parent_id=task.parent.id if task.parent is not None else None,
        position=task.position,
        name=task.name,
        note=task.note,
        group=task.group,
        milestone=task.milestone,
        milestone_at=task.milestone_at,
        duration=task.duration,
        start=shown(unit, task.start),
        end=shown(unit, task.finish),
        last_day=shown_last_day(unit, task.finish, task.start),
        bound=shown(unit, task.bound),
        fixed=task.fixed,
        unscheduled=task.unscheduled,
        parked=task.parked,
        deadline=shown(unit, deadline),
        status=task.status,
        progress=task.progress,
        color=task.color,
        slack=task.slack,
        critical=task.critical,
        held_by=task.held_by,
        held_link_id=task.held_link_id,
        version=task.version,
        fields=task.fields,
        totals=task.totals,
    )


def tasks_out(state: PlanState, tasks: Iterable[Task]) -> list[TaskOut]:
    return [task_out(state, task) for task in tasks]


def links_out(links: Iterable[Link]) -> list[LinkOut]:
    return [
        LinkOut.model_construct(
            id=link.id,
            source_id=link.source.id,
            target_id=link.target.id,
            type=link.type,
            lag=link.lag,
            broken=link.broken,
        )
        for link in links
    ]


def periods_out(state: PlanState, periods: Iterable[Period]) -> list[PeriodOut]:
    """In the order of their dates."""
    unit = state.unit
    return [
        PeriodOut.model_validate(
            {
                "id": period.id,
                "name": period.name,
                "color": period.color,
                "start": shown(unit, period.start),
                "end": shown(unit, period.finish),
                "last_day": shown_last_day(unit, period.finish),
            }
        )
        for period in sorted(periods, key=lambda each: (each.start, each.finish, each.name, each.id))
    ]
