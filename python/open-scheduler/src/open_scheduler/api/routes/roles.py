"""Roles and role assignments (M3 spec §3.2, §3.6)."""

import uuid
from typing import Annotated

from fastapi import Query, Response

from ...schemas import (
    Page,
    PermissionOut,
    PresetName,
    PresetRoleOut,
    PrincipalKind,
    RoleAssignmentIn,
    RoleAssignmentOut,
    RoleIn,
    RoleOut,
    RolePatch,
)
from ..routing import Cursor, ExternalIdFilter, Limit, Session, make_router, no_content, problems

__all__ = ["role_assignments", "roles"]

roles = make_router("roles")
role_assignments = make_router("role assignments")

PrincipalIdFilter = Annotated[str | None, Query(min_length=1, max_length=255)]


# --- roles ------------------------------------------------------------------------------------------------------------


@roles.get("/roles", responses=problems())
def list_roles(
    s: Session,
    limit: Limit = 100,
    cursor: Cursor = None,
    preset: PresetName | None = None,
    external_id: ExternalIdFilter = None,
) -> Page[RoleOut]:
    """The tenant's roles. Every signed-in user may read them."""
    return s.roles.list(limit=limit, cursor=cursor, preset=preset, external_id=external_id)


@roles.post("/roles", status_code=201, responses=problems(409, 415))
def create_role(s: Session, body: RoleIn) -> RoleOut:
    return s.roles.create(body)


@roles.post("/roles/presets", responses=problems(409))
def create_preset_roles(s: Session) -> list[PresetRoleOut]:
    """Creates the preset roles the tenant doesn't have yet and catches up the others: each gains the permissions its
    preset gained since it was created or last caught up, such as those of a plugin installed since, but never one the
    tenant took off. Returns all six (viewer, member, planner, approver, admin and owner), each with `created` and the
    permissions it `gained`. Needs `tenant.admin` and nothing more; never touches the tenant's own roles. All or
    nothing: when another role already has a missing preset's name, 409 `role.name_taken`."""
    return s.roles.presets()


@roles.get("/roles/permissions", responses=problems())
def list_permissions(s: Session) -> list[PermissionOut]:
    """Every permission roles can hold: the core's, then the active plugins' (M4 spec §5.1), each with the presets
    that include it. For any signed-in user."""
    return s.roles.permissions()


@roles.get("/roles/{role_id}", responses=problems())
def get_role(s: Session, role_id: uuid.UUID) -> RoleOut:
    return s.roles.get(role_id)


@roles.patch("/roles/{role_id}", responses=problems(409, 415))
def update_role(s: Session, role_id: uuid.UUID, body: RolePatch) -> RoleOut:
    """Removing `tenant.admin` from the only role that gives it tenant-wide, or the only one that gives it to anyone, is
    409 `role_assignment.last_admin`."""
    return s.roles.update(role_id, body)


@roles.delete("/roles/{role_id}", status_code=204, response_class=Response, responses=problems(409))
def delete_role(s: Session, role_id: uuid.UUID) -> Response:
    """A role that is still assigned stays (409 `role.in_use`)."""
    s.roles.delete(role_id)
    return no_content()


# --- role assignments -------------------------------------------------------------------------------------------------


@role_assignments.get("/role-assignments", responses=problems())
def list_role_assignments(
    s: Session,
    limit: Limit = 100,
    cursor: Cursor = None,
    workspace_id: uuid.UUID | None = None,
    tenant_wide: bool = False,
    role_id: uuid.UUID | None = None,
    principal_kind: PrincipalKind | None = None,
    principal_id: PrincipalIdFilter = None,
) -> Page[RoleAssignmentOut]:
    """One workspace's assignments (needs `workspace.admin` there), or every assignment, or with `tenant_wide` only
    the tenant-wide ones (both need `tenant.admin`)."""
    return s.role_assignments.list(
        workspace_id=workspace_id,
        tenant_wide=tenant_wide,
        role_id=role_id,
        principal_kind=principal_kind,
        principal_id=principal_id,
        limit=limit,
        cursor=cursor,
    )


@role_assignments.post("/role-assignments", status_code=201, responses=problems(409, 415))
def create_role_assignment(s: Session, body: RoleAssignmentIn) -> RoleAssignmentOut:
    return s.role_assignments.create(body)


@role_assignments.get("/role-assignments/{role_assignment_id}", responses=problems())
def get_role_assignment(s: Session, role_assignment_id: uuid.UUID) -> RoleAssignmentOut:
    return s.role_assignments.get(role_assignment_id)


@role_assignments.delete(
    "/role-assignments/{role_assignment_id}", status_code=204, response_class=Response, responses=problems(409)
)
def delete_role_assignment(s: Session, role_assignment_id: uuid.UUID) -> Response:
    """The tenant's last tenant-wide assignment of a role with `tenant.admin` stays (409
    `role_assignment.last_admin`), and so does the last that makes anyone an admin, where the host knows who is in its
    groups: one for a group without members makes no one an admin."""
    s.role_assignments.delete(role_assignment_id)
    return no_content()
