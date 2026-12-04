"""Custom fields on resource types and booking types (spec §2.3).

Definitions (`field_defs`) are checked with `validate_field_defs`; values (`fields`) with `validate_values`. Both
return a list of `Issue`s instead of raising, so callers can report every problem at once.
"""

import math
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

__all__ = [
    "MAX_TEXT_LENGTH",
    "CustomFieldType",
    "FieldDef",
    "FieldOption",
    "FieldType",
    "Issue",
    "validate_field_defs",
    "validate_values",
    "visible_values",
]

MAX_TEXT_LENGTH = 10_000
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


class FieldType(StrEnum):
    TEXT = "text"
    NUMBER = "number"
    BOOLEAN = "boolean"
    DATE = "date"
    SELECT = "select"


@dataclass(frozen=True)
class CustomFieldType:
    """A plugin's field type (M4 spec §7), for `FieldDef.type`: `name` is `<plugin>.<type>`; `settings`, an optional
    Pydantic model that a field definition's `settings` are checked against. `check(value, settings)` gets a value that
    isn't None and the definition's settings as the model parsed them (None for a type without a model), and returns
    None, or `(code, params)`: an error code in the plugin's namespace (or a core `field.*` code) and values for its
    message. A value is stored as given."""

    name: str
    check: Callable[[object, Any], tuple[str, Mapping[str, object]] | None]
    settings: type[BaseModel] | None = None


@dataclass(frozen=True, slots=True)
class Issue:
    """One validation problem: an error code (spec §5.6), where it is, and values for the message."""

    code: str
    path: tuple[str | int, ...]
    params: Mapping[str, object] = field(default_factory=dict[str, object])


class FieldOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: str = Field(min_length=1, max_length=200)
    label: str = Field(min_length=1, max_length=200)


class FieldDef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str = Field(pattern=r"^[a-z][a-z0-9_]{0,63}$")
    label: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    type: FieldType
    required: bool = False
    options: list[FieldOption] | None = None
    private: bool = False  # shown only to users allowed to see private data (M3 spec §4.1)


def validate_field_defs(defs: Sequence[FieldDef]) -> list[Issue]:
    """Rules a single `FieldDef` can't check alone: unique keys, and options only (and always) on `select`."""
    issues: list[Issue] = []
    seen: set[str] = set()
    for index, definition in enumerate(defs):
        if definition.key in seen:
            issues.append(Issue("value.invalid", ("field_defs", index, "key"), {"reason": "duplicate_key"}))
        seen.add(definition.key)
        path = ("field_defs", index, "options")
        if definition.type != FieldType.SELECT:
            if definition.options is not None:
                issues.append(Issue("value.invalid", path, {"reason": "options_only_for_select"}))
        elif not definition.options:
            issues.append(Issue("value.invalid", path, {"reason": "options_required"}))
        elif len({o.value for o in definition.options}) != len(definition.options):
            issues.append(Issue("value.invalid", path, {"reason": "duplicate_option"}))
    return issues


def _is_number(value: object) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    if isinstance(value, float):
        return math.isfinite(value)
    if isinstance(value, Decimal):
        return value.is_finite()
    return False


def _is_date(value: object) -> bool:
    if not isinstance(value, str) or not _DATE.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def _check_value(definition: FieldDef, value: object) -> Issue | None:
    path = ("fields", definition.key)
    match definition.type:
        case FieldType.TEXT:
            if not isinstance(value, str):
                return Issue("field.invalid_type", path, {"expected": "text"})
            if len(value) > MAX_TEXT_LENGTH:
                return Issue("value.invalid", path, {"max_length": MAX_TEXT_LENGTH})
        case FieldType.NUMBER:
            if not _is_number(value):
                return Issue("field.invalid_type", path, {"expected": "number"})
        case FieldType.BOOLEAN:
            if not isinstance(value, bool):
                return Issue("field.invalid_type", path, {"expected": "boolean"})
        case FieldType.DATE:
            if not _is_date(value):
                return Issue("field.invalid_type", path, {"expected": "date"})
        case FieldType.SELECT:
            if not isinstance(value, str):
                return Issue("field.invalid_type", path, {"expected": "select"})
            options = [o.value for o in definition.options or ()]
            if value not in options:
                return Issue("field.invalid_option", path, {"options": options})
    return None


def validate_values(defs: Sequence[FieldDef], values: Mapping[str, object]) -> list[Issue]:
    """Check `fields` against `field_defs`. `None` and a missing key both mean "no value"."""
    issues: list[Issue] = []
    defined = {d.key for d in defs}
    for definition in defs:
        value = values.get(definition.key)
        if value is None:
            if definition.required:
                issues.append(Issue("field.required", ("fields", definition.key)))
            continue
        issue = _check_value(definition, value)
        if issue is not None:
            issues.append(issue)
    issues.extend(Issue("field.unknown", ("fields", key)) for key in values if key not in defined)
    return issues


def visible_values(defs: Sequence[FieldDef], values: Mapping[str, object]) -> dict[str, object]:
    """The stored values whose keys are still defined; keys removed from `field_defs` are hidden (spec §2.3)."""
    defined = {d.key for d in defs}
    return {key: value for key, value in values.items() if key in defined}
