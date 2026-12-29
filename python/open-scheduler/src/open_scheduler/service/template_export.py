"""Exporting a workspace as a template (M4 spec §13.4): its setup in the template format, read in one read through the
session's services, so the user sees in it what they may read and nothing more.

- Every item is its input model's JSON (made from the read, without the defaults), with ids where the template takes
  refs: `{"$ref": …}` under the template's keys (`calendar`, `type`, `parent`, `booking_types`, `nodes`, …).
- Calendars, resource types and resources, which the tenant shares, keep their `id` and `external_id`, so applying the
  export in the same tenant uses them as they are (§13.2). Workspace-scoped items get no id or external id.
- Refs are made from names (`ref_for`): the workspace's own items' first, then the tenant's records', so applying an
  export and exporting again gives the same document (without resources: the same but for its types and calendars,
  which nothing in the new workspace uses).
- Never bookings, assignments, quotas' allowances and grants (people's data), or a resource's user; nor a quota per
  group (M8 spec §14.9): its groups are this organization's own, and without them it says nothing.
- Without resources, the tree keeps its groups: a group under a resource's node takes that node's place, and a blocked
  period that names a resource's node is left out (it would otherwise cover the whole tree).
- Deleting a booking type or a node leaves its id where rules, quotas and blocked periods named it. Those ids are left
  out, and so is what named only such ids: it applies to no booking, while an empty list would mean "every".
"""

import re
import unicodedata
import uuid
from collections.abc import Callable, Iterable, Sequence
from typing import TYPE_CHECKING, Any, Final, TypeVar, cast

from pydantic import BaseModel

from ..engine.fields import FieldType
from ..schemas import (
    BlockedPeriodIn,
    BlockedPeriodOut,
    BookingTypeIn,
    BookingTypeOut,
    CalendarIn,
    CalendarOut,
    NodeOut,
    Page,
    QuotaIn,
    QuotaOut,
    ResourceIn,
    ResourceOut,
    ResourceTypeIn,
    ResourceTypeOut,
    WorkspaceIn,
    WorkspaceOut,
)
from ..templates import FORMAT, TEXT_KEYS
from .context import Context

if TYPE_CHECKING:
    from . import SchedulerSession

__all__ = ["Exporter", "ref_for"]

T = TypeVar("T")
_NOT_REF: Final = re.compile(r"[^a-z0-9]+")
_REF_LENGTH: Final = 60
_NO_TEXT: Final = frozenset({"fields", "params", "settings", "metadata", "rules"})
"""Keys under which nothing is localized: values, a plugin's settings, metadata, and rules (a plugin rule's `name`
is its kind, not text)."""


def ref_for(name: str, kind: str, taken: set[str]) -> str:
    """A ref made from `name`, added to `taken`: folded to ASCII (accents dropped), lower case, every run of other
    characters as `_`, at most 60 characters; `kind` when nothing is left; `_2`, `_3`, … after it when taken."""
    folded = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
    base = _NOT_REF.sub("_", folded.lower()).strip("_")[:_REF_LENGTH].rstrip("_") or kind
    ref, number = base, 2
    while ref in taken:
        ref, number = f"{base}_{number}", number + 1
    taken.add(ref)
    return ref


def _as_input(model: type[BaseModel], read: BaseModel, *, drop: Iterable[str] = ()) -> dict[str, Any]:
    """The read as its input model's JSON without the defaults: what creating it again takes."""
    values = {key: getattr(read, key) for key in model.model_fields if key in type(read).model_fields}
    dumped = model.model_construct(**values).model_dump(mode="json", by_alias=True, exclude_defaults=True)
    for key in drop:
        dumped.pop(key, None)
    return dumped


def _unit_input(resource_type: ResourceTypeOut) -> str | dict[str, object]:
    """A type's capacity unit as its input takes it, the short form where a language has no singular. The text that is
    its `capacity_unit` stands first: the one everyone without a text of theirs gets, when none is English."""
    texts = resource_type.capacity_unit_texts
    if not texts:
        return resource_type.capacity_unit
    order = sorted(texts.items(), key=lambda item: item[1].other != resource_type.capacity_unit)
    return {tag: text.other if text.one is None else {"one": text.one, "other": text.other} for tag, text in order}


_DEFAULT_UNIT: Final = {"en": {"one": "unit", "other": "units"}, "de": "Stück"}
"""`ResourceTypeIn`'s default, as `_unit_input` writes it: left out of an export, as every default is."""


def _every(read: Callable[[str | None], Page[T]]) -> list[T]:
    """Every page of a list."""
    items: list[T] = []
    cursor: str | None = None
    while True:
        page = read(cursor)
        items.extend(page.items)
        if page.next_cursor is None:
            return items
        cursor = page.next_cursor


def _localize(document: dict[str, Any], locale: str) -> None:
    """Every name, label, description and private label as `{locale: text}`, in place."""
    stack: list[object] = [document]
    while stack:
        current = stack.pop()
        if isinstance(current, list):
            stack.extend(current)  # pyright: ignore[reportUnknownArgumentType]
        elif isinstance(current, dict):
            mapping: dict[str, object] = current  # pyright: ignore[reportUnknownVariableType]
            for key, value in mapping.items():
                if key in TEXT_KEYS and isinstance(value, str):
                    mapping[key] = {locale: value}
                elif key not in _NO_TEXT:
                    stack.append(value)


class Exporter:
    """One export of a workspace: `run()` once."""

    def __init__(
        self,
        session: "SchedulerSession",
        ctx: Context,
        workspace_id: uuid.UUID,
        *,
        resources: bool,
        locale: str | None,
    ) -> None:
        self._session = session
        self._ctx = ctx
        self._workspace_id = workspace_id
        self._resources = resources
        self._locale = locale
        self._refs: dict[uuid.UUID, str] = {}
        self._taken: set[str] = set()
        self._kinds: dict[uuid.UUID, str] = {}  # each ref'd id's kind, so a ref names only what its place takes
        self._resource_types: dict[uuid.UUID, ResourceTypeOut] = {}

    def run(self) -> dict[str, Any]:
        s = self._session
        with self._ctx.read():
            workspace = s.workspaces.get(self._workspace_id)
            self._ctx.authorize("workspace.admin", workspace)
            nodes = s.nodes.list(workspace.id)
            booking_types = _every(lambda cursor: s.booking_types.list(workspace.id, cursor=cursor))
            quotas = _every(lambda cursor: s.quotas.list(workspace.id, cursor=cursor))
            periods = _every(lambda cursor: s.blocked_periods.list(workspace.id, cursor=cursor))
            order = _pre_order(nodes)
            placed = [s.resources.get(n.resource_id) for n in order if n.resource_id is not None]
            types = [s.resource_types.get(id) for id in _first_seen(r.resource_type_id for r in placed)]
            exported = _referenced_first(placed, types) if self._resources else []
            calendars = self._calendars([t.calendar_id for t in types] + [r.calendar_id for r in exported])
            document = self._document(workspace, calendars, types, exported, order, booking_types, quotas, periods)
        if self._locale is not None:
            _localize(document, self._locale)
        return document

    def _calendars(self, wanted: Sequence[uuid.UUID | None]) -> list[CalendarOut]:
        """The calendars `wanted`, each after its parents."""
        found: set[uuid.UUID] = set()
        ordered: list[CalendarOut] = []
        for id in wanted:
            chain: list[CalendarOut] = []
            current = id
            while current is not None and current not in found and all(c.id != current for c in chain):
                calendar = self._session.calendars.get(current)
                chain.append(calendar)
                current = calendar.parent_id
            for calendar in reversed(chain):
                found.add(calendar.id)
                ordered.append(calendar)
        return ordered

    def _document(
        self,
        workspace: WorkspaceOut,
        calendars: list[CalendarOut],
        types: list[ResourceTypeOut],
        resources: list[ResourceOut],
        order: list[NodeOut],
        booking_types: list[BookingTypeOut],
        quotas: list[QuotaOut],
        periods: list[BlockedPeriodOut],
    ) -> dict[str, Any]:
        resource_nodes = {n.id for n in order if n.resource_id is not None}
        shown = order if self._resources else [n for n in order if n.resource_id is None]
        type_ids = {t.id for t in booking_types}
        node_ids = {n.id for n in shown}
        kept_quotas = [q for q in quotas if q.per != "group" and _kept(q.booking_type_ids, type_ids) is not None]
        kept_periods = [
            p
            for p in periods
            if (self._resources or resource_nodes.isdisjoint(p.node_ids))
            and _kept(p.booking_type_ids, type_ids) is not None
            and _kept(p.node_ids, node_ids) is not None
        ]
        named = {id for p in kept_periods for id in p.node_ids}
        names = {r.id: r.name for r in resources}
        # The workspace's own refs first: a workspace made from an export without resources has none, so its export
        # has no resource types or calendars, and its refs must not move for their sake.
        for node in shown:
            if node.id in named:
                label = node.label if node.resource_id is None else f"{names.get(node.resource_id, '')} node"
                self._ref(node.id, label or "", "node")
        for booking_type in booking_types:
            self._ref(booking_type.id, booking_type.name, "booking_type")
        for quota in kept_quotas:
            self._ref(quota.id, quota.name, "quota")
        for period in kept_periods:
            self._ref(period.id, period.name, "blocked_period")
        for calendar in calendars:
            self._ref(calendar.id, calendar.name, "calendar")
        for resource_type in types:
            self._ref(resource_type.id, resource_type.name, "resource_type")
        for resource in resources:
            self._ref(resource.id, resource.name, "resource")
        self._resource_types = {t.id: t for t in types}
        heading = {"name": workspace.name, **({"description": workspace.description} if workspace.description else {})}
        return {
            "format": FORMAT,
            **heading,
            "parameters": [],
            "workspace": _as_input(WorkspaceIn, workspace, drop=("external_id",)),
            "calendars": [self._calendar(c) for c in calendars],
            "resource_types": [self._resource_type(t) for t in types],  # after every ref is made
            "resources": [self._resource(r) for r in resources],
            "tree": self._tree(order),
            "booking_types": [self._booking_type(t, type_ids) for t in booking_types],
            "quotas": [self._quota(q, type_ids) for q in kept_quotas],
            "blocked_periods": [self._period(p, type_ids, node_ids) for p in kept_periods],
        }

    # --- refs ---------------------------------------------------------------------------------------------------------

    def _ref(self, id: uuid.UUID, name: str, kind: str) -> None:
        self._refs[id] = ref_for(name, kind, self._taken)
        self._kinds[id] = kind

    def _refs_to(self, ids: Iterable[object], kind: str) -> list[dict[str, str]] | None:
        """`ids` as refs, if every one names an exported item of `kind`; None if any doesn't."""
        refs: list[dict[str, str]] = []
        for value in ids:
            try:
                id = uuid.UUID(str(value))
            except ValueError:
                return None
            if self._kinds.get(id) != kind:
                return None
            refs.append(self._to(id))
        return refs

    def _to(self, id: uuid.UUID) -> dict[str, str]:
        return {"$ref": self._refs[id]}

    def _named(self, id: uuid.UUID, *, shared: bool = False) -> dict[str, Any]:
        """An item's head: its ref, and for a record the tenant shares its id."""
        return {"ref": self._refs[id], **({"id": str(id)} if shared else {})}

    # --- the sections -------------------------------------------------------------------------------------------------

    def _calendar(self, calendar: CalendarOut) -> dict[str, Any]:
        item = {**self._named(calendar.id, shared=True), **_as_input(CalendarIn, calendar, drop=("parent_id",))}
        if calendar.parent_id is not None:
            item["parent"] = self._to(calendar.parent_id)
        return item

    def _resource_type(self, resource_type: ResourceTypeOut) -> dict[str, Any]:
        item = {
            **self._named(resource_type.id, shared=True),
            **_as_input(ResourceTypeIn, resource_type, drop=("calendar_id", "capacity_unit")),
        }
        unit = _unit_input(resource_type)
        if unit != _DEFAULT_UNIT:
            item["capacity_unit"] = unit
        for definition in item.get("field_defs", []):
            # A `resource` field's types as refs (M10 spec §3.4): those the export holds; none left, any type.
            listed = cast(list[str] | None, definition.pop("resource_type_ids", None))
            kept = [
                {"$ref": self._refs[uuid.UUID(id)]}
                for id in listed or []
                if self._kinds.get(uuid.UUID(id)) == "resource_type"
            ]
            if kept:
                definition["resource_types"] = kept
        if resource_type.calendar_id is not None:
            item["calendar"] = self._to(resource_type.calendar_id)
        return item

    def _resource(self, resource: ResourceOut) -> dict[str, Any]:
        """A resource with the fields its reader may see, and never its user."""
        own = _as_input(ResourceIn, resource, drop=("resource_type_id", "calendar_id", "user_id"))
        kind = self._resource_types.get(resource.resource_type_id)
        fields = own.get("fields")
        if kind is not None and isinstance(fields, dict):
            for definition in kind.field_defs:  # a `resource` value as a ref; one not exported, left out (§3.4)
                if definition.type == FieldType.RESOURCE and definition.key in fields:
                    ref = self._refs_to([cast(object, fields[definition.key])], "resource")
                    if ref:
                        fields[definition.key] = ref[0]
                    else:
                        del fields[definition.key]
            if not fields:
                del own["fields"]
        item = {**self._named(resource.id, shared=True), "type": self._to(resource.resource_type_id), **own}
        if resource.calendar_id is not None:
            item["calendar"] = self._to(resource.calendar_id)
        return item

    def _tree(self, order: list[NodeOut]) -> list[dict[str, Any]]:
        """The tree, as nested items in its order. Without resources, a resource's node is left out and its children
        take its place."""
        items: dict[uuid.UUID, dict[str, Any]] = {}
        roots: list[dict[str, Any]] = []
        home: dict[uuid.UUID | None, list[dict[str, Any]]] = {None: roots}  # where a node's children go
        for node in order:  # parents before children, siblings in order
            siblings = home[node.parent_id]
            if node.resource_id is not None and not self._resources:
                home[node.id] = siblings
                continue
            item: dict[str, Any] = {"ref": self._refs[node.id]} if node.id in self._refs else {}
            if node.resource_id is not None:
                item["resource"] = self._to(node.resource_id)
            else:
                item["label"] = node.label
            items[node.id] = item
            siblings.append(item)
            home[node.id] = item.setdefault("children", [])
        for item in items.values():
            if not item["children"]:
                del item["children"]
        return roots

    def _booking_type(self, booking_type: BookingTypeOut, type_ids: set[uuid.UUID]) -> dict[str, Any]:
        item = {
            **self._named(booking_type.id),
            **_as_input(
                BookingTypeIn, booking_type, drop=("workspace_id", "external_id", "rules", "resource_type_ids")
            ),
        }
        # What it books (M10 spec §3.6): the listed types the export holds, with or without resources; with none of
        # them held, it's left out (the types aren't in the document)
        listed = [self._to(id) for id in booking_type.resource_type_ids if self._kinds.get(id) == "resource_type"]
        if listed:
            item["resource_types"] = listed
        rules: list[dict[str, Any]] = []
        for rule, dumped in zip(
            booking_type.rules, _as_input(BookingTypeIn, booking_type).get("rules", []), strict=True
        ):
            named = getattr(rule, "booking_type_ids", None)
            if named is not None:
                kept = _kept(named, type_ids)
                if kept is None:
                    continue  # it named only deleted types
                dumped.pop("booking_type_ids", None)
                if kept:
                    dumped["booking_types"] = [self._to(id) for id in kept]
            limited = dumped.pop("resource_ids", None)
            if limited:  # a rule limited to resources (M10 spec §3.7): kept only with all of them
                resources = self._refs_to(limited, "resource")
                if not resources:
                    continue
                dumped["resources"] = resources
            rules.append(dumped)
        if rules:
            item["rules"] = rules
        return item

    def _quota(self, quota: QuotaOut, type_ids: set[uuid.UUID]) -> dict[str, Any]:
        own = _as_input(QuotaIn, quota, drop=("workspace_id", "external_id", "booking_type_ids"))
        kept = _kept(quota.booking_type_ids, type_ids) or []
        return {**self._named(quota.id), **own, "booking_types": [self._to(id) for id in kept]}

    def _period(self, period: BlockedPeriodOut, type_ids: set[uuid.UUID], node_ids: set[uuid.UUID]) -> dict[str, Any]:
        own = _as_input(BlockedPeriodIn, period, drop=("workspace_id", "external_id", "booking_type_ids", "node_ids"))
        item = {**self._named(period.id), **own}
        types = _kept(period.booking_type_ids, type_ids) or []
        nodes = _kept(period.node_ids, node_ids) or []
        if types:
            item["booking_types"] = [self._to(id) for id in types]
        if nodes:
            item["nodes"] = [self._to(id) for id in nodes]
        return item


def _kept(ids: Sequence[uuid.UUID], known: set[uuid.UUID]) -> list[uuid.UUID] | None:
    """The `ids` that still name something; None when there were some and none does: what names them applies to
    nothing, while an empty list would mean every type, the whole tree or the type itself."""
    kept = [id for id in ids if id in known]
    return None if ids and not kept else kept


def _pre_order(nodes: list[NodeOut]) -> list[NodeOut]:
    """The tree's nodes, each before its children, siblings by position."""
    children: dict[uuid.UUID | None, list[NodeOut]] = {}
    for node in sorted(nodes, key=lambda n: n.position):
        children.setdefault(node.parent_id, []).append(node)
    ordered: list[NodeOut] = []
    stack = list(reversed(children.get(None, [])))
    while stack:
        node = stack.pop()
        ordered.append(node)
        stack.extend(reversed(children.get(node.id, [])))
    return ordered


def _first_seen(ids: Iterable[uuid.UUID]) -> list[uuid.UUID]:
    return list(dict.fromkeys(ids))


def _referenced_first(resources: Sequence[ResourceOut], types: Sequence[ResourceTypeOut]) -> list[ResourceOut]:
    """`resources` in tree order, except that a resource a `resource` field names comes before the resource naming it
    (M10 spec §3.4), so applying gives that reference at once and a required one is met. In a cycle, tree order."""
    keys = {t.id: [d.key for d in t.field_defs if d.type == FieldType.RESOURCE] for t in types}
    by_id = {str(r.id): r for r in resources}
    ordered: list[ResourceOut] = []
    seen: set[str] = set()

    def visit(resource: ResourceOut) -> None:
        if str(resource.id) in seen:
            return
        seen.add(str(resource.id))
        for key in keys.get(resource.resource_type_id, []):
            named = by_id.get(str(resource.fields.get(key, "")).lower())
            if named is not None:
                visit(named)
        ordered.append(resource)

    for resource in resources:
        visit(resource)
    return ordered
