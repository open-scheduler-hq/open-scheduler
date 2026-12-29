"""The template format, written for a model: Markdown generated from the
library's input models (`section_models()`) with the loader's translations applied, so the guide names a template's
keys, never the API's. `setup/guide.md` is the guide with no plugins; at run time the installed plugins' rule kinds
and field types are appended. `python -m open_scheduler_ai.setup --write` (run by `just gen-client`) writes
`guide.md` and `example.json`; tests fail when either drifts."""

import json
import re
from collections.abc import Mapping, Sequence
from functools import cache
from pathlib import Path
from typing import Any, Final, cast

from open_scheduler.engine.fields import FieldType
from open_scheduler.permissions import PERMISSIONS, PRESETS
from open_scheduler.plugins.manager import Plugins
from open_scheduler.templates import (
    FORMAT,
    MAX_BOOKINGS,
    MAX_BYTES,
    MAX_ITEMS,
    MAX_PARAMETERS,
    SECTIONS,
    SHARED,
    TEXT_KEYS,
    section_models,
)
from open_scheduler.templates.document import ANCHORS, MAX_RELATIVE_DAYS, MAX_RELATIVE_MONTHS, MAX_RELATIVE_YEARS

__all__ = ["MAX_PLUGIN_PART", "SETUP", "example", "format_guide", "write"]

SETUP: Final = Path(__file__).parent
"""The setup's files: `guide.md`, `example.json`, `instructions.md`."""

MAX_PLUGIN_PART: Final = 20_000
"""The longest the installed plugins' part of the guide gets, in characters; what doesn't fit is left out."""

_TEMPLATE_KEYS: Final[Mapping[str, str]] = {
    "booking_type_ids": "booking_types",
    "resource_type_ids": "resource_types",
    "resource_ids": "resources",
    "node_ids": "nodes",
    "calendar_id": "calendar",
    "resource_id": "resource",
    "booking_type_id": "type",
    "resource_type_id": "type",
    "parent_id": "parent",
}
"""The API's id keys as a template writes them: a `$ref` (or a list of them) under the name the loader translates
(`RENAMES`, a rule's `booking_types` and `resources`, a field definition's `resource_types`, a sample's
`resources`)."""

_LEFT_OUT: Final = frozenset({"workspace_id", "external_id", "group_ids"})
"""Keys a template doesn't write: the workspace's id is added when applying; an `external_id` (like a shared item's
`id`, which no input model has) would match the tenant's own records, which a written template mustn't do; a quota's
groups are the organization's own."""

_API_KEY: Final = re.compile(r"\b(" + "|".join(sorted(_TEMPLATE_KEYS, key=len, reverse=True)) + r"|workspace_id)\b")

_SPEC_NOTE: Final = re.compile(r"\s*\((?:M\d+ )?(?:part [A-Z]\d* )?(?:plan|spec)[^()]*\)|,? M\d+ spec §[\d.]+")

_FIELD_TYPES: Final[Mapping[FieldType, str]] = {
    FieldType.TEXT: "a string",
    FieldType.NUMBER: "a number",
    FieldType.BOOLEAN: "true or false",
    FieldType.DATE: "a date, `YYYY-MM-DD`",
    FieldType.SELECT: "one of its `options`' values (with `multiple`: a list of them)",
    FieldType.PRINCIPALS: "users and groups by the host's ids; resource types only; leave the values out",
    FieldType.IMAGE: "a picture the person uploads later; resource types only; leave the values out",
    FieldType.RESOURCE: (
        'another resource, as `{"$ref": …}`; resource types only; `resource_types` (refs) limits which types'
    ),
}


def _clean(text: str) -> str:
    """A description without the specs' section notes, its API keys as a template writes them."""
    text = _API_KEY.sub(lambda found: _TEMPLATE_KEYS.get(found[1], "the workspace"), _SPEC_NOTE.sub("", text))
    return " ".join(text.split())


def _name(key: str) -> str:
    return _TEMPLATE_KEYS.get(key, key)


def _ref_name(ref: str) -> str:
    return ref.rsplit("/", 1)[-1]


def _type(schema: Mapping[str, Any]) -> str:
    """A schema's type in a few words."""
    if "$ref" in schema:
        return f"`{_ref_name(str(schema['$ref']))}`"
    if "const" in schema:
        const = schema["const"]
        return f"`{const}`" if isinstance(const, str) else f"`{json.dumps(const)}`"
    if "enum" in schema:
        return "one of " + ", ".join(f"`{value}`" for value in schema["enum"])
    for union in ("anyOf", "oneOf"):
        if union in schema:
            parts = [cast(Mapping[str, Any], part) for part in schema[union]]
            shown = [_type(part) for part in parts if part.get("type") != "null"]
            nullable = len(shown) < len(parts)
            return " or ".join(shown) + (" or null" if nullable else "")
    kind = schema.get("type")
    if kind == "array":
        items = cast(Mapping[str, Any], schema.get("items", {}))
        return f"list of {_type(items)}" if items else "list"
    if kind == "object":
        names = cast(Mapping[str, Any], schema.get("propertyNames", {}))
        values = schema.get("additionalProperties")
        keyed = "object" if "enum" not in names else "object keyed by " + ", ".join(f"`{n}`" for n in names["enum"])
        if isinstance(values, dict) and values:
            return f"{keyed} of {_type(cast(Mapping[str, Any], values))}"
        return keyed if keyed != "object" else "JSON object"
    if schema.get("format") == "uuid":
        return '`{"$ref": …}`'
    if kind == "string" and schema.get("format") == "date-time":
        return "an ISO 8601 time"
    if kind == "string" and schema.get("format") == "date":
        return "a date, `YYYY-MM-DD`"
    if kind == "string" and schema.get("format") == "duration":
        return "an ISO 8601 duration (`PT1H`, `P2D`)"
    return str(kind or "any value")


def _limits(schema: Mapping[str, Any]) -> list[str]:
    found: list[str] = []
    for part in [schema, *[cast(Mapping[str, Any], p) for p in schema.get("anyOf", [])]]:
        for key, word in (
            ("minLength", "at least {} character(s)"),
            ("maxLength", "at most {} characters"),
            ("minItems", "at least {} item(s)"),
            ("maxItems", "at most {} items"),
            ("minimum", "≥ {}"),
            ("exclusiveMinimum", "> {}"),
            ("maximum", "≤ {}"),
            ("exclusiveMaximum", "< {}"),
            ("pattern", "matching `{}`"),
        ):
            if key in part:
                found.append(
                    word.format(part[key])
                    .replace("1 character(s)", "1 character")
                    .replace("1 item(s)", "1 item")
                    .replace("(s)", "s")
                )
    return found


def _property(key: str, schema: Mapping[str, Any], required: bool) -> str:
    words = [_type(schema)]
    if required:
        words.append("required")
    words.extend(_limits(schema))
    default = schema.get("default")
    if not required and default not in (None, [], {}):
        number = isinstance(default, str) and re.fullmatch(r"-?\d+(\.\d+)?", default) is not None
        words.append(f"default `{default if number else json.dumps(default, ensure_ascii=False)}`")
    line = f"- `{_name(key)}`: {'; '.join(words)}."
    description = _clean(str(schema.get("description", "")))
    return f"{line} {description}" if description else line


def _object(schema: Mapping[str, Any], *, leave_out: frozenset[str] = frozenset()) -> list[str]:
    required = set(cast(list[str], schema.get("required", [])))
    lines: list[str] = []
    properties = cast(Mapping[str, Mapping[str, Any]], schema.get("properties", {}))
    for key, item in properties.items():
        if key in _LEFT_OUT or key in leave_out:
            continue
        lines.append(_property(key, item, key in required))
    return lines


def _defs(schema: Mapping[str, Any]) -> dict[str, Mapping[str, Any]]:
    return dict(cast(Mapping[str, Mapping[str, Any]], schema.get("$defs", {})))


def _shared(definitions: Mapping[str, Mapping[str, Any]]) -> list[str]:
    lines = ["## Shared definitions", ""]
    for name in sorted(definitions):
        schema = definitions[name]
        lines.append(f"### `{name}`")
        lines.append("")
        description = _clean(str(schema.get("description", "")))
        if description:
            lines.extend([description, ""])
        if "properties" in schema:
            lines.extend(_object(schema))
        else:
            lines.append(f"{_type(schema)}.")
        lines.append("")
    return lines


_SECTION_NOTES: Final[Mapping[str, str]] = {
    "workspace": "One object: the workspace the template makes.",
    "calendars": "Working time: each calendar's `weeks` repeat; a resource or resource type names one by `calendar`.",
    "resource_types": "What kinds of resources there are, with their own fields (`field_defs`).",
    "resources": (
        "The rows of the timeline. `type` names a resource type; `fields` holds values by the type's field keys."
    ),
    "tree": (
        'How the workspace arranges its resources. Each node is a group, `{"label": text, "children": [nodes]}`, '
        'or a resource, `{"resource": {"$ref": …}}`; a node may have a `ref` (a blocked period names nodes). Each '
        "resource appears at most once."
    ),
    "booking_types": "What can be booked, its color, its rules and its approval.",
    "quotas": (
        "Allowances, such as 25 vacation days a year; `allowances` set a resource's own amount. Never `per: group`: "
        "the groups are the organization's own, and an admin picks them later."
    ),
    "blocked_periods": "Times nothing (or none of `booking_types`) may be booked, on the whole tree or on `nodes`.",
    "assignments": "Who may do what in the new workspace: a preset role for a principal.",
    "bookings": (
        'Sample bookings, only when asked for. `resources`: each a `{"$ref": …}`, or '
        '`{"resource": {"$ref": …}, "amount": n}` to use part of its capacity. Times as `$relative`.'
    ),
}


def _section(name: str, schema: Mapping[str, Any], extra: Sequence[str]) -> list[str]:
    title = f"`{name}`" if name == "workspace" else f"`{name}` (a list of items)"
    lines = [f"### {title}", "", _SECTION_NOTES[name], ""]
    if name in SHARED:
        lines.extend(["A shared record: applying makes a new one for each item.", ""])
    lines.extend(_object(schema, leave_out=frozenset({"parent_id"}) if name == "tree" else frozenset()))
    lines.extend(extra)
    lines.append("")
    return lines


def _conventions() -> list[str]:
    texts = ", ".join(f"`{key}`" for key in sorted(TEXT_KEYS))
    anchors = ", ".join(f"`{anchor}`" for anchor in sorted(ANCHORS))
    sections = ", ".join(f"`{section}`" for section in SECTIONS)
    return [
        "# The template format",
        "",
        f"A template is one JSON object of at most {MAX_BYTES:,} bytes as compact JSON, with these keys:",
        "",
        f"- `format`: always `{FORMAT}`.",
        "- `name`: the template's name, localized text, required. `description`: localized text.",
        f"- `parameters`: at most {MAX_PARAMETERS} values the person fills in when applying it. Each is a `FieldDef` "
        '(below) with an optional `default`. Anywhere a value goes, `{"$param": "<key>"}` stands for it.',
        "- `workspace`: required; the workspace it makes.",
        f"- the sections, each a list of at most {MAX_ITEMS:,} items ({MAX_BOOKINGS} for `bookings`): {sections}.",
        "",
        "## Conventions",
        "",
        "- `ref`: any item of a section may have one, a name of `[A-Za-z0-9_.-]`, 1 to 100 characters, unique in the "
        'template. Other items name it with `$ref`, `{"$ref": "<ref>"}`, wherever the format takes an item.',
        f"- Localized text: at the keys {texts}, a string, or an object of strings by locale, such as "
        '`{"en": "Room", "de": "Raum"}`. A `capacity_unit` is counted ("3 of 10 seats free", "1 seat"), so one of its '
        'languages may also be `{"one": "seat", "other": "seats"}`.',
        '- `$param`, `{"$param": "<key>"}`: the parameter\'s value, or its default. With neither, the key it stands '
        "at is left out, so give a required value a default or make its key optional.",
        (
            '- `$relative`, `{"$relative": {…}}`: a time relative to the day the template is applied, in '
            f"`blocked_periods` and `bookings` only. Its keys: `anchor` ({anchors}; default `day`, the day "
            "itself; `week` is the locale's first day of the week), "
            f"`years` (±{MAX_RELATIVE_YEARS}), `months` (±{MAX_RELATIVE_MONTHS}), `days` "
            f"(±{MAX_RELATIVE_DAYS:,}), and `time` (`HH:MM`, `24:00` for the next midnight, default `00:00`), "
            "in the workspace's time zone."
        ),
        "- Never write `id` or `external_id`: they would match records the organization already has.",
        "- Times of day are `HH:MM`; durations are ISO 8601 (`PT30M`, `PT1H`, `P2D`).",
        "",
    ]


def _people() -> list[str]:
    lines = [
        "## Roles and permissions",
        "",
        "An assignment's `preset` is one of these roles, with these permissions:",
        "",
    ]
    lines.extend(
        f"- `{preset}`: {', '.join(f'`{p}`' for p in permissions)}." for preset, permissions in PRESETS.items()
    )
    lines.extend(
        [
            "",
            'An approval stage\'s `{"permission": name}` takes one of: '
            + ", ".join(f"`{permission}`" for permission in PERMISSIONS)
            + '. `{"field": key}` takes a `principals` field of the booked resources\' type.',
            "",
            "## Field types",
            "",
        ]
    )
    lines.extend(f"- `{kind.value}`: {meaning}." for kind, meaning in _FIELD_TYPES.items())
    lines.append("")
    return lines


@cache
def _core() -> str:
    models = section_models()
    definitions: dict[str, Mapping[str, Any]] = {}
    lines = _conventions() + _people() + ["## Sections", ""]
    for name in ("workspace", *SECTIONS):
        schema = models[name].model_json_schema()
        definitions.update(_defs(schema))
        extra: list[str] = []
        if name == "tree":
            extra.append("- `children`: list of nodes, for a group.")
        if name == "quotas":
            allowance = models["allowances"].model_json_schema()
            definitions.update(_defs(allowance))
            extra.append(
                "- `allowances`: list of `QuotaAllowance` (below): a resource's own allowance; its `subject` is a "
                '`{"$ref": …}` to the resource.'
            )
            definitions["QuotaAllowance"] = allowance
        lines.extend(_section(name, schema, extra))
    lines.extend(_shared(definitions))
    return "\n".join(lines).rstrip() + "\n"


def _plugins(plugins: Plugins) -> str:
    lines: list[str] = []
    for name in sorted(plugins.rule_kinds):
        schema = plugins.rule_kinds[name].params.model_json_schema()
        lines.extend(
            [
                f"### Rule kind `{name}`",
                "",
                f'`{{"kind": "plugin", "name": "{name}", "params": {{…}}, "on_violation": …}}`, its params:',
                "",
                *_object(schema),
                "",
            ]
        )
    for name in sorted(plugins.field_types):
        lines.append(f"- Field type `{name}`: an installed plugin's.")
    if not lines:
        return ""
    text = "\n".join(["## Installed plugins", "", *lines]).rstrip() + "\n"
    return text if len(text) <= MAX_PLUGIN_PART else text[: text.rfind("\n", 0, MAX_PLUGIN_PART) + 1]


def format_guide(plugins: Plugins | None) -> str:
    """The template format for a model: the core's (`guide.md`), and the installed plugins' rule kinds and field
    types after it (at most `MAX_PLUGIN_PART` characters)."""
    core = _core()
    if plugins is None:
        return core
    added = _plugins(plugins)
    return f"{core}\n{added}" if added else core


def _without_ids(value: object) -> object:
    if isinstance(value, dict):
        mapping = cast(dict[str, object], value)
        return {key: _without_ids(item) for key, item in mapping.items() if key not in ("id", "external_id")}
    if isinstance(value, list):
        return [_without_ids(item) for item in cast(list[object], value)]
    return value


def example(equipment: Mapping[str, Any]) -> str:
    """`example.json` from the equipment pack: without its sample bookings, `id`s or `external_id`s, compact."""
    document = {key: value for key, value in equipment.items() if key != "bookings"}
    return json.dumps(_without_ids(document), ensure_ascii=False, separators=(",", ":")) + "\n"


def write() -> None:
    """Write `guide.md` and `example.json` from the library and the templates package (a development dependency)."""
    from importlib.resources import files

    (SETUP / "guide.md").write_text(format_guide(None))
    pack = json.loads(files("open_scheduler_products").joinpath("equipment.json").read_text())
    (SETUP / "example.json").write_text(example(pack))
