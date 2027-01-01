"""People's permissions, the plugin's actions, and what the permissions widen in the core (M10 spec §3.2, §4.1).

Organization-wide permissions are held through tenant-wide role assignments. `tenant.admin` passes every action here.
`widen` only ever allows: a people manager writes the Person type's resources (not who they are, their type, calendar
or `active_until`, which the plugin keeps in step), edits the built-in selects' options, and sees private fields; a
planner changes Team, Job role and Skills; directory search widens the principals search. What
`products.catalogue_manage` widens is in `equipment/access.py`."""

import uuid
from collections.abc import Callable, Mapping
from typing import Final

from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.errors import SchedulerError
from open_scheduler.hooks import AuthCheck, Write
from open_scheduler.plugins import Action, Permission
from open_scheduler.schemas import ResourceIn, ResourceOut, ResourcePatch, ResourceTypeOut, ResourceTypePatch

from .directory import PERSON_FIELDS, PLANNING_FIELDS, builtin_defs
from .equipment.access import keep_categories, keep_people_out, widens_catalogue
from .leave.counting import keep_allowance_names
from .models import DirectoryRow

__all__ = [
    "ACTIONS",
    "GANTT_ADMIN",
    "GANTT_MAKE",
    "GANTT_NEW",
    "MANAGE",
    "MANAGE_PROJECTS",
    "PERMISSIONS",
    "PLAN",
    "PLANNING_PLAN",
    "PLANNING_ROLES",
    "FieldKept",
    "PeopleKept",
    "TypeKept",
    "protect",
    "widen",
]

MANAGE: Final = "products.people_manage"
PLAN: Final = "products.people_manage_planning"
LOCATIONS: Final = "products.location_manage"
INVITE: Final = "products.people_invite"
SEARCH: Final = "products.directory_search"
CATALOGUE: Final = "products.catalogue_manage"
OUT_OF_SERVICE: Final = "products.equipment_out_of_service"
MANAGE_PROJECTS: Final = "booking_type.manage:project"
"""A planner's permission in the plan (M10 spec §3.6, §7.3)."""
PLANNING_PLAN: Final = "products.planning_plan"
PLANNING_ROLES: Final = "products.planning_roles"
GANTT_MAKE: Final = "products.gantt_plan_make"
"""A Gantt planner's permission (M12 spec §5.2): making plans. What they may do in one is each plan's to say."""
GANTT_NEW: Final = "products.gantt_new"
GANTT_ADMIN: Final = "products.gantt_admin"

PERMISSIONS: Final = [
    Permission(name) for name in (MANAGE, PLAN, LOCATIONS, INVITE, SEARCH, CATALOGUE, OUT_OF_SERVICE, GANTT_MAKE)
]

DERIVED: Final = frozenset({"user_id", "resource_type_id", "calendar_id", "active_until"})
"""What a people manager may not set on a person: the plugin keeps these (M10 spec §4.1, §4.2)."""

_TYPE_KEY: Final = "products.person_type_id"


def _any_of(*permissions: str) -> Callable[[AuthCheck], bool]:
    def decide(check: AuthCheck) -> bool:
        return check.workspace_id is None and bool({"tenant.admin", *permissions} & check.permissions)

    return decide


def _workspace_admin(check: AuthCheck) -> bool:
    """Leave's settings (M10 spec §5.2), everyone's qualifications (§6.2) and every Gantt plan (M12 spec §5.2): the
    product's workspace's admins."""
    return check.workspace_id is not None and bool({"tenant.admin", "workspace.admin"} & check.permissions)


def _desk(check: AuthCheck) -> bool:
    """Taking items out of service (M10 spec §6.1): desk staff and Equipment's admins."""
    held = {"tenant.admin", "workspace.admin", OUT_OF_SERVICE}
    return check.workspace_id is not None and bool(held & check.permissions)


def _handover(check: AuthCheck) -> bool:
    """Handing Equipment's items over, any of them (M10 spec §6.1): desk staff and its admins. The core's own
    `booking.handover` answers about one booking."""
    held = {"tenant.admin", "workspace.admin", "booking.handover"}
    return check.workspace_id is not None and bool(held & check.permissions)


def _own_allowances(check: AuthCheck) -> bool:
    """A person's Leave allowances: HR (the Leave workspace's admins), and the person linked to the caller."""
    target = check.target
    own = isinstance(target, ResourceOut) and target.user_id is not None and target.user_id == check.user.id
    return own or _workspace_admin(check)


def _planner(check: AuthCheck) -> bool:
    """Planning's projects, clients, settings and reports (M10 spec §7.3): its planners and its admins."""
    return check.workspace_id is not None and bool(
        {"tenant.admin", "workspace.admin", MANAGE_PROJECTS} & check.permissions
    )


def _roles_arranger(check: AuthCheck) -> bool:
    """Planning's open roles (M10 spec §4.1, §7.1): a planner, or whoever arranges People's teams."""
    return _planner(check) or (check.workspace_id is not None and PLAN in check.permissions)


def _gantt_maker(check: AuthCheck) -> bool:
    """New Gantt plans (M12 spec §5.2): the product's planners and its admins."""
    return check.workspace_id is not None and bool({"tenant.admin", "workspace.admin", GANTT_MAKE} & check.permissions)


ACTIONS: Final = [
    Action("products.people_write", _any_of(MANAGE)),
    Action("products.people_plan", _any_of(MANAGE, PLAN)),
    Action("products.location_write", _any_of(LOCATIONS)),
    Action("products.people_invite", _any_of(INVITE)),
    Action("products.equipment_catalogue", _any_of(CATALOGUE)),
    Action("products.equipment_handover", _handover),
    Action("products.equipment_outage", _desk),
    Action("products.equipment_qualifications", _workspace_admin),
    Action("products.leave_settings", _workspace_admin),
    Action("products.leave_allowances_read", _own_allowances),
    Action(PLANNING_PLAN, _planner),
    Action(PLANNING_ROLES, _roles_arranger),
    Action(GANTT_NEW, _gantt_maker),
    Action(GANTT_ADMIN, _workspace_admin),
]


def person_type_id(read: Session) -> uuid.UUID | None:
    """The Person type's id, read once per operation."""
    if _TYPE_KEY not in read.info:
        read.info[_TYPE_KEY] = read.scalars(select(DirectoryRow.person_type_id)).first()
    found: uuid.UUID | None = read.info[_TYPE_KEY]
    return found


def widen(check: AuthCheck, held: frozenset[str], read: Session) -> bool | None:
    """True where People's permissions, or the catalogue's, allow what the core's rule refused (see the module); else
    None."""
    if CATALOGUE in held and widens_catalogue(check, read):
        return True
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


class TypeKept(SchedulerError):
    """People's Person type can't be deleted (M10 spec §4.1)."""

    status = 409
    default_code = "products.person_type_kept"


class PeopleKept(SchedulerError):
    """People's Person type holds people (`people`, M3 spec §2.3): turned off, a member's booking on a person without
    an account would be their own, and everyone would read a person's Left date as its `active_until`."""

    status = 409
    default_code = "products.person_type_people"


class FieldKept(SchedulerError):
    """A built-in field of the Person type can't be removed, nor changed from its built-in type (M10 spec §4.1)."""

    status = 409
    default_code = "products.person_field_kept"


def protect(action: str, write: Write, read: Session) -> None:
    """The guard (the `protect` hook): keep the Person type and its built-in fields. A built-in key that has another
    type may be set to its own (the repair the nightly check asks for); own fields and options come and go. And keep
    Equipment's categories whole, people out of Equipment, and Leave's allowances with names of their own."""
    keep_categories(action, write, read)
    keep_people_out(action, write, read)
    keep_allowance_names(action, write, read)
    if action != "resource_type.write" or write.op not in ("update", "delete"):
        return
    record = write.record
    row = read.scalars(select(DirectoryRow)).first()
    if row is None or not isinstance(record, ResourceTypeOut) or record.id != row.person_type_id:
        return
    if write.op == "delete":
        raise TypeKept("People's person type can't be deleted")
    if isinstance(write.body, ResourceTypePatch) and write.body.people is False:
        raise PeopleKept("People's person type holds people")
    if not isinstance(write.body, ResourceTypePatch) or write.body.field_defs is None:
        return
    before = {d.key: d for d in record.field_defs}
    after = {d.key: d for d in write.body.field_defs}
    own = {d.key: d.type for d in builtin_defs("en", row.person_type_id)}
    for key in PERSON_FIELDS:
        was = before.get(key)
        if was is None:
            continue
        now = after.get(key)
        if now is None or (was.type == own[key] and now.type != own[key]):
            raise FieldKept(f"the field {key!r} is one of People's own", params={"key": key})
