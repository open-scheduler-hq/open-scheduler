"""`AppHooks` (M7 spec §4.7; part C plan, decision 16): the library's hooks for the app. A request's tenant and user
are the caller `Identify` found, so they ask nothing of the database; the lookups the library makes without a
request (notices, feeds, names) read the app's tables, one organization at a time."""

import uuid
from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping
from datetime import datetime
from typing import Final

from sqlalchemy import select
from starlette.requests import Request

from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.storage import Database

from .storage import GroupMemberRow, GroupRow, MembershipRow, UserRow, reading
from .web import caller_of

__all__ = ["INSTANCE_TENANT", "AppHooks"]

INSTANCE_TENANT: Final = "instance"
"""The tenant of requests without an organization (decision 4): the library answers them 401, as it asks for the
user first; the installation's own work (part D) runs in it."""


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _organization(tenant_id: str) -> uuid.UUID | None:
    return None if tenant_id == INSTANCE_TENANT else _uuid(tenant_id)


class AppHooks:
    """Hooks, UserLookup, UserBatchLookup, UserDirectory, Challenge and CredentialsExpiry, for the app's accounts.
    Notification preferences come with part E, `forget_user` with part D (an admin removes a member in the app)."""

    def __init__(self, database: Database) -> None:
        self._database = database

    # --- the request's ----------------------------------------------------------------------------------------------

    def get_tenant_id(self, request: Request) -> str:
        found = caller_of(request).organization_id
        return str(found) if found is not None else INSTANCE_TENANT

    def get_current_user(self, request: Request) -> User | None:
        caller = caller_of(request)
        if caller.user_id is None or caller.organization_id is None:
            return None
        return User(id=str(caller.user_id), display_name=caller.display_name, groups=caller.groups)

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)

    def challenge(self, request: Request) -> str | None:
        return "Bearer" if request.headers.get("authorization", "")[:7].lower() == "bearer " else None

    def credentials_expire_at(self, request: Request) -> datetime | None:
        caller = caller_of(request)
        return caller.token_ends_at if caller.token_id is not None else caller.session_ends_at

    # --- lookups ------------------------------------------------------------------------------------------------------

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return self.get_users(tenant_id, [user_id]).get(user_id)

    def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]:
        """The members among `user_ids`, with their groups in the organization; disabled users are nobody."""
        organization = _organization(tenant_id)
        wanted = {found: given for given in user_ids if (found := _uuid(given)) is not None}
        if organization is None or not wanted:
            return {}
        with reading(self._database) as s:
            people = s.execute(
                select(UserRow.id, UserRow.display_name)
                .join(MembershipRow, MembershipRow.user_id == UserRow.id)
                .where(
                    MembershipRow.organization_id == organization,
                    UserRow.id.in_(wanted),
                    UserRow.disabled_at.is_(None),
                )
            ).all()
            if not people:
                return {}
            groups: defaultdict[uuid.UUID, list[str]] = defaultdict(list)
            for user_id, group_id in s.execute(
                select(GroupMemberRow.user_id, GroupMemberRow.group_id)
                .join(GroupRow, GroupRow.id == GroupMemberRow.group_id)
                .where(GroupRow.organization_id == organization, GroupMemberRow.user_id.in_([p[0] for p in people]))
                .order_by(GroupMemberRow.group_id)
            ):
                groups[user_id].append(str(group_id))
        return {
            wanted[user_id]: User(id=wanted[user_id], display_name=name, groups=tuple(groups[user_id]))
            for user_id, name in people
        }

    def group_members(self, tenant_id: str, group: str) -> Iterable[str]:
        organization, group_id = _organization(tenant_id), _uuid(group)
        if organization is None or group_id is None:
            return []
        with reading(self._database) as s:
            found = s.scalars(
                select(GroupMemberRow.user_id)
                .join(GroupRow, GroupRow.id == GroupMemberRow.group_id)
                .join(MembershipRow, MembershipRow.user_id == GroupMemberRow.user_id)
                .join(UserRow, UserRow.id == GroupMemberRow.user_id)
                .where(
                    GroupRow.id == group_id,
                    GroupRow.organization_id == organization,
                    MembershipRow.organization_id == organization,
                    UserRow.disabled_at.is_(None),
                )
            )
            return [str(user_id) for user_id in found]

    def all_users(self, tenant_id: str) -> Iterable[str]:
        organization = _organization(tenant_id)
        if organization is None:
            return []
        with reading(self._database) as s:
            found = s.scalars(
                select(MembershipRow.user_id)
                .join(UserRow, UserRow.id == MembershipRow.user_id)
                .where(MembershipRow.organization_id == organization, UserRow.disabled_at.is_(None))
            )
            return [str(user_id) for user_id in found]
