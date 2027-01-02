"""What changes of a Gantt plan's settings did to what an undo brought back (M12 spec §4.6), and how the history keeps
it: a value once, however often the settings went there and back, and what happened to many tasks at once as one line.
So it's no larger than what came back, but for a line for each change. `reverse.py` says what it's for."""

from collections.abc import Mapping
from typing import Any

from .state import Values

__all__ = ["Missed", "Pair", "Unreadable", "pack", "unpack"]

Pair = tuple[Values, Values]
"""A task's values before and after a change."""

Missed = dict[str, dict[str, Pair]]
"""What came back went through these changes of the settings: by their ids, what each did to which task. Of its values
`numbers` has those that a group has none of, and `fields` the others; its `status`, its `progress` and the `start` that
it keeps with that are beside them. The same names are in both of a pair."""


class Unreadable(Exception):
    """What the history kept is damaged."""


def pack(missed: Missed) -> dict[str, Any]:
    """`tasks`: each one's id and, by the name of a value, the different ones it had. `steps`: by those names, from
    which one of its values to which a task went. `groups`: the places in `tasks` of those that the same happened to.
    `changes`: by their ids, which step for which group."""
    tasks: dict[str, tuple[int, dict[str, list[Any]]]] = {}
    steps: dict[tuple[tuple[str, int, int], ...], int] = {}
    groups: dict[tuple[int, ...], int] = {}
    changes: dict[str, list[tuple[int, int]]] = {}
    known: dict[tuple[int, int], int] = {}  # the step of a task's pair, which many changes share
    for change, pairs in missed.items():
        found: dict[int, list[int]] = {}
        for task, pair in pairs.items():
            at, values = tasks.setdefault(task, (len(tasks), {}))
            if (step := known.get((at, id(pair)))) is None:
                step = known[at, id(pair)] = steps.setdefault(_step(values, pair), len(steps))
            found.setdefault(step, []).append(at)
        changes[change] = [(step, groups.setdefault(tuple(sorted(found[step])), len(groups))) for step in found]
    if not changes:
        return {}
    return {
        "tasks": [[task, values] for task, (_, values) in tasks.items()],
        "steps": [{name: [old, new] for name, old, new in step} for step in steps],
        "groups": [list(group) for group in groups],
        "changes": changes,
    }


def unpack(kept: Mapping[str, Any] | None) -> Missed:
    """What `pack` was given. Raises `Unreadable`."""
    try:
        missed = _unpacked(kept) if kept else {}
    except (AttributeError, IndexError, KeyError, TypeError, ValueError):
        raise Unreadable from None
    for pair in (pair for pairs in missed.values() for pair in pairs.values()):
        for side in pair:
            if not isinstance(side.get("status"), str | None) or not isinstance(side.get("progress"), int | None):
                raise Unreadable
    return missed


def _unpacked(kept: Mapping[str, Any]) -> Missed:
    known: dict[tuple[int, int], Pair] = {}
    missed: Missed = {}
    for change, found in kept["changes"].items():
        pairs = missed[change] = dict[str, Pair]()
        for step, group in found:
            for at in kept["groups"][group]:
                task, values = kept["tasks"][at]
                if (pair := known.get((at, step))) is None:
                    pair = known[at, step] = _pair(values, kept["steps"][step])
                pairs[task] = pair
    return missed


def _step(values: dict[str, list[Any]], pair: Pair) -> tuple[tuple[str, int, int], ...]:
    """Where a task's old and new values are among all it had, `values`, which takes them up."""
    old, new = (_by_name(side) for side in pair)
    return tuple(
        (name, _place(had := values.setdefault(name, []), old[name]), _place(had, new[name])) for name in sorted(old)
    )


def _pair(values: Mapping[str, list[Any]], step: Mapping[str, tuple[int, int]]) -> Pair:
    pair: Pair = {}, {}
    for name, places in step.items():
        part, _, key = name.partition(".")
        for side, place in zip(pair, places, strict=True):
            if key:
                side.setdefault(part, {})[key] = values[name][place]
            else:
                side[part] = values[name][place]
    return pair


def _by_name(side: Values) -> Values:
    parts = ("numbers", "fields")
    own = {f"{part}.{key}": value for part in parts for key, value in side.get(part, {}).items()}
    return own | {name: value for name, value in side.items() if name not in parts}


def _place(had: list[Any], value: Any) -> int:
    for place, each in enumerate(had):
        if each is value or (type(each) is type(value) and each == value):
            return place
    had.append(value)
    return len(had) - 1
