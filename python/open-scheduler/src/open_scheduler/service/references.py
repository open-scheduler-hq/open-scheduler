"""Checks of the values that point elsewhere or must be unique (M10 spec §3.4): a `resource` field's reference, and a
`unique` field's value among the resources of its type."""

import uuid
from collections.abc import Callable, Mapping, Sequence
from typing import Any

from sqlalchemy import func, literal, select

from ..engine.fields import FieldDef, FieldType, Issue, is_resource_ref
from ..storage import Database
from ..storage.db import lowercase
from ..storage.models import Resource, ResourceType
from ..storage.tenant import OSSession

__all__ = [
    "duplicate_issues",
    "listed_type_issues",
    "makes_unique",
    "new_unique_issues",
    "reference_issues",
    "type_for_values",
    "unique_issues",
]


def type_for_values(
    s: OSSession, id: uuid.UUID, path: tuple[str | int, ...], issues: list[Issue]
) -> ResourceType | None:
    """The resource type a resource write checks its values against, read again and held (`FOR KEY SHARE`) until the
    write ends: a change that makes one of its fields unique (`duplicate_issues`, under `FOR UPDATE`) then either
    waits for this write and sees its values, or ends first and this write sees the field as unique."""
    statement = select(ResourceType).where(ResourceType.id == id).with_for_update(read=True, key_share=True)
    found = s.scalars(statement.execution_options(populate_existing=True)).first()
    if found is None:
        issues.append(Issue("reference.not_found", path, {"id": str(id)}))
    return found


def reference_issues(
    s: OSSession, defs: Sequence[FieldDef], before: Mapping[str, object], values: Mapping[str, object]
) -> list[Issue]:
    """`reference.not_found` at `fields.<key>` for each `resource` value that changed from `before` and names no
    resource of the tenant; `field.resource_type` when it names one of a type the definition doesn't list. An unchanged
    value isn't checked again: the resource it names may have gone since. Values of the wrong shape are
    `validate_values`' to refuse."""
    wanted: dict[str, tuple[FieldDef, uuid.UUID]] = {}
    for definition in defs:
        value = values.get(definition.key)
        if definition.type == FieldType.RESOURCE and value != before.get(definition.key) and is_resource_ref(value):
            wanted[definition.key] = (definition, uuid.UUID(str(value)))
    if not wanted:
        return []
    ids = {id for _, id in wanted.values()}
    rows = s.execute(select(Resource.id, Resource.resource_type_id).where(Resource.id.in_(ids)))
    found = {id: kind for id, kind in rows}
    issues: list[Issue] = []
    for key, (definition, id) in wanted.items():
        kind = found.get(id)
        if kind is None:
            issues.append(Issue("reference.not_found", ("fields", key), {"id": str(id)}))
        elif definition.resource_type_ids and kind not in definition.resource_type_ids:
            issues.append(Issue("field.resource_type", ("fields", key), {"key": key}))
    return issues


def listed_type_issues(s: OSSession, defs: Sequence[FieldDef], stored: Sequence[FieldDef] = ()) -> list[Issue]:
    """`reference.not_found` at `field_defs.<i>.resource_type_ids.<j>` for each resource type a `resource` field lists
    that the tenant doesn't have. Ids the stored definition of that key already lists aren't checked again, so a type
    deleted since doesn't stop the type's other changes."""
    before = {d.key: set(d.resource_type_ids or ()) for d in stored}
    wanted = {
        (index, place): id
        for index, definition in enumerate(defs)
        for place, id in enumerate(definition.resource_type_ids or ())
        if id not in before.get(definition.key, set())
    }
    if not wanted:
        return []
    found = set(s.scalars(select(ResourceType.id).where(ResourceType.id.in_(set(wanted.values())))))
    return [
        Issue("reference.not_found", ("field_defs", index, "resource_type_ids", place), {"id": str(id)})
        for (index, place), id in wanted.items()
        if id not in found
    ]


def unique_issues(
    s: OSSession,
    db: Database,
    resource_type_id: uuid.UUID,
    defs: Sequence[FieldDef],
    values: Mapping[str, object],
    *,
    own_id: uuid.UUID | None,
    before: Mapping[str, object],
    moved: bool,
) -> list[Issue]:
    """`field.not_unique` at `fields.<key>` for each unique field whose value another resource of the type holds
    (M10 spec §3.4), checked when the value changed or the resource moved to the type. The type's writes take turns
    (`lock_unique`) from here to the end of the write, so two writes of one value can't both pass. The refusal names
    the field, not the other resource."""
    keys = [
        d
        for d in defs
        if d.unique and values.get(d.key) not in (None, "") and (moved or values.get(d.key) != before.get(d.key))
    ]
    if not keys:
        return []
    db.lock_unique(s, resource_type_id)
    lower = lowercase(s)
    issues: list[Issue] = []
    for definition in keys:
        stored = _folded(lower, definition, Resource.fields[definition.key].as_string())
        wanted = _folded(lower, definition, literal(str(values[definition.key])))
        query = select(Resource.id).where(Resource.resource_type_id == resource_type_id, stored == wanted)
        if own_id is not None:
            query = query.where(Resource.id != own_id)
        if s.scalar(query.limit(1)) is not None:
            issues.append(Issue("field.not_unique", ("fields", definition.key), {"key": definition.key}))
    return issues


def new_unique_issues(
    s: OSSession,
    db: Database,
    resource_type_id: uuid.UUID,
    defs: Sequence[FieldDef],
    values: Mapping[uuid.UUID, Mapping[str, object]],
) -> list[Issue]:
    """`unique_issues` of new resources of the type, by their ids: those of the first that has any. They are saved
    already, so one query a field says that no two resources share a value, and only else each is asked about."""
    keys = [d for d in defs if d.unique and any(each.get(d.key) not in (None, "") for each in values.values())]
    if not keys:
        return []
    db.lock_unique(s, resource_type_id)
    if len(values) > 1 and not any(_shared_value(s, resource_type_id, definition) for definition in keys):
        return []
    for id, each in values.items():
        if issues := unique_issues(s, db, resource_type_id, defs, each, own_id=id, before={}, moved=True):
            return issues
    return []


def duplicate_issues(
    s: OSSession, resource_type_id: uuid.UUID, stored: Sequence[FieldDef], new: Sequence[FieldDef]
) -> list[Issue]:
    """`field.not_unique` at `field_defs.<i>.unique` for each field the change makes unique (or keeps unique under
    another type) while two resources of the type share a value: a unique field must start unique. The caller holds
    the type's row (`lock_resource_type`), so no resource write slips a duplicate in meanwhile."""
    before = {d.key: d for d in stored}
    issues: list[Issue] = []
    for index, definition in enumerate(new):
        old = before.get(definition.key)
        if not definition.unique or (old is not None and old.unique and old.type == definition.type):
            continue
        if _shared_value(s, resource_type_id, definition):
            issues.append(Issue("field.not_unique", ("field_defs", index, "unique"), {"key": definition.key}))
    return issues


def _shared_value(s: OSSession, resource_type_id: uuid.UUID, definition: FieldDef) -> bool:
    """Whether two resources of the type have one value of the field."""
    raw = Resource.fields[definition.key].as_string()
    value = _folded(lowercase(s), definition, raw)
    repeated = (
        select(value)
        .where(Resource.resource_type_id == resource_type_id, raw.is_not(None), raw != "")
        .group_by(value)
        .having(func.count() > 1)
        .limit(1)
    )
    return s.execute(repeated).first() is not None


def makes_unique(stored: Sequence[FieldDef], new: Sequence[FieldDef]) -> bool:
    """Whether the change makes a field unique that wasn't (or changes a unique field's type)."""
    before = {d.key: d for d in stored}
    return any(
        d.unique and not ((old := before.get(d.key)) is not None and old.unique and old.type == d.type) for d in new
    )


def _folded(lower: Callable[[Any], Any], definition: FieldDef, value: Any) -> Any:
    """How two values compare: text by the database's own lower case on both sides (SQLite's `os_lower` is Python's
    `str.lower`), the rest as stored."""
    return lower(value) if definition.type == FieldType.TEXT else value
