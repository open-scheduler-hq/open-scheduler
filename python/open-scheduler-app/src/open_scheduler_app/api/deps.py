"""What the app's routes are given and share: the app's state, the caller, the signed-in user, throttling."""

import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Annotated, Final

from fastapi import Depends, Request

from ..clock import Clock
from ..errors import AppError
from ..giving import library_user
from ..sessions import cookie_name
from ..state import AppState, state_of
from ..throttle import Key
from ..web import Caller, caller_of

__all__ = [
    "REAUTH_FOR",
    "Authenticated",
    "CallerDep",
    "InstanceAdmin",
    "InstanceWrite",
    "OrgAdmin",
    "OrgMember",
    "Reauthenticated",
    "SignedIn",
    "State",
    "cookie_of",
    "recently_confirmed",
    "throttled",
]

REAUTH_FOR: Final = timedelta(minutes=10)


def _state(request: Request) -> AppState:
    return state_of(request)


def _caller(request: Request) -> Caller:
    return caller_of(request)


def _signed_in(request: Request) -> Caller:
    """The caller, signed in: 401 `auth.required` otherwise."""
    caller = caller_of(request)
    if caller.user_id is None or caller.session_id is None:
        raise AppError(401, "auth.required")
    return caller


def _authenticated(request: Request) -> Caller:
    """The caller, signed in or with an API token (the two routes `TOKEN_ROUTES` names): 401 `auth.required`
    otherwise."""
    caller = caller_of(request)
    if caller.user_id is None or (caller.session_id is None and caller.token_id is None):
        raise AppError(401, "auth.required")
    return caller


def recently_confirmed(caller: Caller, clock: Clock) -> None:
    """403 `reauth.required` unless the session began, or was confirmed (`POST /auth/confirm`), within REAUTH_FOR
    (part D plan, decision 8)."""
    at = caller.reauthenticated_at
    if at is None or clock.now() - at > REAUTH_FOR:
        raise AppError(403, "reauth.required")


def _reauthenticated(request: Request) -> Caller:
    """The caller, signed in and recently confirmed."""
    caller = _signed_in(request)
    recently_confirmed(caller, state_of(request).clock)
    return caller


State = Annotated[AppState, Depends(_state)]
CallerDep = Annotated[Caller, Depends(_caller)]
SignedIn = Annotated[Caller, Depends(_signed_in)]
Authenticated = Annotated[Caller, Depends(_authenticated)]


def _org_member(request: Request) -> Caller:
    """The caller, signed in or with a token, acting in an organization: 403 `organization.none` without one, and
    403 `second_factor.setup_required` while the organization asks them to set up a second factor first (part D
    plan, decision 14)."""
    caller = _authenticated(request)
    if caller.organization_id is None:
        raise AppError(403, "organization.none")
    if caller.second_factor_required:
        raise AppError(403, "second_factor.setup_required")
    return caller


def _org_admin(request: Request) -> Caller:
    """An organization member the library allows `tenant.admin` there (part D plan, decision 15); its 403
    otherwise."""
    caller = _org_member(request)
    with state_of(request).scheduler.session(str(caller.organization_id), library_user(caller)) as ss:
        ss.authorize("tenant.admin")
    return caller


OrgMember = Annotated[Caller, Depends(_org_member)]
OrgAdmin = Annotated[Caller, Depends(_org_admin)]


def _instance_admin(request: Request) -> Caller:
    """A signed-in instance admin (a session: tokens never reach these routes); 403 `instance.admin_required`."""
    caller = _signed_in(request)
    if not caller.instance_admin:
        raise AppError(403, "instance.admin_required")
    return caller


def _instance_write(request: Request) -> Caller:
    """An instance admin recently confirmed (part D plan, decision 21): a stolen session is otherwise every account."""
    caller = _instance_admin(request)
    recently_confirmed(caller, state_of(request).clock)
    return caller


InstanceAdmin = Annotated[Caller, Depends(_instance_admin)]
InstanceWrite = Annotated[Caller, Depends(_instance_write)]
Reauthenticated = Annotated[Caller, Depends(_reauthenticated)]


def user_id(caller: Caller) -> uuid.UUID:
    assert caller.user_id is not None  # SignedIn
    return caller.user_id


def throttled(state: AppState, keys: Sequence[Key]) -> datetime:
    """Count a guess before checking it (decision 9); 429 `throttle.wait` with `Retry-After` while a key waits. Call
    it before the route opens a transaction of its own. The time it was counted at goes to `succeeded`."""
    return state.throttle.check(keys)


def cookie_of(request: Request, state: AppState) -> str | None:
    """The session cookie the request came with, valid or not (signing in ends it: no fixation)."""
    return request.cookies.get(cookie_name(state.settings))
