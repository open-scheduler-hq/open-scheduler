"""Resource type operations. Reading needs only a user; changes need `tenant.admin` (spec §4.7)."""

import uuid
from collections.abc import Mapping, Sequence
from functools import partial
from typing import Final, cast

from sqlalchemy import or_, select

from ..engine.fields import FieldDef, FieldType, Issue, validate_field_defs
from ..engine.texts import best_tag
from ..errors import InUse
from ..hooks import Write
from ..schemas import Page, ResourceTypeIn, ResourceTypeOut, ResourceTypePatch, UnitText
from ..storage import OSSession
from ..storage.models import BookingType, Calendar, Resource, ResourceType
from . import events
from .context import (
    Context,
    check_filters,
    dump_field_defs,
    ensure_external_id_free,
    field_defs,
    field_shape_issues,
    get_or_404,
    lookup_shared,
    paginate,
    raise_issues,
)
from .convert import resource_type_out
from .files import require_store_for
from .references import duplicate_issues, listed_type_issues, makes_unique
from .write_targets import changed_keys

__all__ = ["ResourceTypes"]

_SCOPE_TYPES: Final = (FieldType.SELECT, FieldType.TEXT)  # what a `concurrent` rule's field scope may name


class ResourceTypes:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def list(
        self, *, limit: int = 100, cursor: str | None = None, external_id: str | None = None
    ) -> Page[ResourceTypeOut]:
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            base = select(ResourceType)
            if external_id is not None:
                base = base.where(ResourceType.external_id == external_id)
            return paginate(s, base, ResourceType, limit=limit, cursor=cursor, convert=resource_type_out)

    def get(self, id: uuid.UUID) -> ResourceTypeOut:
        with self._ctx.read() as s:
            return resource_type_out(get_or_404(s, ResourceType, id))

    def create(self, data: ResourceTypeIn) -> ResourceTypeOut:
        with self._ctx.write() as s:
            target = Write(op="create", record=None, body=data, changes=frozenset(data.model_fields_set))
            self._ctx.authorize("resource_type.write", target)  # M10 spec §3.1
            require_store_for(self._ctx, (), data.field_defs)
            issues = validate_field_defs(data.field_defs, self._ctx.plugins.field_types)
            issues.extend(listed_type_issues(s, data.field_defs))  # M10 spec §3.4
            if data.calendar_id is not None:
                lookup_shared(s, Calendar, data.calendar_id, ("calendar_id",), issues)
            raise_issues(issues)
            ensure_external_id_free(s, ResourceType, data.external_id)
            unit, texts = _unit(data.capacity_unit)
            resource_type = ResourceType(
                name=data.name,
                capacity_unit=unit,
                capacity_unit_texts=texts,
                default_capacity=data.default_capacity,
                field_defs=dump_field_defs(data.field_defs),
                calendar_id=data.calendar_id,
                people=data.people,
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(resource_type)
            s.flush()
            out = resource_type_out(resource_type)
            events.created(s, "resource_type", out, workspace_id=None)
            return out

    def update(self, id: uuid.UUID, patch: ResourceTypePatch) -> ResourceTypeOut:
        with self._ctx.write() as s:
            resource_type = get_or_404(s, ResourceType, id)
            before = resource_type_out(resource_type)
            changes = patch.changes()
            target = Write(op="update", record=before, body=patch, changes=changed_keys(changes, before))
            self._ctx.authorize("resource_type.write", target)  # M10 spec §3.1
            if patch.field_defs is not None and _publishes_fields(
                s, resource_type.id, field_defs(resource_type.field_defs), patch.field_defs
            ):
                # Making a private field public, or removing one (adding it back public would show the stored values),
                # or adding a public one where values of a removed field remain, shows private data to more users
                # (M3 spec §4.8): `tenant.admin` itself, which no plugin widens (M10 spec §3.2).
                self._ctx.authorize("tenant.admin", None)
            if resource_type.people and changes.get("people") is False:
                # Its rows' last days show to everyone then, and a row without a user becomes anyone's own to book.
                self._ctx.authorize("tenant.admin", None)
            issues: list[Issue] = []
            if "field_defs" in changes and patch.field_defs is not None:
                unique = makes_unique(field_defs(resource_type.field_defs), patch.field_defs)
                if unique:  # resource writes meanwhile either end first or see the field unique (M10 spec §3.4)
                    self._ctx.db.lock_resource_type(s, resource_type.id)
                stored = field_defs(resource_type.field_defs)
                require_store_for(self._ctx, stored, patch.field_defs)
                issues.extend(validate_field_defs(patch.field_defs, self._ctx.plugins.field_types, stored))
                issues.extend(listed_type_issues(s, patch.field_defs, stored))
                held = partial(_resources_hold, s, resource_type.id)
                issues.extend(field_shape_issues(stored, patch.field_defs, holds_values=held, allow_principals=True))
                if unique:
                    issues.extend(duplicate_issues(s, resource_type.id, stored, patch.field_defs))
                changes["field_defs"] = dump_field_defs(patch.field_defs)
            if changes.get("calendar_id") is not None:
                lookup_shared(s, Calendar, changes["calendar_id"], ("calendar_id",), issues)
            raise_issues(issues)
            if patch.field_defs is not None and (key := _scope_lost(s, resource_type, patch.field_defs)) is not None:
                detail = f"a concurrent rule groups by the field {key!r}: change that rule first"
                raise InUse(detail, code="field.in_use", params={"key": key})
            if "external_id" in changes:
                ensure_external_id_free(s, ResourceType, changes["external_id"], resource_type.id)
            if patch.capacity_unit is not None:
                unit, texts = _unit(patch.capacity_unit)
                if isinstance(patch.capacity_unit, str) and unit == resource_type.capacity_unit:
                    # What a client that reads only `capacity_unit` sends back with another change: the languages stay.
                    texts = resource_type.capacity_unit_texts
                changes |= {"capacity_unit": unit, "capacity_unit_texts": texts}
            for name, value in changes.items():
                setattr(resource_type, "meta" if name == "metadata" else name, value)
            s.flush()
            out = resource_type_out(resource_type)
            events.updated(s, "resource_type", before, out, workspace_id=None)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            resource_type = get_or_404(s, ResourceType, id)
            target = Write(op="delete", record=resource_type_out(resource_type))
            self._ctx.authorize("resource_type.write", target)  # M10 spec §3.1
            self._ctx.db.lock_resource_type(s, id)  # resources being made of it end first, and are found then
            if s.scalar(select(Resource.id).where(Resource.resource_type_id == id).limit(1)) is not None:
                raise InUse("resources still use this resource type", code="resource_type.in_use")
            events.deleted(s, "resource_type", resource_type_out(resource_type), workspace_id=None)
            s.delete(resource_type)


def _unit(given: str | Mapping[str, str | UnitText]) -> tuple[str, dict[str, dict[str, str]]]:
    """A capacity unit as stored: the one string (of texts by language the English one, else the first), and the texts
    by language, none for a plain string."""
    if isinstance(given, str):
        return given, {}
    texts: dict[str, dict[str, str]] = {}
    for tag, text in given.items():
        text = UnitText(other=text) if isinstance(text, str) else text
        texts[tag] = {"other": text.other, **({} if text.one is None else {"one": text.one})}
    return texts[best_tag(texts, "en") or next(iter(texts))]["other"], texts


def _resources_hold(s: OSSession, type_id: uuid.UUID, keys: Sequence[str]) -> bool:
    """Whether a resource of the type holds a value under one of `keys` (M8 spec §2.2)."""
    held = or_(*(Resource.fields[key].as_string().is_not(None) for key in keys))
    return s.scalar(select(Resource.id).where(Resource.resource_type_id == type_id, held).limit(1)) is not None


def _scope_lost(s: OSSession, resource_type: ResourceType, new: Sequence[FieldDef]) -> str | None:
    """A field key a `concurrent` rule groups by (M8 spec §2.4) that the change takes away: the type drops it, or it
    stops being a `select` or `text` field, and no other resource type keeps it as one. The rule would silently stop
    limiting anything."""
    kept = {d.key for d in new if d.type in _SCOPE_TYPES}
    lost = {d.key for d in field_defs(resource_type.field_defs) if d.type in _SCOPE_TYPES and d.key not in kept}
    if not lost:
        return None
    for other in s.scalars(select(ResourceType).where(ResourceType.id != resource_type.id)):
        lost -= {d.key for d in field_defs(other.field_defs) if d.type in _SCOPE_TYPES}
    for rules in s.scalars(select(BookingType.rules)) if lost else ():
        for rule in rules:
            scope = rule.get("scope")
            if rule.get("kind") == "concurrent" and isinstance(scope, dict):
                key = cast(dict[str, object], scope).get("field")
                if isinstance(key, str) and key in lost:
                    return key
    return None


def _publishes_fields(s: OSSession, type_id: uuid.UUID, stored: Sequence[FieldDef], new: Sequence[FieldDef]) -> bool:
    """Whether new field definitions make a stored private field public or remove it, or add a public field under a
    key that the type's resources still hold values for, from a field removed before (M10 spec §3.2, as booking
    types do, M3 spec §4.8)."""
    by_key = {d.key: d for d in new}
    if any(d.private and (d.key not in by_key or not by_key[d.key].private) for d in stored):
        return True
    defined = {d.key for d in stored}
    added = [d.key for d in new if not d.private and d.key not in defined]
    if not added:
        return False
    held = or_(*(Resource.fields[key].as_string().is_not(None) for key in added))
    return s.scalar(select(Resource.id).where(Resource.resource_type_id == type_id, held).limit(1)) is not None
