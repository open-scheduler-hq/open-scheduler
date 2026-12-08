"""Signing in through an identity provider (M7 spec §7.2, §7.3; part E plan, decisions 17 to 23 and 25): the start
and the callback, two browser navigations that answer with a redirect, every refusal landing on the sign-in screen
(or, for linking and confirming, the page the login began at) with `oidc_error=<code>`, logged with its reason; the
link waiting for the account's proof; the account's identities; re-authenticating through a provider."""

import logging
import uuid
from typing import Annotated, Any
from urllib.parse import quote, urlencode, urlsplit

from fastapi import APIRouter, Query, Request
from starlette.responses import RedirectResponse, Response

from ..errors import AppError
from ..oidc.errors import OidcRefused, OidcUnavailable
from ..oidc.flow import LinkNeeded, Login, Purpose, begin, claim_login, peek_login, sign_in, verified_claims
from ..oidc.identities import has_identity_at
from ..oidc.linking import confirm_for_session, identities_of, link_for_session, prove_link, unlink
from ..oidc.providers import Provider
from ..oidc.registry import all_providers, usable_provider
from ..paths import asked_origin, landing, origin_of, safe_next
from ..second_factor import Proof, check, claim, has_second_factor
from ..sessions import (
    SecondFactorNeeded,
    clear_link_cookie,
    clear_login_cookie,
    link_cookie_name,
    login_cookie_name,
    set_link_cookie,
    set_login_cookie,
    signed_in,
)
from ..state import AppState
from ..storage import UserRow, reading, writing
from ..throttle import second_factor_keys
from ..web.identify import Caller
from .deps import CallerDep, Reauthenticated, SignedIn, State, cookie_of, throttled, user_id
from .schemas import (
    ConfirmAtProviderIn,
    IdentitiesOut,
    IdentityOut,
    LinkIn,
    LinkStartIn,
    RedirectOut,
    SignedInOut,
)

__all__ = ["oidc_routes"]

log = logging.getLogger("open_scheduler_app.oidc")
oidc_routes = APIRouter(prefix="/v1", tags=["sign-in"])
# Marks a start already moved to `PUBLIC_URL`: behind a proxy that rewrites `Host`, the host the app is told never
# matches, and the start goes on rather than moving again.
_MOVED = "at_public_url"
SETTINGS = "/settings/sign-in"  # where linking from settings comes back to by default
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
    """Where the provider sends the browser back: the login checked (decision 18), then, for a sign-in, the person
    signed in and a redirect to `next`, to the second factor's screen, or to the link screen (decision 20); for a
    link or a confirmation, the session's account linked or confirmed and a redirect to `next`. Any refusal lands
    with `oidc_error`."""
    cookie = request.cookies.get(login_cookie_name(state.settings))
    peeked = peek_login(state, cookie)
    page, next_path = _landing_of(peeked)
    public_url = state.settings.public_url
    try:
        login = claim_login(state, cookie, slug, given_state, error)
        provider, claims = verified_claims(state, login, code)
        if login.purpose == "link":
            link_for_session(state, provider, claims, session_id=caller.session_id, recorded=login.session)
            started = None
        elif login.purpose == "confirm":
            confirm_for_session(state, provider, claims, session_id=caller.session_id, recorded=login.session)
            started = None
        else:
            started = sign_in(
                state,
                provider,
                claims,
                address=caller.address,
                user_agent=request.headers.get("user-agent"),
                previous=cookie_of(request, state),
                next_path=login.next,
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
    if started is None:
        response = _redirect(landing(public_url, login.next))
    elif isinstance(started, LinkNeeded):
        response = _redirect(landing(public_url, "/sign-in/link", next=login.next))
        set_link_cookie(response, state.settings, started.code)
    elif isinstance(started, SecondFactorNeeded):
        response = _redirect(landing(public_url, "/sign-in/second-factor", next=login.next))
        signed_in(response, state.settings, started, clock=state.clock)
    else:
        response = _redirect(landing(public_url, login.next))
        signed_in(response, state.settings, started, clock=state.clock)
    clear_login_cookie(response, state.settings)
    return response


@oidc_routes.post("/auth/oidc/link", response_model_exclude_none=True)
def oidc_link(body: LinkIn, request: Request, response: Response, state: State, caller: CallerDep) -> SignedInOut:
    """Finish a link waiting for the account's proof (decision 20; the link cookie names it): the password when the
    account has one (403 `password.wrong`), the second factor's code when it has one (403
    `second_factor.required` / `.invalid`); 401 `oidc.expired` for no link, a spent or ended one; 409
    `identity.taken` / `identity.exists`. Then the identity is linked, the account told by email, and signed in."""
    started = prove_link(
        state,
        request.cookies.get(link_cookie_name(state.settings)),
        password=body.password,
        proof=Proof(code=body.code, recovery_code=body.recovery_code),
        address=caller.address,
        user_agent=request.headers.get("user-agent"),
        previous=cookie_of(request, state),
    )
    clear_link_cookie(response, state.settings)
    return SignedInOut.model_validate(signed_in(response, state.settings, started, clock=state.clock))


def _usable(state: AppState, slug: str) -> Provider:
    with reading(state.database) as s:
        provider = usable_provider(s, state, slug)
    if provider is None:
        raise AppError(404, "oidc.not_found")
    return provider


def _begin(
    state: AppState, response: Response, caller: Caller, provider: Provider, purpose: Purpose, next_path: str
) -> RedirectOut:
    state.throttle.oidc_start(caller.address)
    try:
        url, record_id = begin(
            state, provider, purpose=purpose, next_path=next_path, session_id=caller.session_id, user_id=caller.user_id
        )
    except OidcUnavailable as unavailable:
        log.warning("provider login refused at %r: %s", provider.slug, unavailable.reason)
        raise AppError(503, "oidc.unavailable") from None
    set_login_cookie(response, state.settings, record_id)
    return RedirectOut(redirect=url)


@oidc_routes.get("/me/identities")
def my_identities(state: State, caller: SignedIn) -> IdentitiesOut:
    """The account's identities at providers: each provider's slug and name, and its email as last seen."""
    with reading(state.database) as s:
        names: dict[str, str] = {}
        for provider in all_providers(s, state):
            if not provider.shadowed:
                names.setdefault(provider.slug, provider.name)
        rows = identities_of(s, user_id(caller))
        items = [
            IdentityOut(
                id=row.id,
                provider=row.provider,
                name=names.get(row.provider, row.provider),
                email=row.email,
                created_at=row.created_at,
                last_used_at=row.last_used_at,
            )
            for row in rows
        ]
    return IdentitiesOut(items=items)


@oidc_routes.post("/me/identities/{slug}")
def link_provider(
    slug: str, body: LinkStartIn, response: Response, state: State, caller: Reauthenticated
) -> RedirectOut:
    """Start linking the account to the provider `slug` (decision 21; re-authenticated): `{redirect}`, with the
    login's cookie. 404 `oidc.not_found` for no usable provider; 409 `email.unverified` while the account's email
    is unverified; 409 `identity.exists` when it has one there."""
    provider = _usable(state, slug)
    with reading(state.database) as s:
        user = s.get(UserRow, user_id(caller))
        if user is None:
            raise AppError(401, "auth.required")
        if user.email_verified_at is None:
            raise AppError(409, "email.unverified")
        if has_identity_at(s, user.id, provider):
            raise AppError(409, "identity.exists")
    return _begin(state, response, caller, provider, "link", safe_next(body.next or SETTINGS))


@oidc_routes.delete("/me/identities/{identity_id}", status_code=204, response_class=Response)
def unlink_provider(identity_id: uuid.UUID, state: State, caller: Reauthenticated) -> Response:
    """Remove one of the account's identities (re-authenticated): 404 `identity.not_found`; 409
    `identity.last_way` when the account would have no password and no identity at an enabled provider."""
    with writing(state.database) as s:
        user = s.get(UserRow, user_id(caller))
        if user is None:
            raise AppError(401, "auth.required")
        unlink(s, state, user, identity_id)
    return Response(status_code=204)


@oidc_routes.post("/auth/confirm/oidc/{slug}")
def confirm_at_provider(
    slug: str, body: ConfirmAtProviderIn, response: Response, state: State, caller: SignedIn
) -> RedirectOut:
    """Prove it's still you through the provider `slug` (decision 22): `{redirect}`, whose sign-in asks the person
    again; the callback then confirms this session. 404 `oidc.not_found`; 409 `identity.not_linked` without an
    identity there; with a second factor (unless the provider checks one), its code or a recovery code first,
    checked and used now (403 `second_factor.required` / `.invalid`)."""
    provider = _usable(state, slug)
    with reading(state.database) as s:
        user = s.get(UserRow, user_id(caller))
        if user is None:
            raise AppError(401, "auth.required")
        if not has_identity_at(s, user.id, provider):
            raise AppError(409, "identity.not_linked")
    if has_second_factor(user) and not provider.checks_second_factor:
        proof = Proof(code=body.code, recovery_code=body.recovery_code)
        if proof.code is None and proof.recovery_code is None:
            raise AppError(403, "second_factor.required")
        keys = second_factor_keys(user.id, caller.address)
        attempted_at = throttled(state, keys)
        checked = check(state.database, user.id, proof, box=state.box, clock=state.clock)
        with writing(state.database) as s:
            claim(s, checked, clock=state.clock)
        state.throttle.succeeded(keys, attempted_at)
    return _begin(state, response, caller, provider, "confirm", safe_next(body.next))
