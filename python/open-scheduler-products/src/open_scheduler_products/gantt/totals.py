"""Adds up the number fields of a Gantt plan (M12 spec §3.7): what each group shows for the tasks below it, and the plan
for all of its own. A parked task doesn't count above it, though a parked group still shows its own total; a task
without a value doesn't count anywhere, in an average neither."""

from decimal import Decimal
from fractions import Fraction
from typing import Any

from .settings import Total
from .state import PlanState, Totals

__all__ = ["add_up"]

_Wanted = list[tuple[str, Total]]


class _Sum:
    """What a total needs to know of the values below a group. Decimal as people write them, so 0.1 and 0.2 are 0.3."""

    __slots__ = ("count", "least", "most", "whole")

    def __init__(self) -> None:
        self.count = 0
        self.whole: int | Decimal = 0
        self.least: int | float = 0
        self.most: int | float = 0

    def add(self, count: int, whole: int | Decimal, least: int | float, most: int | float) -> None:
        if count:
            self.least = min(self.least, least) if self.count else least
            self.most = max(self.most, most) if self.count else most
            self.count += count
            self.whole += whole

    def total(self, kind: Total) -> int | float:
        if kind == "average":
            return _number(Fraction(self.whole) / self.count)
        return _number(self.whole if kind == "sum" else self.least if kind == "min" else self.most)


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
    sums: dict[Any, list[_Sum]] = {}
    for task in reversed(list(state.walk())):  # each after what is below it
        above = None if task.parent is None else task.parent.id
        if task.children:
            mine = sums.pop(task.id, None)
            if mine is None:
                continue
            task.totals = _totals(wanted, mine)
            if not task.parked:
                for into, each in zip(_sums(sums, above, wanted), mine, strict=True):
                    into.add(each.count, each.whole, each.least, each.most)
        elif task.fields and not task.parked:
            values = [task.fields.get(key) for key, _ in wanted]
            if any(value is not None for value in values):
                for into, value in zip(_sums(sums, above, wanted), values, strict=True):
                    if value is not None:
                        into.add(1, value if isinstance(value, int) else Decimal(repr(value)), value, value)
    if None in sums:
        state.totals = _totals(wanted, sums[None])


def _sums(sums: dict[Any, list[_Sum]], at: Any, wanted: _Wanted) -> list[_Sum]:
    found = sums.get(at)
    if found is None:
        found = sums[at] = [_Sum() for _ in wanted]
    return found


def _totals(wanted: _Wanted, sums: list[_Sum]) -> Totals:
    return {key: each.total(kind) for (key, kind), each in zip(wanted, sums, strict=True) if each.count}


def _number(value: int | float | Decimal | Fraction) -> int | float:
    """A whole number as one, so that JSON says 3 and not 3.0."""
    whole = int(value)
    return whole if whole == value else float(value)
