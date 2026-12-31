"""The contract a host implements: who is calling, for which tenant, and what they may do (spec §4.7, M3 spec §3)."""

import uuid
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import TYPE_CHECKING, Final, Literal, Protocol, cast, runtime_checkable

from pydantic import BaseModel, ConfigDict, Field
from starlette.requests import Request

if TYPE_CHECKING:
    from .schemas import BookingTypeOut, QuotaOut
    from .service import Scheduler

__all__ = [
    "ACTIONS",
    "SYSTEM_USER_ID",
    "TARGETED_WRITES",
    "WIDENABLE",
    "AllowAll",
    "AuthCheck",
    "BindScheduler",
    "BookingFacts",
    "Challenge",
    "Claims",
    "ClaimsHook",
    "Credential",
    "CredentialHook",
    "CredentialsExpiry",
    "FoundPrincipal",
    "Hooks",
    "LastKnownGroups",
    "MemberEmailCheck",
    "NotificationPreferences",
    "PermissionHolders",
    "PrincipalSearch",
    "TenantLocale",
    "Upload",
    "User",
    "UserBatchLookup",
    "UserDirectory",
    "UserLookup",
    "UserRecords",
    "VerifiedMemberLookup",
    "VisitorEmail",
    "VisitorHost",
    "Write",
    "WriteOp",
    "guest_user_id",
    "is_guest",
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
# - `quota.view_private`: a `QuotaSubject`, before showing a subject's numbers of a quota that tell about a private
#   type's bookings: of a period in which one counts, or that holds what was left of one (M3 spec §4.5).
# - `quota.view_balance`: a `QuotaSubject`, before showing a subject's numbers of a quota with `balances: "own"`
#   that counts no private type (M8 spec §4.5). A group's (`group_id`, M8 spec §14.9) is its members' to see here, and
#   not before `quota.view_private`: in a small group, the total less one's own tells a colleague's.
# - `resource.view_private`: the `ResourceOut`, before showing its private fields.
# - `resource.write`, `resource_type.write`, `calendar.write`: a `Write` (M10 spec §3.1): the record as the user may
#   see it (None for a create), the body, the keys whose value changes. Tenant-wide.
# - `file.write`: a `Write` with `op="create"`, before a picture's bytes are read (no body) and after (`Upload`).
# - `node.write`: a `Write` about a tree node (`NodeOut`), with the workspace.
# - `booking_type.write`: a `Write` about a booking type; `copy` for a copy, the original as `record`.
# - `quota.write`: a `Write` about a quota, a grant or an allowance, with the quota (`quota`, for a grant or an
#   allowance) and the booking types it counts as it would be saved (`counted`); `run` for recompute and carry-over.
# - `principals.search`: None, tenant-wide, then with each workspace until one allows.
# The actions in `WIDENABLE` may be widened by active plugins (M10 spec §3.2); no other action can be.
# `open_scheduler.permissions.decide()` answers them from the user's role assignments (M3 spec §3.3).
# A host whose `authorize` refuses actions it doesn't know must allow the new ones: from M3 part B on, every read of a
# booking asks `booking.view`; from M10 on, the writes of resources, resource types, calendars, pictures, tree nodes,
# booking types and quotas ask the actions above, and the principals search asks `principals.search`.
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
    "booking.handover",
    "role.write",
    "role.assign",
    "booking.view",
    "booking.view_private",
    "workspace.view_private",
    "quota.view_private",
    "quota.view_balance",
    "resource.view_private",
    "substitute.manage",
    "resource.write",
    "resource_type.write",
    "calendar.write",
    "file.write",
    "node.write",
    "booking_type.write",
    "quota.write",
    "principals.search",
)

TARGETED_WRITES: Final = frozenset(
    {
        "resource.write",
        "resource_type.write",
        "calendar.write",
        "file.write",
        "node.write",
        "booking_type.write",
        "quota.write",
    }
)
"""The writes that ask an action of their own with a `Write` as the target (M10 spec §3.1)."""
WIDENABLE: Final = frozenset({*TARGETED_WRITES, "principals.search", "resource.view_private"})
"""The actions active plugins may widen (M10 spec §3.2); no other action can be."""

WriteOp = Literal["create", "copy", "update", "delete", "run", "anonymize"]


@dataclass(frozen=True, slots=True, kw_only=True)
class Write:
    """What a targeted write is about (M10 spec §3.1): the `target` of `TARGETED_WRITES`' actions.

    - `op`: `create`, `copy` (a copy of `record`), `update`, `delete`, `run` (recomputing or carrying over a quota),
      or `anonymize` (a resource, M10 spec §3.11).
    - `record`: the record as stored, as the API shows it to the user (a resource without the private fields' values
      they may not see); the original for a copy; None for a create.
    - `body`: the request's body (`…In`, `…Patch`, `…CopyIn`, `CarryOverRunIn`, `QuotaRecomputeIn`, `Upload`); None
      for a delete, and for a picture before its bytes are read.
    - `changes`: the properties whose value the write changes, compared with what the user may see; for a create or a
      copy, those the body sets.
    - `workspace_id`: the workspace, for nodes, booking types and quotas; None for tenant-wide records.
    - On `quota.write`: `quota`, a grant's or an allowance's quota (None for the quota itself); `counted`, the booking
      types the quota counts as it would be saved (for a copy, the one the copy counts); `source_counted`, for a copy,
      those the original counts."""

    op: WriteOp
    record: object | None
    body: object | None = None
    changes: frozenset[str] = frozenset()
    workspace_id: uuid.UUID | None = None
    quota: "QuotaOut | None" = None
    counted: "tuple[BookingTypeOut, ...]" = ()
    source_counted: "tuple[BookingTypeOut, ...]" = ()


@dataclass(frozen=True, slots=True)
class Upload:
    """A picture being uploaded, as its bytes tell (M8 spec §6.1): the body of `file.write` once they're read."""

    content_type: str
    size: int
    width: int
    height: int


SYSTEM_USER_ID = "open-scheduler"  # whom the library's own jobs act as (M3 spec §7.1)


def reserved_user_id(id: str) -> bool:
    """Whether a user id is the library's own: `open-scheduler`, `open-scheduler:<name>` (such as the entry
    `purge_user` leaves in a `principals` value, which must match no one), or `plugin:<name>`, whom a plugin's jobs and
    event handlers act as (M4 spec §4). The host's users can't have them: the API answers such a user 401, and
    `Scheduler.session()` refuses one, so nobody passes for a plugin in the event log or a role assignment."""
    return id == SYSTEM_USER_ID or id.startswith((f"{SYSTEM_USER_ID}:", "plugin:"))


GUEST_PREFIX: Final = f"{SYSTEM_USER_ID}:guest:"


def guest_user_id(id: uuid.UUID) -> str:
    """The user id of a guest: someone without an account whom a plugin books for (M10 spec §6.5), who they are being
    the plugin's to keep. It's one of the library's own ids (`reserved_user_id`): no host user can have it, no host is
    asked about it and no notice goes to it. The rules and the quotas count a guest as they count anyone, and only a
    plugin may book for one."""
    return f"{GUEST_PREFIX}{id}"


def is_guest(user_id: str | None) -> bool:
    """Whether a booking's `booked_for` is a guest (`guest_user_id`)."""
    return user_id is not None and user_id.startswith(GUEST_PREFIX)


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
    `private`: whether its details are hidden from those who can't see them (M3 part B; False until then).

    On `booking.approve` and `workspace.approve` (M8 spec §3.2), the approval stage: `stage_approver`, the user is one
    of the stage's approvers in their own right (named, or one of their groups named, in the field the stage names, on
    one of the booking's resources), and isn't involved; when a check in their own right is refused, the library asks
    once more with it true if they're a current substitute of someone who may act on the stage (§3.3), so the host
    decides on substitutes too; on `workspace.approve`, they approve some stage of the workspace's types.
    `stage_permission`: the permission whose holders approve the stage, None when the field names someone who isn't
    involved. For a booking that isn't requested, `booking.approve`, and `stage_approver` says whether the user approves
    any field stage of its type (who sees an approved booking's comments). `escalation`: whether `workspace.admin`
    approves any stage; False when the library asks as the user a substitute stands in for (§3.3). `handover_self`:
    the booking's type lets the person it's for check it out and return it (`handover: "self"`, M8 spec §5.1). The
    defaults are M3's, for hosts and tests that build facts by hand."""

    own: bool
    involved: bool
    private: bool = False
    stage_approver: bool = False
    stage_permission: str | None = "booking.approve"
    escalation: bool = True
    handover_self: bool = False


class Claims(Mapping[str, object]):
    """What a request's credentials say of its user, checked, such as the claims of an accepted JWT, for a host's own
    rules (`AuthCheck.claims`). Read-only to the last level: an object in it is `Claims` too, and a list a tuple. Its
    repr names no claim and no value, since a claim may be personal data and a repr ends in logs. Experimental."""

    __slots__ = ("_given",)

    def __init__(self, given: Mapping[str, object] | None = None) -> None:
        self._given = {name: _read_only(value) for name, value in (given or {}).items()}

    def __getitem__(self, name: str) -> object:
        return self._given[name]

    def __iter__(self) -> Iterator[str]:
        return iter(self._given)

    def __len__(self) -> int:
        return len(self._given)

    def __repr__(self) -> str:
        return f"<{len(self)} claims, not shown>"


def _read_only(value: object) -> object:
    if isinstance(value, Mapping):
        return Claims(cast(Mapping[str, object], value))
    if isinstance(value, list | tuple):
        return tuple(_read_only(entry) for entry in cast(Iterable[object], value))
    return value


@dataclass(frozen=True, slots=True)
class AuthCheck:
    """One permission question. Later milestones add fields; hosts should read only what they need.

    `target` is the API output model of the record (WorkspaceOut, BookingOut, …), a `BookingDraft` for a booking as
    it would be saved, or None for tenant-wide actions. `workspace_id`: the workspace the check is about (a
    workspace's id, a booking's or a draft's workspace), None for tenant-wide ones. `booking`: the booking's facts,
    on every `booking.*` action, on a plugin's action about a booking, a draft or a series, and on `workspace.approve`
    (only `stage_approver` counts there, M8 spec §3.2). `permissions`: the
    user's permissions in that workspace from their role assignments (tenant-wide ones only when `workspace_id` is
    None), computed for each operation (M3 spec §3). `plugin_rule`: on a plugin's action, the plugin's rule, with which
    `permissions.decide()` answers it (M4 spec §5.3); None on the core's. `claims` (experimental): what the caller's
    credentials say of them, checked, from the hooks' `request_claims`; empty when the check is about someone else (the
    user a substitute stands in for) and where there's no request (jobs, notices, calendar feeds), so a rule should
    allow on a claim, never refuse on one. `widen`: on the actions in `WIDENABLE`, when an active plugin widens
    decisions (M10 spec §3.2), the service's way to ask them; `permissions.decide()` asks it only after its own rule
    refused.
    """

    tenant_id: str
    user: User
    action: str
    target: object | None
    workspace_id: uuid.UUID | None = None
    booking: BookingFacts | None = None
    permissions: frozenset[str] = frozenset()
    plugin_rule: "Callable[[AuthCheck], bool] | None" = None
    claims: Mapping[str, object] = field(default_factory=Claims, repr=False, compare=False)
    widen: "Callable[[AuthCheck], bool] | None" = field(default=None, repr=False, compare=False)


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


@runtime_checkable
class LastKnownGroups(Protocol):
    """An optional host method (M8 spec §14.9), beside `get_user`: the groups the user was in when the host last heard
    of them, however long ago; None for someone it knows nothing of (any more). Only quotas per group ask it, to count
    a booking. For a host whose `get_user` gives groups only while they're fresh, because they give rights: a limit
    takes something away, so old groups are nearer to the truth than none. Without it, `get_user`'s groups count."""

    def last_known_groups(self, tenant_id: str, user_id: str) -> Collection[str] | None: ...


@runtime_checkable
class VerifiedMemberLookup(Protocol):
    """An optional host method (M10 spec §4.2): the id of the account of the tenant whose email is `email` and verified,
    and that is a member of the tenant; None for no such account. Plugins link people to accounts with it; without it,
    nothing is linked automatically. Asked outside operations, so it may read the host's own tables."""

    def verified_member_by_email(self, tenant_id: str, email: str) -> str | None: ...


@runtime_checkable
class MemberEmailCheck(Protocol):
    """An optional host method, beside `verified_member_by_email`: whether `email` is the email of the tenant's member
    `user_id`, verified or not; False for someone who isn't a member. It gives no rights: People tells its managers with
    it whether a person's Email is another than their account's, or the same and not verified. Without it, they hear
    only that it isn't the account's verified email. Asked outside operations."""

    def member_has_email(self, tenant_id: str, user_id: str, email: str) -> bool: ...


@dataclass(frozen=True, slots=True, kw_only=True)
class VisitorEmail:
    """An email to a visitor (`VisitorHost.email_visitor`), written: the address, the language it's in, its title and
    lines, and a button with the words `action` that opens `url`, or none. `about`: the plugin's own name for what it's
    about, to withdraw it by. The `repr` shows neither the address nor the `url`, which may hold a code."""

    to: str = field(repr=False)
    locale: str
    title: str
    lines: tuple[str, ...]
    about: str
    action: str | None = None
    url: str | None = field(default=None, repr=False)


@runtime_checkable
class VisitorHost(Protocol):
    """Optional host methods (M10 spec §6.5): what a plugin needs to let people without an account book, through its
    public routes. A host without them takes no visitors, and such a plugin offers nothing and answers as if nothing
    were offered. Asked outside operations, so they may read the host's own tables.

    - `visitor_organization`: the tenant's name, to tell a visitor whose page it is; None when the tenant is gone.
    - `visitors_welcome`: whether visitors may ask for something of the product `product` there now: not while it's
      switched off. What they asked for before stays theirs to see, cancel and have forgotten.
    - `visitor_address`: names the client a request comes from, for limits: the same for two requests of one client,
      by the host's own way of knowing it behind a proxy, never by a header alone. It mustn't tell the address, since
      it's stored for a day: a hash with a key of the host's.
    - `visitor_url`: the full address of `path` (`book#link=…`) on the host's pages.
    - `visitor_email_ready`: whether the host can send email now.
    - `email_visitor`: send one email, later and with retries. It raises nothing for an email that can't go. A host
      whose own database is too busy to take it raises that error (`open_scheduler.storage.database_busy`): it's asked
      again a minute later.
    - `withdraw_visitor_emails`: don't send those of the tenant's emails that still wait and are about one of `about`
      (`VisitorEmail.about`): their reader wants to be forgotten. It raises when it can't, and then nothing of theirs is
      deleted, so that nobody is told it was while an email to them may still go."""

    def visitor_organization(self, tenant_id: str) -> str | None: ...

    def visitors_welcome(self, tenant_id: str, product: str) -> bool: ...

    def visitor_address(self, request: Request) -> str: ...

    def visitor_url(self, path: str) -> str: ...

    def visitor_email_ready(self) -> bool: ...

    def email_visitor(self, tenant_id: str, email: VisitorEmail) -> None: ...

    def withdraw_visitor_emails(self, tenant_id: str, about: Collection[str]) -> None: ...


@runtime_checkable
class Challenge(Protocol):
    """An optional host method (M6 spec §2.7): the `WWW-Authenticate` value of a 401 for this request, such as
    `Bearer realm="open-scheduler"`, or None for no header. A value that can't be a header (a line break, a character
    outside Latin-1) is logged and left out."""

    def challenge(self, request: Request) -> str | None: ...


@runtime_checkable
class CredentialsExpiry(Protocol):
    """An optional host method (M6 spec §2.7, §2.8): when this request's credentials stop being accepted, as an aware
    datetime, or None when they don't expire. A live stream opened with them ends then, so it can't outlive them."""

    def credentials_expire_at(self, request: Request) -> datetime | None: ...


@dataclass(frozen=True)
class Credential:
    """What a request was signed in with (M9 spec §5.2): `bearer`, a token in the `Authorization` header, read-only
    or not; `cookie`, a browser session; `other`, anything else (or none)."""

    kind: Literal["bearer", "cookie", "other"]
    read_only: bool = False


@runtime_checkable
class CredentialHook(Protocol):
    """An optional host method (M9 spec §5.2): what the request was signed in with. Plugins ask it through
    `open_scheduler.plugins.credential_of`; the AI plugin's MCP route takes bearer tokens only, and a read-only one
    only for reading. (Named `request_credential`, not `credential`: protocol checks match by name.)"""

    def request_credential(self, request: Request) -> Credential: ...


@runtime_checkable
class ClaimsHook(Protocol):
    """An optional host method (experimental): what the request's credentials say of its user, checked, by name; it
    comes back on each of the request's checks as `AuthCheck.claims`. Asked once for each request that opens a session,
    after `get_current_user` and `get_tenant_id`. Give only what was verified, never the credentials themselves. What
    it raises fails the request, since a rule may depend on the claims."""

    def request_claims(self, request: Request) -> Mapping[str, object]: ...


@runtime_checkable
class UserBatchLookup(Protocol):
    """An optional host method (M6 spec §2.7), beside `get_user`: the users among `user_ids` the host knows, by id, in
    one call. Reads that name people (M5 spec §12.5) ask it, at most 500 ids at a time, instead of `get_user` for each;
    hooks without `get_user` aren't asked."""

    def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]: ...


@runtime_checkable
class UserRecords(Protocol):
    """An optional host method (M6 spec §2.5, §2.7): forget what the host remembers of a user, for
    `DELETE /v1/users`; whether it knew them. Without it, the route answers 404 `user.not_found`."""

    def forget_user(self, tenant_id: str, user_id: str) -> bool: ...


@runtime_checkable
class TenantLocale(Protocol):
    """An optional host method: the language of the texts the library writes into a tenant's
    data, such as a carry-over grant's note ("Carried over from 2027"), as a language tag; None, or without it: the
    engine's `OPEN_SCHEDULER_LOCALE`. Jobs ask the scheduler's hooks, so it mustn't need a request."""

    def tenant_locale(self, tenant_id: str) -> str | None: ...


@runtime_checkable
class BindScheduler(Protocol):
    """An optional host method (M6 spec §2.4, §2.7): `create_app` calls it once with the scheduler, after the plugins
    are loaded and before it serves, e.g. to bind a `RoleMap` to the plugins' permissions. What it raises, `create_app`
    raises. (Not `bind`: a protocol check looks only at names, and `bind` is common.)"""

    def bind_scheduler(self, scheduler: "Scheduler") -> None: ...


@runtime_checkable
class UserDirectory(Protocol):
    """Optional host methods (M7 spec §2.4): the members of a group, and everyone, in a tenant, by user id. Notices
    reach those whom role assignments name by group or as everyone through them; without them, such assignments add
    no one to a notice's recipients."""

    def group_members(self, tenant_id: str, group: str) -> Iterable[str]: ...

    def all_users(self, tenant_id: str) -> Iterable[str]: ...


@runtime_checkable
class PermissionHolders(Protocol):
    """An optional host method (M7 spec §2.4): users the host's `authorize` gives `permission` in the workspace beyond
    what role assignments say, as candidates for notices. Each is still checked through `authorize`."""

    def permission_holders(self, tenant_id: str, workspace_id: uuid.UUID, permission: str) -> Iterable[str]: ...


@runtime_checkable
class NotificationPreferences(Protocol):
    """An optional host method (M7 spec §2.7): the channels (`inbox`, `<plugin>.<channel>`) a user wants notices of
    `kind` through, or None for every channel. Without it, every recipient gets every channel."""

    def notice_channels(self, tenant_id: str, user_id: str, kind: str) -> Collection[str] | None: ...


@dataclass(frozen=True, slots=True)
class FoundPrincipal:
    """A user or a group the host found or names (M8 spec §2.1): `kind` is `user` or `group`, `id` the host's id."""

    kind: Literal["user", "group"]
    id: str
    name: str


@runtime_checkable
class PrincipalSearch(Protocol):
    """Optional host methods (M8 spec §2.1): find users and groups of the tenant whose name matches `query` (of the
    `kinds` asked, at most `limit`), for a `principals` field's picker; and the names of groups by id. Users are named
    through `get_user`/`get_users`. Without them, `GET /v1/principals` answers 501 `principals.unsupported`, and reads
    name no groups."""

    def search_principals(
        self, tenant_id: str, query: str, kinds: Collection[str], limit: int
    ) -> Sequence[FoundPrincipal]: ...

    def get_groups(self, tenant_id: str, ids: Collection[str]) -> Mapping[str, str]: ...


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
