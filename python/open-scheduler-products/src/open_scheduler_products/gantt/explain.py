"""Says why a changed Gantt plan is as it is (M12 spec §4.3): which operation a fault comes from that shows only in the
whole plan, and what a person should hear of a change that was made. `apply.py` notes here what each operation did."""

import uuid
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Any, Literal

from open_scheduler.engine.fields import Issue
from open_scheduler.engine.network import Circle

from .state import Link, PlanState, Task

__all__ = ["Applied", "Kind", "Said", "ancestor_issue", "circle_issue", "group_type_issue", "notes", "range_issue"]

Path = tuple[str | int, ...]

_NAMED = 8  # tasks of a circle that are named

Kind = Literal["date", "linked", "typed", "seated", "grouped", "back"]
"""What an operation did to a task, a link or the plan: `date`, moved it or what follows from it; `linked`, added the
link; `typed`, gave the link its type; `seated`, gave the task another parent; `grouped`, gave it its first task;
`back`, gave a task its dates back that was parked or unscheduled."""


@dataclass(frozen=True, slots=True)
class Said:
    """Something a person should hear about a change that was made: a code of the plugin's texts, with its values."""

    code: str
    task: Task
    params: dict[str, Any]


@dataclass(slots=True)
class Applied:
    """What the calculation and the answer need to know of the operations. `number`: the one that is applied now."""

    moved: set[uuid.UUID] = field(default_factory=set[uuid.UUID])  # tasks with another place in the tree
    # Where a task was dropped last: the start a forward plan was asked for, or the end a backward one was.
    dropped: dict[uuid.UUID, int] = field(default_factory=dict[uuid.UUID, int])
    stayed: dict[uuid.UUID, int] = field(default_factory=dict[uuid.UUID, int])  # how many in a dragged group did
    dated: set[uuid.UUID] = field(default_factory=set[uuid.UUID])  # tasks that an operation gave an own date
    number: int = 0
    sent: dict[int, set[str]] = field(default_factory=dict[int, set[str]])  # each operation's fields
    _touched: dict[tuple[Kind, uuid.UUID | None], dict[str, tuple[int, int]]] = field(
        default_factory=dict[tuple[Kind, uuid.UUID | None], dict[str, tuple[int, int]]]
    )

    def touch(self, kind: Kind, id: uuid.UUID | None, at: str, by: int = 0) -> None:
        """This operation did `kind` to the task or link `id` (None: the plan), at its field `at`. `by`: how far a date
        or a length went."""
        self._touched.setdefault((kind, id), {})[at] = (abs(by), self.number)

    def blame(self, *touched: tuple[Kind, Iterable[uuid.UUID | None]]) -> Path:
        """The path of the operation that did one of these: the one that moved a date furthest, then the last one. So
        neither a harmless one after it nor one that happened to touch the same tasks is blamed. Where what it did there
        isn't a field it sent, the path ends at its `op`."""
        found: tuple[int, int, str] | None = None
        for kind, ids in touched:
            for id in ids:
                for at, (by, number) in self._touched.get((kind, id), {}).items():
                    if found is None or (by, number) > found[:2]:
                        found = by, number, at
        if found is None:
            return "operations", self.number, "op"
        _, number, at = found
        return "operations", number, at if at in self.sent.get(number, ()) else "op"


def circle_issue(state: PlanState, applied: Applied, circle: Circle) -> Issue:
    """What closed the circle: one of its links, a task that came into a group one of them belongs to, or one that got
    its dates back."""
    tasks = [state.tasks[id] for id in circle.ids]
    above = [_with_groups([task]) for task in tasks]
    steps: dict[uuid.UUID, list[int]] = {}
    for n, ids in enumerate(above):
        for id in ids:
            steps.setdefault(id, []).append(n)
    links: list[list[uuid.UUID]] = [[] for _ in tasks]  # from each to the next one
    seated: list[list[uuid.UUID]] = [[] for _ in tasks]
    for link in state.links.values():
        for n in steps.get(link.source.id, ()):
            after = (n + 1) % len(tasks)
            if link.target.id in above[after]:
                links[n].append(link.id)
                seated[n] += [*_between(tasks[n], link.source), *_between(tasks[after], link.target)]

    def blame(*of: int) -> Path:
        on = [id for n in of for id in links[n]]
        put = [id for n in of for id in seated[n]]
        return applied.blame(
            ("linked", on), ("typed", on), ("seated", put), ("back", {id for n in of for id in above[n]})
        )

    path = blame(*range(len(tasks)))
    first = next((n for n in range(len(tasks)) if blame(n) == path), 0)  # told from where it was closed
    tasks = tasks[first:] + tasks[:first]
    names = [task.name for task in tasks[:_NAMED]] + (["…"] if len(tasks) > _NAMED else []) + [tasks[0].name]
    return Issue("products.gantt_link_circle", path, {"names": " → ".join(names)})


def range_issue(state: PlanState, applied: Applied, task: Task) -> Issue:
    """`task` was calculated out of the years a plan may have."""
    tasks, links = _pushed_by(state, task)
    around = _with_groups(tasks)
    path = applied.blame(
        ("date", [*around, *links, *((None,) if tasks[-1].held_by == "plan" else ())]),
        ("linked", links),
        ("typed", links),
        ("seated", around),
        ("grouped", around),
        ("back", around),
    )
    return Issue("products.gantt_out_of_range", path, {"name": task.name})


def ancestor_issue(applied: Applied, link: Link) -> Issue:
    """`link` is between a task and a group it's in: it's new, or the task was put there."""
    inner, outer = (link.source, link.target) if _is_in(link.source, link.target) else (link.target, link.source)
    path = applied.blame(("linked", [link.id]), ("seated", _between(inner, outer)))
    return Issue("products.gantt_link_ancestor", path, _ends(link))


def group_type_issue(applied: Applied, link: Link) -> Issue:
    """`link` is of a type that one of its ends can't have as a group: the type is new, or the group is."""
    ends = [link.source.id, link.target.id]
    path = applied.blame(("typed", [link.id]), ("grouped", ends))
    return Issue("products.gantt_link_group_type", path, {**_ends(link), "type": link.type})


def notes(state: PlanState, applied: Applied) -> list[Said]:
    """Once the plan is calculated: how many tasks a dragged group left behind, and what was dropped where its links or
    the plan don't let it stand."""
    groups = [(state.tasks[id], count) for id, count in applied.stayed.items() if id in state.tasks]
    said = [Said("products.gantt_group_stayed", g, {"name": g.name, "count": count}) for g, count in groups]
    forward = state.direction == "forward"
    for id, edge in applied.dropped.items():
        task = state.tasks.get(id)
        if task is None or task.start is None or task.finish is None or task.pinned:
            continue
        if not (task.start > edge if forward else _last_edge(state, task) < edge):
            continue
        held = _outermost(state, task) if task.group else task
        link = state.links.get(held.held_link_id) if held.held_link_id is not None else None
        if link is not None:
            by = link.source if forward else link.target
            said.append(Said("products.gantt_held_by_link", task, {"name": task.name, "by": by.name}))
        elif held.held_by == "plan":
            said.append(Said("products.gantt_held_by_plan", task, {"name": task.name}))
    return said


def _ends(link: Link) -> dict[str, Any]:
    return {"source": link.source.name, "target": link.target.name}


def _last_edge(state: PlanState, task: Task) -> int:
    """The end that a "not after" date speaks of."""
    assert task.start is not None and task.finish is not None
    return task.start + state.extent(task) if task.milestone else task.finish


def _outermost(state: PlanState, group: Task) -> Task:
    """The task in `group` that comes first, or last in a backward plan: what holds it, holds the group."""
    leaves = [task for task in state.below([group]) if not task.children and task.finish is not None]
    if state.direction == "forward":
        return min(leaves, key=lambda t: t.start or 0)
    return max(leaves, key=lambda t: t.finish or 0)


def _between(task: Task, group: Task) -> list[uuid.UUID]:
    """The task and the groups above it, up to the one below `group`, which it's in; nothing for the task itself."""
    found: list[uuid.UUID] = []
    at: Task | None = task
    while at is not None and at is not group:
        found.append(at.id)
        at = at.parent
    return found


def _is_in(task: Task, group: Task) -> bool:
    at = task.parent
    while at is not None and at is not group:
        at = at.parent
    return at is not None


def _with_groups(tasks: Iterable[Task]) -> set[uuid.UUID]:
    """The tasks and every group above one."""
    found: set[uuid.UUID] = set()
    for task in tasks:
        at: Task | None = task
        while at is not None and at.id not in found:
            found.add(at.id)
            at = at.parent
    return found


def _pushed_by(state: PlanState, task: Task) -> tuple[list[Task], list[uuid.UUID]]:
    """The task with those whose links put it there, one after the other, and these links."""
    forward = state.direction == "forward"
    ends: Callable[[Task], int] = (lambda t: t.finish or 0) if forward else (lambda t: -(t.start or 0))
    tasks, links = [task], list[uuid.UUID]()
    while (link := state.links.get(task.held_link_id) if task.held_link_id is not None else None) is not None:
        links.append(link.id)
        task = link.source if forward else link.target
        if task.children:  # its last one, or first one, is what counts
            task = max((t for t in state.below([task]) if not t.children and t.finish is not None), key=ends)
        tasks.append(task)
    return tasks, links
