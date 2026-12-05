"""A checked template's substitutions, made item by item (M4 spec §13.1): `$param` → the parameter's value (left out
when it isn't given), localized text at a text key → the pick for the locale, `$relative` → a UTC time, `$ref` → the
id of the record the item with that ref became. What a parameter gives is kept as it is, never substituted in turn.
Inside `metadata` nothing is made: it's copied as it is.

The walk is iterative, as `check_document`'s: depth is bounded there, but nothing here recurses either.
"""

import copy
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Final, cast
from zoneinfo import ZoneInfo

from ..engine import localtime
from ..engine.fields import Issue
from ..errors import ValidationFailed
from .document import TEXT_KEYS, Path, is_localized, is_substitution, localized

__all__ = ["Substitution", "kept_back", "relative_time"]

_VALUE_KEYS: Final = frozenset({"fields", "params", "settings"})
_LEFT_OUT: Final = object()


def relative_time(spec: Mapping[str, object], today: date, zone: ZoneInfo) -> datetime:
    """`{"days": n, "time": "HH:MM"}` (a checked one): that local time, n days from `today`, in UTC. A time the clocks
    skip is the moment they jump; a time they show twice, the first; `24:00` the next day's midnight."""
    hours, minutes = (int(part) for part in cast(str, spec.get("time", "00:00")).split(":"))
    return localtime.at(today + timedelta(days=cast(int, spec["days"])), hours * 60 + minutes, zone)


def kept_back(path: Path, kept: Mapping[Path, Sequence[int]]) -> Path:
    """A path into an item's copy (`Substitution.item_kept`) as a path into the template: each index into a list
    that lost elements becomes the index the element has in the template."""
    if not kept:
        return path
    place: Path = ()
    back: list[str | int] = []
    for part in path:
        indices = kept.get(place)
        back.append(indices[part] if isinstance(part, int) and indices is not None and part < len(indices) else part)
        place = (*place, part)
    return tuple(back)


@dataclass(frozen=True)
class Substitution:
    """What a template is applied with: the locale its texts are picked in, the parameters' values, the date and zone
    its relative times count from, the ids made so far (`refs`) and every ref of the document (`known`)."""

    locale: str
    parameters: Mapping[str, object]
    today: date
    zone: ZoneInfo
    refs: Mapping[str, uuid.UUID]
    known: frozenset[str]

    def item(self, value: Mapping[str, object], path: Path) -> dict[str, object]:
        """A copy of the item at `path` with every substitution made."""
        return self.item_kept(value, path)[0]

    def item_kept(self, value: Mapping[str, object], path: Path) -> tuple[dict[str, object], dict[Path, list[int]]]:
        """`item`, and for each list of the copy that lost an element (a `$param` that wasn't given), at its place in
        the copy, the index in the template of each element it kept: an error about the copy names its element by
        the index it moved to, and `kept_back` gives the template's (review I6)."""
        made: dict[str, object] = {}
        kept: dict[Path, list[int]] = {}
        shrunk: set[Path] = set()
        # Each entry: the value, its path in the item, whether it's inside a value key, the container of the copy it
        # goes in, and that container's place in the copy.
        stack: list[tuple[object, Path, bool, dict[str, object] | list[object], Path]] = [
            (v, (k,), k in _VALUE_KEYS, made, ()) for k, v in reversed(list(value.items()))
        ]
        while stack:
            current, inner, in_values, parent, at = stack.pop()
            key = inner[-1]
            here: Path = (*at, len(parent)) if isinstance(parent, list) else (*at, key)
            if key == "metadata":
                result: object = copy.deepcopy(current)
            elif isinstance(current, list):
                result = []
                stack.extend(
                    (v, (*inner, i), in_values, cast(list[object], result), here)
                    for i, v in reversed(list(enumerate(cast(list[object], current))))
                )
            elif isinstance(current, dict):
                mapping = cast(dict[str, object], current)
                if is_substitution(mapping):
                    result = self._substitute(mapping, (*path, *inner))
                elif isinstance(key, str) and key in TEXT_KEYS and not in_values and is_localized(mapping):
                    result = localized(mapping, self.locale)
                else:
                    result = {}
                    stack.extend(
                        (v, (*inner, k), in_values or k in _VALUE_KEYS, cast(dict[str, object], result), here)
                        for k, v in reversed(list(mapping.items()))
                    )
            else:
                result = current
            if isinstance(parent, list):
                if result is _LEFT_OUT:
                    shrunk.add(at)
                    continue
                kept.setdefault(at, []).append(cast(int, key))
                parent.append(result)
            elif result is not _LEFT_OUT:
                parent[cast(str, key)] = result
        return made, {place: kept.get(place, []) for place in shrunk}

    def _substitute(self, value: Mapping[str, object], at: Path) -> object:
        ((name, argument),) = value.items()
        if name == "$param":
            given = self.parameters.get(cast(str, argument))
            return _LEFT_OUT if given is None else copy.deepcopy(given)
        if name == "$relative":
            return relative_time(cast(Mapping[str, object], argument), self.today, self.zone).isoformat()
        made = self.refs.get(cast(str, argument))
        if made is None:
            reason = "ref_order" if argument in self.known else "unknown_ref"
            raise ValidationFailed([Issue("value.invalid", at, {"reason": reason})])
        return str(made)
