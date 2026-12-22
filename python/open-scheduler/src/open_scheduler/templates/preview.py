"""A template's preview (M9 spec §3.5): what applying it would make, as facts a UI words itself. It reads the document
only (no tenant data, no permission): `$param` takes the given value or the default (a given null: absent), `$ref`
reads as the referred item's name, texts are picked in the locale, and a blocked period's `$relative` time is the
instant applying it now would make, in the workspace's zone."""

from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any, Final, cast
from zoneinfo import ZoneInfo

from ..schemas import (
    PreviewAssignmentOut,
    PreviewBlockedPeriodOut,
    PreviewBookingTypeOut,
    PreviewFieldOut,
    PreviewNodeOut,
    PreviewQuotaOut,
    PreviewResourceTypeOut,
    PreviewRuleOut,
    PreviewWorkspaceOut,
    TemplatePreviewOut,
)
from .document import SECTIONS, is_localized, localized, parameter_defaults, tree_nodes
from .substitute import relative_time

__all__ = ["TREE_LEVELS", "template_preview"]

TREE_LEVELS: Final = 3
"""The tree's levels a preview shows; below them, a node's `more` counts what is left out."""


class _Reader:
    def __init__(self, document: Mapping[str, Any], locale: str, parameters: Mapping[str, object]) -> None:
        self._locale = locale
        self._values: dict[str, object] = {**parameter_defaults(document), **parameters}
        self._names: dict[str, str] = {}
        for section in SECTIONS:
            items = document.get(section)
            listed = cast(list[object], items) if isinstance(items, list) else []
            found: list[object] = [node for node, _ in tree_nodes(listed, ("tree",))] if section == "tree" else listed
            for item in found:
                if isinstance(item, Mapping):
                    item = cast(Mapping[str, Any], item)
                    ref = item.get("ref")
                    if isinstance(ref, str):
                        self._names[ref] = self.text(item.get("name", item.get("label")))

    def value(self, raw: object) -> object:
        """`raw` with its substitutions made as the preview makes them, and its texts in the locale."""
        if isinstance(raw, Mapping):
            mapping = cast(Mapping[str, object], raw)
            if set(mapping) == {"$param"}:
                return self._values.get(str(mapping["$param"]))
            if set(mapping) == {"$ref"}:
                ref = str(mapping["$ref"])
                return self._names.get(ref, ref)
            if set(mapping) == {"$relative"}:
                return dict(mapping)
            if is_localized(mapping):
                return localized(mapping, self._locale)
            return {key: self.value(item) for key, item in mapping.items()}
        if isinstance(raw, list):
            return [self.value(item) for item in cast(list[object], raw)]
        return raw

    def text(self, raw: object) -> str:
        found = self.value(raw)
        return "" if found is None else str(found)

    def optional_text(self, raw: object) -> str | None:
        found = self.value(raw)
        return None if found is None else str(found)


def _items(document: Mapping[str, Any], section: str) -> list[Mapping[str, Any]]:
    found = document.get(section)
    if not isinstance(found, list):
        return []
    return [cast(Mapping[str, Any], item) for item in cast(list[object], found) if isinstance(item, Mapping)]


def _list(value: object) -> list[object]:
    return cast(list[object], value) if isinstance(value, list) else []


def _zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name) if name else ZoneInfo("UTC")
    except (ValueError, OSError):  # not a zone: the checks name it; the preview counts from UTC
        return ZoneInfo("UTC")


def _time(reader: _Reader, raw: object, zone: ZoneInfo, locale: str) -> object:
    """A blocked period's start or end: a `$relative` one as the instant applying the template now would make in the
    workspace's zone (as the loader makes it), else as the template gives it."""
    found: object = reader.value(raw)
    spec = cast(dict[str, object], found).get("$relative") if isinstance(found, dict) else None
    if isinstance(spec, dict):
        try:
            today = datetime.now(UTC).astimezone(zone).date()
            return relative_time(cast(dict[str, object], spec), today, zone, locale).astimezone(zone).isoformat()
        except (ValueError, KeyError, TypeError, OverflowError):  # a spec the checks refuse
            pass
    return cast(object, found)


def _approval_stages(reader: _Reader, kind: Mapping[str, Any]) -> int:
    """How many stages approve the type's bookings: none unless `approval` is `required`; then its stages, or the
    one implicit stage when it lists none."""
    if reader.value(kind.get("approval")) != "required":
        return 0
    return len(_list(reader.value(kind.get("approval_stages")))) or 1


def _ref(value: object) -> str | None:
    """The ref a `{"$ref": ref}` names; None for anything else."""
    if not isinstance(value, Mapping):
        return None
    mapping = cast(Mapping[str, object], value)
    ref = mapping.get("$ref")
    return ref if len(mapping) == 1 and isinstance(ref, str) else None


def _count(nodes: Sequence[object]) -> int:
    total = 0
    for node in nodes:
        total += 1
        if isinstance(node, Mapping):
            children = cast(Mapping[str, object], node).get("children")
            if isinstance(children, list):
                total += _count(cast(list[object], children))
    return total


def _nodes(reader: _Reader, nodes: Sequence[object], level: int) -> list[PreviewNodeOut]:
    made: list[PreviewNodeOut] = []
    for node in nodes:
        if not isinstance(node, Mapping):
            continue
        node = cast(Mapping[str, object], node)
        raw_children = node.get("children")
        children = cast(list[object], raw_children) if isinstance(raw_children, list) else []
        shown = level < TREE_LEVELS
        made.append(
            PreviewNodeOut(
                label=reader.optional_text(node["label"]) if "label" in node else None,
                resource=reader.optional_text(node["resource"]) if "resource" in node else None,
                children=_nodes(reader, children, level + 1) if shown else [],
                more=0 if shown else _count(children),
            )
        )
    return made


def _rule(reader: _Reader, rule: Mapping[str, Any]) -> PreviewRuleOut:
    kind = str(rule.get("kind", ""))
    on_violation = str(rule.get("on_violation", "reject"))
    if kind == "plugin":
        params = reader.value(rule.get("params", {}))
        return PreviewRuleOut(
            kind=str(rule.get("name", kind)),
            settings=cast(dict[str, Any], params) if isinstance(params, dict) else {},
            on_violation=on_violation,
        )
    settings = {key: reader.value(value) for key, value in rule.items() if key not in ("kind", "on_violation")}
    return PreviewRuleOut(kind=kind, settings=settings, on_violation=on_violation)


def template_preview(
    document: Mapping[str, Any], *, locale: str, parameters: Mapping[str, object]
) -> TemplatePreviewOut:
    """The preview of a checked template document (`check_document` found nothing) in `locale`, with `parameters`
    over the parameters' defaults."""
    reader = _Reader(document, locale, parameters)
    workspace = cast(Mapping[str, Any], document.get("workspace") or {})
    views = reader.value(workspace.get("views", {}))
    zone = _zone(reader.optional_text(workspace.get("time_zone")))
    counted: dict[str, int] = {}  # each resource type's resources, by its ref
    for resource in _items(document, "resources"):
        if (kind_ref := _ref(resource.get("type"))) is not None:
            counted[kind_ref] = counted.get(kind_ref, 0) + 1
    counting: dict[str, list[str]] = {}  # the quotas that count each booking type, by its ref, in the document's order
    for quota in _items(document, "quotas"):
        name = reader.text(quota.get("name"))
        for type_ref in dict.fromkeys(ref for item in _list(quota.get("booking_types")) if (ref := _ref(item))):
            counting.setdefault(type_ref, []).append(name)
    resource_types = [
        PreviewResourceTypeOut(
            name=reader.text(kind.get("name")),
            fields=[
                PreviewFieldOut(
                    key=str(field.get("key", "")),
                    name=reader.text(field.get("label", field.get("key", ""))),
                    type=str(field.get("type", "")),
                    required=bool(field.get("required", False)),
                )
                for field in _items(kind, "field_defs")
            ],
            resources=counted.get(ref, 0) if isinstance(ref := kind.get("ref"), str) else 0,
        )
        for kind in _items(document, "resource_types")
    ]
    booking_types = [
        PreviewBookingTypeOut(
            name=reader.text(kind.get("name")),
            color=reader.optional_text(kind.get("color")),
            granularity=reader.optional_text(kind.get("granularity")),
            approval_stages=_approval_stages(reader, kind),
            quotas=list(counting.get(ref, [])) if isinstance(ref := kind.get("ref"), str) else [],
            rules=[_rule(reader, rule) for rule in _items(kind, "rules")],
        )
        for kind in _items(document, "booking_types")
    ]
    quotas = [
        PreviewQuotaOut(
            name=reader.text(quota.get("name")),
            booking_types=[str(name) for name in _list(reader.value(quota.get("booking_types", [])))],
            allowance=reader.value(quota.get("allowance")),
            unit=reader.optional_text(quota.get("unit")),
            per=reader.optional_text(quota.get("per")),
            period=reader.optional_text(quota.get("period")),
        )
        for quota in _items(document, "quotas")
    ]
    blocked = [
        PreviewBlockedPeriodOut(
            name=reader.text(period.get("name")),
            start=_time(reader, period.get("start"), zone, locale),
            end=_time(reader, period.get("end"), zone, locale),
        )
        for period in _items(document, "blocked_periods")
    ]
    assignments: list[PreviewAssignmentOut] = []
    for item in _items(document, "assignments"):
        principal = reader.value(item.get("principal"))
        everyone = isinstance(principal, dict) and cast(dict[str, object], principal).get("kind") == "everyone"
        assignments.append(
            PreviewAssignmentOut(
                role=str(item.get("preset", "")),
                principal=None if everyone or not isinstance(principal, dict) else cast(dict[str, Any], principal),
            )
        )
    raw_tree = document.get("tree")
    return TemplatePreviewOut(
        workspace=PreviewWorkspaceOut(
            name=reader.text(workspace.get("name")),
            time_zone=reader.optional_text(workspace.get("time_zone")),
            views=cast(dict[str, Any], views) if isinstance(views, dict) else {},
        ),
        resource_types=resource_types,
        tree=_nodes(reader, cast(list[object], raw_tree) if isinstance(raw_tree, list) else [], 1),
        booking_types=booking_types,
        quotas=quotas,
        blocked_periods=blocked,
        assignments=assignments,
        samples=len(_items(document, "bookings")),
    )
