"""Adds up the number fields of a Gantt plan (M12 spec §3.7): what each group shows for the tasks below it, and the plan
for all of its own. A parked task doesn't count above it, though a parked group still shows its own total; a task
without a value doesn't count anywhere, in an average neither."""

from decimal import Decimal
from typing import Any

from .settings import Total
from .state import PlanState, Totals

__all__ = ["add_up"]

_Wanted = list[tuple[str, Total]]
# Of each wanted field what is known so far: how many values there are, and their sum, the least or the most of them.
_Parts = list[tuple[int, int | float | Decimal]]


def add_up(state: PlanState) -> None:
    """The totals of every group and of the plan, as the settings ask for them."""
    asked = state.settings.totals
    wanted: _Wanted = [(each.key, asked[each.key]) for each in state.settings.fields if each.key in asked]
    for task in state.tasks.values():
        if task.totals:
            task.totals = Totals()
    state.totals = Totals()
    if not wanted:
        return
    keys = [key for key, _ in wanted]
    values: dict[Any, list[list[Any]]] = {}  # by group: the tasks' own, a row for each task
    parts: dict[Any, list[_Parts]] = {}  # by group: what the groups in it came to
    for task in reversed(list(state.walk())):  # each after what is below it
        above = None if task.parent is None else task.parent.id
        if task.children:
            mine = _joined(wanted, values.pop(task.id, []), parts.pop(task.id, []))
            task.totals = _totals(wanted, mine)
            if task.totals and not task.parked:
                parts.setdefault(above, []).append(mine)
        elif task.fields and not task.parked:
            values.setdefault(above, []).append(list(map(task.fields.get, keys)))
    state.totals = _totals(wanted, _joined(wanted, values.get(None, []), parts.get(None, [])))


def _joined(wanted: _Wanted, values: list[list[Any]], parts: list[_Parts]) -> _Parts:
    """A field at a time, not a value: a full plan has some 250,000, and is calculated anew with every change."""
    if not values and len(parts) == 1:
        return parts[0]
    joined: _Parts = []
    columns: list[tuple[Any, ...]] = list(zip(*values, strict=True)) or [()] * len(wanted)
    for n, ((_, kind), column) in enumerate(zip(wanted, columns, strict=True)):
        found: list[Any] = [value for value in column if value is not None] if None in column else list(column)
        count = len(found)
        if kind in ("sum", "average") and float in set(map(type, found)):
            found = list(map(Decimal, map(repr, found)))  # as people write them, so 0.1 and 0.2 are 0.3
        for part in parts:
            if part[n][0]:
                count += part[n][0]
                found.append(part[n][1])
        if not found:
            joined.append((0, 0))
        else:
            joined.append((count, min(found) if kind == "min" else max(found) if kind == "max" else sum(found)))
    return joined


def _totals(wanted: _Wanted, parts: _Parts) -> Totals:
    return {
        key: _number(value, count if kind == "average" else 1)
        for (key, kind), (count, value) in zip(wanted, parts, strict=True)
        if count
    }


def _number(value: int | float | Decimal, count: int) -> int | float:
    """`value` divided by `count`, a whole number as one, so that JSON says 3 and not 3.0. As whole numbers, whose
    quotient Python rounds once, to the nearest."""
    above, below = value.as_integer_ratio()
    below *= count
    return above // below if above % below == 0 else above / below
