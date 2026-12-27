"""Applying a template (M4 spec §13.3): one write that makes the workspace and everything in it, section by section,
through the session's services, so every check they make applies, as it would to the same records made by hand. A
failure anywhere rolls everything back; the dry run always does. Every error is at its place in the document, or at
`parameters.<key>` when it's about a value that parameter gave.

An item is made in three steps: its substitutions (`Substitution.item`); its template keys renamed to the API's
(`RENAMES`), `ref` and `id` dropped and the workspace added where the API takes one; then the input model, whose
errors, and the service's, are mapped back to the item's keys and put at the item's path.
"""

import dataclasses
import uuid
from collections.abc import Callable, Collection, Generator, Iterator, Mapping, Sequence
from contextlib import contextmanager
from datetime import date
from typing import TYPE_CHECKING, Any, Final, TypeVar, cast
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ValidationError

from ..engine.fields import FieldDef, FieldType, Issue, is_file_id, validate_values
from ..engine.localtime import zone
from ..errors import (
    AssignmentExists,
    Conflict,
    ExternalIdTaken,
    Forbidden,
    NotFound,
    RuleRejected,
    UserIdTaken,
    ValidationFailed,
)
from ..schemas import (
    BlockedPeriodIn,
    BookingIn,
    BookingTypeIn,
    BookingTypePatch,
    CalendarIn,
    CalendarOut,
    HolidayRegionIn,
    NodeIn,
    QuotaAllowanceIn,
    QuotaIn,
    ResourceIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypeIn,
    ResourceTypeOut,
    ResourceTypePatch,
    RoleAssignmentIn,
    TemplateAppliedOut,
    TemplateApplyIn,
    TemplateWarningOut,
    WorkspaceIn,
    WorkspaceOut,
)
from ..templates import (
    Substitution,
    kept_back,
    parameter_defaults,
    parameter_defs,
    refs_of,
    relative_local,
    relative_time,
    tree_nodes,
)
from ..templates.models import IN_WORKSPACE, RENAMES, AssignmentItem, section_models
from ..validation import body_issues
from .access import users_of
from .context import PRODUCT_PREFIX, Context
from .roles import ensure_presets
from .workspaces import make_workspace

if TYPE_CHECKING:
    from . import SchedulerSession

__all__ = ["RENAMES", "Back", "Loader", "Path_"]

Path_ = tuple[str | int, ...]
Back = Callable[[Path_], Path_]
"""Maps a path into an item's API form back to the same place in the template's form."""
M = TypeVar("M", bound=BaseModel)

_UTC: Final = ZoneInfo("UTC")
_PATCHES: Final = (BookingTypePatch, ResourceTypePatch, ResourcePatch)
"""The models a second pass updates an item with, after the section's model made it."""
_Shared = CalendarOut | ResourceTypeOut | ResourceOut


def _same(path: Path_) -> Path_:
    return path


def _preset_back(path: Path_) -> Path_:
    """An assignment's `role_id` was its `preset`."""
    return ("preset", *path[1:]) if path[:1] == ("role_id",) else path


def _moved(issue: Issue, path: Path_, back: Back) -> Issue:
    return Issue(issue.code, (*path, *back(issue.path)), issue.params)


def _param_places(document: Mapping[str, Any]) -> dict[Path_, str]:
    """Where in the document each `$param` stands (`("template", "calendars", 0, …)`), and the parameter's key."""
    places: dict[Path_, str] = {}
    stack: list[tuple[object, Path_]] = [(document, ("template",))]
    while stack:
        current, path = stack.pop()
        if isinstance(current, dict):
            mapping = cast(dict[str, object], current)
            key = mapping.get("$param")
            if len(mapping) == 1 and isinstance(key, str):
                places[path] = key
                continue
            stack.extend((value, (*path, name)) for name, value in mapping.items() if name != "parameters")
        elif isinstance(current, list):
            stack.extend((value, (*path, index)) for index, value in enumerate(cast(list[object], current)))
    return places


def _at_parameter(issue: Issue, places: Mapping[Path_, str]) -> Issue:
    """An error about a value a parameter gave, at `parameters.<key>`, where the form that took it shows it: an emptied
    or lower-case country is the Country field's error, not the calendar's."""
    for end in range(len(issue.path), 1, -1):
        key = places.get(issue.path[:end])
        if key is not None:
            return Issue(issue.code, ("parameters", key), issue.params, issue.overridable)
    return issue


def _has_ref(value: object) -> bool:
    """Whether a `$ref` is anywhere in `value` (a rule: shallow, its depth checked by `check_document`)."""
    stack: list[object] = [value]
    while stack:
        current = stack.pop()
        if isinstance(current, dict):
            mapping = cast(dict[str, object], current)
            if "$ref" in mapping:
                return True
            stack.extend(mapping.values())
        elif isinstance(current, list):
            stack.extend(cast(list[object], current))
    return False


_RULE_RENAMES: Final = {"booking_types": "booking_type_ids", "resources": "resource_ids"}
"""A rule's template keys where the API takes ids (M10 spec §3.7 adds `resources`)."""
_DEF_RENAMES: Final = {"resource_types": "resource_type_ids"}
"""A field definition's template keys where the API takes ids (M10 spec §3.4)."""


def _renamed_items(items: object, renames: Mapping[str, str]) -> object:
    """A list of objects (rules, field definitions) with their keys under the API's names."""
    if not isinstance(items, list):
        return items
    return [
        {renames.get(key, key): v for key, v in cast(dict[str, object], item).items()}
        if isinstance(item, dict)
        else item
        for item in cast(list[object], items)
    ]


def _items_back(path: Path_, key: str, renames: Mapping[str, str], kept: Sequence[int] | None = None) -> Path_:
    """A path into an item's API list `key` (rules, field definitions), back to the template's: each renamed key under
    its template name; `kept` maps the index of an entry among those made first to its index in the template."""
    if len(path) < 2 or path[0] != key or not isinstance(path[1], int):
        return path
    index = kept[path[1]] if kept is not None and path[1] < len(kept) else path[1]
    reverse = {new: old for old, new in renames.items()}
    rest = path[2:]
    if rest and isinstance(rest[0], str) and rest[0] in reverse:
        rest = (reverse[rest[0]], *rest[1:])
    return (key, index, *rest)


def _rules_back(path: Path_, kept: Sequence[int] | None = None) -> Path_:
    """A path into a type's API rules, back to its template rules: a rule's `booking_type_ids` was its
    `booking_types`, its `resource_ids` its `resources`; `kept` maps the index of a rule among those made first to its
    index in the template."""
    return _items_back(path, "rules", _RULE_RENAMES, kept)


def _api_rules(rules: object) -> object:
    """A type's rules with each rule's `booking_types` and `resources` under the API's names."""
    return _renamed_items(rules, _RULE_RENAMES)


def _without_refs(defs: object) -> object:
    """Field definitions without the `resource_types` that hold a `$ref`, for a type made before the types it names."""
    if not isinstance(defs, list):
        return defs
    return [
        {k: v for k, v in cast(dict[str, object], d).items() if not (k == "resource_types" and _has_ref(v))}
        if isinstance(d, dict)
        else d
        for d in cast(list[object], defs)
    ]


def _ref_fields(raw: Mapping[str, object], made: Collection[str] = ()) -> tuple[dict[str, object], dict[str, object]]:
    """A resource item's `fields` split in two: the values that are a `$ref` (another resource, M10 spec §3.4) to an
    item not in `made` yet (later in the section, or the item itself), and the rest, which can be given at once."""
    fields = raw.get("fields")
    if not isinstance(fields, dict):
        return {}, {}
    values = cast(dict[str, object], fields)

    def later(value: object) -> bool:
        if not isinstance(value, dict):
            return False
        ref = cast(dict[str, object], value).get("$ref", _NO_REF)
        return ref is not _NO_REF and ref not in made

    refs: dict[str, object] = {k: v for k, v in values.items() if later(v)}
    return refs, {k: v for k, v in values.items() if k not in refs}


_NO_REF: Final = object()


def _api_allocations(entries: object) -> tuple[object, frozenset[int]]:
    """A sample's `resources` as the API takes them: a resource's id alone (a bare `$ref`) → `{"resource_id": id}`,
    `{"resource": id, "amount": n}` → `{"resource_id": id, "amount": n}`; and which entries were bare."""
    if not isinstance(entries, list):
        return entries, frozenset()
    allocations: list[object] = []
    bare: set[int] = set()
    for index, entry in enumerate(cast(list[object], entries)):
        if isinstance(entry, str):
            allocations.append({"resource_id": entry})
            bare.add(index)
        elif isinstance(entry, dict):
            fields = cast(dict[str, object], entry)
            allocations.append({("resource_id" if key == "resource" else key): v for key, v in fields.items()})
        else:
            allocations.append(entry)
    return allocations, frozenset(bare)


def _allocations_back(path: Path_, bare: frozenset[int]) -> Path_:
    """A path into a sample's API `resources`, back to its template `resources`."""
    if len(path) < 3 or path[0] != "resources" or not isinstance(path[1], int) or path[2] != "resource_id":
        return path
    return ("resources", path[1]) if path[1] in bare else ("resources", path[1], "resource", *path[3:])


TIME_SKIPPED = "template.time_skipped"  # a warning: an item wholly in an hour the clocks skip, left out
IMAGE_DROPPED = "template.image_dropped"  # a warning: a picture the tenant hasn't, left off its resource
SHARED_KEPT = "template.shared_kept"  # a warning: a shared calendar kept, though it asks for another zone or holidays
SAMPLE_FOR_OTHER = "template.sample_for_other"  # a warning: a sample on someone else's person, left out


def _relative_spec(value: object) -> Mapping[str, object] | None:
    """A checked `{"$relative": {"days": n, "time": "HH:MM"}}`'s spec, or None for anything else."""
    if not isinstance(value, dict) or set(cast(dict[str, object], value)) != {"$relative"}:
        return None
    spec = cast(dict[str, object], value)["$relative"]
    return cast(Mapping[str, object], spec) if isinstance(spec, dict) else None


class Loader:
    """One application of a template: `run()` once."""

    def __init__(
        self,
        session: "SchedulerSession",
        ctx: Context,
        document: dict[str, Any],
        data: TemplateApplyIn,
        *,
        product: str | None = None,
    ) -> None:
        """`product`: the product whose workspace this makes (M10 spec §2.3), with the external id `product:<id>`."""
        self._product = product
        self._session = session
        self._ctx = ctx
        self._document = document
        self._data = data
        self._refs: dict[str, uuid.UUID] = {}
        self._warnings: list[TemplateWarningOut] = []
        self._workspace_id: uuid.UUID | None = None
        # Each parameter not given takes its default; a given null leaves its `$param` out.
        self._parameters: dict[str, Any] = {**parameter_defaults(document), **data.parameters}
        self._sub = Substitution(
            locale=data.locale,
            parameters=self._parameters,
            today=date.today(),  # the workspace's own, once its zone is known
            zone=_UTC,
            refs=self._refs,  # the same dict: what `_remember` adds, the substitutions see
            known=frozenset(refs_of(document)),
        )

    def run(self) -> TemplateAppliedOut:
        """Apply the template; an error about a value a parameter gave is at `parameters.<key>`."""
        try:
            return self._run()
        except ValidationFailed as error:
            places = _param_places(self._document)
            moved = [_at_parameter(issue, places) for issue in error.issues]
            if moved == error.issues:
                raise
            raise ValidationFailed(moved, error.detail) from error

    def _run(self) -> TemplateAppliedOut:
        with self._ctx.write(dry_run=self._data.dry_run):
            self._ctx.authorize("tenant.admin", None)
            self._check_parameters()
            workspace = self._workspace()
            for section in ("calendars", "resource_types", "resources"):
                self._shared(section)
            self._tree()
            self._booking_types()
            self._quotas()
            self._blocked_periods()
            self._assignments()
            if self._data.samples:
                self._bookings()
            return TemplateAppliedOut(
                workspace=workspace, refs=dict(self._refs), warnings=self._warnings, dry_run=self._data.dry_run
            )

    # --- the steps --------------------------------------------------------------------------------------------------

    def _check_parameters(self) -> None:
        """The parameters' values, checked as custom fields are (spec §13.1), at `parameters.<key>`."""
        defs = parameter_defs(self._document, self._data.locale)
        found = validate_values(defs, self._parameters, self._ctx.plugins.field_types)
        if found:
            raise ValidationFailed([Issue(i.code, ("parameters", *i.path[1:]), i.params) for i in found])

    def _workspace(self) -> WorkspaceOut:
        path: Path_ = ("template", "workspace")
        data, back = self._made(WorkspaceIn, "workspace", self._mapping(self._document["workspace"], path), path)
        with self._at(path, back):
            if self._product is None:
                out = self._session.workspaces.create(data)
            else:
                named = data.model_copy(update={"external_id": f"{PRODUCT_PREFIX}{self._product}"})
                out = make_workspace(self._session, named, product=self._product)
        self._workspace_id = out.id
        here = zone(out.time_zone)
        today = self._ctx.now().astimezone(here).date()
        self._sub = dataclasses.replace(self._sub, zone=here, today=today)
        return out

    def _shared(self, section: str) -> None:
        """Calendars, resource types and resources: the tenant's records (spec §13.2). An item that names one of the
        tenant's records by `id` or `external_id` uses it as it is; without a match, it's made with a new id.

        A resource type whose field definitions name types by `$ref`, and a resource whose fields name resources (M10
        spec §3.4), may name items made after them, or themselves: each is made first without those, then, once every
        item of the section is made, updated with them. A resource's reference to one made before it is given at once,
        so a required `resource` field can name an earlier resource."""
        later: list[tuple[Path_, uuid.UUID, dict[str, object]]] = []
        for path, raw in self._items(section):
            matched = self._match(section, raw, path)
            if matched is not None and section == "calendars":
                self._warn_if_kept(raw, path, matched)
            if matched is not None and section == "resource_types":
                self._add_options(raw, path, matched)
            if matched is not None:
                self._remember(raw, matched)
                continue
            first = raw
            if section == "resource_types" and _has_ref(raw.get("field_defs")):
                first = {**raw, "field_defs": _without_refs(raw.get("field_defs"))}
                later.append((path, uuid.UUID(int=0), raw))
            elif section == "resources" and _ref_fields(raw, self._refs)[0]:
                first = {**raw, "fields": _ref_fields(raw, self._refs)[1]}
                later.append((path, uuid.UUID(int=0), raw))
            made = self._make_shared(section, first, path)
            if later and later[-1][0] == path:
                later[-1] = (path, made, raw)
            self._remember(raw, made)
        for path, id, raw in later:
            if section == "resource_types":
                patch, back = self._made(ResourceTypePatch, section, {"field_defs": raw["field_defs"]}, path)
                with self._at(path, back):
                    self._session.resource_types.update(id, patch)
            else:
                refs, _ = _ref_fields(raw)  # every item is made now: all of them
                stored = dict(self._session.resources.get(id).fields)
                given, back = self._made(ResourcePatch, section, {"fields": {**stored, **refs}}, path)
                with self._at(path, back):
                    self._session.resources.update(id, given)

    def _warn_if_kept(self, raw: Mapping[str, object], path: Path_, matched: uuid.UUID) -> None:
        """A `template.shared_kept` warning when the matched calendar, used as it is, has another time zone or other
        holidays than the item asks for (such as a second pack's country): the template's choice has no effect. An item
        that doesn't make a calendar of its own is compared with nothing."""
        try:
            wanted, _ = self._made(CalendarIn, "calendars", raw, path)
        except ValidationFailed:
            return
        found = self._session.calendars.get(matched)

        def regions(holidays: Sequence[HolidayRegionIn]) -> list[tuple[str, str | None]]:
            return sorted((h.country.upper(), h.subdivision.upper() if h.subdivision else None) for h in holidays)

        zone_differs = wanted.time_zone is not None and wanted.time_zone != found.time_zone
        if zone_differs or regions(wanted.holidays) != regions(found.holidays):
            self._warnings.append(
                TemplateWarningOut(path=list(path), code=SHARED_KEPT, params={"name": found.name}, left_out=False)
            )

    def _add_options(self, raw: Mapping[str, object], path: Path_, matched: uuid.UUID) -> None:
        """A matched resource type gains the options of the item's select fields that it lacks, by value, after its
        own, labelled in the apply's locale (M10 spec §4.1), so the template's resources fit; nothing else of it
        changes, and a type with every option isn't written."""
        try:
            wanted, _ = self._made(
                ResourceTypeIn, "resource_types", {**raw, "field_defs": _without_refs(raw.get("field_defs"))}, path
            )
        except ValidationFailed:
            return  # the item's own mistakes aren't this step's to report
        offered = {d.key: d.options or [] for d in wanted.field_defs if d.type == FieldType.SELECT}
        found = self._session.resource_types.get(matched)
        defs: list[FieldDef] = []
        added = False
        for definition in found.field_defs:
            extra = [
                o for o in offered.get(definition.key, []) if o.value not in {x.value for x in definition.options or []}
            ]
            if definition.type == FieldType.SELECT and extra:
                definition = definition.model_copy(update={"options": [*(definition.options or []), *extra]})
                added = True
            defs.append(definition)
        if added:
            with self._at(path):
                self._session.resource_types.update(matched, ResourceTypePatch(field_defs=defs))

    def _match(self, section: str, item: Mapping[str, object], path: Path_) -> uuid.UUID | None:
        """The tenant's record the item names by `id` or `external_id`, read through the services, so with the tenant
        filter: another tenant's is never found. 422 when the two name different records (`match_conflict`), when the
        `id` isn't a UUID (`uuid_parsing`), and for a resource of another type than the item's (`matched_type_differs`,
        with its `name`). Nothing else of the item is checked against the match."""
        if "id" not in item and "external_id" not in item:
            return None
        made = self._sub.item({k: v for k, v in item.items() if k in ("id", "external_id", "type")}, path)
        by_id: _Shared | None = None
        if "id" in made:
            try:
                wanted = uuid.UUID(cast(str, made["id"]))
            except (TypeError, ValueError, AttributeError):
                raise ValidationFailed([Issue("value.invalid", (*path, "id"), {"reason": "uuid_parsing"})]) from None
            by_id = self._found(section, wanted)
        by_external: _Shared | None = None
        external = made.get("external_id")
        if isinstance(external, str):
            with self._at(path):
                by_external = self._found_external(section, external)
        if by_id is not None and by_external is not None and by_id.id != by_external.id:
            raise ValidationFailed([Issue("value.invalid", path, {"reason": "match_conflict"})])
        matched = by_id if by_id is not None else by_external
        if matched is None:
            return None
        if isinstance(matched, ResourceOut) and "type" in made and made["type"] != str(matched.resource_type_id):
            params = {"reason": "matched_type_differs", "name": matched.name}
            raise ValidationFailed([Issue("value.invalid", (*path, "type"), params)])
        return matched.id

    def _found(self, section: str, id: uuid.UUID) -> _Shared | None:
        try:
            if section == "calendars":
                return self._session.calendars.get(id)
            if section == "resource_types":
                return self._session.resource_types.get(id)
            return self._session.resources.get(id)
        except NotFound:
            return None

    def _found_external(self, section: str, external_id: str) -> _Shared | None:
        found: Sequence[_Shared]
        if section == "calendars":
            found = self._session.calendars.list(external_id=external_id, limit=1).items
        elif section == "resource_types":
            found = self._session.resource_types.list(external_id=external_id, limit=1).items
        else:
            found = self._session.resources.list(external_id=external_id, limit=1).items
        return found[0] if found else None

    def _make_shared(self, section: str, raw: Mapping[str, object], path: Path_) -> uuid.UUID:
        if section == "calendars":
            calendar, back = self._made(CalendarIn, section, raw, path)
            with self._at(path, back):
                return self._session.calendars.create(calendar).id
        if section == "resource_types":
            resource_type, back = self._made(ResourceTypeIn, section, raw, path)
            with self._at(path, back):
                return self._session.resource_types.create(resource_type).id
        resource, back = self._made(ResourceIn, section, raw, path)
        resource = self._without_missing_pictures(resource, path)
        with self._at(path, back):
            return self._session.resources.create(resource).id

    def _without_missing_pictures(self, resource: ResourceIn, path: Path_) -> ResourceIn:
        """A template from another server names files this tenant hasn't: the resource is made without those
        pictures, each with a `template.image_dropped` warning at its value."""
        try:
            kind = self._session.resource_types.get(resource.resource_type_id)
        except NotFound:
            return resource  # the resource's own write tells
        fields = dict(resource.fields)
        for definition in kind.field_defs:
            value = fields.get(definition.key)
            if definition.type != FieldType.IMAGE or not is_file_id(value):
                continue
            if not self._session.files.exists(uuid.UUID(str(value))):
                del fields[definition.key]
                self._warnings.append(
                    TemplateWarningOut(
                        path=[*path, "fields", definition.key],
                        code=IMAGE_DROPPED,
                        params={"id": str(value)},
                        left_out=False,
                    )
                )
        return resource if fields == resource.fields else resource.model_copy(update={"fields": fields})

    def _tree(self) -> None:
        """The workspace's tree, depth first in the document's order, each node after its parent and its siblings
        before it, so the positions follow the document."""
        found = self._document.get("tree", [])
        made: dict[Path_, uuid.UUID] = {}
        for node, path in tree_nodes(cast(list[object], found), ("template", "tree")):
            raw = {key: value for key, value in self._mapping(node, path).items() if key in ("label", "resource")}
            parent = made.get(path[:-2]) if len(path) > 3 else None
            parent_id = None if parent is None else str(parent)
            data, back = self._made(NodeIn, "tree", raw, path, extra={"parent_id": parent_id})
            with self._at(path, back):
                out = self._session.nodes.create(self._ws(), data)
            made[path] = out.id
            self._remember(self._mapping(node, path), out.id)

    def _booking_types(self) -> None:
        """The booking types: first each without its rules that name types (those may name a type made after it, or
        itself), then, once every type is made, each of those given all its rules."""
        later: list[tuple[Path_, uuid.UUID, object]] = []
        for path, raw in self._items("booking_types"):
            rules = raw.get("rules")
            if isinstance(rules, list) and any(_has_ref(rule) for rule in cast(list[object], rules)):
                listed = cast(list[object], rules)
                kept = [j for j, rule in enumerate(listed) if not _has_ref(rule)]
                first: dict[str, object] = {**raw, "rules": [listed[j] for j in kept]}
                data, back = self._made(BookingTypeIn, "booking_types", first, path, kept=kept)
                with self._at(path, back):
                    out = self._session.booking_types.create(data)
                later.append((path, out.id, listed))
            else:
                data, back = self._made(BookingTypeIn, "booking_types", raw, path)
                with self._at(path, back):
                    out = self._session.booking_types.create(data)
            self._remember(raw, out.id)
        for path, id, rules in later:
            data, back = self._made(BookingTypePatch, "booking_types", {"rules": rules}, path, workspace=False)
            with self._at(path, back):
                self._session.booking_types.update(id, data)

    def _quotas(self) -> None:
        """The quotas, each followed by its allowances."""
        for path, raw in self._items("quotas"):
            allowances = raw.get("allowances", [])
            if not isinstance(allowances, list):
                raise ValidationFailed([Issue("value.invalid", (*path, "allowances"), {"reason": "list_type"})])
            quota = {key: value for key, value in raw.items() if key != "allowances"}
            data, back = self._made(QuotaIn, "quotas", quota, path)
            with self._at(path, back):
                out = self._session.quotas.create(data)
            self._remember(raw, out.id)
            for k, allowance in enumerate(cast(list[object], allowances)):
                where = (*path, "allowances", k)
                given, back = self._made(QuotaAllowanceIn, "allowances", self._mapping(allowance, where), where)
                with self._at(where, back):
                    self._session.quota_allowances.create(out.id, given)

    def _blocked_periods(self) -> None:
        for path, raw in self._items("blocked_periods"):
            if self._skipped(raw):
                self._left_out(path, [Issue(TIME_SKIPPED, ())])
                continue
            data, back = self._made(BlockedPeriodIn, "blocked_periods", raw, path)
            with self._at(path, back):
                out = self._session.blocked_periods.create(data)
            self._remember(raw, out.id)

    def _assignments(self) -> None:
        """Preset roles in the new workspace; the missing presets are made first (spec §13.1), and the others left as
        they are."""
        items = list(self._items("assignments"))
        if not items:
            return
        presets = ensure_presets(self._ctx)
        for path, raw in items:
            item, _ = self._made(AssignmentItem, "assignments", raw, path)
            data = RoleAssignmentIn(role_id=presets[item.preset], principal=item.principal, workspace_id=self._ws())
            with self._at(path, _preset_back):
                out = self._session.role_assignments.create(data)
            self._remember(raw, out.id)

    def _bookings(self) -> None:
        """The sample bookings, best effort (spec §13.3): each in a savepoint, so one that a rule or the capacity check
        rejects is rolled back alone and left out with a warning; the write carries on. A mistake of the template's
        (a field value its type refuses, an unknown resource) fails the apply as any other item's would.

        A sample on a resource that is another user is left out too: packs share their sample people, and once one is
        linked to a member's account, the sample would be that member's booking, use their quota and tell them so. The
        samples are the applier's (docs/developers/templates.md)."""
        for path, raw in self._items("bookings"):
            if self._skipped(raw):
                self._left_out(path, [Issue(TIME_SKIPPED, ())])
                continue
            data, back = self._made(BookingIn, "bookings", raw, path)
            if self._for_others(data):
                self._left_out(path, [Issue(SAMPLE_FOR_OTHER, ())])
                continue
            with self._at(path, back):
                try:
                    with self._ctx.savepoint():
                        written = self._session.bookings.create(data)
                except Conflict as error:  # the capacity check
                    self._left_out(path, [Issue(error.code, (), error.params)])
                    continue
                except RuleRejected as error:  # a rule, a blocked period or a quota
                    self._left_out(path, error.issues)
                    continue
                except Forbidden as error:  # a status the applier may not choose
                    self._left_out(path, [Issue(error.code, (), error.params)])
                    continue
            self._warnings += [
                TemplateWarningOut(path=list(path), code=w.code, params=w.params, left_out=False)
                for w in written.warnings
            ]
            self._remember(raw, written.id)

    def _for_others(self, data: BookingIn) -> bool:
        """Whether one of the sample's resources is a user other than the applier."""
        with self._ctx.read() as s:
            users = users_of(s, [allocation.resource_id for allocation in data.resources])
        return any(user != self._ctx.user.id for user in users.values())

    def _skipped(self, raw: Mapping[str, object]) -> bool:
        """Whether an item's start and end are both `$relative` and in order as the template gives them, yet leave no
        time between them in the workspace's zone: both lie in, or at the edge of, an hour the clocks skip, so both
        are the moment they jump. Such an item is left out with a warning; ends out of order are the
        template's own mistake, which the service refuses."""
        specs = [_relative_spec(raw.get(end)) for end in ("start", "end")]
        if specs[0] is None or specs[1] is None:
            return False
        sub = self._sub
        start, end = (relative_time(spec, sub.today, sub.zone, sub.locale) for spec in (specs[0], specs[1]))
        nominal = [relative_local(spec, sub.today, sub.locale) for spec in (specs[0], specs[1])]
        return nominal[1] > nominal[0] and end <= start

    def _left_out(self, path: Path_, issues: Sequence[Issue]) -> None:
        self._warnings += [
            TemplateWarningOut(path=list(path), code=issue.code, params=dict(issue.params), left_out=True)
            for issue in issues
        ]

    # --- one item ---------------------------------------------------------------------------------------------------

    def _ws(self) -> uuid.UUID:
        assert self._workspace_id is not None, "the workspace is made first"
        return self._workspace_id

    def _items(self, section: str) -> Iterator[tuple[Path_, dict[str, object]]]:
        found = self._document.get(section, [])
        for index, item in enumerate(cast(list[object], found)):
            path: Path_ = ("template", section, index)
            yield path, self._mapping(item, path)

    @staticmethod
    def _mapping(value: object, path: Path_) -> dict[str, object]:
        if not isinstance(value, dict):
            raise ValidationFailed([Issue("value.invalid", path, {"reason": "dict_type"})])
        return cast(dict[str, object], value)

    def _made(
        self,
        model: type[M],
        section: str,
        raw: Mapping[str, object],
        path: Path_,
        *,
        kept: Sequence[int] | None = None,
        workspace: bool = True,
        extra: Mapping[str, object] | None = None,
    ) -> tuple[M, Back]:
        """The item at `path` as `model`: substituted, renamed and validated, its errors at its place. `kept`: for a
        booking type made first, which of its template rules it has. `workspace`: whether to add the workspace's id,
        in a section whose model takes one. `extra`: what the loader adds itself, such as a node's parent."""
        # The section's model is the format's (`section_models()`), which describes it elsewhere: they can't drift.
        if model is not section_models().get(section, model) and model not in _PATCHES:
            raise TypeError(f"the {section} section is applied with {model.__name__}, not its section model")
        made, shrunk = self._sub.item_kept(raw, path)
        renames = RENAMES.get(section, {})
        api: dict[str, object] = {}
        for key, value in made.items():
            if key in ("ref", "id"):
                continue
            if key in renames.values():  # the API's own name: the template names it otherwise
                raise ValidationFailed([Issue("value.invalid", (*path, key), {"reason": "extra_forbidden"})])
            api[renames.get(key, key)] = value
        if section == "booking_types" and "rules" in api:
            api["rules"] = _api_rules(api["rules"])
        if section == "resource_types" and "field_defs" in api:
            api["field_defs"] = _renamed_items(api["field_defs"], _DEF_RENAMES)
        bare: frozenset[int] = frozenset()
        if section == "bookings" and "resources" in api:
            api["resources"], bare = _api_allocations(api["resources"])
        if section in IN_WORKSPACE and workspace:
            api["workspace_id"] = str(self._ws())
        api.update(extra or {})
        reverse = {new: old for old, new in renames.items()}

        def back(where: Path_) -> Path_:
            if where and where[0] in reverse:
                where = (reverse[where[0]], *where[1:])
            if section == "bookings":
                return kept_back(_allocations_back(where, bare), shrunk)
            where = kept_back(where, shrunk)  # an index into the copy, to the template's, before `kept`
            if section == "resource_types":
                return _items_back(where, "field_defs", _DEF_RENAMES)
            return _rules_back(where, kept) if section == "booking_types" else where

        try:
            return model.model_validate(api), back
        except ValidationError as error:
            raise ValidationFailed([_moved(issue, path, back) for issue in body_issues(error, api)]) from None

    @contextmanager
    def _at(self, path: Path_, back: Back = _same) -> Generator[None]:
        """A service's errors about one item, at the item's place in the document: a taken external id or user id,
        or an existing assignment, as a 422 there rather than a 409 without a place."""
        try:
            yield
        except ValidationFailed as error:
            raise ValidationFailed([_moved(issue, path, back) for issue in error.issues], error.detail) from error
        except (ExternalIdTaken, UserIdTaken, AssignmentExists) as error:
            where: Path_ = ("external_id",) if isinstance(error, ExternalIdTaken) else ()
            where = ("user_id",) if isinstance(error, UserIdTaken) else where
            raise ValidationFailed([Issue(error.code, (*path, *where), dict(error.params))], error.detail) from error

    def _remember(self, raw: Mapping[str, object], id: uuid.UUID) -> None:
        """The id an item with a `ref` became, for `refs` and for the substitutions after it."""
        ref = raw.get("ref")
        if isinstance(ref, str):
            self._refs[ref] = id
