"""The template format (M4 spec §13.1), checked without a database: structure, refs and parameters (§13.4: what pack
templates are checked for at startup). The rest, such as whether a name is long enough, is checked when a template is
applied, by the input models and services it goes through.

A template is a JSON object whose sections take the API's input shapes, with four substitutions: `{"$ref": name}`
for the id of an item of the template, `{"$param": key}` for a parameter's value, localized text (`{"en": …, "de": …}`)
for a name, label, description or private label, and `{"$relative": {"anchor": a, "years": y, "months": m, "days": n,
"time": "HH:MM"}}` for a time in `blocked_periods` and `bookings` (M8 spec §8.1: `anchor` is `day`, `week`, `month` or
`year`, the offsets default to 0). A parameter may carry a `default`. Nothing inside
`metadata` is looked at, and localized text isn't looked for inside `fields`, `params` and `settings`, which hold
values, not text.

Every walk here is iterative: a document nested deeper than `MAX_DEPTH` is refused before anything recurses.
"""

import json
import re
from collections.abc import Iterator, Mapping, Sequence
from typing import Any, Final, cast

from ..engine.fields import (
    CustomFieldType,
    FieldDef,
    FieldType,
    Issue,
    model_issues,
    validate_field_defs,
    validate_values,
)
from ..engine.texts import TEXT_LOCALE_PATTERN, best_tag

__all__ = [
    "FORMAT",
    "KINDS",
    "MAX_BOOKINGS",
    "MAX_BYTES",
    "MAX_DEPTH",
    "MAX_ITEMS",
    "MAX_PARAMETERS",
    "MAX_RELATIVE_DAYS",
    "SECTIONS",
    "SHARED",
    "TEXT_KEYS",
    "TEXT_LOCALE_PATTERN",
    "UNIT_KEY",
    "Path",
    "Refs",
    "check_document",
    "expected_kind",
    "is_localized",
    "is_substitution",
    "is_unit",
    "localized",
    "parameter_defaults",
    "parameter_defs",
    "refs_of",
    "tree_nodes",
]

FORMAT: Final = 1
MAX_BYTES: Final = 1_048_576  # as compact UTF-8 JSON
MAX_ITEMS: Final = 1_000  # per section; the tree's nodes in all
MAX_BOOKINGS: Final = 500
MAX_PARAMETERS: Final = 50
MAX_DEPTH: Final = 64  # levels below the document
MAX_RELATIVE_DAYS: Final = 3_660
MAX_RELATIVE_MONTHS: Final = 120
MAX_RELATIVE_YEARS: Final = 10
ANCHORS: Final = frozenset({"day", "week", "month", "year"})
MAX_LOCALES: Final = 50

SECTIONS: Final = (
    "calendars",
    "resource_types",
    "resources",
    "tree",
    "booking_types",
    "quotas",
    "blocked_periods",
    "assignments",
    "bookings",
)
KINDS: Final[Mapping[str, str]] = {
    "calendars": "calendar",
    "resource_types": "resource_type",
    "resources": "resource",
    "tree": "node",
    "booking_types": "booking_type",
    "quotas": "quota",
    "blocked_periods": "blocked_period",
    "assignments": "assignment",
    "bookings": "booking",
}
"""The kind of item each section holds: what its items' refs name."""
SHARED: Final = frozenset({"calendars", "resource_types", "resources"})
"""Sections of records the tenant shares (spec §13.2): their items may carry an `id` or `external_id` to match."""
UNIT_KEY: Final = "capacity_unit"
TEXT_KEYS: Final = frozenset({"name", "label", "description", "private_label", "category", UNIT_KEY})
"""Where localized text may stand. `capacity_unit` among them: it lands in sentences ("3 of 10 units free"), so each of
its languages may have a singular too (`is_unit`), and applying keeps them all instead of picking one."""

_TOP_KEYS: Final = frozenset({"format", "name", "description", "parameters", "workspace", *SECTIONS})
_VALUE_KEYS: Final = frozenset({"fields", "params", "settings"})
_NODE_KEYS: Final = frozenset({"ref", "label", "resource", "children"})
_SUBSTITUTIONS: Final = frozenset({"$ref", "$param", "$relative"})
_RELATIVE_SECTIONS: Final = frozenset({"blocked_periods", "bookings"})
_REF: Final = re.compile(r"^[A-Za-z0-9_.-]{1,100}$")
_LOCALE: Final = re.compile(TEXT_LOCALE_PATTERN)
_TIME: Final = re.compile(r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$")
_ANY: Final = -1  # in a place's pattern: any list index

Path = tuple[str | int, ...]
Refs = dict[str, tuple[str, Path]]
"""Each ref of a document: the kind of item it names and where that item is."""

# Where a `$ref` names a known kind: section → (the path inside the item, `_ANY` for an index) → kind (spec §13.1).
_REF_PLACES: Final[Mapping[str, tuple[tuple[Path, str], ...]]] = {
    "calendars": ((("parent",), "calendar"),),
    "resource_types": (
        (("calendar",), "calendar"),
        (("field_defs", _ANY, "resource_types", _ANY), "resource_type"),  # a `resource` field's (M10 spec §3.4)
    ),
    "resources": ((("type",), "resource_type"), (("calendar",), "calendar")),
    "tree": ((("resource",), "resource"),),
    "booking_types": (
        (("rules", _ANY, "booking_types", _ANY), "booking_type"),
        (("resource_types", _ANY), "resource_type"),  # M10 spec §3.6
        (("rules", _ANY, "resources", _ANY), "resource"),  # M10 spec §3.7
    ),
    "quotas": ((("booking_types", _ANY), "booking_type"), (("allowances", _ANY, "subject"), "resource")),
    "blocked_periods": ((("booking_types", _ANY), "booking_type"), (("nodes", _ANY), "node")),
    "bookings": (
        (("type",), "booking_type"),
        (("resources", _ANY), "resource"),
        (("resources", _ANY, "resource"), "resource"),
    ),
}


def _issue(path: Path, reason: str, **params: object) -> Issue:
    return Issue("value.invalid", path, {"reason": reason, **params})


def is_substitution(value: object) -> bool:
    """An object with a key that starts with `$`: a substitution, well-formed or not."""
    if not isinstance(value, dict):
        return False
    return any(isinstance(k, str) and k.startswith("$") for k in cast(dict[object, object], value))


def is_localized(value: object) -> bool:
    """Localized text: an object of 1 to 50 locale tags, each to a string."""
    if not isinstance(value, dict):
        return False
    items = cast(dict[object, object], value)
    return (
        not is_substitution(items)
        and 0 < len(items) <= MAX_LOCALES
        and all(isinstance(k, str) and _LOCALE.match(k) and isinstance(v, str) for k, v in items.items())
    )


def localized(value: object, locale: str) -> object:
    """Localized text's pick (spec §13.1): the locale's, from its longest tag down (`de-AT`, then `de`), then English,
    then the first one given. Any other value as it is."""
    if not is_localized(value):
        return value
    texts = cast(dict[str, str], value)
    return texts[best_tag(texts, locale) or next(iter(texts))]


def is_unit(value: object) -> bool:
    """A capacity unit by locale: localized text whose values may also be `{"one": …, "other": …}`, `one` optional."""
    if not isinstance(value, dict):
        return False
    items = cast(dict[object, object], value)
    return is_localized({tag: _unit_label(text) for tag, text in items.items()})


def _unit_label(text: object) -> object:
    if not isinstance(text, dict):
        return text
    labels = cast(dict[object, object], text)
    known = labels.keys() <= {"one", "other"} and isinstance(labels.get("one"), str | None)
    return labels.get("other") if known else None


def expected_kind(section: str, inner: Path) -> str | None:
    """The kind a `$ref` at `inner` (a path inside an item of `section`) must name, if its place takes one kind."""
    for pattern, kind in _REF_PLACES.get(section, ()):
        if len(pattern) == len(inner) and all(
            part == item or (part == _ANY and isinstance(item, int)) for part, item in zip(pattern, inner, strict=True)
        ):
            return kind
    return None


def tree_nodes(tree: Sequence[object], path: Path) -> Iterator[tuple[object, Path]]:
    """Each node of a tree, depth first in the document's order, with its path."""
    stack: list[tuple[object, Path]] = [(node, (*path, i)) for i, node in reversed(list(enumerate(tree)))]
    while stack:
        node, at = stack.pop()
        yield node, at
        if isinstance(node, dict):
            children = cast(dict[str, object], node).get("children")
            if isinstance(children, list):
                items = cast(list[object], children)
                stack.extend((child, (*at, "children", i)) for i, child in reversed(list(enumerate(items))))


def _items(document: Mapping[str, object], section: str) -> Iterator[tuple[object, Path]]:
    found = document.get(section)
    if not isinstance(found, list):
        return
    items = cast(list[object], found)
    if section == "tree":
        yield from tree_nodes(items, ("template", "tree"))
    else:
        yield from ((item, ("template", section, i)) for i, item in enumerate(items))


def refs_of(document: object) -> Refs:
    """Every ref of a document, the first of each name, with its kind and place."""
    refs: Refs = {}
    if isinstance(document, dict):
        for section in SECTIONS:
            for item, path in _items(cast(dict[str, object], document), section):
                if isinstance(item, dict):
                    ref = cast(dict[str, object], item).get("ref")
                    if isinstance(ref, str) and ref not in refs:
                        refs[ref] = (KINDS[section], path)
    return refs


def _localize_all(value: object, locale: str) -> object:
    """A copy with each localized text at a text key picked (a parameter's definition: shallow, checked depth)."""
    if isinstance(value, list):
        return [_localize_all(v, locale) for v in cast(list[object], value)]
    if isinstance(value, dict):
        return {
            k: localized(v, locale) if k in TEXT_KEYS else _localize_all(v, locale)
            for k, v in cast(dict[str, object], value).items()
        }
    return value


def _definition(parameter: Mapping[str, object]) -> dict[str, object]:
    """A parameter item without its `default`: the field definition it is."""
    return {key: value for key, value in parameter.items() if key != "default"}


def parameter_defs(document: Mapping[str, Any], locale: str) -> list[FieldDef]:
    """A checked document's parameters, as field definitions in `locale`."""
    return [FieldDef.model_validate(_localize_all(_definition(p), locale)) for p in document.get("parameters", [])]


def parameter_defaults(document: Mapping[str, Any]) -> dict[str, object]:
    """A checked document's parameters' defaults, by key: what applying uses for a parameter that isn't given."""
    return {
        cast(str, p["key"]): p["default"]
        for p in cast(list[dict[str, object]], document.get("parameters", []))
        if p.get("default") is not None
    }


def _entries(value: object) -> Iterator[tuple[str | int, object]]:
    if isinstance(value, dict):
        return iter(cast(dict[str | int, object], value).items())
    return enumerate(cast(list[object], value))


def _too_big(document: dict[str, object]) -> Issue | None:
    """`too_deep` at the first value below `MAX_DEPTH` levels, or `too_large` once the document can't fit in
    `MAX_BYTES`: each value takes at least a byte and each text its length, so their sum never passes a document that
    fits. One iterator per open container and the keys that lead to it: memory grows with the depth, not the size, and
    a huge document stops being read at the limit."""
    root: Path = ("template",)
    least = 0  # bytes the compact JSON takes at the least
    keys: list[str | int] = []
    stack = [_entries(document)]
    while stack:
        entry = next(stack[-1], None)
        if entry is None:
            stack.pop()
            if keys:
                keys.pop()
            continue
        key, value = entry
        least += 1 + (len(key) if isinstance(key, str) else 0) + (len(value) if isinstance(value, str) else 0)
        if least > MAX_BYTES:
            return _issue(root, "too_large", max_bytes=MAX_BYTES)
        if len(stack) > MAX_DEPTH:
            return _issue((*root, *keys, key), "too_deep", max_depth=MAX_DEPTH)
        if isinstance(value, dict | list):
            keys.append(key)
            stack.append(_entries(cast(object, value)))
    return None


_OFFSET_BOUNDS: Final = {"years": MAX_RELATIVE_YEARS, "months": MAX_RELATIVE_MONTHS, "days": MAX_RELATIVE_DAYS}


def _relative_ok(value: object) -> bool:
    """`anchor`, `years`, `months`, `days` (at least one of them; ints in bounds) and `time` (M8 spec §8.1)."""
    if not isinstance(value, dict):
        return False
    spec = cast(dict[str, object], value)
    time = spec.get("time", "00:00")
    return (
        set(spec) <= {"anchor", *_OFFSET_BOUNDS, "time"}
        and any(key in spec for key in ("anchor", *_OFFSET_BOUNDS))
        and isinstance(anchor := spec.get("anchor", "day"), str)  # a list can't be looked up in a set
        and anchor in ANCHORS
        and all(
            type(spec.get(key, 0)) is int and abs(cast(int, spec.get(key, 0))) <= bound
            for key, bound in _OFFSET_BOUNDS.items()
        )
        and isinstance(time, str)
        and _TIME.match(time) is not None
    )


class _Checker:
    def __init__(self, document: dict[str, object], field_types: Mapping[str, CustomFieldType] | None) -> None:
        self.document = document
        self.field_types = field_types
        self.issues: list[Issue] = []
        self.refs: Refs = {}
        self.params: set[str] = set()

    def run(self) -> list[Issue]:
        root: Path = ("template",)
        document = self.document
        if "format" not in document:
            self.issues.append(_issue((*root, "format"), "missing"))
        elif not (type(document["format"]) is int and document["format"] == FORMAT):
            self.issues.append(_issue((*root, "format"), "unknown_format"))
        self.issues.extend(_issue((*root, key), "extra_forbidden") for key in document if key not in _TOP_KEYS)
        self.issues.extend(_issue((*root, key), "missing") for key in ("name", "workspace") if key not in document)
        self._parameters()
        heading = {key: document[key] for key in ("name", "description") if key in document}
        self._walk(heading, root, "document", None, substitutions=False)
        workspace = document.get("workspace")
        if "workspace" in document:
            self._item(workspace, (*root, "workspace"), "workspace", None)
        good = [section for section in SECTIONS if section in document and self._sized(section)]
        self._collect_refs(good)
        for section in good:
            for item, path in _items(document, section):
                self._item(item, path, section, path[2] if section != "tree" else None)
        return self.issues

    def _sized(self, section: str) -> bool:
        items = self.document[section]
        path: Path = ("template", section)
        if not isinstance(items, list):
            self.issues.append(_issue(path, "list_type"))
            return False
        limit = MAX_BOOKINGS if section == "bookings" else MAX_ITEMS
        count = (
            sum(1 for _ in tree_nodes(cast(list[object], items), path))
            if section == "tree"
            else len(cast(list[object], items))
        )
        if count > limit:
            self.issues.append(_issue(path, "too_long", max_length=limit))
            return False
        return True

    def _parameters(self) -> None:
        if "parameters" not in self.document:
            return
        path: Path = ("template", "parameters")
        found = self.document["parameters"]
        if not isinstance(found, list):
            self.issues.append(_issue(path, "list_type"))
            return
        parameters = cast(list[object], found)
        if len(parameters) > MAX_PARAMETERS:
            self.issues.append(_issue(path, "too_long", max_length=MAX_PARAMETERS))
            return
        defs: list[FieldDef] = []
        places: list[int] = []
        for index, raw in enumerate(parameters):
            at = (*path, index)
            if not isinstance(raw, dict):
                self.issues.append(_issue(at, "dict_type"))
                continue
            definition = cast(dict[str, object], raw)
            key = definition.get("key")
            if isinstance(key, str):
                self.params.add(key)
            before = len(self.issues)
            self._walk(definition, at, "parameters", None, substitutions=False)
            if len(self.issues) > before:
                continue
            plain = _localize_all(_definition(definition), "en")
            problems = model_issues(FieldDef, plain, at)
            if problems:
                self.issues.extend(problems)
                continue
            parameter = FieldDef.model_validate(plain)
            if parameter.unique:  # a parameter is one value: nothing to be unique among (M10 spec §3.4)
                self.issues.append(_issue((*at, "unique"), "unique_on_resource_types"))
                continue
            if parameter.type == FieldType.RESOURCE:  # no resource exists while a template is read
                self.issues.append(_issue((*at, "type"), "type_not_allowed"))
                continue
            defs.append(parameter)
            places.append(index)
        before = len(self.issues)
        for issue in validate_field_defs(defs, self.field_types):
            _, index, *rest = issue.path
            self.issues.append(Issue(issue.code, (*path, places[cast(int, index)], *rest), issue.params))
        if len(self.issues) == before:
            self._defaults(defs, places, cast(list[dict[str, object]], parameters), path)

    def _defaults(
        self, defs: Sequence[FieldDef], places: Sequence[int], parameters: Sequence[dict[str, object]], path: Path
    ) -> None:
        """Each default, checked as its parameter's value."""
        for definition, index in zip(defs, places, strict=True):
            default = parameters[index].get("default")
            if default is None:
                continue
            found = validate_values([definition], {definition.key: default}, self.field_types)
            if found:
                self.issues.append(_issue((*path, index, "default"), "parameter_default", code=found[0].code))

    def _collect_refs(self, sections: Sequence[str]) -> None:
        for section in sections:
            for item, path in _items(self.document, section):
                if not isinstance(item, dict) or "ref" not in item:
                    continue
                ref = cast(dict[str, object], item)["ref"]
                if not isinstance(ref, str) or _REF.match(ref) is None:
                    self.issues.append(_issue((*path, "ref"), "ref_pattern"))
                elif ref in self.refs:
                    self.issues.append(_issue((*path, "ref"), "duplicate_ref"))
                else:
                    self.refs[ref] = (KINDS[section], path)

    def _item(self, item: object, path: Path, section: str, index: str | int | None) -> None:
        if not isinstance(item, dict):
            self.issues.append(_issue(path, "dict_type"))
            return
        fields = cast(dict[str, object], item)
        if "workspace_id" in fields:
            self.issues.append(_issue((*path, "workspace_id"), "extra_forbidden"))
        if section == "tree":
            self.issues.extend(_issue((*path, key), "extra_forbidden") for key in fields if key not in _NODE_KEYS)
            children = fields.get("children")
            if "children" in fields and not isinstance(children, list):
                self.issues.append(_issue((*path, "children"), "list_type"))
            fields = {k: v for k, v in fields.items() if k in _NODE_KEYS and k not in ("children", "ref")}
        elif "id" in fields and section not in SHARED:
            self.issues.append(_issue((*path, "id"), "id_not_allowed"))
        self._walk(
            {k: v for k, v in fields.items() if k not in ("ref", "workspace_id")},
            path,
            section,
            index if isinstance(index, int) else None,
            substitutions=True,
        )

    def _walk(
        self, fields: Mapping[str, object], path: Path, section: str, index: int | None, *, substitutions: bool
    ) -> None:
        """Look through an item's values, in the document's order, for substitutions and localized text."""
        stack: list[tuple[object, Path, bool]] = [
            (value, (key,), key in _VALUE_KEYS) for key, value in reversed(list(fields.items())) if key != "metadata"
        ]
        while stack:
            value, inner, in_values = stack.pop()
            at = (*path, *inner)
            if isinstance(value, list):
                stack.extend(
                    (v, (*inner, i), in_values) for i, v in reversed(list(enumerate(cast(list[object], value))))
                )
                continue
            if not isinstance(value, dict):
                continue
            mapping = cast(dict[str, object], value)
            if is_substitution(mapping):
                if not substitutions:
                    self.issues.append(_issue(at, "unknown_substitution"))
                else:
                    self._substitution(mapping, at, section, inner, index, in_values)
                continue
            key = inner[-1]
            if isinstance(key, str) and key in TEXT_KEYS and not in_values:
                if not (is_unit(mapping) if key == UNIT_KEY else is_localized(mapping)):
                    self.issues.append(_issue(at, "localized_text"))
                continue
            stack.extend(
                (v, (*inner, k), in_values or k in _VALUE_KEYS)
                for k, v in reversed(list(mapping.items()))
                if k != "metadata"
            )

    def _substitution(
        self, value: dict[str, object], at: Path, section: str, inner: Path, index: int | None, in_values: bool
    ) -> None:
        if len(value) != 1 or next(iter(value)) not in _SUBSTITUTIONS:
            self.issues.append(_issue(at, "unknown_substitution"))
            return
        ((name, argument),) = value.items()
        if name == "$relative":
            if section not in _RELATIVE_SECTIONS or inner not in (("start",), ("end",)):
                self.issues.append(_issue(at, "relative_not_allowed"))
            elif not _relative_ok(argument):
                self.issues.append(_issue(at, "relative"))
            return
        if not isinstance(argument, str):
            self.issues.append(_issue(at, "unknown_substitution"))
            return
        if name == "$param":
            if argument not in self.params:
                self.issues.append(_issue(at, "unknown_param"))
            return
        found = self.refs.get(argument)
        if found is None:
            self.issues.append(_issue(at, "unknown_ref"))
            return
        kind, target = found
        expected = None if in_values else expected_kind(section, inner)
        in_fields = section == "resources" and len(inner) == 2 and inner[0] == "fields"
        if in_fields and index is not None and self._resource_field(index, inner[1]):
            expected = "resource"  # a `resource` field's value names a resource (M10 spec §3.4)
        if expected is not None and kind != expected:
            self.issues.append(_issue(at, "ref_kind", expected=expected))
        elif section == "calendars" and inner == ("parent",) and index is not None and cast(int, target[2]) >= index:
            self.issues.append(_issue(at, "ref_order"))

    def _resource_field(self, index: int, key: str | int) -> bool:
        """Whether `key` is a `resource` field of the type the document's resource `index` names by `$ref`."""
        item = _cast_list(self.document.get("resources"))[index]
        kind = cast(dict[str, object], item).get("type") if isinstance(item, dict) else None
        ref = cast(dict[str, object], kind).get("$ref") if isinstance(kind, dict) else None
        found = self.refs.get(ref) if isinstance(ref, str) else None
        if found is None or found[0] != "resource_type":
            return False
        type_item = _cast_list(self.document.get("resource_types"))[cast(int, found[1][2])]
        defs = cast(dict[str, object], type_item).get("field_defs") if isinstance(type_item, dict) else None
        found_defs = [cast(dict[str, object], d) for d in _cast_list(defs) if isinstance(d, dict)]
        return any(d.get("key") == key and d.get("type") == FieldType.RESOURCE.value for d in found_defs)


def _cast_list(value: object) -> list[object]:
    return cast(list[object], value) if isinstance(value, list) else []


def check_document(document: object, *, field_types: Mapping[str, CustomFieldType] | None = None) -> list[Issue]:
    """Every issue of a template's structure, refs and parameters, each at its path from `template`: `value.invalid`
    with a `reason`, or a field definition's own code for a parameter. `field_types`: the active plugins' field types,
    for parameters of a plugin's type."""
    root: Path = ("template",)
    if not isinstance(document, dict):
        return [_issue(root, "dict_type")]
    document = cast(dict[str, object], document)
    too_big = _too_big(document)
    if too_big is not None:
        return [too_big]
    try:
        size = len(json.dumps(document, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8"))
    except (TypeError, ValueError):
        return [_issue(root, "not_json")]
    if size > MAX_BYTES:
        return [_issue(root, "too_large", max_bytes=MAX_BYTES)]
    return _Checker(document, field_types).run()
