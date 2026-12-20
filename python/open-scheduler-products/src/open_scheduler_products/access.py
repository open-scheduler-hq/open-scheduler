"""People's permissions, the plugin's actions, and what the permissions widen in the core (M10 spec §3.2, §4.1).

Organization-wide permissions are held through tenant-wide role assignments. `tenant.admin` passes every action here.
`widen` only ever allows: a people manager writes the Person type's resources (not who they are, their type, calendar
or `active_until`, which the plugin keeps in step), edits the built-in selects' options, and sees private fields; a
planner changes Team, Job role and Skills; directory search widens the principals search."""

import uuid
from collections.abc import Callable, Mapping
from typing import Final

from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.hooks import AuthCheck, Write
from open_scheduler.plugins import Action, Permission
from open_scheduler.schemas import ResourceIn, ResourceOut, ResourcePatch, ResourceTypeOut, ResourceTypePatch

from .directory import PERSON_FIELDS, PLANNING_FIELDS
from .models import DirectoryRow

__all__ = ["ACTIONS", "MANAGE", "PERMISSIONS", "PLAN", "widen"]

MANAGE: Final = "products.people_manage"
PLAN: Final = "products.people_manage_planning"
LOCATIONS: Final = "products.location_manage"
INVITE: Final = "products.people_invite"
SEARCH: Final = "products.directory_search"

PERMISSIONS: Final = [Permission(name) for name in (MANAGE, PLAN, LOCATIONS, INVITE, SEARCH)]

DERIVED: Final = frozenset({"user_id", "resource_type_id", "calendar_id", "active_until"})
"""What a people manager may not set on a person: the plugin keeps these (M10 spec §4.1, §4.2)."""

_TYPE_KEY: Final = "products.person_type_id"


def _any_of(*permissions: str) -> Callable[[AuthCheck], bool]:
    def decide(check: AuthCheck) -> bool:
        return check.workspace_id is None and bool({"tenant.admin", *permissions} & check.permissions)

    return decide


ACTIONS: Final = [
    Action("products.people_write", _any_of(MANAGE)),
    Action("products.people_plan", _any_of(MANAGE, PLAN)),
    Action("products.location_write", _any_of(LOCATIONS)),
    Action("products.people_invite", _any_of(INVITE)),
]


def person_type_id(read: Session) -> uuid.UUID | None:
    """The Person type's id, read once per operation."""
    if _TYPE_KEY not in read.info:
        read.info[_TYPE_KEY] = read.scalars(select(DirectoryRow.person_type_id)).first()
    found: uuid.UUID | None = read.info[_TYPE_KEY]
    return found


def widen(check: AuthCheck, held: frozenset[str], read: Session) -> bool | None:
    """True where People's permissions allow what the core's rule refused (see the module); else None."""
    if check.action == "principals.search":
        return True if SEARCH in held else None
    if check.action not in ("resource.write", "resource.view_private", "resource_type.write"):
        return None
    if not held & {MANAGE, PLAN}:
        return None
    kind = person_type_id(read)
    if kind is None:
        return None
    target = check.target
    if check.action == "resource.view_private":
        return True if MANAGE in held and isinstance(target, ResourceOut) and target.resource_type_id == kind else None
    if not isinstance(target, Write):
        return None
    if check.action == "resource_type.write":
        allowed = MANAGE in held and _options_only(target, kind)
    else:
        allowed = (MANAGE in held and _manages(target, kind)) or (PLAN in held and _plans(target, kind))
    return True if allowed else None


def _of_person(write: Write, kind: uuid.UUID) -> bool:
    record, body = write.record, write.body
    if isinstance(record, ResourceOut):
        return record.resource_type_id == kind
    return write.op == "create" and isinstance(body, ResourceIn) and body.resource_type_id == kind


def _manages(write: Write, kind: uuid.UUID) -> bool:
    if write.op not in ("create", "update", "delete") or not _of_person(write, kind):
        return False  # anonymizing goes through People's remove, which makes them former staff
    if write.op == "delete":
        return True
    refused = DERIVED - {"resource_type_id"} if write.op == "create" else DERIVED  # a new one's type: checked above
    return not (write.changes & refused)


def _plans(write: Write, kind: uuid.UUID) -> bool:
    record, body = write.record, write.body
    if write.op != "update" or write.changes != frozenset({"fields"}) or not _of_person(write, kind):
        return False
    if not isinstance(record, ResourceOut) or not isinstance(body, ResourcePatch) or body.fields is None:
        return False
    sent: Mapping[str, object] = body.fields
    changed = {key for key in {*sent, *record.fields} if sent.get(key) != record.fields.get(key)}
    return changed <= PLANNING_FIELDS


def _options_only(write: Write, kind: uuid.UUID) -> bool:
    """An update of the Person type that changes only the options of Team, Job role and Skills."""
    record, body = write.record, write.body
    if write.op != "update" or write.changes != frozenset({"field_defs"}):
        return False
    if not isinstance(record, ResourceTypeOut) or record.id != kind or not isinstance(body, ResourceTypePatch):
        return False
    before, after = record.field_defs, body.field_defs or []
    if [d.key for d in before] != [d.key for d in after]:
        return False
    for old, new in zip(before, after, strict=True):
        if old.model_dump(exclude={"options"}) != new.model_dump(exclude={"options"}):
            return False
        if old.options != new.options and (old.key not in PLANNING_FIELDS or old.key not in PERSON_FIELDS):
            return False
    return True
