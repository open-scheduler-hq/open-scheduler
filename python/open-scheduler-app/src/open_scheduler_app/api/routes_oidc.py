"""Signing in through an identity provider (M7 spec §7.2; part E plan, decisions 17, 18, 23 and 25): two browser
navigations, never called by scripts. Both answer with a redirect; every refusal lands on the sign-in screen (or, for
linking and confirming, the page the login began at) with `oidc_error=<code>`, and is logged with its reason."""

import logging
from typing import Annotated, Any
from urllib.parse import quote, urlencode, urlsplit

from fastapi import APIRouter, Query, Request
from starlette.responses import RedirectResponse, Response

from ..errors import AppError
from ..oidc.errors import OidcRefused, OidcUnavailable
from ..oidc.flow import (
    Login,
    begin,
    claim_login,
    peek_login,
    sign_in,
    verified_claims,
)
from ..oidc.registry import usable_provider
from ..paths import asked_origin, landing, origin_of, safe_next
from ..sessions import SecondFactorNeeded, clear_login_cookie, login_cookie_name, set_login_cookie, signed_in
from ..state import AppState
from ..storage import reading
from .deps import CallerDep, State, cookie_of

__all__ = ["oidc_routes"]

log = logging.getLogger("open_scheduler_app.oidc")
oidc_routes = APIRouter(prefix="/v1", tags=["sign-in"])
# Marks a start already moved to `PUBLIC_URL`: behind a proxy that rewrites `Host`, the host the app is told never
# matches, and the start goes on rather than moving again.
_MOVED = "at_public_url"
_REDIRECT: dict[int | str, dict[str, Any]] = {302: {"description": "A redirect: to the provider, or back to the app."}}


def _redirect(location: str) -> RedirectResponse:
    response = RedirectResponse(location, status_code=302)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


def _refused(
    state: AppState, code: str, *, next_path: str = "/", page: str = "/sign-in", keep_login: bool = False, **more: str
) -> RedirectResponse:
    """The landing of a refusal: `page` with `oidc_error` (and, on the sign-in screen, `next`); the login cookie is
    cleared, unless it names another login still running."""
    query = {"oidc_error": code, **more}
    if page == "/sign-in" and next_path != "/":
        query["next"] = next_path
    response = _redirect(landing(state.settings.public_url, page, **query))
    if not keep_login:
        clear_login_cookie(response, state.settings)
    return response


def _elsewhere(request: Request, state: AppState, slug: str) -> str | None:
    """The start's URL at `PUBLIC_URL`, when the browser asked another host (127.0.0.1 for localhost): the login
    cookie and the callback must share a host."""
    asked = asked_origin(request.scope)
    public = urlsplit(state.settings.public_url)
    if asked is None or asked == origin_of(public.scheme, public.netloc) or request.query_params.get(_MOVED):
        return None
    query = urlencode([*request.query_params.multi_items(), (_MOVED, "1")])
    return f"{state.settings.public_url.rstrip('/')}/api/app/v1/auth/oidc/{quote(slug, safe='')}/start?{query}"


@oidc_routes.get("/auth/oidc/{slug}/start", status_code=302, response_class=Response, responses=_REDIRECT)
def oidc_start(
    slug: str,
    request: Request,
    state: State,
    caller: CallerDep,
    next: str | None = None,
) -> Response:
    """Begin a sign-in at the provider `slug`: a redirect to it, with the login's cookie. A start reached at another
    host than `PUBLIC_URL`'s moves there first. Past the limit on starts per address (`THROTTLE_OIDC`), an unknown or
    unusable provider, the sign-in screen with `oidc_error`."""
    next_path = safe_next(next)
    moved = _elsewhere(request, state, slug)
    if moved is not None:
        return _redirect(moved)
    try:
        state.throttle.oidc_start(caller.address)
    except AppError as refused:
        return _refused(state, refused.code, next_path=next_path)
    with reading(state.database) as s:
        provider = usable_provider(s, state, slug)
    if provider is None:
        log.info("provider sign-in refused: no usable provider %r", slug)
        return _refused(state, "oidc.unavailable", next_path=next_path)
    try:
        url, record_id = begin(state, provider, purpose="sign_in", next_path=next_path)
    except OidcUnavailable as unavailable:
        log.warning("provider sign-in refused at %r: %s", slug, unavailable.reason)
        return _refused(state, unavailable.code, next_path=next_path)
    response = _redirect(url)
    set_login_cookie(response, state.settings, record_id)
    return response


def _landing_of(login: Login | None) -> tuple[str, str]:
    """Where a refusal lands, and the `next` it keeps: the sign-in screen for a sign-in, else the page the login
    began at."""
    if login is None or login.purpose == "sign_in":
        return "/sign-in", login.next if login is not None else "/"
    return login.next, "/"


@oidc_routes.get("/auth/oidc/{slug}/callback", status_code=302, response_class=Response, responses=_REDIRECT)
def oidc_callback(
    slug: str,
    request: Request,
    state: State,
    caller: CallerDep,
    code: str | None = None,
    given_state: Annotated[str | None, Query(alias="state")] = None,
    error: str | None = None,
) -> Response:
    """Where the provider sends the browser back: the login checked (decision 18), the person signed in, and a
    redirect to `next`, or to the second factor's screen; any refusal lands with `oidc_error`."""
    cookie = request.cookies.get(login_cookie_name(state.settings))
    peeked = peek_login(state, cookie)
    page, next_path = _landing_of(peeked)
    try:
        login = claim_login(state, cookie, slug, given_state, error)
        provider, claims = verified_claims(state, login, code)
        started = sign_in(
            state,
            provider,
            claims,
            address=caller.address,
            user_agent=request.headers.get("user-agent"),
            previous=cookie_of(request, state),
        )
    except OidcRefused as refused:
        log.info("provider sign-in refused at %r: %s (%s)", slug, refused.reason, refused.code)
        more = {"provider_error": refused.provider_error} if refused.provider_error else {}
        return _refused(state, refused.code, next_path=next_path, page=page, keep_login=refused.keep_login, **more)
    except AppError as refused:
        log.info("provider sign-in refused at %r: %s", slug, refused.code)
        return _refused(state, refused.code, next_path=next_path, page=page)
    except Exception:
        log.exception("provider sign-in failed at %r", slug)
        return _refused(state, "oidc.failed", next_path=next_path, page=page)
    if isinstance(started, SecondFactorNeeded):
        response = _redirect(landing(state.settings.public_url, "/sign-in/second-factor", next=login.next))
    else:
        response = _redirect(landing(state.settings.public_url, login.next))
    signed_in(response, state.settings, started, clock=state.clock)
    clear_login_cookie(response, state.settings)
    return response
