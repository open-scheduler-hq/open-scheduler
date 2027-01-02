"""Applies a change's operations to a Gantt plan in memory (M12 spec §3.5, §4.3): each to what those before it left.
What they set is what people decide; the dates that follow from it are `calculate.py`'s.

An operation that starts from a date (a drag of a group, a new end, a task that is fixed or started where it stands)
takes the one from before the change, which is what the client saw. So a change's answer doesn't hang on the order of
its operations, and a plan is calculated once however many there are.

One operation at fault doesn't hide the next: all are tried, and each that can't be is named. What hangs on a new task
or link that was refused is passed over."""

import json
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from typing import Any, Final, Literal

from open_scheduler.engine.fields import FieldType, Issue
from open_scheduler.errors import ValidationFailed

from .explain import Applied, Kind, ancestor_issue, group_type_issue
from .ops import (
    MAX_LINKS,
    MAX_NOTES,
    MAX_PERIODS,
    MAX_TASKS,
    GroupCopy,
    IdTaken,
    LinkAdd,
    LinkChange,
    LinkDelete,
    Operation,
    PeriodAdd,
    PeriodChange,
    PeriodDelete,
    PlanChange,
    TaskAdd,
    TaskChange,
    TaskDelete,
    TaskMove,
    TaskPlace,
)
from .refit import categories_of, first_status
from .settings import Category, FieldTypes
from .standing import Standing
from .state import Link, Period, PlanState, Task
from .units import STEP, edges, number_of

__all__ = ["Applied", "apply", "check_whole", "outdated", "over_limits", "settle"]

# A task's values that change its length, or what holds it.
_HOLDS: Final = ("duration", "milestone", "milestone_at", "fixed", "progress", "status")
# What a group gets from its tasks, so nobody sets it.
_OF_ITS_TASKS: Final = ("duration", "fixed", "progress", "status", "milestone", "milestone_at", "unscheduled")


class _Refused(Exception):
    """This operation can't be: at its `field`, with the issue's code."""

    def __init__(self, at: str, code: str, **params: Any) -> None:
        super().__init__(code)
        self.at = at
        self.code = code if "." in code else f"products.gantt_{code}"
        self.params = params


class _PassedOver(Exception):
    """This operation hangs on a new task or link that was refused."""


def over_limits(state: PlanState) -> list[tuple[str, str, int]]:
    """What the plan has too much of: of which kind, the fault's code, and the most it can have."""
    counted = (
        ("task", "plan_full", len(state.tasks), MAX_TASKS),
        ("link", "too_many_links", len(state.links), MAX_LINKS),
        ("note", "notes_full", _written(state), MAX_NOTES),
        ("period", "too_many_periods", len(state.periods), MAX_PERIODS),
    )
    return [(kind, f"products.gantt_{code}", most) for kind, code, count, most in counted if count > most]


def _written(state: PlanState) -> int:
    """The characters of the notes, and of the own fields whose values have no length of their own."""
    count = sum(len(task.note) for task in state.tasks.values())
    if keys := _texts(state):
        count += sum(_length(task, keys) for task in state.tasks.values() if task.fields)
    return count


def _texts(state: PlanState) -> list[str]:
    bounded = (FieldType.NUMBER, FieldType.BOOLEAN, FieldType.DATE)
    return [each.key for each in state.settings.fields if each.type not in bounded]


def _length(task: Task, keys: Sequence[str]) -> int:
    values = [value for key in keys if (value := task.fields.get(key)) is not None]
    return sum(len(value) if isinstance(value, str) else len(json.dumps(value)) for value in values)


def outdated(state: PlanState, operations: Sequence[Operation]) -> list[Task]:
    """The tasks that somebody changed since the client saw them, each once."""
    found: dict[uuid.UUID, Task] = {}
    for operation in operations:
        if isinstance(operation, TaskChange | TaskPlace | TaskMove | TaskDelete):
            task = state.tasks.get(operation.id)
            if task is not None and task.version != operation.version:
                found[task.id] = task
    return list(found.values())


def apply(state: PlanState, operations: Sequence[Operation], types: FieldTypes | None = None) -> Applied:
    """Apply them all to `state`, which is of no use any more after a refusal: 422 `ValidationFailed` with every
    operation at fault, or 409 `IdTaken`. `types`: what the values of own fields are checked with."""
    work = _Work(state, types)
    issues: list[Issue] = []
    for n, operation in enumerate(operations):
        work.applied.number = n
        work.applied.sent[n] = operation.model_fields_set
        try:
            work.run(operation)
        except _PassedOver:
            work.refused.add(_about(operation))
        except _Refused as refused:
            work.refused.add(_about(operation))
            issues.append(Issue(refused.code, ("operations", n, refused.at), refused.params))
        except ValidationFailed as error:  # a date that is none
            work.refused.add(_about(operation))
            issues.extend(error.issues)
    if not issues:
        issues = work.check()
    if issues:
        raise ValidationFailed(issues)
    return work.applied


def _about(operation: Operation) -> uuid.UUID | None:
    """The task, link or period that isn't there when the operation is refused."""
    return operation.new_id if isinstance(operation, GroupCopy) else getattr(operation, "id", None)


def check_whole(state: PlanState) -> None:
    """What only the whole plan shows, the limits and the links its tree allows, for one that was changed otherwise than
    by operations: an undo (`reverse.py`)."""
    work = _Work(state)
    work.added_last = {"task": (0, "id"), "link": (0, "id")}
    if issues := work.check():
        raise ValidationFailed(issues)


def settle(state: PlanState, task: Task) -> None:
    """`task` got its first task, or lost its last, otherwise than by an operation."""
    work = _Work(state)
    if task.group:
        work.becomes_group(task)
    else:
        work.becomes_task(task)


class _Work:
    def __init__(self, state: PlanState, types: FieldTypes | None = None) -> None:
        self.state = state
        self.types = types or FieldTypes()
        self.numbers = state.settings.numbers()
        self.texts = _texts(state)
        self.categories = categories_of(state.settings.statuses)
        self.applied = Applied()
        self.before = frozenset(state.tasks)
        self.links_before = frozenset(state.links)
        self.periods_before = frozenset(state.periods)
        self.pairs = {(link.source.id, link.target.id) for link in state.links.values()}
        self.refused: set[uuid.UUID | None] = set()
        self.added_last: dict[str, tuple[int, str]] = {}  # of each kind, by which operation and at which field
        self.step = 1 if state.unit == "day" else STEP
        first, last = edges(state.unit)
        self.edges = first, last
        self.led: dict[
            uuid.UUID, list[tuple[Task, bool]]
        ] = {}  # `_led` of groups, while tree and links stay as they are
        self._do: dict[type[Any], Callable[[Any], None]] = {
            TaskAdd: self.add,
            TaskChange: self.change,
            TaskPlace: self.place,
            TaskMove: self.move,
            TaskDelete: self.delete,
            GroupCopy: self.copy,
            LinkAdd: self.link,
            LinkChange: self.change_link,
            LinkDelete: self.delete_link,
            PeriodAdd: self.add_period,
            PeriodChange: self.change_period,
            PeriodDelete: self.delete_period,
            PlanChange: self.change_plan,
        }

    def run(self, operation: Operation) -> None:
        self._do[type(operation)](operation)

    # --- helpers ------------------------------------------------------------------------------------------------------

    def touch(self, kind: Kind, at: Task | Link | None, field: str, by: int = 0) -> None:
        self.applied.touch(kind, at.id if at is not None else None, field, by)

    def task(self, id: uuid.UUID, at: str = "id") -> Task:
        found = self.state.tasks.get(id)
        if found is None:
            if id in self.refused:
                raise _PassedOver
            raise _Refused(at, "task_gone")
        return found

    def date(self, text: str, at: str, *, end: bool = False) -> int:
        return number_of(self.state.unit, text, path=("operations", self.applied.number, at), end=end)

    def deadline(self, text: str) -> int:
        """A day plan's has that day included."""
        return self.date(text, "deadline") + int(self.state.unit == "day")

    def length(self, value: int, at: str = "duration", *, least: int | None = None) -> int:
        """A length or, with `least`, a lag in the plan's steps and not longer than all the years a plan may have."""
        most = self.edges[1] - self.edges[0]
        least = self.step if least is None else least
        if not least <= value <= most:
            raise _Refused(at, "value.invalid", reason="range", min=least, max=most)
        if value % self.step:
            raise _Refused(at, "value.invalid", reason="time_step", minutes=STEP)
        return value

    def own_date(self, task: Task, bound: int, at: str) -> None:
        first, last = self.edges
        if not first <= bound <= last:
            raise _Refused(at, "out_of_range", name=task.name)
        task.bound = bound
        self.applied.dated.add(task.id)

    def status_for(self, progress: int) -> str | None:
        """The plan's first status that fits a progress."""
        wanted: tuple[Category, ...] = ("done",) if progress == 100 else ("doing", "todo") if progress else ("todo",)
        return first_status(self.state.settings.statuses, *wanted)

    def category(self, key: str | None) -> Category | None:
        return self.categories.get(key or "")

    def becomes_group(self, task: Task) -> None:
        """Its first child came: what a group takes from its tasks isn't its own any more (spec §3.2)."""
        self.no_date(task)
        task.status = None
        task.fixed = task.unscheduled = task.milestone = False
        if self.numbers & task.fields.keys():
            task.fields = {key: value for key, value in task.fields.items() if key not in self.numbers}

    def becomes_task(self, task: Task) -> None:
        """Its last child went: it stands where the group stood."""
        if task.start is None or task.finish is None:
            task.duration, task.unscheduled = self.step, True
        else:
            task.duration = max(task.finish - task.start, self.step)
            task.bound = task.start if self.state.direction == "forward" else task.start + task.duration
        task.status = self.status_for(task.progress)

    def seat(self, operation: TaskAdd | TaskMove, parent: Task | None) -> int:
        """Where among `parent`'s tasks the operation wants its task."""
        siblings = self.state.siblings(parent)
        if "after_id" not in operation.model_fields_set:
            return len(siblings)
        if operation.after_id is None:
            return 0
        after = self.state.tasks.get(operation.after_id)
        if after is None and operation.after_id in self.refused:
            raise _PassedOver
        if after is None or after.parent is not parent or after.id == operation.id:
            raise _Refused("after_id", "place_gone")
        return siblings.index(after) + 1

    # --- tasks --------------------------------------------------------------------------------------------------------

    def add(self, op: TaskAdd) -> None:
        if op.id in self.before or op.id in self.state.tasks:
            raise IdTaken
        parent = self.task(op.parent_id, "parent_id") if op.parent_id is not None else None
        seat = self.seat(op, parent)
        task = Task(id=op.id, name=op.name, parent=parent, milestone=op.milestone, color=op.color)
        task.duration = 0 if op.milestone else self.step
        if op.duration is not None:
            self._set_length(task, op.duration)
        task.status = self.status_for(0)
        self._progress(task, op)
        if op.deadline is not None:
            task.deadline = self.deadline(op.deadline)
        start, end = self._dates(op)
        if op.unscheduled and (start is not None or end is not None):
            raise _Refused("start" if start is not None else "end", "value.invalid", reason="unscheduled")
        if start is not None or end is not None:
            self._put_at(task, op, start, end)
        task.unscheduled = op.unscheduled
        if op.fields:
            self.give(task, op.fields)
        self.touch("date", task, "duration" if start is None or end is None else "end", task.duration)
        self.put(task, parent, seat)
        self.state.tasks[task.id] = task
        self.added_last["task"] = self.applied.number, "id"

    def put(self, task: Task, parent: Task | None, seat: int) -> None:
        """Into another parent's tasks."""
        self.led.clear()
        if parent is not None and not parent.children:
            self.becomes_group(parent)
            self.touch("grouped", parent, "parent_id")
        self.state.siblings(parent).insert(seat, task)
        task.parent = parent
        self.touch("seated", task, "parent_id")

    def give(self, task: Task, given: Mapping[str, Any]) -> None:
        """Values of the plan's own fields; each that can't be is named."""
        was = _length(task, self.texts)
        of_its_tasks = [key for key in given if key in self.numbers and given[key] is not None] if task.group else []
        issues = [Issue("products.gantt_of_its_tasks", ("fields", key), {"name": task.name}) for key in of_its_tasks]
        own = {key: value for key, value in given.items() if key not in of_its_tasks}
        task.fields, wrong = self.types.given(self.state.settings.fields, task.fields, own)
        if issues := [*issues, *wrong]:
            at = ("operations", self.applied.number)
            raise ValidationFailed([Issue(issue.code, (*at, *issue.path), issue.params) for issue in issues])
        if _length(task, self.texts) > was:
            self.added_last["note"] = self.applied.number, "fields"

    def change(self, op: TaskChange) -> None:
        task = self.task(op.id)
        said = {name for name in op.model_fields_set if getattr(op, name) is not None}
        if task.group:
            for name in _OF_ITS_TASKS:
                if name in said:
                    raise _Refused(name, "of_its_tasks", name=task.name)
        if op.fixed and op.unscheduled:
            raise _Refused("fixed", "value.invalid", reason="unscheduled")
        was = task.duration
        stood = {name: getattr(task, name) for name in (*_HOLDS, "parked", "unscheduled")}
        if op.note is not None and len(op.note) > len(task.note):
            self.added_last["note"] = self.applied.number, "note"
        for name in ("name", "note", "parked"):
            if name in said:
                setattr(task, name, getattr(op, name))
        if "color" in op.model_fields_set:
            task.color = op.color
        if "deadline" in op.model_fields_set:
            task.deadline = self.deadline(op.deadline) if op.deadline is not None else None
        if op.fields:
            self.give(task, op.fields)
        self._shape(task, op)
        self._progress(task, op)
        if op.unscheduled:
            task.unscheduled, task.fixed = True, False
            self.no_date(task)
            self.state.stand(task, None)
        elif op.unscheduled is False:
            task.unscheduled = False
        if op.fixed is not None:
            task.fixed = op.fixed
        if said & {"parked", "unscheduled"}:
            self.led.clear()
        for name in ("parked", "unscheduled"):  # it may come back into a circle
            if getattr(op, name) is False and stood[name]:
                self.touch("back", task, name)
        for name in _HOLDS:
            if name in said and getattr(task, name) != stood[name]:  # its length, or what holds it
                self.touch("date", task, name, task.duration - was)

    def _shape(self, task: Task, op: TaskChange) -> None:
        """Milestone or not, on which side of its day, and the length."""
        if op.milestone is not None and op.milestone != task.milestone:
            task.milestone = op.milestone
            task.duration = 0 if op.milestone else self.step
        if op.milestone_at is not None:
            task.milestone_at = op.milestone_at
        if op.duration is not None:
            if not task.milestone:
                task.duration = self.length(op.duration)
            elif op.duration:
                raise _Refused("duration", "milestone_length", name=task.name)
        self.state.stand(task, task.start if task.finish is not None or task.pinned else None)

    def _progress(self, task: Task, op: TaskAdd | TaskChange) -> None:
        """Progress and status keep step (spec §3.8)."""
        if op.status is not None and self.category(op.status) is None:
            raise _Refused("status", "status_unknown")
        progress, done = op.progress, self.category(op.status) == "done"
        if task.milestone:
            if progress is not None and progress not in (0, 100):
                raise _Refused("progress", "milestone_progress", name=task.name)
            if progress is None and task.progress not in (0, 100):  # it was a task until now
                task.progress = 0
        if op.status is not None:
            if progress is not None and done != (progress == 100):
                raise _Refused("progress", "status_progress")
            task.status = op.status
            if progress is None:
                progress = 100 if done else 0 if task.progress == 100 else task.progress
        elif progress is not None and (progress == 100) != (self.category(task.status) == "done"):
            task.status = self.status_for(progress)
        if progress is not None:
            task.progress = progress

    def place(self, op: TaskPlace) -> None:
        task = self.task(op.id)
        given = op.model_fields_set
        if op.start is None and op.end is None and op.duration is None and "start" not in given:
            raise _Refused("start", "value.invalid", reason="required")
        start, end = self._dates(op)
        if task.group:
            self._drag_group(task, op, start, end)
            return
        if start is None and "start" in given:
            if end is not None:
                raise _Refused("end", "value.invalid", reason="no_start")
            if op.duration is not None:
                self._set_length(task, op.duration)
            held = task.bound, task.fixed
            self.no_date(task)
            if not task.progress:
                task.fixed = False
            if (task.bound, task.fixed) != held:
                self.touch("date", task, "start")
            return
        if start is None and end is None:
            assert op.duration is not None
            self._set_length(task, op.duration)
            return
        self._put_at(task, op, start, end)

    def _dates(self, op: TaskAdd | TaskPlace) -> tuple[int | None, int | None]:
        """Its `start` and `end`."""
        if None not in (op.start, op.end, op.duration):
            raise _Refused("duration", "value.invalid", reason="too_many")
        start = self.date(op.start, "start") if op.start is not None else None
        return start, self.date(op.end, "end", end=True) if op.end is not None else None

    def _put_at(self, task: Task, op: TaskAdd | TaskPlace, start: int | None, end: int | None) -> None:
        """Where the operation says, by one of these at least."""
        if task.milestone:
            self._place_milestone(task, op, start, end)
            return
        duration = self.length(op.duration) if op.duration is not None else task.duration
        if end is not None:
            if start is None and op.duration is None and task.start is not None:
                start = task.start  # a new end: it starts where it did
            if start is None:
                start = end - duration
            elif end - start < self.step:
                raise _Refused("end", "ends_before_start")
            else:
                duration = end - start
        assert start is not None
        resized = task.finish is not None and (duration != task.duration or op.start is None)
        at = "start" if op.start is not None else "end"
        length_at = "duration" if op.duration is not None else "end" if op.end is not None else at
        self._stand_at(task, start, duration, at, resized=resized, length_at=length_at)

    def _set_length(self, task: Task, duration: int) -> None:
        if task.milestone:
            if duration:
                raise _Refused("duration", "milestone_length", name=task.name)
            return
        was, task.duration = task.duration, self.length(duration)
        if task.duration != was:
            self.touch("date", task, "duration", task.duration - was)
        self.state.stand(task, task.start if task.finish is not None or task.pinned else None)

    def _place_milestone(self, task: Task, op: TaskAdd | TaskPlace, start: int | None, end: int | None) -> None:
        if op.duration:
            raise _Refused("duration", "milestone_length", name=task.name)
        lead = self.state.lead(task)
        if start is None:
            assert end is not None
            start = end - lead
        elif end is not None and end != start + lead:
            raise _Refused("end", "milestone_length", name=task.name)
        self._stand_at(task, start, 0, "start" if op.start is not None else "end", resized=False)

    def _stand_at(
        self, task: Task, start: int, duration: int, at: str, *, resized: bool, length_at: str = "duration"
    ) -> None:
        """Put a task at `start` with this length, which sets its own date, or its start if it keeps that. An edge that
        a new length leaves where it was isn't a date the person chose. `at` and `length_at`: the operation's fields
        that the start and the length come from."""
        was = task.start, task.finish
        stood = task.start, task.duration, task.unscheduled, task.bound
        if task.unscheduled:
            self.led.clear()
        task.duration, task.unscheduled = duration, False
        self.state.stand(task, start)
        edge = start if self.state.direction == "forward" else start + self.state.extent(task)
        if not (resized and edge == was[0 if self.state.direction == "forward" else 1]):
            self.own_date(task, edge, at)  # a fixed task's too: it stays there once it isn't fixed any more
            self.applied.dropped[task.id] = edge
        if (task.start, task.duration, task.unscheduled, task.bound) == stood:
            return
        far = {at: abs(start - (was[0] if was[0] is not None else self.state.anchor))}
        if duration != stood[1]:
            far[length_at] = max(far.get(length_at, 0), abs(duration - stood[1]))
        for field, by in far.items():
            self.touch("date", task, field, by)
        if stood[2]:
            self.touch("back", task, at)

    def no_date(self, task: Task) -> None:
        task.bound = None
        self.applied.dropped.pop(task.id, None)

    def _drag_group(self, group: Task, op: TaskPlace, start: int | None, end: int | None) -> None:
        if op.duration is not None:
            raise _Refused("duration", "of_its_tasks", name=group.name)
        if start is None and end is None:
            raise _Refused("start", "of_its_tasks", name=group.name)
        at = "start" if start is not None else "end"
        if group.start is None or group.finish is None:
            raise _Refused(at, "group_without_dates", name=group.name)
        by_start = start - group.start if start is not None else None
        by_end = end - group.finish if end is not None else None
        if by_start is not None and by_end is not None and by_start != by_end:
            raise _Refused("end", "of_its_tasks", name=group.name)
        by = by_start if by_start is not None else by_end
        if not by:
            return
        self.touch("date", group, at, by)
        forward = self.state.direction == "forward"
        stayed = 0
        for task in self._standing(group):
            if task.pinned:
                stayed += 1
            elif task.start is not None:
                start = task.start + by
                self.state.stand(task, start)
                self.own_date(task, start if forward else start + self.state.extent(task), at)
                self.applied.dropped.pop(task.id, None)  # the group's counts now
        if stayed:
            self.applied.stayed[group.id] = stayed
        group.start, group.finish = group.start + by, group.finish + by
        self.applied.dropped[group.id] = group.start if forward else group.finish

    def _standing(self, group: Task) -> list[Task]:
        """The leaves below `group` that stand on their own: the pinned ones, and those that no link from inside the
        group leads."""
        found = self.led.get(group.id)
        if found is None:
            found = self.led[group.id] = self._led(group)
        return [task for task, led in found if task.pinned or not led]

    def _led(self, group: Task) -> list[tuple[Task, bool]]:
        """The leaves below `group`, each with whether a link from inside the group (in a backward plan: into it) leads
        it. Parked and unscheduled ones aren't there."""
        inside: set[uuid.UUID] = set()
        ahead = list(group.children)
        while ahead:
            task = ahead.pop()
            if not task.parked and not task.unscheduled:
                inside.add(task.id)
                ahead.extend(task.children)
        forward = self.state.direction == "forward"
        found: list[tuple[Task, bool]] = []
        todo = [(task, False) for task in group.children]
        while todo:
            task, led = todo.pop()
            if task.id not in inside:
                continue
            for link in self.state.links_at.get(task.id, ()):
                here, there = (link.target, link.source) if forward else (link.source, link.target)
                led = led or (here is task and there.id in inside)
            if task.children:
                todo.extend((child, led) for child in task.children)
            else:
                found.append((task, led))
        return found

    def move(self, op: TaskMove) -> None:
        task = self.task(op.id)
        parent = self.task(op.parent_id, "parent_id") if op.parent_id is not None else None
        above = parent
        while above is not None:
            if above is task:
                raise _Refused("parent_id", "move_into_itself", name=task.name)
            above = above.parent
        seat = self.seat(op, parent)
        old = task.parent
        siblings = self.state.siblings(old)
        was = siblings.index(task)
        if parent is old:
            if seat in (was, was + 1):
                return
            del siblings[was]
            siblings.insert(seat - (seat > was), task)
        else:
            self.put(task, parent, seat)
            del siblings[was]
            if old is not None and not old.children:
                self.becomes_task(old)
        task.position = None
        self.applied.moved.add(task.id)

    def delete(self, op: TaskDelete) -> None:
        if op.id not in self.state.tasks and op.id in self.before:
            return  # it went with its group in this change
        task = self.task(op.id)
        self.led.clear()
        for gone in list(self.state.below([task])):
            for link in list(self.state.links_at.get(gone.id, ())):
                self._drop(link)
            del self.state.tasks[gone.id]
        self.state.siblings(task.parent).remove(task)
        if task.parent is not None and not task.parent.children:
            self.becomes_task(task.parent)

    def copy(self, op: GroupCopy) -> None:
        """Every bar of it stands where the calculated first one does, and after another operation, a copy too, nobody
        knows yet where that is."""
        if self.applied.number:
            raise _Refused("op", "copy_first")
        first = self.task(op.id)
        there: list[Task] = []
        for task in self.state.below([first]):
            there.append(task)
            if len(self.state.tasks) + len(there) > MAX_TASKS:
                raise _Refused("id", "plan_full", max=MAX_TASKS)
        ids = {task.id: uuid.uuid5(op.new_id, str(task.id)) for task in there} | {first.id: op.new_id}
        if any(id in self.before or id in self.state.tasks for id in ids.values()):
            raise IdTaken
        links = [link for task in there for link in self.state.links_at.get(task.id, ()) if link.source is task]
        links = [link for link in links if link.target.id in ids]
        if len(self.state.links) + len(links) > MAX_LINKS:
            raise _Refused("id", "too_many_links", max=MAX_LINKS)
        standing = Standing(self.state, ids)
        made: dict[uuid.UUID, Task] = {}
        for task in there:
            made[task.id] = copy = replace(task, id=ids[task.id], children=[], position=None, version=1, shared=False)
            copy.bound = None if task.children else standing.own_date(task)
            if not task.children:
                copy.progress, copy.status = 0, self.status_for(0)
            if task is not first:
                assert task.parent is not None
                copy.parent = made[task.parent.id]
                copy.parent.children.append(copy)
        first_copy = made[first.id]
        first_copy.name = op.name or first.name
        self.put(first_copy, first.parent, self.state.siblings(first.parent).index(first) + 1)
        self.state.tasks.update((copy.id, copy) for copy in made.values())
        for link in links:
            id = uuid.uuid5(op.new_id, str(link.id))
            if id in self.links_before or id in self.state.links:
                raise IdTaken
            copied = Link(id, made[link.source.id], made[link.target.id], link.type, link.lag)
            self.pairs.add((copied.source.id, copied.target.id))
            self.state.add_link(copied)
            self.touch("linked", copied, "id", link.lag)
        for kind in ("task", "link", "note"):
            self.added_last[kind] = self.applied.number, "id"

    # --- links --------------------------------------------------------------------------------------------------------

    def link(self, op: LinkAdd) -> None:
        if op.id in self.links_before or op.id in self.state.links:
            raise IdTaken
        source, target = self.task(op.source_id, "source_id"), self.task(op.target_id, "target_id")
        if source is target:
            raise _Refused("target_id", "link_itself", name=source.name)
        if (source.id, target.id) in self.pairs:
            raise _Refused("target_id", "link_exists", source=source.name, target=target.name)
        link = Link(op.id, source, target, op.type, self._lag(op.lag))
        self.pairs.add((source.id, target.id))
        self.state.add_link(link)
        self.led.clear()
        self.touch("linked", link, "target_id", link.lag)
        self.touch("typed", link, "type")
        self.added_last["link"] = self.applied.number, "id"

    def _lag(self, lag: int) -> int:
        return self.length(lag, "lag", least=self.edges[0] - self.edges[1])

    def _link(self, id: uuid.UUID) -> Link:
        found = self.state.links.get(id)
        if found is None:
            if id in self.refused:
                raise _PassedOver
            raise _Refused("id", "link_gone")
        return found

    def change_link(self, op: LinkChange) -> None:
        link = self._link(op.id)
        if op.lag is not None:
            was, link.lag = link.lag, self._lag(op.lag)
            if link.lag != was:
                self.touch("date", link, "lag", link.lag - was)
        if op.type is not None and op.type != link.type:
            link.type = op.type
            self.touch("typed", link, "type")

    def delete_link(self, op: LinkDelete) -> None:
        if op.id not in self.state.links and op.id in self.links_before:
            return  # it went with one of its tasks in this change
        self._drop(self._link(op.id))

    def _drop(self, link: Link) -> None:
        self.led.clear()
        self.state.drop_link(link)
        self.pairs.discard((link.source.id, link.target.id))

    # --- periods ------------------------------------------------------------------------------------------------------

    def add_period(self, op: PeriodAdd) -> None:
        if op.id in self.periods_before or op.id in self.state.periods:
            raise IdTaken
        start, finish = self.date(op.start, "start"), self.date(op.end, "end", end=True)
        if finish <= start:
            raise _Refused("end", "ends_before_start")
        self.state.periods[op.id] = Period(op.id, op.name, op.color, start, finish)
        self.added_last["period"] = self.applied.number, "id"

    def _period(self, id: uuid.UUID) -> Period:
        found = self.state.periods.get(id)
        if found is None:
            if id in self.refused:
                raise _PassedOver
            raise _Refused("id", "period_gone")
        return found

    def change_period(self, op: PeriodChange) -> None:
        period = self._period(op.id)
        start = self.date(op.start, "start") if op.start is not None else period.start
        finish = self.date(op.end, "end", end=True) if op.end is not None else period.finish
        if finish <= start:
            raise _Refused("end" if op.end is not None else "start", "ends_before_start")
        period.start, period.finish = start, finish
        period.name = op.name or period.name
        if "color" in op.model_fields_set:
            period.color = op.color

    def delete_period(self, op: PeriodDelete) -> None:
        if op.id not in self.state.periods and op.id in self.periods_before:
            return  # by another operation of this change
        del self.state.periods[self._period(op.id).id]

    # --- the plan -----------------------------------------------------------------------------------------------------

    def change_plan(self, op: PlanChange) -> None:
        state = self.state
        direction = op.direction or state.direction
        given: Literal["start", "end"] = "start" if direction == "forward" else "end"
        other = "end" if given == "start" else "start"
        if getattr(op, other) is not None:
            raise _Refused(other, "value.invalid", reason="direction")
        text: str | None = getattr(op, given)
        if text is not None:
            anchor = self.date(text, given, end=given == "end")
        elif direction == state.direction:
            return
        else:
            there = state.start if given == "start" else state.finish
            if there is None:
                raise _Refused(given, "value.invalid", reason="required")
            anchor = there
        if anchor != state.anchor or direction != state.direction:
            self.touch("date", None, given if text is not None else "direction", anchor - state.anchor)
        state.anchor = anchor
        if direction == state.direction:
            return
        # An own date is where a bar was dropped: it stays there, and speaks of the bar's other edge from now on.
        state.direction = direction
        self.led.clear()
        self.applied.dropped.clear()  # the edges they speak of were the other ones
        first, last = self.edges
        for task in state.tasks.values():
            if task.bound is not None:
                by = state.extent(task)
                task.bound = min(max(task.bound + (by if direction == "backward" else -by), first), last)

    # --- the whole ----------------------------------------------------------------------------------------------------

    def check(self) -> list[Issue]:
        """What only shows once all operations are applied."""
        issues = [
            Issue(code, ("operations", *self.added_last[kind]), {"max": most})
            for kind, code, most in over_limits(self.state)
            if kind in self.added_last
        ]
        return issues or self._check_links()

    def _check_links(self) -> list[Issue]:
        """The links that the tree doesn't allow (spec §3.3): between a task and a group it's in, and of a type a group
        can't have."""
        place, size = self._places()
        issues: list[Issue] = []
        for link in self.state.links.values():
            source, target = link.source, link.target
            apart = place[target.id] - place[source.id]
            if 0 < apart < size[source.id] or 0 < -apart < size[target.id]:
                issues.append(ancestor_issue(self.applied, link))
            elif (source.children and link.type in ("ss", "sf")) or (target.children and link.type in ("ff", "sf")):
                issues.append(group_type_issue(self.applied, link))
        return issues

    def _places(self) -> tuple[dict[uuid.UUID, int], dict[uuid.UUID, int]]:
        """Each task's place in the walk, and how many tasks it and all below it are: those right after it."""
        walk = list(self.state.walk())
        place = {task.id: n for n, task in enumerate(walk)}
        size = dict.fromkeys(place, 1)
        for task in reversed(walk):
            if task.parent is not None:
                size[task.parent.id] += size[task.id]
        return place, size
