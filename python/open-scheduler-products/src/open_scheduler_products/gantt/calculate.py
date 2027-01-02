"""Finds a Gantt plan's dates (M12 spec §3.4 to §3.8): turns the plan in memory into the engine's network, and writes
back what it says, with the lengths and the progress of groups and of the plan."""

import uuid
from collections.abc import Collection

from open_scheduler.engine.network import NetLink, NetTask, Pin, Schedule, solve

from .state import PlanState, Task
from .totals import add_up
from .units import edges

__all__ = ["beyond", "calculate"]


def calculate(state: PlanState) -> None:
    """Every calculated value of `state`, its totals too. A task that was fixed or started without having stood
    anywhere, a new one say, stays where its links put it. Raises the engine's `Circle`."""
    nowhere = {task.id for task in state.tasks.values() if task.pinned and task.start is None and not task.unscheduled}
    if nowhere:
        for id, placed in _solve(state, loose=nowhere).tasks.items():
            if id in nowhere:
                task = state.tasks[id]
                task.start = placed.start - state.lead(task)
    _write(state, _solve(state))
    add_up(state)


def beyond(state: PlanState) -> Task | None:
    """A task that the calculation put before 1970 or after 2199, if there is one: the first of them in the table."""
    first, last = edges(state.unit)
    if state.start is None or state.finish is None or (state.start >= first and state.finish <= last):
        return None
    return next(
        task
        for task in state.walk()
        if not task.children
        and task.start is not None
        and task.finish is not None
        and (task.start < first or task.finish > last)
    )


def _solve(state: PlanState, loose: Collection[uuid.UUID] = ()) -> Schedule:
    tasks = [_net(state, task, loose) for task in state.tasks.values()]
    links = [NetLink(link.id, link.source.id, link.target.id, link.type, link.lag) for link in state.links.values()]
    return solve(tasks, links, direction=state.direction, anchor=state.anchor)


def _net(state: PlanState, task: Task, loose: Collection[uuid.UUID]) -> NetTask:
    """A group has no dates of its own, so it takes along only whether it's parked."""
    parent = task.parent.id if task.parent is not None else None
    if task.children:
        return NetTask(task.id, parent, 0, off=task.parked)
    off = task.parked or task.unscheduled
    pin: Pin | None = None
    if task.id not in loose:
        pin = "finished" if task.progress == 100 else "started" if task.progress else "fixed" if task.fixed else None
    start = task.start + state.lead(task) if task.start is not None else None
    return NetTask(task.id, parent, task.duration, _bound(state, task), pin, start, off)


def _bound(state: PlanState, task: Task) -> int | None:
    """The task's own date as the engine takes it. A day plan's milestone is moved to the side of its day that it stands
    on, and keeps within the plan's days: one at the end of its day can't be on the day before the plan, nor one at the
    start on the day after it."""
    forward = state.direction == "forward"
    aside = state.lead(task) if forward else state.extent(task) - state.lead(task) if task.milestone else 0
    if not aside:
        return task.bound
    within = state.anchor if task.bound is None else (max if forward else min)(task.bound, state.anchor)
    return within + aside if forward else within - aside


def _write(state: PlanState, schedule: Schedule) -> None:
    for link in state.links.values():
        link.broken = link.id in schedule.broken
    weights: dict[uuid.UUID, _Weight] = {}
    whole = _Weight()
    state.start = state.finish = None
    for task in reversed(list(state.walk())):  # each after what is below it
        placed = schedule.tasks.get(task.id)
        if task.children:
            weight = weights.get(task.id, _Weight())
            task.progress = weight.percent()
            there = [child for child in task.children if child.finish is not None]
            task.start = min((child.start for child in there if child.start is not None), default=None)
            task.finish = placed.end if placed is not None else None
            task.duration = task.finish - task.start if task.start is not None and task.finish is not None else 0
            task.held_by = task.held_link_id = None
        else:
            weight = _Weight.of(task)
            if placed is None:
                task.start = task.start if task.pinned and not task.unscheduled else None
                task.finish = task.held_by = task.held_link_id = None
            else:
                task.start, task.finish = placed.start - state.lead(task), placed.end
                held = placed.held
                assert held is not None
                task.held_by, task.held_link_id = held.by, held.link
                if held.by == "own_date" and not _own(state, task):
                    task.held_by = "plan"
        task.slack = placed.slack if placed is not None else None
        task.critical = placed is not None and placed.critical
        if not task.parked:
            above = whole if task.parent is None else weights.setdefault(task.parent.id, _Weight())
            above.add(weight)
        if task.parent is None and task.start is not None and task.finish is not None:
            state.start = task.start if state.start is None else min(state.start, task.start)
            state.finish = task.finish if state.finish is None else max(state.finish, task.finish)
    state.progress = whole.percent()


def _own(state: PlanState, task: Task) -> bool:
    """Whether a task held by a date is held by its own, not by the plan's edge that `_bound` put there for it."""
    if task.bound is None:
        return False
    return task.bound >= state.anchor if state.direction == "forward" else task.bound <= state.anchor


class _Weight:
    """What counts in a group's progress (spec §3.8): its leaves by their length or, in a group of milestones alone,
    each of them alike. Unscheduled ones count, parked ones don't."""

    __slots__ = ("gates", "gates_done", "length", "length_done")

    def __init__(self, length: int = 0, length_done: int = 0, gates: int = 0, gates_done: int = 0) -> None:
        self.length, self.length_done, self.gates, self.gates_done = length, length_done, gates, gates_done

    @classmethod
    def of(cls, task: Task) -> "_Weight":
        if task.milestone:
            return cls(gates=1, gates_done=task.progress)
        return cls(task.duration, task.duration * task.progress)

    def add(self, other: "_Weight") -> None:
        self.length += other.length
        self.length_done += other.length_done
        self.gates += other.gates
        self.gates_done += other.gates_done

    def percent(self) -> int:
        """Rounded, but 0 only where nothing is done and 100 only where all is."""
        whole, done = (self.length, self.length_done) if self.length else (self.gates, self.gates_done)
        if not done:
            return 0
        if done == 100 * whole:
            return 100
        return min(max((2 * done + whole) // (2 * whole), 1), 99)
