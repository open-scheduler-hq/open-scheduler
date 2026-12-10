"""Who holds a permission in a workspace, and whether a given user may act on a booking (M7 spec §2.4): what notices
need to find their recipients. Reading the assignments and asking the host are separate steps, so the host is never
asked while a library transaction is open."""

import uuid
from collections.abc import Collection, Iterable
from dataclasses import dataclass

from sqlalchemy import or_, select

from ..hooks import BookingFacts, PermissionHolders, User, UserDirectory, reserved_user_id
from ..schemas import BookingOut, SeriesOut
from ..storage.models import Role, RoleAssignment
from ..storage.tenant import OSSession
from .context import Context
from .visibility import Visibility

__all__ = ["Principals", "assigned", "expand", "may_as", "user_context"]


@dataclass(frozen=True)
class Principals:
    """The principals role assignments give some permissions to: users, groups, and whether everyone."""

    users: frozenset[str]
    groups: frozenset[str]
    everyone: bool


def assigned(s: OSSession, workspace_id: uuid.UUID | None, permissions: Collection[str]) -> Principals:
    """The principals of the assignments of the roles holding any of `permissions`: tenant-wide ones, and those in
    the workspace when `workspace_id` is given. Users never include the library's own ids."""
    roles = [id for id, held in s.execute(select(Role.id, Role.permissions)) if set(held) & set(permissions)]
    if not roles:
        return Principals(frozenset(), frozenset(), everyone=False)
    scope = RoleAssignment.workspace_id.is_(None)
    if workspace_id is not None:
        scope = or_(scope, RoleAssignment.workspace_id == workspace_id)
    rows = s.execute(
        select(RoleAssignment.principal_kind, RoleAssignment.principal_id).where(
            RoleAssignment.role_id.in_(roles), scope
        )
    ).all()
    users = frozenset(id for kind, id in rows if kind == "user" and not reserved_user_id(id))
    groups = frozenset(id for kind, id in rows if kind == "group")
    return Principals(users, groups, everyone=any(kind == "everyone" for kind, _ in rows))


def expand(
    hooks: object | None, tenant_id: str, workspace_id: uuid.UUID, permissions: Collection[str], found: Principals
) -> set[str]:
    """The users `found` names, with the members of its groups and everyone through the host's `UserDirectory`, and
    whom `PermissionHolders` adds for each permission; never the library's own ids. Asks the host: call it with no
    library transaction open."""
    users: set[str] = set(found.users)
    if isinstance(hooks, UserDirectory):
        for group in sorted(found.groups):
            users.update(hooks.group_members(tenant_id, group))
        if found.everyone:
            users.update(hooks.all_users(tenant_id))
    if isinstance(hooks, PermissionHolders):
        for permission in sorted(permissions):
            users.update(hooks.permission_holders(tenant_id, workspace_id, permission))
    return {user for user in _strings(users) if not reserved_user_id(user)}


def _strings(values: Iterable[object]) -> Iterable[str]:
    return (value for value in values if isinstance(value, str) and value)


def may_as(ctx: Context, action: str, target: BookingOut | SeriesOut, *, facts: BookingFacts | None = None) -> bool:
    """Whether `ctx.user` may do `action` on the booking or series, as the endpoints check it (`Visibility.may`), in a
    read of its own: answers are kept per session, and each user needs theirs."""
    with ctx.read() as s:
        return Visibility(ctx, s).may(action, target, facts=facts)


def user_context(ctx: Context, user: User) -> Context:
    """`ctx` for another user."""
    return Context(
        ctx.db,
        ctx.tenant_id,
        user,
        ctx.hooks,
        ctx.plugins,
        ctx.clock,
        notices=ctx.notices,
        files=ctx.files,
        unnamed_file_limit=ctx.unnamed_file_limit,
    )
