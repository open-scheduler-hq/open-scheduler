"""Fits the tasks of a Gantt plan to other settings (M12 spec §3.7, §3.8): which values and statuses go, and what the
tasks have instead. In memory, as `apply.py`."""

import uuid
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

from open_scheduler.engine.fields import FieldDef, FieldType

from .settings import Category, FieldTypes, PlanSettings, PlanStatus, SettingsLossOut, StatusUsed
from .state import PlanState, Task

__all__ = ["Mine", "Refit", "categories_of", "first_status", "left_of", "misfits", "others"]


def categories_of(statuses: Iterable[PlanStatus]) -> dict[str, Category]:
    return {each.key: each.category for each in statuses}


def first_status(statuses: Iterable[PlanStatus], *wanted: Category) -> str | None:
    """The first status of the first of these categories that has one."""
    found = list(statuses)
    return next((each.key for category in wanted for each in found if each.category == category), None)


@dataclass(frozen=True, slots=True)
class Mine:
    """What of a task's values the plan's settings decide on. A group has no `status`. `start`: where a started or
    finished task stands, so long as it's that and isn't fixed anyway."""

    fields: Mapping[str, Any]
    status: str | None
    progress: int
    group: bool = False
    start: int | None = None

    def without(self, left: Mapping[str, Any]) -> "Mine":
        """With what is `left` of some of its own values, None for nothing."""
        values = {**self.fields, **left}
        return replace(self, fields={key: value for key, value in values.items() if value is not None})

    def at(self, other: "Mine") -> "Mine":
        """With the status of another, and what goes with it."""
        return replace(self, status=other.status, progress=other.progress, start=other.start)

    def moved(self, was: Mapping[str, Category], now: Mapping[str, Category], instead: Mapping[str, str]) -> "Mine":
        """In a plan that has other statuses `now`. One that is gone becomes the one it's given `instead`; and the
        progress follows what the status means, as when somebody chooses it (§3.8)."""
        if self.status is None:
            return self
        status = self.status if self.status in now else instead.get(self.status, self.status)
        before, after = was.get(self.status), now.get(status)
        progress = self.progress
        if before != after:
            progress = 100 if after == "done" else 0 if progress == 100 else progress
        return replace(self, status=status, progress=progress, start=self.start if progress else None)


def misfits(
    tasks: Iterable[Task], was: Sequence[FieldDef], now: Sequence[FieldDef], types: FieldTypes
) -> dict[uuid.UUID, dict[str, Any]]:
    """For each task with a value that the fields `now` don't take any more, what is left of each such value, None for
    nothing. A field that is defined as it `was` isn't looked at."""
    other = others(was, now)
    found = ((task.id, left_of(task.fields, other, types, group=task.group)) for task in tasks if other)
    return {id: left for id, left in found if left}


def others(was: Sequence[FieldDef], now: Sequence[FieldDef]) -> dict[str, FieldDef | None]:
    """The fields that were there and take other values `now`, as they are defined now, None for one that is gone."""
    old, new = ({each.key: each for each in fields} for fields in (was, now))
    return {key: new.get(key) for key in old if key not in new or _shape(old[key]) != _shape(new[key])}


def left_of(
    fields: Mapping[str, Any], other: Mapping[str, FieldDef | None], types: FieldTypes, *, group: bool
) -> dict[str, Any]:
    """What is left of the values that the fields `other` don't take as they are, None for nothing."""
    found: dict[str, Any] = {}
    for key, value in fields.items():
        if key in other:
            definition = other[key]
            none = definition is None or (group and definition.type == FieldType.NUMBER)
            left = None if none or definition is None else types.left(definition, value)
            if left != value:
                found[key] = left
    return found


def _shape(definition: FieldDef) -> tuple[Any, ...]:
    """What decides which values a field takes."""
    options = {option.value for option in definition.options or ()}
    return definition.type, definition.multiple, options, definition.settings


class Refit:
    """A plan and the settings it gets; nothing is changed before `put`."""

    def __init__(self, state: PlanState, new: PlanSettings, types: FieldTypes) -> None:
        self.state, self.new = state, new
        was = state.settings
        self._values = misfits(state.tasks.values(), was.fields, new.fields, types)
        used = Counter(task.status for task in state.tasks.values())
        keys = {each.key for each in new.statuses}
        self._gone = [(each, used[each.key]) for each in was.statuses if each.key not in keys]
        lost = Counter(key for values in self._values.values() for key in values)
        here = {each.key for each in new.fields}
        self.loss = SettingsLossOut(
            fields={each.key: lost[each.key] for each in was.fields if each.key not in here or lost[each.key]},
            statuses={each.key: count for each, count in self._gone},
        )

    def put(self, instead: Mapping[str, str]) -> None:
        """Give the plan its new settings, and its tasks what fits them. 409 `StatusUsed` for a status that goes while
        tasks have it and `instead` has none for it; that one is a status of the new settings (`settings.resolve`)."""
        for status, count in self._gone:
            if count and status.key not in instead:
                params = {"key": status.key, "name": status.name, "count": count}
                raise StatusUsed("tasks of the plan have this status", params=params)
        was, now = categories_of(self.state.settings.statuses), categories_of(self.new.statuses)
        for task in self.state.tasks.values():
            mine = Mine(task.fields, task.status, task.progress)
            if left := self._values.get(task.id):
                task.fields = dict(mine.without(left).fields)
            mine = mine.moved(was, now, instead)
            task.status, task.progress = mine.status, mine.progress
        self.state.settings = self.new
