"""A Gantt plan in memory while it is changed (M12 spec §4.3): its tasks as a tree and its links. No database and no
HTTP: `store.py` loads and saves it, `apply.py` changes it, `calculate.py` finds its dates.

Numbers are the plan's own, days or minutes (`units.py`). `start` and `finish` are the dates people see. A day plan's
milestone stands on a day, at its end or its start: `start` is that day, and `finish` the point it stands at, so the
next day's number for one at the end of its day."""

import uuid
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from typing import Any, Final, Literal

from open_scheduler.engine.network import Direction, LinkType

from .settings import PlanSettings, new_settings
from .units import Unit

__all__ = ["TASK_COLUMNS", "Link", "Period", "PlanState", "Task", "TaskRow", "Totals", "values_of"]

TASK_COLUMNS: Final = (
    "id",
    "parent_id",
    "position",
    "name",
    "note",
    "milestone",
    "milestone_at",
    "duration",
    "bound",
    "fixed",
    "unscheduled",
    "parked",
    "deadline",
    "status",
    "progress",
    "color",
    "shared",
    "fields",
    "version",
    "start",
    "finish",
    "slack",
    "critical",
    "held_by",
    "held_link_id",
)
"""A task as it is stored, in this order."""

TaskRow = tuple[Any, ...]
"""The values of `TASK_COLUMNS`."""

Values = dict[str, Any]
Totals = dict[str, int | float]
"""What a group or the plan shows for its number fields, by their keys."""


@dataclass(slots=True, eq=False)
class Task:
    """`bound` is the task's own date: "not before" in a forward plan, for its `start`; "not after" in a backward one,
    for its exclusive end, a milestone's being the end of its day. `position` is None until a place in the tree gets
    its number. A group's `duration`, `progress` and `totals` are calculated; the last aren't stored. `fields`, the
    values of the plan's own fields, is never changed in place: what the task was before shares it."""

    id: uuid.UUID
    name: str
    parent: "Task | None" = None
    children: "list[Task]" = field(default_factory=list["Task"])
    position: int | None = None
    note: str = ""
    milestone: bool = False
    milestone_at: Literal["start", "end"] = "end"
    duration: int = 1
    bound: int | None = None
    fixed: bool = False
    unscheduled: bool = False
    parked: bool = False
    deadline: int | None = None  # exclusive: the first number after it
    status: str | None = None
    progress: int = 0
    color: str | None = None
    shared: bool = False
    fields: dict[str, Any] = field(default_factory=dict[str, Any])
    version: int = 1
    start: int | None = None
    finish: int | None = None
    slack: int | None = None
    critical: bool = False
    held_by: str | None = None
    held_link_id: uuid.UUID | None = None
    totals: Totals = field(default_factory=Totals)

    @property
    def group(self) -> bool:
        return bool(self.children)

    @property
    def pinned(self) -> bool:
        """Whether it keeps its start, whatever its links ask (spec §3.4): fixed, started or finished."""
        return not self.children and (self.fixed or self.progress > 0)

    def row(self) -> TaskRow:
        return (
            self.id,
            self.parent.id if self.parent is not None else None,
            self.position,
            self.name,
            self.note,
            self.milestone,
            self.milestone_at,
            self.duration,
            self.bound,
            self.fixed,
            self.unscheduled,
            self.parked,
            self.deadline,
            self.status,
            self.progress,
            self.color,
            self.shared,
            self.fields,
            self.version,
            self.start,
            self.finish,
            self.slack,
            self.critical,
            self.held_by,
            self.held_link_id,
        )


@dataclass(slots=True, eq=False)
class Link:
    id: uuid.UUID
    source: Task
    target: Task
    type: LinkType = "fs"
    lag: int = 0
    broken: bool = False

    def values(self) -> Values:
        return {
            "source_id": str(self.source.id),
            "target_id": str(self.target.id),
            "type": self.type,
            "lag": self.lag,
        }


@dataclass(slots=True, eq=False)
class Period:
    """A marked period. It moves no task. `color`: None for the chart's own."""

    id: uuid.UUID
    name: str
    color: str | None
    start: int
    finish: int  # exclusive

    def values(self) -> Values:
        return {"name": self.name, "color": self.color, "start": self.start, "finish": self.finish}


@dataclass(slots=True, eq=False)
class PlanState:
    """`top` and each task's `children` are in their order. `links_at`: the links into or out of a task."""

    unit: Unit
    direction: Direction
    anchor: int
    settings: PlanSettings = field(default_factory=new_settings)
    tasks: dict[uuid.UUID, Task] = field(default_factory=dict[uuid.UUID, Task])
    top: list[Task] = field(default_factory=list[Task])
    links: dict[uuid.UUID, Link] = field(default_factory=dict[uuid.UUID, Link])
    links_at: dict[uuid.UUID, list[Link]] = field(default_factory=dict[uuid.UUID, list[Link]])
    periods: dict[uuid.UUID, Period] = field(default_factory=dict[uuid.UUID, Period])
    start: int | None = None
    finish: int | None = None
    progress: int = 0
    totals: Totals = field(default_factory=Totals)

    def siblings(self, parent: Task | None) -> list[Task]:
        """The tasks right below `parent` (None: at the top), in their order: the list itself."""
        return self.top if parent is None else parent.children

    def walk(self) -> Iterator[Task]:
        """Every task, each before what is below it, as the table shows them."""
        return self.below(self.top)

    def below(self, tasks: Iterable[Task]) -> Iterator[Task]:
        """`tasks` and everything below them, in the same order. No recursion: a tree may be 5,000 deep."""
        ahead = list(tasks)
        ahead.reverse()
        while ahead:
            task = ahead.pop()
            yield task
            ahead.extend(reversed(task.children))

    def add_link(self, link: Link) -> None:
        self.links[link.id] = link
        for task in (link.source, link.target):
            self.links_at.setdefault(task.id, []).append(link)

    def drop_link(self, link: Link) -> None:
        del self.links[link.id]
        for task in (link.source, link.target):
            self.links_at[task.id].remove(link)

    def lead(self, task: Task) -> int:
        """How far a milestone's point is after the start of its day: one day for one at the end of it."""
        return int(self.unit == "day" and task.milestone and task.milestone_at == "end")

    def extent(self, task: Task) -> int:
        """From a task's start to the exclusive end that its own "not after" date names: its duration, and for a day
        plan's milestone its whole day, on whichever side of it the milestone stands."""
        return int(self.unit == "day") if task.milestone else task.duration

    def stand(self, task: Task, start: int | None) -> None:
        """Put the task's shown dates at `start`, until the plan is calculated."""
        task.start = start
        task.finish = None if start is None else start + self.lead(task) + task.duration


_KEPT: Final = (  # what a person can change of a task, without its place in the tree
    "name",
    "note",
    "milestone",
    "milestone_at",
    "duration",
    "bound",
    "fixed",
    "unscheduled",
    "parked",
    "deadline",
    "status",
    "progress",
    "color",
    "shared",
    "fields",
)
_AT: Final[Mapping[str, int]] = {name: index for index, name in enumerate(TASK_COLUMNS)}
_KEPT_AT: Final = tuple((name, _AT[name]) for name in _KEPT)


def values_of(row: TaskRow, *, group: bool) -> Values:
    """Everything a person can change of a task stored as `row`, for the plan's history: its own values, its parent,
    and `start` where the task keeps it (fixed or started), else None. What a group gets from its tasks is None."""
    values: Values = {name: row[index] for name, index in _KEPT_AT}
    pinned = not group and bool(values["fixed"] or values["progress"])
    if group:
        values["duration"] = values["progress"] = values["status"] = None
    values["start"] = row[_AT["start"]] if pinned else None
    parent = row[_AT["parent_id"]]
    values["parent_id"] = str(parent) if parent is not None else None
    return values
