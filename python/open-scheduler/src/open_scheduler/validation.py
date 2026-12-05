"""Pydantic's validation errors as the library's issues (spec §5.6), for the API's request bodies and for whatever
else validates JSON the API's way, such as a template's items (M4 spec §13.3). Our own codes (`time.missing_offset`,
`time.unknown_zone`, `value.invalid`) stay; every other Pydantic error becomes `value.invalid` with the Pydantic type
as `params.reason`. A path points into the JSON that was validated: parts Pydantic adds that aren't in it, such as a
union's tag (`rules/0/duration/min`), are left out (`rules/0/min`)."""

from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any, Final, cast

from pydantic import ValidationError

from .engine.fields import Issue

__all__ = ["OWN_CODES", "body_issues", "body_path", "pydantic_issue"]

OWN_CODES: Final = frozenset({"time.missing_offset", "time.unknown_zone", "value.invalid"})

_ABSENT: Final = object()


def _child(node: object, part: str | int) -> object:
    """`node[part]` of a JSON value, or `_ABSENT`."""
    if isinstance(node, dict) and isinstance(part, str):
        return cast(dict[str, object], node).get(part, _ABSENT)
    if isinstance(node, list) and isinstance(part, int):
        items = cast(list[object], node)
        return items[part] if 0 <= part < len(items) else _ABSENT
    return _ABSENT


def body_path(loc: Sequence[str | int], body: object) -> list[str | int]:
    """`loc` without the parts that aren't in `body`, the JSON that was validated. The last part always stays: it may
    name a property that's missing."""
    path: list[str | int] = []
    node = body
    for position, part in enumerate(loc):
        child = _child(node, part)
        if child is not _ABSENT:
            node = child
        elif position < len(loc) - 1:
            continue  # added by Pydantic, such as a union's tag
        path.append(part)
    return path


def _plain(value: Any) -> Any:
    if value is None or isinstance(value, str | int | float | bool | Decimal):
        return value
    if isinstance(value, list | tuple):
        return [_plain(v) for v in value]  # pyright: ignore[reportUnknownVariableType]
    return str(value)


def pydantic_issue(error: Mapping[str, Any], path: Sequence[str | int]) -> Issue:
    """One of Pydantic's errors as an issue at `path`."""
    kind = str(error.get("type", "value_error"))
    code = kind if kind in OWN_CODES else "value.invalid"
    params: dict[str, Any] = {} if kind in OWN_CODES else {"reason": kind}
    context: Mapping[str, Any] = error.get("ctx") or {}
    params.update({key: _plain(value) for key, value in context.items() if key != "error"})
    return Issue(code, tuple(path), params)


def body_issues(error: ValidationError, body: object) -> list[Issue]:
    """Every error of validating `body`, each at its path into `body`."""
    return [pydantic_issue(e, body_path(e["loc"], body)) for e in error.errors()]
