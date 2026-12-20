"""Custom fields on resource types and booking types (spec §2.3), of the core's types or plugins' (M4 spec §7).

Definitions (`field_defs`) are checked with `validate_field_defs`; values (`fields`) with `validate_values`. Both
return a list of `Issue`s instead of raising, so callers can report every problem at once. Both take the active
plugins' types: a field whose type no active plugin has, or whose settings its model now refuses, is unavailable. Its
definition and value stay, and `kept_values` keeps its value through writes.
"""

import json
import math
import re
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from enum import Enum, StrEnum
from typing import Annotated, Any, Final, LiteralString, cast

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError
from pydantic_core import ErrorDetails, PydanticCustomError

__all__ = [
    "CORE_TYPES",
    "MAX_PRINCIPALS",
    "MAX_SETTINGS_BYTES",
    "MAX_TEXT_LENGTH",
    "MAX_VALUE_BYTES",
    "PURGED_PRINCIPAL",
    "UNIQUE_TYPES",
    "CustomFieldType",
    "FieldDef",
    "FieldOption",
    "FieldType",
    "Issue",
    "canonical_refs",
    "is_file_id",
    "is_principal",
    "is_resource_ref",
    "json_object_check",
    "kept_values",
    "model_issues",
    "principal_key",
    "unique_key",
    "validate_field_defs",
    "validate_values",
    "visible_values",
]

MAX_TEXT_LENGTH = 10_000
MAX_SETTINGS_BYTES: Final = 4 * 1024
MAX_VALUE_BYTES: Final = 16 * 1024  # a plugin type's value, as JSON (metadata's cap)
MAX_PRINCIPALS: Final = 100  # users and groups in one `principals` value (M8 spec §2.1)
_PRINCIPAL_KINDS: Final = frozenset({"user", "group"})
PURGED_PRINCIPAL: Final[Mapping[str, str]] = {"kind": "user", "id": "open-scheduler:purged"}
"""What `purge_user` leaves in a `principals` value it would otherwise empty: an entry that
matches no one, so a resource only the purged user could book stays closed (an empty field lets anyone book under
`if_empty: "anyone"`) until an admin edits the field."""
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


class FieldType(StrEnum):
    """The core's field types."""

    TEXT = "text"
    NUMBER = "number"
    BOOLEAN = "boolean"
    DATE = "date"
    SELECT = "select"
    PRINCIPALS = "principals"  # users and groups, by the host's ids (M8 spec §2.1)
    IMAGE = "image"  # a picture: the id of one of the tenant's files, on resource types only (M8 spec §6.1)
    RESOURCE = "resource"  # one of the tenant's resources, by id, on resource types only (M10 spec §3.4)


CORE_TYPES: Final = frozenset(t.value for t in FieldType)
UNIQUE_TYPES: Final = frozenset({FieldType.TEXT, FieldType.DATE, FieldType.SELECT, FieldType.RESOURCE})
"""The types a field may be `unique` on (M10 spec §3.4); a `select` only without `multiple`."""


@dataclass(frozen=True)
class CustomFieldType:
    """A plugin's field type (M4 spec §7), for `FieldDef.type`: `name` is `<plugin>.<type>`; `settings`, an optional
    Pydantic model that a field definition's `settings` are checked against. `check(value, settings)` gets a value that
    isn't None and the definition's settings as the model parsed them (None for a type without a model), and returns
    None, or `(code, params)`: an error code in the plugin's namespace (or a core `field.*` code) and values for its
    message. A value is stored as given.

    `reads`: the check takes a third argument, `read`: the operation's session, filtered to its tenant, covering the
    core's tables and the plugin's own (M10 spec §3.4); to read with, never to change. Such a value is checked where a
    write has a session (every resource and booking write); template parameters, which have none, skip the check."""

    name: str
    check: Callable[..., tuple[str, Mapping[str, object]] | None]
    settings: type[BaseModel] | None = None
    reads: bool = False


@dataclass(frozen=True, slots=True)
class Issue:
    """One validation problem: an error code (spec §5.6), where it is, and values for the message. `overridable`: a
    request with `override_rules` from a user allowed it would save anyway (M3 spec §3.7, M5 spec §3.4)."""

    code: str
    path: tuple[str | int, ...]
    params: Mapping[str, object] = field(default_factory=dict[str, object])
    overridable: bool = False


class FieldOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: str = Field(min_length=1, max_length=200)
    label: str = Field(min_length=1, max_length=200)


def _json_size(value: object) -> int | None:
    """`value`'s size in bytes as compact UTF-8 JSON, or None if it isn't JSON (NaN and infinities aren't)."""
    try:
        return len(json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode())
    except (TypeError, ValueError):
        return None


def json_object_check(what: LiteralString) -> Callable[[dict[str, Any]], dict[str, Any]]:
    """A validator for a JSON object (no NaN or infinities) of at most `MAX_SETTINGS_BYTES`: a field type's `settings`,
    a plugin rule's `params`. `what` names it in the error."""

    def check(value: dict[str, Any]) -> dict[str, Any]:
        size = _json_size(value)
        if size is None:
            raise PydanticCustomError("value.invalid", f"{what} must be JSON")
        if size > MAX_SETTINGS_BYTES:
            raise PydanticCustomError(
                "value.invalid", f"{what} are larger than {{max_bytes}} bytes", {"max_bytes": MAX_SETTINGS_BYTES}
            )
        return value

    return check


class FieldDef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str = Field(pattern=r"^[a-z][a-z0-9_]{0,63}$")
    label: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    type: str = Field(
        pattern=r"^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$",
        max_length=100,
        description="A core type (`text`, `number`, `boolean`, `date`, `select`; `principals`, `image` and `resource` "
        "on resource types only, M8 spec §2.1, §6.1, M10 spec §3.4) or an active plugin's (`<plugin>.<type>`, listed "
        "by `GET /v1/plugins`).",
    )
    required: bool = False
    options: list[FieldOption] | None = None
    multiple: bool = Field(
        default=False,
        description="A `select` whose value is a list of its options' values, without duplicates (M8 spec §2.2).",
    )
    private: bool = False  # shown only to users allowed to see private data (M3 spec §4.1)
    unique: bool = Field(
        default=False,
        description="No two resources of the type hold the same value; text compares ignoring case, and empty values "
        "don't count (M10 spec §3.4). On resource types, for `text`, `date`, a single `select` and `resource`.",
    )
    resource_type_ids: list[uuid.UUID] | None = Field(
        default=None,
        max_length=100,
        description="A `resource` field's allowed resource types (M10 spec §3.4); null or empty: any.",
    )
    settings: Annotated[dict[str, Any], AfterValidator(json_object_check("settings"))] | None = Field(
        default=None,
        description="The type's own settings, for a plugin's type that takes some: a JSON object of at most 4 KiB.",
    )


class _Unavailable(Enum):
    TYPE = "unavailable"


_UNAVAILABLE: Final = _Unavailable.TYPE


def _custom(
    definition: FieldDef, types: Mapping[str, CustomFieldType]
) -> "tuple[CustomFieldType, Any] | _Unavailable | None":
    """The definition's plugin type with its settings as the type's model parses them; None for a core type;
    `_UNAVAILABLE` for a type no active plugin has, or settings the type now refuses (a model's error, or settings
    on a type that takes none)."""
    if definition.type in CORE_TYPES:
        return None
    custom = types.get(definition.type)
    if custom is None:
        return _UNAVAILABLE
    if custom.settings is None:
        return _UNAVAILABLE if definition.settings else (custom, None)
    try:
        return custom, custom.settings.model_validate(definition.settings or {})
    except ValidationError:
        return _UNAVAILABLE


def model_issues(model: type[BaseModel], data: object, path: tuple[str | int, ...]) -> list[Issue]:
    """`data` checked against a plugin's `model` (a field type's settings, a rule kind's params): each error is an
    `Issue` under `path`, coded as request bodies are (`value.invalid`, with the error's type as `reason`)."""
    try:
        model.model_validate(data)
    except ValidationError as error:
        return [_model_issue(item, path) for item in error.errors()]
    return []


def _model_issue(error: ErrorDetails, path: tuple[str | int, ...]) -> Issue:
    kind = error["type"]
    params: dict[str, object] = {} if kind == "value.invalid" else {"reason": kind}
    context: Mapping[str, Any] = error.get("ctx") or {}
    params.update({key: _plain(value) for key, value in context.items() if key != "error"})
    return Issue("value.invalid", (*path, *error["loc"]), params)


def _plain(value: object) -> object:
    if value is None or isinstance(value, str | int | float | bool | Decimal):
        return value
    if isinstance(value, list | tuple):
        return [_plain(v) for v in cast(Sequence[object], value)]
    return str(value)


def validate_field_defs(
    defs: Sequence[FieldDef], types: Mapping[str, CustomFieldType] | None = None, stored: Sequence[FieldDef] = ()
) -> list[Issue]:
    """Rules a single `FieldDef` can't check alone: unique keys; options only (and always) on `select`; a type that's
    the core's or an active plugin's (`types`); settings only for a type that takes some, checked against its model.
    A definition equal to one of `stored` passes the type and settings checks: a type that's no longer available
    doesn't stop the type's other changes (M4 spec §7)."""
    active = types or {}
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
        elif definition.options is None:  # an empty list is "none yet" (M10 spec §4.1)
            issues.append(Issue("value.invalid", path, {"reason": "options_required"}))
        elif len({o.value for o in definition.options}) != len(definition.options):
            issues.append(Issue("value.invalid", path, {"reason": "duplicate_option"}))
        if definition.multiple and definition.type != FieldType.SELECT:
            multiple = ("field_defs", index, "multiple")
            issues.append(Issue("value.invalid", multiple, {"reason": "multiple_only_for_select"}))
        if definition.unique and (
            definition.type not in UNIQUE_TYPES or (definition.type == FieldType.SELECT and definition.multiple)
        ):
            issues.append(Issue("value.invalid", ("field_defs", index, "unique"), {"reason": "unique_type"}))
        if definition.resource_type_ids is not None and definition.type != FieldType.RESOURCE:
            where = ("field_defs", index, "resource_type_ids")
            issues.append(Issue("value.invalid", where, {"reason": "resource_types_only_for_resource"}))
        if definition.type == FieldType.IMAGE and definition.required:
            # a resource can't be made before its picture is uploaded, and a picture may go
            issues.append(Issue("field.image_required", ("field_defs", index, "required"), {"key": definition.key}))
        if definition not in stored:
            issues.extend(_type_issues(definition, active, index))
    return issues


def _type_issues(definition: FieldDef, types: Mapping[str, CustomFieldType], index: int) -> list[Issue]:
    settings_path = ("field_defs", index, "settings")
    refused = Issue("value.invalid", settings_path, {"reason": "settings_not_allowed"})
    if definition.type in CORE_TYPES:
        return [refused] if definition.settings else []
    custom = types.get(definition.type)
    if custom is None:
        return [Issue("field.unknown_type", ("field_defs", index, "type"), {"type": definition.type})]
    if custom.settings is None:
        return [refused] if definition.settings else []
    return model_issues(custom.settings, definition.settings or {}, settings_path)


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
            options = [o.value for o in definition.options or ()]
            if definition.multiple:
                return _check_select_list(path, value, options)
            if not isinstance(value, str):
                return Issue("field.invalid_type", path, {"expected": "select"})
            if value not in options:
                return Issue("field.invalid_option", path, {"options": options})
        case FieldType.PRINCIPALS:
            return _check_principals(path, value)
        case FieldType.IMAGE:
            if not is_file_id(value):
                return Issue("field.invalid_type", path, {"expected": "image"})
        case FieldType.RESOURCE:
            if not is_resource_ref(value):
                return Issue("field.invalid_type", path, {"expected": "resource"})
        case _:  # a plugin's type: its check decides
            pass
    return None


def _check_select_list(path: tuple[str | int, ...], value: object, options: list[str]) -> Issue | None:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in cast(list[object], value)):
        return Issue("field.invalid_type", path, {"expected": "select_list"})
    values = cast(list[str], value)
    unknown = [item for item in values if item not in options]
    if unknown:
        return Issue("field.invalid_option", path, {"options": options, "values": unknown})
    if len(set(values)) != len(values):
        return Issue("value.invalid", path, {"reason": "duplicate"})
    return None


def is_file_id(value: object) -> bool:
    """Whether `value` is an `image` field's value: a file's id, a UUID as text. Whether the tenant has that file is
    the service's check (`field.file_not_found`)."""
    if not isinstance(value, str):
        return False
    try:
        uuid.UUID(value)
    except ValueError:
        return False
    return True


def is_resource_ref(value: object) -> bool:
    """Whether `value` is a `resource` field's value: a resource's id, a UUID as text (M10 spec §3.4). Whether the
    tenant has that resource is the service's check (`reference.not_found`)."""
    return is_file_id(value)


def canonical_refs(defs: Sequence[FieldDef], values: Mapping[str, object]) -> dict[str, object]:
    """`values` with each `resource` reference spelled as `str(UUID)`, so equal references compare equal when stored."""
    refs = {d.key for d in defs if d.type == FieldType.RESOURCE}
    return {
        key: str(uuid.UUID(value)) if key in refs and isinstance(value, str) and is_resource_ref(value) else value
        for key, value in values.items()
    }


def unique_key(definition: FieldDef, value: object) -> str:
    """How a `unique` field's values compare (M10 spec §3.4): text ignoring case, the rest as stored."""
    return str(value).lower() if definition.type == FieldType.TEXT else str(value)


def is_principal(value: object) -> bool:
    """Whether `value` is one entry of a `principals` value: exactly `kind` (`user` or `group`) and an `id` of 1–255
    characters."""
    if not isinstance(value, dict):
        return False
    entry = cast(dict[object, object], value)
    if set(entry) != {"kind", "id"}:
        return False
    kind, id = entry["kind"], entry["id"]
    return kind in _PRINCIPAL_KINDS and isinstance(id, str) and 1 <= len(id) <= 255


def principal_key(value: Mapping[str, object]) -> str:
    """An entry of a `principals` value as one string, `user:<id>` or `group:<id>`: how filters and names key them."""
    return f"{value['kind']}:{value['id']}"


def _check_principals(path: tuple[str | int, ...], value: object) -> Issue | None:
    if not isinstance(value, list) or not all(is_principal(item) for item in cast(list[object], value)):
        return Issue("field.invalid_type", path, {"expected": "principals"})
    entries = cast(list[dict[str, object]], value)
    if len({principal_key(entry) for entry in entries}) != len(entries):
        return Issue("value.invalid", path, {"reason": "duplicate"})
    if len(entries) > MAX_PRINCIPALS:
        return Issue("value.invalid", path, {"reason": "too_many", "max": MAX_PRINCIPALS})
    return None


def _no_value(definition: FieldDef, value: object) -> bool:
    """None, a missing key, and for a list-valued field (`principals`, a `select` with `multiple`) an empty list."""
    if value is None:
        return True
    listed = definition.type == FieldType.PRINCIPALS or (definition.type == FieldType.SELECT and definition.multiple)
    return listed and isinstance(value, list) and not value


def validate_values(
    defs: Sequence[FieldDef],
    values: Mapping[str, object],
    types: Mapping[str, CustomFieldType] | None = None,
    *,
    read: object | None = None,
) -> list[Issue]:
    """Check `fields` against `field_defs`. `None` and a missing key both mean "no value". A plugin type's value is
    JSON of at most `MAX_VALUE_BYTES`, then goes to its check; an unavailable field is neither required nor checked
    (`kept_values` keeps its value). A type that `reads` gets `read`, the write's session; without one its check is
    skipped (M10 spec §3.4)."""
    active = types or {}
    issues: list[Issue] = []
    defined = {d.key for d in defs}
    for definition in defs:
        custom = _custom(definition, active)
        if custom is _UNAVAILABLE:
            continue
        value = values.get(definition.key)
        if _no_value(definition, value):
            if definition.required:
                issues.append(Issue("field.required", ("fields", definition.key)))
            continue
        if custom is None:
            issue = _check_value(definition, value)
        else:
            issue = _plugin_value_issue(definition.key, value)
            field_type, settings = custom
            if issue is None and field_type.reads and read is None:
                continue
            if issue is None:
                found = (
                    field_type.check(value, settings, read) if field_type.reads else field_type.check(value, settings)
                )
                issue = None if found is None else Issue(found[0], ("fields", definition.key), dict(found[1]))
        if issue is not None:
            issues.append(issue)
    issues.extend(Issue("field.unknown", ("fields", key)) for key in values if key not in defined)
    return issues


def _plugin_value_issue(key: str, value: object) -> Issue | None:
    """The core caps a plugin type's value as it caps every value a member writes, before the type's check sees it."""
    size = _json_size(value)
    if size is None:
        return Issue("value.invalid", ("fields", key), {"reason": "not_json"})
    if size > MAX_VALUE_BYTES:
        return Issue("value.invalid", ("fields", key), {"max_bytes": MAX_VALUE_BYTES})
    return None


def kept_values(
    defs: Sequence[FieldDef],
    types: Mapping[str, CustomFieldType] | None,
    stored: Mapping[str, object],
    sent: Mapping[str, object],
) -> tuple[dict[str, object], list[Issue]]:
    """The values a write saves, given the `stored` ones and those `sent` (M4 spec §7): an unavailable field keeps its
    stored value whether `sent` leaves it out or sends it unchanged (no value and None alike), and sending a different
    value is `field.type_unavailable`. Every other value is `sent`'s, for the write's checks to decide."""
    active = types or {}
    values = dict(sent)
    issues: list[Issue] = []
    for definition in defs:
        if _custom(definition, active) is not _UNAVAILABLE:
            continue
        key = definition.key
        if key in sent and sent[key] != stored.get(key):
            issues.append(Issue("field.type_unavailable", ("fields", key), {"type": definition.type}))
        values.pop(key, None)
        if key in stored:
            values[key] = stored[key]
    return values, issues


def visible_values(defs: Sequence[FieldDef], values: Mapping[str, object]) -> dict[str, object]:
    """The stored values whose keys are still defined; keys removed from `field_defs` are hidden (spec §2.3)."""
    defined = {d.key for d in defs}
    return {key: value for key, value in values.items() if key in defined}
