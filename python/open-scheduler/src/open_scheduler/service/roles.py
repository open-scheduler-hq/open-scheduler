"""Roles and role assignments (M3 spec §3.2, §3.4, §3.6).

Every signed-in user may read roles; creating, changing and deleting one asks `role.write`, with the role as stored and
as it would be saved. Assignments are read by the admins of their scope (`workspace.admin` there, `tenant.admin` for
tenant-wide ones and for every assignment), and given and taken back with `role.assign`.

A tenant that has a tenant-wide assignment of a role with `tenant.admin` keeps one (§3.4). The writes that could take
the last one away lock every role row (in id order), then every tenant-wide assignment of a role with `tenant.admin`
(in id order), and count what would remain. A host with a `UserDirectory` is asked before the write which of them make
anyone an admin (`_vacant_admins`): one for a group nobody is in keeps no admin. Role writes take turns on the role
rows; a new assignment holds its role's row against deletion (`FOR KEY SHARE`).
"""

import uuid
from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, cast

from sqlalchemy import and_, or_, select, text
from sqlalchemy.exc import IntegrityError

from ..engine.fields import Issue
from ..errors import AssignmentExists, InUse, LastAdmin, NotFound, RoleNameTaken
from ..hooks import UserDirectory, UserLookup
from ..ids import uuid7
from ..permissions import PRESET_NAMES, PRESETS, RoleModel, known_permission
from ..schemas import (
    Page,
    PermissionOut,
    PresetName,
    PresetRoleOut,
    Principal,
    RoleAssignmentIn,
    RoleAssignmentOut,
    RoleIn,
    RoleOut,
    RolePatch,
)
from ..storage.base import utcnow
from ..storage.models import Role, RoleAssignment, Workspace
from ..storage.tenant import TENANT_KEY, OSSession
from . import events
from .context import (
    PRODUCT_PREFIX,
    Context,
    check_filters,
    ensure_external_id_free,
    get_or_404,
    lookup_shared,
    operation_running,
    paginate,
    raise_issues,
    refuse_reserved_external_id,
)
from .convert import role_assignment_out, role_out, workspace_out
from .users import lookup_user

if TYPE_CHECKING:
    from . import SchedulerSession

__all__ = [
    "OwnerBootstrap",
    "RoleAssignments",
    "Roles",
    "bootstrap_owner",
    "catch_up_presets",
    "ensure_presets",
    "make_role",
    "remove_user_assignments",
    "users_admin_assignments",
]

TENANT_ADMIN = "tenant.admin"
_ATTRIBUTES = {"metadata": "meta"}  # patch property → model attribute, where they differ


def _permission_issues(permissions: Sequence[str], model: RoleModel) -> list[Issue]:
    """Each permission must be one of the model's, the core's or an active plugin's (M4 spec §5.1), once
    (`value.invalid` at `permissions/<index>`)."""
    issues: list[Issue] = []
    seen: set[str] = set()
    for index, name in enumerate(permissions):
        if not known_permission(model, name):
            issues.append(Issue("value.invalid", ("permissions", index), {"allowed": list(model.permissions)}))
        elif name in seen:
            issues.append(Issue("value.invalid", ("permissions", index), {"reason": "duplicate"}))
        seen.add(name)
    return issues


def _scope_issues(role: Role, workspace: Workspace | None) -> list[Issue]:
    """A product's role is given only in its scope (M10 spec §3.2): its workspace part in the product's workspace, its
    organization-wide part tenant-wide; 422 `role.scope` at `workspace_id` elsewhere."""
    from .products import role_scope  # products imports this module

    scope = role_scope(role.external_id)
    if scope is None:
        return []
    product, organization = scope
    fits = workspace is None if organization else workspace is not None and workspace.product == product
    return [] if fits else [Issue("role.scope", ("workspace_id",), {"product": product})]


def _ensure_name_free(s: OSSession, name: str, own_id: uuid.UUID | None = None) -> None:
    statement = select(Role.id).where(Role.name == name)
    if own_id is not None:
        statement = statement.where(Role.id != own_id)
    if s.scalar(statement.limit(1)) is not None:
        raise RoleNameTaken(f"another role is named {name!r}", params={"name": name})


def _unique_violation(error: IntegrityError) -> str:
    """The text of a unique violation, lowercased; empty for any other integrity error."""
    text = str(error.orig).lower()
    return text if "unique" in text or "duplicate" in text else ""


def _flush_role(s: OSSession, name: str) -> None:
    """Flush role rows, turning a race for the same name or preset that the unique keys caught into the same 409 as
    the checks before it (an `external_id` race stays the transaction's `external_id.taken`)."""
    try:
        s.flush()
    except IntegrityError as error:
        text = _unique_violation(error)
        if text and "external_id" not in text and ("name" in text or "preset" in text):
            raise RoleNameTaken(f"another role is named {name!r}", params={"name": name}) from error
        raise


def _lock_roles(s: OSSession) -> list[Role]:
    """Lock every role row in id order, and read them again: role writes take turns (the first lock of the order). On
    PostgreSQL a transaction lock of the tenant's own comes first, so writes to a tenant without roles yet (its first
    owner, its presets) take turns too: with no row to lock, both would create the presets. SQLite's writes take turns
    anyway."""
    if s.get_bind().dialect.name == "postgresql":
        key = f"open_scheduler.roles:{s.info[TENANT_KEY]}"
        s.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": key})
    statement = select(Role).order_by(Role.id).with_for_update().execution_options(populate_existing=True)
    return list(s.scalars(statement))


def _lock_admin_assignments(s: OSSession, roles: Sequence[Role], also: uuid.UUID | None = None) -> list[RoleAssignment]:
    """Lock, in id order, and read again every tenant-wide assignment of a role with `tenant.admin` (and `also`)."""
    admin_roles = [r.id for r in roles if TENANT_ADMIN in r.permissions]
    condition = and_(RoleAssignment.workspace_id.is_(None), RoleAssignment.role_id.in_(admin_roles))
    if also is not None:
        condition = or_(condition, RoleAssignment.id == also)
    statement = (
        select(RoleAssignment)
        .where(condition)
        .order_by(RoleAssignment.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list(s.scalars(statement))


def _admins(assignments: Sequence[RoleAssignment], roles: Sequence[Role]) -> list[RoleAssignment]:
    """The tenant-wide assignments of a role with `tenant.admin`, among `assignments`."""
    admin_roles = {r.id for r in roles if TENANT_ADMIN in r.permissions}
    return [a for a in assignments if a.workspace_id is None and a.role_id in admin_roles]


def _vacant_admins(ctx: Context, going: Callable[[RoleAssignment], bool]) -> frozenset[uuid.UUID]:
    """The tenant-wide assignments of a role with `tenant.admin` that make no one an admin, as a host with a
    `UserDirectory` knows it: for a group nobody is in, for everyone where there is no one, or for a user its
    `get_user` doesn't know (any more), other than the caller. None of them when `going` picks no admin assignment, so
    there is nothing to keep, or when the host has no directory. It asks the host, so it comes before the write; inside
    a running operation it asks nothing, as `prepare_stages`."""
    hooks = ctx.hooks
    if not isinstance(hooks, UserDirectory) or operation_running():
        return frozenset()
    with ctx.read() as s:
        found = _admins(
            list(s.scalars(select(RoleAssignment).where(RoleAssignment.workspace_id.is_(None)))),
            list(s.scalars(select(Role))),
        )
        if not any(going(a) for a in found):
            return frozenset()
        admins = [(a.id, a.principal_kind, a.principal_id) for a in found]

    def anyone(kind: str, id: str | None) -> bool:
        if kind == "everyone" or id is None:
            return any(True for _ in hooks.all_users(ctx.tenant_id))
        if kind == "group":
            return any(True for _ in hooks.group_members(ctx.tenant_id, id))
        known = id == ctx.user.id or not isinstance(hooks, UserLookup)
        return known or lookup_user(hooks, ctx.tenant_id, id) is not None

    return frozenset(id for id, kind, principal in admins if not anyone(kind, principal))


def _keep_an_admin(
    admins: Sequence[RoleAssignment], going: Callable[[RoleAssignment], bool], vacant: Collection[uuid.UUID]
) -> None:
    """Refuse a write that takes the assignments `going` picks from `admins`, the tenant's locked admin assignments,
    when none would stay, or none that makes anyone an admin while one of those going does (`vacant`: those that make
    no one an admin, `_vacant_admins`)."""
    lost = [a for a in admins if going(a)]
    left = [a for a in admins if not going(a)]
    if not lost or any(a.id not in vacant for a in left):
        return
    if not left or any(a.id not in vacant for a in lost):
        raise LastAdmin("the tenant would have no tenant-wide assignment of a role with tenant.admin left for anyone")


def users_admin_assignments(ctx: Context, user_id: str) -> frozenset[uuid.UUID]:
    """What `remove_user_assignments` needs to know from the host, asked before its write."""
    return _vacant_admins(ctx, lambda a: a.principal_kind == "user" and a.principal_id == user_id)


def remove_user_assignments(ctx: Context, s: OSSession, user_id: str, vacant: Collection[uuid.UUID] = ()) -> int:
    """Delete every role assignment naming the user `user_id` (M7 spec §3.6), in `s`, a write: each as
    `RoleAssignments.delete` would, `role.assign` asked on each before any goes (one refusal is 403 with nothing
    removed), each with its `role_assignment.deleted` event. It locks as that does: the roles, then the admin
    assignments and the user's in id order. 409 `role_assignment.last_admin` when no tenant-wide assignment of a role
    with `tenant.admin` would be left, but for the `vacant` ones (`users_admin_assignments`); a group's or everyone's
    counts. Returns how many went."""
    roles = _lock_roles(s)
    admin_roles = [r.id for r in roles if TENANT_ADMIN in r.permissions]
    is_admin = and_(RoleAssignment.workspace_id.is_(None), RoleAssignment.role_id.in_(admin_roles))
    is_users = and_(RoleAssignment.principal_kind == "user", RoleAssignment.principal_id == user_id)
    statement = (
        select(RoleAssignment)
        .where(or_(is_admin, is_users))
        .order_by(RoleAssignment.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    locked = list(s.scalars(statement))
    users = [a for a in locked if a.principal_kind == "user" and a.principal_id == user_id]
    for assignment in users:
        ctx.authorize("role.assign", role_assignment_out(assignment))
    going = {a.id for a in users}
    _keep_an_admin(_admins(locked, roles), lambda a: a.id in going, vacant)
    for assignment in users:
        events.deleted(s, "role_assignment", role_assignment_out(assignment), workspace_id=assignment.workspace_id)
        s.delete(assignment)
    s.flush()
    return len(users)


def _ensure_presets(ctx: Context, s: OSSession, roles: Sequence[Role]) -> tuple[dict[str, Role], list[str]]:
    """The tenant's preset roles by preset, after creating the missing ones with the permissions of the scheduler's
    model (the active plugins' included, M4 spec §5.1), noted as their `preset_permissions`; and the presets created,
    in `PRESETS` order. It asks nothing: its callers have (M4 spec §5.2). `roles` are all the tenant's roles, locked.
    All or nothing: when another role has a missing preset's name, `role.name_taken` and nothing is created."""
    found: dict[str, Role] = {r.preset: r for r in roles if r.preset is not None}
    now = utcnow()
    made = {
        preset: Role(
            id=uuid7(),
            name=PRESET_NAMES[preset],
            permissions=list(permissions),
            preset=preset,
            preset_permissions=list(permissions),
            description=None,
            meta={},
            external_id=None,
            created_at=now,
            updated_at=now,
        )
        for preset, permissions in ctx.plugins.role_model.presets.items()
        if preset not in found
    }
    names = {r.name for r in roles}
    for role in made.values():
        if role.name in names:
            raise RoleNameTaken(f"another role is named {role.name!r}", params={"name": role.name})
    if made:
        s.add_all(made.values())
        _flush_role(s, next(iter(made.values())).name)
        for role in made.values():
            events.created(s, "role", role_out(role), workspace_id=None)
    found.update(made)
    return found, list(made)


def ensure_presets(ctx: Context) -> dict[str, uuid.UUID]:
    """The ids of the tenant's preset roles by preset, after creating the missing ones (M4 spec §13.1: a template's
    assignments need their presets). Unlike `Roles.presets`, the presets the tenant has are left as they are: they
    catch up only when an admin asks (§5.2). Asks `tenant.admin`."""
    with ctx.write() as s:
        ctx.authorize(TENANT_ADMIN, None)
        found, _ = _ensure_presets(ctx, s, _lock_roles(s))
        return {preset: role.id for preset, role in found.items()}


def _catch_up(role: Role, preset: str, model: RoleModel, only: Collection[str] | None = None) -> list[str]:
    """Give a preset role the permissions its preset has gained since `preset_permissions` (None reads as the core
    preset) that it doesn't hold, and note the preset's permissions in `preset_permissions`, which keeps every
    permission the preset ever gave: one the tenant took off never comes back, also after its plugin was away for a
    while (M4 spec §5.2). `only`: just these permissions, the others wait. Returns the permissions it gave, in the
    model's order."""
    given = list(role.preset_permissions) if role.preset_permissions is not None else list(PRESETS[preset])
    current = [p for p in model.presets[preset] if only is None or p in only]
    gained = [p for p in current if p not in given and p not in role.permissions]
    if gained:
        role.permissions = [*role.permissions, *gained]
    noted = [*given, *(p for p in current if p not in given)]
    if role.preset_permissions != noted:
        role.preset_permissions = noted
    return gained


def catch_up_presets(ctx: Context, s: OSSession, permissions: Collection[str]) -> None:
    """The preset roles the tenant has gain those of `permissions` their presets gained since (M4 spec §5.2), as
    `Roles.presets` would give them, but create no role and give nothing else: an admin adding a product to a tenant
    older than it must hold its roles' permissions to give them (`role.write`). Asks nothing: its caller has."""
    now = utcnow()
    for role in _lock_roles(s):
        if role.preset is None or role.preset not in ctx.plugins.role_model.presets:
            continue
        before = role_out(role)
        if _catch_up(role, role.preset, ctx.plugins.role_model, permissions):
            role.updated_at = now
            events.updated(s, "role", before, role_out(role), workspace_id=None)
    s.flush()


class Roles:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def get(self, id: uuid.UUID) -> RoleOut:
        with self._ctx.read() as s:
            return role_out(get_or_404(s, Role, id))

    def create(self, data: RoleIn) -> RoleOut:
        refuse_reserved_external_id(data.external_id)
        return self._create(data)

    def _create(self, data: RoleIn) -> RoleOut:
        """A new role; its external id may be a product's, by activation only (M10 spec §2.3)."""
        with self._ctx.write() as s:
            raise_issues(_permission_issues(data.permissions, self._ctx.plugins.role_model))
            now = utcnow()
            role = Role(
                id=uuid7(),
                name=data.name,
                permissions=list(data.permissions),
                preset=None,
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
                created_at=now,
                updated_at=now,
            )
            self._ctx.authorize("role.write", role_out(role))
            _ensure_name_free(s, data.name)
            ensure_external_id_free(s, Role, data.external_id)
            s.add(role)
            _flush_role(s, data.name)
            out = role_out(role)
            events.created(s, "role", out, workspace_id=None)
            return out

    def update(self, id: uuid.UUID, patch: RolePatch) -> RoleOut:
        """Removing `tenant.admin` from a role with tenant-wide assignments is refused when no other role's would
        remain, or none that makes anyone an admin (409 `role_assignment.last_admin`)."""
        kept = "permissions" not in patch.model_fields_set or TENANT_ADMIN in (patch.permissions or [])
        vacant = frozenset[uuid.UUID]() if kept else _vacant_admins(self._ctx, lambda a: a.role_id == id)
        with self._ctx.write() as s:
            role = get_or_404(s, Role, id)
            self._ctx.authorize("role.write", role_out(role))
            changes: dict[str, Any] = patch.changes()
            if "external_id" in changes and changes["external_id"] != role.external_id:
                if (role.external_id or "").startswith(PRODUCT_PREFIX):
                    raise InUse("a product's role keeps its external id", code="role.product")
                refuse_reserved_external_id(changes["external_id"])
            if "permissions" in changes:
                raise_issues(_permission_issues(changes["permissions"], self._ctx.plugins.role_model))
            roles = _lock_roles(s)
            role = next((r for r in roles if r.id == id), None)
            if role is None:
                raise NotFound(f"Role {id} not found")
            before = role_out(role)
            changed = {
                name: value for name, value in changes.items() if getattr(role, _ATTRIBUTES.get(name, name)) != value
            }
            updated_at = utcnow() if changed else role.updated_at
            draft = role_out(role).model_copy(update={**changed, "updated_at": updated_at})
            self._ctx.authorize("role.write", draft)
            if "name" in changed:
                _ensure_name_free(s, changed["name"], role.id)
            if "external_id" in changed:
                ensure_external_id_free(s, Role, changed["external_id"], role.id)
            if TENANT_ADMIN in role.permissions and TENANT_ADMIN not in draft.permissions:
                _keep_an_admin(_admins(_lock_admin_assignments(s, roles), roles), lambda a: a.role_id == id, vacant)
            for name, value in changed.items():
                setattr(role, _ATTRIBUTES.get(name, name), value)
            if changed:
                role.updated_at = updated_at
            _flush_role(s, role.name)
            out = role_out(role)
            events.updated(s, "role", before, out, workspace_id=None)
            return out

    def delete(self, id: uuid.UUID) -> None:
        """A role that is still assigned stays (409 `role.in_use`)."""
        with self._ctx.write() as s:
            role = get_or_404(s, Role, id)
            self._ctx.authorize("role.write", role_out(role))
            if all(r.id != id for r in _lock_roles(s)):
                raise NotFound(f"Role {id} not found")
            if s.scalar(select(RoleAssignment.id).where(RoleAssignment.role_id == id).limit(1)) is not None:
                raise InUse("the role is still assigned", code="role.in_use")
            events.deleted(s, "role", role_out(role), workspace_id=None)
            s.delete(role)

    def permissions(self) -> list[PermissionOut]:
        """Every permission roles can hold, the core's and then the active plugins' (M4 spec §5.1), each with the
        presets that include it and its plugin; for any user: it's the server's model, not the tenant's data."""
        model = self._ctx.plugins.role_model
        return [
            PermissionOut(
                name=name,
                presets=[cast(PresetName, preset) for preset, held in model.presets.items() if name in held],
                plugin=model.plugin_of.get(name),
            )
            for name in model.permissions
        ]

    def presets(self) -> list[PresetRoleOut]:
        """Create the preset roles the tenant doesn't have yet (by `preset`, M3 spec §3.2), and catch up the others
        (M4 spec §5.2): each gains the permissions its preset gained since it was created or last caught up (those of
        plugins installed since), unless the tenant took them off. Returns all six, each with whether this call created
        it and what it gained. Asks `tenant.admin`, tenant-wide, once and nothing more: what each preset gains comes
        from the core and the active plugins, nothing is removed, and the tenant's own roles are untouched. Each role
        that gains records `role.updated`. All or nothing: when another role has a missing preset's name, 409
        `role.name_taken` and nothing changes."""
        with self._ctx.write() as s:
            self._ctx.authorize(TENANT_ADMIN, None)
            found, created = _ensure_presets(self._ctx, s, _lock_roles(s))
            model = self._ctx.plugins.role_model
            now = utcnow()
            answer: list[PresetRoleOut] = []
            for preset in model.presets:
                role = found[preset]
                before = role_out(role)
                gained = [] if preset in created else _catch_up(role, preset, model)
                if gained:
                    role.updated_at = now
                    events.updated(s, "role", before, role_out(role), workspace_id=None)
                out = role_out(role).model_dump()
                answer.append(PresetRoleOut.model_validate({**out, "created": preset in created, "gained": gained}))
            return answer

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(
        self,
        *,
        limit: int = 100,
        cursor: str | None = None,
        preset: PresetName | None = None,
        external_id: str | None = None,
    ) -> Page[RoleOut]:
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            base = select(Role)
            if preset is not None:
                base = base.where(Role.preset == preset)
            if external_id is not None:
                base = base.where(Role.external_id == external_id)
            return paginate(s, base, Role, limit=limit, cursor=cursor, convert=role_out)


class RoleAssignments:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def _authorize_scope(self, s: OSSession, workspace_id: uuid.UUID | None) -> None:
        """Reading assignments needs `workspace.admin` in their workspace, or `tenant.admin` for tenant-wide ones."""
        if workspace_id is None:
            self._ctx.authorize("tenant.admin", None)
        else:
            self._ctx.authorize("workspace.admin", workspace_out(get_or_404(s, Workspace, workspace_id)))

    def get(self, id: uuid.UUID) -> RoleAssignmentOut:
        with self._ctx.read() as s:
            assignment = get_or_404(s, RoleAssignment, id)
            self._authorize_scope(s, assignment.workspace_id)
            return role_assignment_out(assignment)

    def create(self, data: RoleAssignmentIn) -> RoleAssignmentOut:
        with self._ctx.write() as s:
            issues: list[Issue] = []
            role = lookup_shared(s, Role, data.role_id, ("role_id",), issues)
            workspace = None
            if data.workspace_id is not None:
                workspace = lookup_shared(s, Workspace, data.workspace_id, ("workspace_id",), issues)
            raise_issues(issues)
            assert role is not None
            now = utcnow()
            assignment = RoleAssignment(
                id=uuid7(),
                role_id=role.id,
                principal_kind=data.principal.kind,
                principal_id=data.principal.id or "",
                workspace_id=data.workspace_id,
                created_at=now,
                updated_at=now,
            )
            out = role_assignment_out(assignment, role)
            self._ctx.authorize("role.assign", out)
            raise_issues(_scope_issues(role, workspace))  # after the permission: it names the role's product
            scope = (
                RoleAssignment.workspace_id.is_(None)
                if data.workspace_id is None
                else RoleAssignment.workspace_id == data.workspace_id
            )
            same = select(RoleAssignment.id).where(
                RoleAssignment.role_id == role.id,
                RoleAssignment.principal_kind == assignment.principal_kind,
                RoleAssignment.principal_id == assignment.principal_id,
                scope,
            )
            if s.scalar(same.limit(1)) is not None:
                raise AssignmentExists("the role is already assigned to this principal here")
            s.add(assignment)
            try:
                s.flush()
            except IntegrityError as error:
                if _unique_violation(error):
                    raise AssignmentExists("the role is already assigned to this principal here") from error
                raise
            events.created(s, "role_assignment", out, workspace_id=data.workspace_id)
            return out

    def delete(self, id: uuid.UUID) -> None:
        """Deleting the tenant's last tenant-wide assignment of a role with `tenant.admin`, or the last that makes
        anyone an admin, is refused (409 `role_assignment.last_admin`)."""
        vacant = _vacant_admins(self._ctx, lambda a: a.id == id)
        with self._ctx.write() as s:
            assignment = get_or_404(s, RoleAssignment, id)
            self._ctx.authorize("role.assign", role_assignment_out(assignment))
            roles = _lock_roles(s)
            locked = _lock_admin_assignments(s, roles, also=id)
            fresh = next((a for a in locked if a.id == id), None)
            if fresh is None:
                raise NotFound(f"RoleAssignment {id} not found")
            _keep_an_admin(_admins(locked, roles), lambda a: a.id == id, vacant)
            events.deleted(s, "role_assignment", role_assignment_out(fresh), workspace_id=fresh.workspace_id)
            s.delete(fresh)

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(
        self,
        *,
        workspace_id: uuid.UUID | None = None,
        tenant_wide: bool = False,
        role_id: uuid.UUID | None = None,
        principal_kind: str | None = None,
        principal_id: str | None = None,
        limit: int = 100,
        cursor: str | None = None,
    ) -> Page[RoleAssignmentOut]:
        """A workspace's assignments (`workspace.admin` there), or without `workspace_id` every assignment, or only
        the tenant-wide ones with `tenant_wide` (`tenant.admin`); oldest first."""
        if tenant_wide and workspace_id is not None:
            raise_issues([Issue("value.invalid", ("tenant_wide",), {"reason": "with_workspace_id"})])
        check_filters(principal_kind=principal_kind, principal_id=principal_id)
        with self._ctx.read() as s:
            self._authorize_scope(s, workspace_id)
            base = select(RoleAssignment)
            if workspace_id is not None:
                base = base.where(RoleAssignment.workspace_id == workspace_id)
            elif tenant_wide:
                base = base.where(RoleAssignment.workspace_id.is_(None))
            if role_id is not None:
                base = base.where(RoleAssignment.role_id == role_id)
            if principal_kind is not None:
                base = base.where(RoleAssignment.principal_kind == principal_kind)
            if principal_id is not None:
                base = base.where(RoleAssignment.principal_id == principal_id)
            return paginate(s, base, RoleAssignment, limit=limit, cursor=cursor, convert=role_assignment_out)


# --- the first owner --------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class OwnerBootstrap:
    """What `bootstrap_owner` did (M3 spec §3.4)."""

    presets_created: tuple[str, ...]  # in `PRESETS` order
    assignment: RoleAssignmentOut  # the user's tenant-wide `owner` assignment, made now or found
    assigned: bool  # False when the user already had it
    restored: tuple[str, ...]  # the permissions the `owner` role got back, in the role model's order
    missing: tuple[str, ...]  # the permissions of the role model the `owner` role still lacks, in its order


def bootstrap_owner(ctx: Context, user_id: str, *, reset_role: bool = False) -> OwnerBootstrap:
    """Make `user_id` owner of the tenant, in one transaction (M3 spec §3.4): create the preset roles it lacks (all or
    nothing, as `Roles.presets`), give the `owner` role back `tenant.admin` if it lost it, and assign it to the user
    tenant-wide unless they have it. The role's other permissions stay as the tenant left them, unless `reset_role`
    gives it back every permission of the scheduler's model, the active plugins' included (M4 spec §5.2): nobody can
    put back one they don't hold (`role.write`), so an owner who took one off the role by mistake can't undo it through
    the hook. Running it again changes nothing. Meant for a `ctx` without hooks: it's how the first owner comes in, and
    the way back in. A user id that isn't 1 to 255 characters raises pydantic's `ValidationError`."""
    principal = Principal(kind="user", id=user_id)
    assert principal.id is not None
    model = ctx.plugins.role_model
    with ctx.write() as s:
        found, created = _ensure_presets(ctx, s, _lock_roles(s))
        owner = found["owner"]
        before = role_out(owner)
        now = utcnow()
        wanted = model.permissions if reset_role else (TENANT_ADMIN,)
        restored = tuple(p for p in model.permissions if p in wanted and p not in owner.permissions)
        if restored:
            owner.permissions = [*owner.permissions, *restored]
            owner.updated_at = now
        if reset_role:
            _catch_up(owner, "owner", model)  # holding all, it gains nothing: its preset's permissions are noted
        missing = tuple(p for p in model.permissions if p not in owner.permissions)
        existing = s.scalars(
            select(RoleAssignment).where(
                RoleAssignment.role_id == owner.id,
                RoleAssignment.principal_kind == principal.kind,
                RoleAssignment.principal_id == principal.id,
                RoleAssignment.workspace_id.is_(None),
            )
        ).first()
        assignment = existing or RoleAssignment(
            id=uuid7(),
            role_id=owner.id,
            principal_kind=principal.kind,
            principal_id=principal.id,
            workspace_id=None,
            created_at=now,
            updated_at=now,
        )
        if existing is None:
            s.add(assignment)
        s.flush()
        events.updated(s, "role", before, role_out(owner), workspace_id=None)
        if existing is None:
            events.created(s, "role_assignment", role_assignment_out(assignment, owner), workspace_id=None)
        return OwnerBootstrap(
            tuple(created), role_assignment_out(assignment, owner), existing is None, restored, missing
        )


def make_role(session: "SchedulerSession", data: RoleIn) -> RoleOut:
    """A product's role, for activation (M10 spec §2.3): `data.external_id` may be `product:<id>:<role>`."""
    return session.roles._create(data)  # pyright: ignore[reportPrivateUsage]
