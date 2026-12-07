"""What the app's routes are given and share: the app's state, the caller, the signed-in user, throttling."""

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Annotated

from fastapi import Depends, Request

from ..errors import AppError
from ..sessions import cookie_name
from ..state import AppState, state_of
from ..throttle import Key
from ..web import Caller, caller_of

__all__ = ["CallerDep", "SignedIn", "State", "cookie_of", "throttled"]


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


State = Annotated[AppState, Depends(_state)]
CallerDep = Annotated[Caller, Depends(_caller)]
SignedIn = Annotated[Caller, Depends(_signed_in)]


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
