"""The contract a host implements: who is calling, for which tenant, and what they may do (spec §4.7, M3 spec §3)."""

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from pydantic import BaseModel, ConfigDict, Field
from starlette.requests import Request

__all__ = [
    "ACTIONS",
    "SYSTEM_USER_ID",
    "AllowAll",
    "AuthCheck",
    "BookingFacts",
    "Hooks",
    "User",
    "UserLookup",
    "reserved_user_id",
]

# The actions the service asks about, and their targets (spec §4.7, M2 spec §5, M3 spec §3.1):
# - `tenant.admin`: None. Creating workspaces; resource types, resources and calendars; reading every assignment.
# - `workspace.view`, `workspace.admin`: the workspace (`WorkspaceOut`): reading it and its parts; changing them.
# - `workspace.book`: the workspace, for the timeline's `actions`: may the user book here at all?
# - `booking.create`: the `BookingDraft` (for a series, each occurrence's).
# - `booking.update`: the stored `BookingOut`, then the `BookingDraft`, so nobody moves a booking where they can't book.
# - `booking.delete`, `booking.cancel`: the stored `BookingOut`.
# - `booking.approve`: the stored `BookingOut` (approving, declining, and whose status-change comments show), or the
#   `BookingDraft` of a create or update that chooses `confirmed` where the type needs approval.
# - `booking.override`: the `BookingDraft` of a write that sets `override_rules`.
# - `role.write`: the `RoleOut`, as stored and as it would be saved.
# - `role.assign`: the `RoleAssignmentOut`, with its role.
# - `booking.view`: the stored `BookingOut`, the `BookingDraft` or a series' template (`SeriesOut`): before showing a
#   booking, and before and after every write to one (M3 spec §4.2).
# - `booking.view_private`: the same, before showing a booking's private fields.
# - `workspace.view_private`: the workspace, before making private data public (M3 spec §4.8).
# - `quota.view_private`: a `QuotaSubject`, before showing a subject's numbers of a quota that counts a private type.
# - `resource.view_private`: the `ResourceOut`, before showing its private fields.
# `open_scheduler.permissions.decide()` answers them from the user's role assignments (M3 spec §3.3).
# A host whose `authorize` refuses actions it doesn't know must allow the new ones: from M3 part B on, every read of a
# booking asks `booking.view`.
ACTIONS = (
    "tenant.admin",
    "workspace.view",
    "workspace.admin",
    "workspace.book",
    "workspace.book_others",
    "workspace.approve",
    "workspace.override",
    "booking.create",
    "booking.update",
    "booking.delete",
    "booking.approve",
    "booking.cancel",
    "booking.override",
    "role.write",
    "role.assign",
    "booking.view",
    "booking.view_private",
    "workspace.view_private",
    "quota.view_private",
    "resource.view_private",
)


SYSTEM_USER_ID = "open-scheduler"  # whom the library's own jobs act as (M3 spec §7.1)


def reserved_user_id(id: str) -> bool:
    """Whether a user id is the library's own: `open-scheduler`, or `plugin:<name>`, whom a plugin's jobs and event
    handlers act as (M4 spec §4). The host's users can't have them: the API answers such a user 401, and
    `Scheduler.session()` refuses one, so nobody passes for a plugin in the event log or a role assignment."""
    return id == SYSTEM_USER_ID or id.startswith("plugin:")


class User(BaseModel):
    """The calling user. `groups`: the groups the host puts them in, which role assignments can name (M3 spec §3.2)."""

    model_config = ConfigDict(frozen=True)

    id: str = Field(min_length=1, max_length=255)
    display_name: str = ""
    groups: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class BookingFacts:
    """What the user is to a booking, as stored or as it would be saved (M3 spec §2.3). `own`: it's for them, and none
    of its resources is another user. `involved`: they created it, it's for them, or one of its resources is them.
    `private`: whether its details are hidden from those who can't see them (M3 part B; False until then)."""

    own: bool
    involved: bool
    private: bool = False


@dataclass(frozen=True, slots=True)
class AuthCheck:
    """One permission question. Later milestones add fields; hosts should read only what they need.

    `target` is the API output model of the record (WorkspaceOut, BookingOut, …), a `BookingDraft` for a booking as
    it would be saved, or None for tenant-wide actions. `workspace_id`: the workspace the check is about (a
    workspace's id, a booking's or a draft's workspace), None for tenant-wide ones. `booking`: the booking's facts,
    on every `booking.*` action, and on a plugin's action about a booking, a draft or a series. `permissions`: the
    user's permissions in that workspace from their role assignments (tenant-wide ones only when `workspace_id` is
    None), computed for each operation (M3 spec §3). `plugin_rule`: on a plugin's action, the plugin's rule, with which
    `permissions.decide()` answers it (M4 spec §5.3); None on the core's.
    """

    tenant_id: str
    user: User
    action: str
    target: object | None
    workspace_id: uuid.UUID | None = None
    booking: BookingFacts | None = None
    permissions: frozenset[str] = frozenset()
    plugin_rule: "Callable[[AuthCheck], bool] | None" = None


@runtime_checkable
class Hooks(Protocol):
    def get_tenant_id(self, request: Request) -> str: ...

    def get_current_user(self, request: Request) -> User | None: ...

    def authorize(self, check: AuthCheck) -> bool: ...


@runtime_checkable
class UserLookup(Protocol):
    """An optional host method (M4 spec §12.4): the user `user_id` of the tenant as they are now, with their groups,
    or None for one the host doesn't know (any more). Calendar feeds read as their owner through it, since nobody is
    signed in when a calendar app fetches one; without it, the `ics` plugin leaves itself out."""

    def get_user(self, tenant_id: str, user_id: str) -> User | None: ...


class AllowAll:
    """Used when no hooks are given (scripts and tests): every check passes. The API needs real hooks."""

    def get_tenant_id(self, request: Request) -> str:
        raise RuntimeError("no hooks configured: pass hooks to create_app()")

    def get_current_user(self, request: Request) -> User | None:
        raise RuntimeError("no hooks configured: pass hooks to create_app()")

    def authorize(self, check: AuthCheck) -> bool:
        return True

    def get_user(self, tenant_id: str, user_id: str) -> User:
        """Any id is a user, without groups (`UserLookup`)."""
        return User(id=user_id)
