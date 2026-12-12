"""`Identify` (M7 spec §4.3, §5.1, §5.2; part C plan, decisions 4 and 7): the ASGI middleware that tells who calls,
in which organization, before any route runs, and enforces what no route may forget:

- a write authenticated by the session cookie carries the session's `X-CSRF-Token`, on every path;
- a bearer token is judged alone, before any cookie (part D plan, decisions 11 and 12): an invalid one is 401
  `token.invalid`; a valid one is its user in its organization, needs no CSRF token or origin, is refused every
  unsafe method when read-only (403 `token.read_only`) but `MCP_READ_ONLY_POSTS` (M9 spec §5.2), every route of the
  app's API but `TOKEN_ROUTES` (403 `token.session_required`), and any other organization (403
  `token.other_organization`);
- a write to the app's API without a session (sign-in, setup, …) comes from the app's own origin;
- a caller names an organization they're a member of in `X-Open-Scheduler-Organization`, and a cookie write to the
  library's API, or to the app's `/organization` routes (part D plan, decision 15), names one; a reader without it
  uses the session's current organization;
- a caller whose organization asks them to set up a second factor first (`require_2fa`, decision 14) is refused the
  library's API (403 `second_factor.setup_required`); the app's organization routes refuse them in their
  dependencies, and `/session` says so. Someone whose provider checks the second factor isn't asked
  (`oidc/exempt.py`).

It reads the database only for requests under `/api/` and for writes, in a worker thread."""

import dataclasses
import hmac
import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Final

import anyio.to_thread
from sqlalchemy.orm import Session
from starlette.datastructures import Headers
from starlette.requests import HTTPConnection, cookie_parser
from starlette.types import ASGIApp, Receive, Scope, Send

from open_scheduler.api.problems import problem_response
from open_scheduler.server import origin_of
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from ..clock import Clock
from ..errors import CODES
from ..oidc.exempt import checked_by_provider
from ..org_settings import organization_settings
from ..organizations import group_ids, memberships
from ..second_factor import has_second_factor
from ..sessions import cookie_name, end_session, ended, lookup, seen
from ..settings import AppSettings
from ..storage import MembershipRow, OrganizationRow, SessionRow, UserRow, reading, writing
from ..tokens import MCP_READ_ONLY_POSTS, TOKEN_ROUTES, find_token, token_used

__all__ = ["ORGANIZATION_HEADER", "Caller", "Identify", "caller_of", "remember_caller"]

ORGANIZATION_HEADER: Final = "X-Open-Scheduler-Organization"
_STATE: Final = "open_scheduler_app_caller"
_SAFE: Final = frozenset({"GET", "HEAD", "OPTIONS"})
_ORGANIZATION_ROUTES: Final = "/api/app/v1/organization"
_BEARER: Final = re.compile(r"bearer(?:[ \t]+(.*))?", re.IGNORECASE | re.DOTALL)


@dataclass(frozen=True, repr=False)
class Caller:
    """Who calls: plain values, read once by `Identify`, never database rows (routes read them on other threads)."""

    user_id: uuid.UUID | None = None
    display_name: str = ""
    instance_admin: bool = False
    session_id: uuid.UUID | None = None  # the session row's id, not the cookie's value
    session_ends_at: datetime | None = None
    token_id: uuid.UUID | None = None  # the API token's row id, for a token's caller (part D)
    read_only: bool = False  # the token is read-only
    token_ends_at: datetime | None = None
    reauthenticated_at: datetime | None = None  # when the session's user last proved it's them (part D)
    how: str = ""  # how the session began: password, reset, setup, invitation, …
    totp: bool = False  # the user has a second factor
    second_factor_required: bool = False  # their organization asks them to set one up first (part D, Task 7)
    organization_id: uuid.UUID | None = None
    organization_ids: tuple[uuid.UUID, ...] = ()
    groups: tuple[str, ...] = ()  # the user's group ids in `organization_id`
    bearer: bool = False
    address: str = ""

    def __repr__(self) -> str:
        return f"Caller(user_id={self.user_id}, organization_id={self.organization_id})"


def caller_of(connection: HTTPConnection) -> Caller:
    """The caller `Identify` found for this request."""
    found: object = connection.scope.get("state", {}).get(_STATE)
    if not isinstance(found, Caller):
        raise RuntimeError("no caller: is the app behind Identify?")
    return found


def remember_caller(scope: Scope, caller: Caller) -> None:
    """Keep the caller in the request's scope, where `caller_of` (and the routes of a mounted app) find it."""
    scope.setdefault("state", {})[_STATE] = caller


def library_paths(path: str) -> bool:
    """Every path under `/api/v1/` acts in an organization, unless the app says otherwise."""
    return path.startswith("/api/v1/")


@dataclass(frozen=True)
class _Found:
    caller: Caller
    csrf_token: str
    not_member: bool  # the header names an organization the user isn't a member of


def _admin_of(caller: Caller, scheduler: Scheduler) -> bool:
    """Whether the organization's tenant-wide assignments give the caller `tenant.admin`, as themselves, through one
    of their groups or as everyone (the caller is an active member: `Identify` checked)."""
    assert caller.organization_id is not None
    principals = scheduler.principals(str(caller.organization_id), "tenant.admin")
    return (
        principals.everyone
        or str(caller.user_id) in principals.users
        or not principals.groups.isdisjoint(caller.groups)
    )


def _organization_route(path: str) -> bool:
    return path == _ORGANIZATION_ROUTES or path.startswith(_ORGANIZATION_ROUTES + "/")


class Identify:
    def __init__(
        self,
        app: ASGIApp,
        *,
        settings: AppSettings,
        database: Database,
        clock: Clock,
        needs_organization: Callable[[str], bool] = library_paths,
        scheduler: Scheduler | None = None,
    ) -> None:
        self.app = app
        self.settings = settings
        self.database = database
        self.clock = clock
        self.needs_organization = needs_organization
        self.scheduler = scheduler  # for `require_2fa: admins`; without it, nobody counts as an admin
        self.cookie = cookie_name(settings)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        if scope["type"] != "http":
            raise RuntimeError(f"the app doesn't serve {scope['type']!r} connections")
        path: str = scope["path"]
        unsafe = scope["method"].upper() not in _SAFE
        client = scope.get("client")
        address: str = client[0] if client else ""
        if not path.startswith("/api/") and not unsafe:
            remember_caller(scope, Caller(address=address))
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        named = headers.get(ORGANIZATION_HEADER) or None
        given = _BEARER.fullmatch(headers.get("authorization", ""))
        if given is not None:
            await self._as_token(scope, receive, send, (given.group(1) or "").strip(), named, address)
            return
        value = cookie_parser(headers.get("cookie", "")).get(self.cookie)
        found = await anyio.to_thread.run_sync(self._find, value, named, address) if value else None
        if found is None:
            if unsafe and path.startswith("/api/app/") and not self._from_here(headers):
                await self._refuse(scope, receive, send, 403, "origin.mismatch")
                return
            remember_caller(scope, Caller(address=address))
            await self.app(scope, receive, send)
            return
        if unsafe and not _same(_raw(scope, b"x-csrf-token"), found.csrf_token):
            await self._refuse(scope, receive, send, 403, "csrf.failed")
            return
        if found.not_member:
            await self._refuse(scope, receive, send, 403, "organization.not_member")
            return
        caller = found.caller
        if self.needs_organization(path):
            if not caller.organization_ids:
                await self._refuse(scope, receive, send, 403, "organization.none")
                return
            if unsafe and named is None:
                await self._refuse(scope, receive, send, 403, "organization.required")
                return
            if caller.second_factor_required:
                await self._refuse(scope, receive, send, 403, "second_factor.setup_required")
                return
        if unsafe and named is None and _organization_route(path):
            await self._refuse(scope, receive, send, 403, "organization.required")
            return
        remember_caller(scope, caller)
        await self.app(scope, receive, send)

    async def _as_token(
        self, scope: Scope, receive: Receive, send: Send, token: str, named: str | None, address: str
    ) -> None:
        caller = await anyio.to_thread.run_sync(self._find_token, token, address)
        method = scope["method"].upper()
        if caller is None:
            await self._refuse(scope, receive, send, 401, "token.invalid", {"WWW-Authenticate": "Bearer"})
            return
        if caller.read_only and method not in _SAFE and (method, scope["path"]) not in MCP_READ_ONLY_POSTS:
            await self._refuse(scope, receive, send, 403, "token.read_only")
            return
        if scope["path"].startswith("/api/app/") and (method, scope["path"]) not in TOKEN_ROUTES:
            await self._refuse(scope, receive, send, 403, "token.session_required")
            return
        if named is not None and _uuid(named) != caller.organization_id:
            await self._refuse(scope, receive, send, 403, "token.other_organization")
            return
        if caller.second_factor_required and self.needs_organization(scope["path"]):
            await self._refuse(scope, receive, send, 403, "second_factor.setup_required")
            return
        remember_caller(scope, caller)
        await self.app(scope, receive, send)

    def _find_token(self, token: str, address: str) -> Caller | None:
        """The caller of an API token; None for an unknown or ended one, a disabled user's, or one whose user isn't a
        member of its organization any more (its foreign key deletes it then; this reads it again)."""
        now = self.clock.now()
        with reading(self.database) as s:
            row = find_token(s, token)
            if row is None or (row.ends_at is not None and row.ends_at <= now):
                return None
            user = s.get(UserRow, row.user_id)
            if user is None or user.disabled_at is not None:
                return None
            if s.get(MembershipRow, (row.organization_id, user.id)) is None:
                return None
            asked = self._asked(s, row.organization_id, user)
            caller = Caller(
                user_id=user.id,
                display_name=user.display_name,
                how="token",
                totp=has_second_factor(user),
                token_id=row.id,
                read_only=row.read_only,
                token_ends_at=row.ends_at,
                organization_id=row.organization_id,
                organization_ids=(row.organization_id,),
                groups=group_ids(s, row.organization_id, user.id),
                bearer=True,
                address=address,
            )
        token_used(self.database, row, clock=self.clock)
        return self._marked(caller, asked)

    def _find(self, value: str, named: str | None, address: str) -> _Found | None:
        """The caller of a session cookie; None for no session, an ended one or a disabled user's (which ends)."""
        now = self.clock.now()
        with reading(self.database) as s:
            row = lookup(s, value)
            if row is None:
                return None
            user = s.get(UserRow, row.user_id)
            found = None
            asked = None
            if user is not None and user.disabled_at is None and not ended(row, self.settings, now):
                found = self._caller(s, row, user, named, address)
                if found.caller.organization_id is not None:
                    asked = self._asked(s, found.caller.organization_id, user, row)
        if found is None:
            with writing(self.database) as s:
                end_session(s, row.id)
            return None
        seen(self.database, row, clock=self.clock)
        caller = self._marked(found.caller, asked)
        return dataclasses.replace(found, caller=caller) if caller is not found.caller else found

    def _asked(
        self, s: Session, organization_id: uuid.UUID, user: UserRow, session: SessionRow | None = None
    ) -> str | None:
        """Whom the organization asks to set up a second factor first, if `user` has none: `everyone`, `admins`, or
        None (it asks nobody, the user has one, or their provider checks one: `session`, None for an API token)."""
        if has_second_factor(user):
            return None
        organization = s.get(OrganizationRow, organization_id)
        if organization is None:
            return None
        asked = organization_settings(organization).require_2fa
        if asked == "off" or checked_by_provider(s, self.settings.oidc_providers, user, session):
            return None
        return asked

    def _marked(self, caller: Caller, asked: str | None) -> Caller:
        """The caller, marked when their organization asks them to set up a second factor first: it asks everyone,
        or its admins and they're one (asked of the library after the app's read closed)."""
        if asked is None or caller.organization_id is None:
            return caller
        if asked == "admins" and (self.scheduler is None or not _admin_of(caller, self.scheduler)):
            return caller
        return dataclasses.replace(caller, second_factor_required=True)

    def _caller(self, s: Session, row: SessionRow, user: UserRow, named: str | None, address: str) -> _Found:
        organizations = tuple(organization.id for organization in memberships(s, user.id))
        not_member = False
        if named is not None:
            try:
                chosen: uuid.UUID | None = uuid.UUID(named)
            except ValueError:
                chosen = None
            not_member = chosen not in organizations
        elif row.organization_id in organizations:
            chosen = row.organization_id
        else:
            chosen = organizations[0] if organizations else None
        groups = group_ids(s, chosen, user.id) if chosen is not None and not not_member else ()
        caller = Caller(
            user_id=user.id,
            display_name=user.display_name,
            instance_admin=user.instance_admin,
            session_id=row.id,
            session_ends_at=min(row.ends_at, row.last_seen_at + self.settings.session_idle),
            reauthenticated_at=row.reauthenticated_at,
            how=row.how,
            totp=has_second_factor(user),
            organization_id=None if not_member else chosen,
            organization_ids=organizations,
            groups=groups,
            address=address,
        )
        return _Found(caller, row.csrf_token, not_member)

    def _from_here(self, headers: Headers) -> bool:
        """Whether a request comes from the app's own pages: its `Origin`, else its `Referer`, is one of the app's
        origins. Neither, or `Origin: null`, is no."""
        given = headers.get("origin")
        if given is None:
            given = headers.get("referer")
        if not given or given == "null":
            return False
        try:
            return origin_of(given) in self.settings.origins
        except ValueError:
            return False

    async def _refuse(
        self,
        scope: Scope,
        receive: Receive,
        send: Send,
        status: int,
        code: str,
        headers: dict[str, str] | None = None,
    ) -> None:
        response = problem_response(status, code, CODES[code], headers=headers)
        await response(scope, receive, send)


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _raw(scope: Scope, name: bytes) -> bytes | None:
    for key, value in scope["headers"]:
        if key == name:
            return value
    return None


def _same(given: bytes | None, expected: str) -> bool:
    return given is not None and hmac.compare_digest(given, expected.encode())
