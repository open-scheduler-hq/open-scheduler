"""Giving only what one holds (M7 spec §6.4, spec decision 3; part D plan, decision 16). Putting someone in a group
gives them every role assigned to the group; an invitation gives groups and roles. Each is checked as the library
checks an assignment, `role.assign` (the role's every permission, in its scope), as the admin who gives it."""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleAssignmentOut
from open_scheduler.service import SchedulerSession

if TYPE_CHECKING:
    from .web import Caller

__all__ = ["RoleGrant", "check_groups", "check_roles", "group_assignments", "library_user"]

_PAGE = 100


@dataclass(frozen=True)
class RoleGrant:
    """A role an invitation gives: tenant-wide, or in one workspace."""

    role_id: uuid.UUID
    workspace_id: uuid.UUID | None = None


def library_user(caller: "Caller") -> User:
    """The caller as the library's user: their id, name and groups in the organization the request acts in."""
    assert caller.user_id is not None
    return User(id=str(caller.user_id), display_name=caller.display_name, groups=caller.groups)


def group_assignments(ss: SchedulerSession, group_id: uuid.UUID) -> list[RoleAssignmentOut]:
    """Every role assignment naming the group, in any workspace or tenant-wide: every page (`tenant.admin`)."""
    found: list[RoleAssignmentOut] = []
    cursor: str | None = None
    while True:
        page = ss.role_assignments.list(principal_kind="group", principal_id=str(group_id), limit=_PAGE, cursor=cursor)
        found += page.items
        cursor = page.next_cursor
        if cursor is None:
            return found


def check_groups(ss: SchedulerSession, group_ids: Iterable[uuid.UUID]) -> None:
    """The session's user may give (and take) each group's grant: `role.assign` on every assignment naming it; the
    library's 403 otherwise."""
    for group_id in group_ids:
        for assignment in group_assignments(ss, group_id):
            ss.authorize("role.assign", assignment)


def check_roles(ss: SchedulerSession, roles: Sequence[RoleGrant], *, placeholder: str) -> None:
    """The session's user may give each role where it's given: the assignment is made for `placeholder` (a principal
    nobody is) in a dry run, which the library checks as it would the real one, and leaves nothing."""
    for role in roles:
        given = RoleAssignmentIn(
            role_id=role.role_id, principal=Principal(kind="user", id=placeholder), workspace_id=role.workspace_id
        )
        with ss.write(dry_run=True):
            ss.role_assignments.create(given)
