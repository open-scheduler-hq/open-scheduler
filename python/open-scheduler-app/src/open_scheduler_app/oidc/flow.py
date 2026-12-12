"""Signing in through a provider (M7 spec §7.2; part E plan, decisions 17, 18 and 23).

The start makes a login record (a one-time code of kind `oidc_login` whose code is the `state`, 10 minutes): the
provider's slug and issuer, `next`, the purpose (`sign_in`; `link` and `confirm` with Task 13), and the PKCE verifier
and the nonce, sealed under the record's id. Its cookie (`__Host-os_oidc` over https, `os_oidc` over http; `HttpOnly`,
`SameSite=Lax`, since the provider's redirect is a cross-site navigation) holds the record's id.

The callback refuses unless the cookie names an unused, unended record; the path's slug is the record's provider,
still with its issuer, enabled and not shadowed; the provider sent no `error`; the `state` is the record's (one
conditional update claims it, so a replay loses). Then, with no transaction open: the exchange, the ID token,
userinfo. A `state` of another login record (the person started again meanwhile) is `oidc.expired`."""

import json
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Final, Literal, cast

from sqlalchemy import select

from ..codes import claim_record, digest, record
from ..outbox import outgoing
from ..secrets import EncryptedColumn, SecretError
from ..sessions import LOGIN_LIFETIME, SecondFactorNeeded, SessionStarted, start_session
from ..storage import IdentityRow, OneTimeCodeRow, UserRow, reading, writing
from .client import LEEWAY, Claims, authorization_url, check_id_token, claims_of, exchange, fetch_userinfo, pkce
from .discovery import endpoints, keys_for
from .errors import OidcRefused, OidcUnavailable
from .groups import sync_groups
from .identities import (
    NewAccount,
    PendingLink,
    SignIn,
    create_account,
    identity_used,
    link_identity,
    resolve,
)
from .linking import pending_link, tell_linked
from .providers import Provider
from .registry import usable_provider

if TYPE_CHECKING:
    from ..state import AppState

__all__ = [
    "LinkNeeded",
    "Login",
    "Purpose",
    "begin",
    "claim_login",
    "how",
    "peek_login",
    "redirect_uri",
    "resolve",
    "sign_in",
    "verified_claims",
]

# The record's verifier and nonce, sealed under its id. Not in `secrets.ENCRYPTED`: they live ten minutes, so a key
# rotated meanwhile leaves them unreadable (`oidc.expired`), never re-sealed.
_SECRETS: Final = EncryptedColumn("osa_one_time_code", "data")
_ERROR_CODE: Final = re.compile(r"[A-Za-z0-9._-]{1,64}")

Purpose = Literal["sign_in", "link", "confirm"]


def redirect_uri(state: "AppState", slug: str) -> str:
    """Where the provider sends the browser back, and what an admin gives it (M7 spec §7.1)."""
    return f"{state.settings.public_url}/api/app/v1/auth/oidc/{slug}/callback"


def begin(
    state: "AppState",
    provider: Provider,
    *,
    purpose: Purpose,
    next_path: str,
    session_id: uuid.UUID | None = None,
    user_id: uuid.UUID | None = None,
) -> tuple[str, uuid.UUID]:
    """The provider's authorization URL and the login record's id (its cookie's value); `OidcUnavailable` when the
    provider's discovery document can't be used. Linking and confirming name the session and its account: ending
    the account's sessions ends the login too."""
    found = endpoints(state, provider)
    verifier, challenge = pkce()
    nonce = secrets.token_urlsafe(16)
    record_id = uuid.uuid4()
    sealed = state.box.seal(
        json.dumps({"verifier": verifier, "nonce": nonce}).encode(), where=_SECRETS, row_id=record_id
    )
    data = {
        "provider": provider.slug,
        "issuer": provider.issuer,
        "next": next_path,
        "purpose": purpose,
        "session": str(session_id) if session_id is not None else None,
        "secrets": sealed,
    }
    with writing(state.database) as s:
        code = record(
            s, "oidc_login", record_id=record_id, data=data, lifetime=LOGIN_LIFETIME, clock=state.clock, user_id=user_id
        )
    url = authorization_url(
        provider,
        found,
        state=code,
        nonce=nonce,
        challenge=challenge,
        redirect_uri=redirect_uri(state, provider.slug),
        fresh=purpose == "confirm",
    )
    return url, record_id


@dataclass(frozen=True)
class Login:
    """A claimed login record."""

    record_id: uuid.UUID
    provider: str
    issuer: str
    next: str
    purpose: Purpose
    session: str | None
    user_id: uuid.UUID | None = None
    verifier: str = ""
    nonce: str = ""


def _text(data: dict[str, object], key: str) -> str | None:
    value = data.get(key)
    return value if isinstance(value, str) else None


def _read(row: OneTimeCodeRow) -> Login:
    stored: object = row.data
    data = cast("dict[str, object]", stored) if isinstance(stored, dict) else {}
    given = _text(data, "purpose")
    purpose: Purpose = "link" if given == "link" else "confirm" if given == "confirm" else "sign_in"
    return Login(
        record_id=row.id,
        provider=_text(data, "provider") or "",
        issuer=_text(data, "issuer") or "",
        next=_text(data, "next") or "/",
        purpose=purpose,
        session=_text(data, "session"),
        user_id=row.user_id,
    )


def peek_login(state: "AppState", cookie: str | None) -> Login | None:
    """The record the cookie names, unclaimed, whatever its state: where a refusal lands depends on its purpose."""
    try:
        record_id = uuid.UUID(cookie or "")
    except ValueError:
        return None
    with reading(state.database) as s:
        row = s.get(OneTimeCodeRow, record_id)
        return _read(row) if row is not None and row.kind == "oidc_login" else None


def claim_login(state: "AppState", cookie: str | None, slug: str, given_state: str | None, error: str | None) -> Login:
    """The login the cookie names, claimed, its secrets opened (decision 18); `OidcRefused` otherwise: `oidc.expired`
    (no cookie, a record unknown, used, ended, or sealed under a key since rotated; or the `state` of an earlier
    login, the cookie's own left running), `oidc.failed` (another provider's callback, a wrong `state`, an error
    without the login's `state`), `oidc.provider_error` (the provider's own `error` with the login's `state`, whose
    code is kept when it's a plain one; the record is used up)."""
    try:
        record_id = uuid.UUID(cookie or "")
    except ValueError:
        raise OidcRefused("oidc.expired", "the callback came without the login cookie") from None
    now = state.clock.now()
    refusal: OidcRefused | None = None
    login: Login | None = None
    sealed: object = None
    with writing(state.database) as s:
        row = s.get(OneTimeCodeRow, record_id)
        claimed = None
        if row is None or row.kind != "oidc_login" or row.used_at is not None or row.ends_at <= now:
            refusal = OidcRefused("oidc.expired", "the login record is unknown, used or ended")
        elif _read(row).provider != slug:
            refusal = OidcRefused("oidc.failed", "the callback names another provider than the login began with")
        elif given_state:
            claimed = claim_record(s, "oidc_login", record_id, given_state, clock=state.clock)
        if refusal is None and claimed is None:
            earlier = given_state is not None and s.scalar(
                select(OneTimeCodeRow.id).where(
                    OneTimeCodeRow.kind == "oidc_login", OneTimeCodeRow.code_hash == digest(given_state)
                )
            )
            refusal = (
                OidcRefused("oidc.expired", "the callback is an earlier login's: it was started again", keep_login=True)
                if earlier
                else OidcRefused("oidc.failed", "the callback's state isn't the login's")
            )
        elif claimed is not None and error is not None:
            shown = error if _ERROR_CODE.fullmatch(error) else None
            refusal = OidcRefused(
                "oidc.provider_error",
                f"the provider answered error {shown or '(not a plain code)'}",
                provider_error=shown,
            )
        elif claimed is not None:
            login = _read(claimed)
            stored: object = claimed.data
            sealed = cast("dict[str, object]", stored).get("secrets") if isinstance(stored, dict) else None
    if refusal is not None:
        raise refusal
    assert login is not None
    try:
        opened = json.loads(state.box.open(str(sealed), where=_SECRETS, row_id=record_id))
        verifier, nonce = str(opened["verifier"]), str(opened["nonce"])
    except (SecretError, ValueError, KeyError, TypeError):
        raise OidcRefused("oidc.expired", "the login record can't be opened (the secret key changed?)") from None
    return Login(
        record_id=login.record_id,
        provider=login.provider,
        issuer=login.issuer,
        next=login.next,
        purpose=login.purpose,
        session=login.session,
        user_id=login.user_id,
        verifier=verifier,
        nonce=nonce,
    )


def verified_claims(state: "AppState", login: Login, code: str | None) -> tuple[Provider, Claims]:
    """The provider and what it says of the person, once the code was exchanged and the ID token checked; with no
    transaction open. The provider must still be the record's: enabled, not shadowed, with its issuer."""
    if not code:
        raise OidcRefused("oidc.failed", "the callback has no code")
    with reading(state.database) as s:
        provider = usable_provider(s, state, login.provider)
    if provider is None or provider.issuer != login.issuer:
        raise OidcUnavailable(f"the provider {login.provider!r} was disabled, deleted or changed since the login began")
    found = endpoints(state, provider)
    id_token, access = exchange(
        state, provider, found, code=code, verifier=login.verifier, redirect_uri=redirect_uri(state, provider.slug)
    )
    token_claims = check_id_token(
        id_token, provider, found, keys_for(state, provider), nonce=login.nonce, now=state.clock.now()
    )
    subject = str(token_claims["sub"])

    def userinfo() -> dict[str, object]:
        assert access is not None
        return fetch_userinfo(state, found, access, subject)

    return provider, claims_of(provider, token_claims, userinfo if access is not None else None)


@dataclass(frozen=True)
class LinkNeeded:
    """A sign-in whose account must prove itself before the identity links: the pending link's code (decision 20)."""

    code: str


def how(provider: Provider) -> str:
    """A session's `how` when it began at `provider`."""
    return f"oidc:{provider.slug}"


def sign_in(
    state: "AppState",
    provider: Provider,
    claims: Claims,
    *,
    address: str | None,
    user_agent: str | None,
    previous: str | None,
    next_path: str = "/",
) -> SessionStarted | SecondFactorNeeded | LinkNeeded:
    """Sign in whom the claims stand for (spec §7.2 steps 3 and 4; decisions 19, 20 and 23): `resolve`, making the
    account first when it's new; an account that must prove itself first gets a pending link (`LinkNeeded`);
    otherwise through `start_session`, so an account with a second factor gets a pending sign-in, unless the
    provider checks one itself. `OidcRefused` for a refusal."""
    resolved = resolve(state, provider, claims)
    if isinstance(resolved, NewAccount):
        resolved = create_account(state, provider, claims, resolved)
    if isinstance(resolved, PendingLink):
        return LinkNeeded(pending_link(state, provider, claims, resolved.user_id, next_path))
    started = _start(state, provider, claims, resolved, address=address, user_agent=user_agent, previous=previous)
    sync_groups(state, provider, resolved.user_id, claims)
    return started


def _start(
    state: "AppState",
    provider: Provider,
    claims: Claims,
    signing: SignIn,
    *,
    address: str | None,
    user_agent: str | None,
    previous: str | None,
) -> SessionStarted | SecondFactorNeeded:
    """The session of a resolved sign-in, its identity noted (or linked now, which the account is told by email);
    the account and the identity checked again in the write."""
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        user = s.get(UserRow, signing.user_id)
        if user is None or user.disabled_at is not None:
            raise OidcRefused("user.disabled", f"the account {signing.user_id} is disabled")
        if signing.identity_id is None:
            link_identity(s, user.id, provider, claims, clock=state.clock)
            tell_linked(mail, state, user, provider, claims)
        else:
            identity = s.get(IdentityRow, signing.identity_id)
            if identity is None or identity.user_id != user.id:
                raise OidcRefused("oidc.failed", "the identity was removed meanwhile")
            identity_used(s, identity.id, claims.email, clock=state.clock)
        return start_session(
            s,
            user.id,
            how=how(provider),
            organization_id=None,
            address=address,
            user_agent=user_agent,
            previous=previous,
            settings=state.settings,
            clock=state.clock,
            provider_checked=provider.checks_second_factor,
            proved_at=_proved_at(claims, state.clock.now()),
        )


def _proved_at(claims: Claims, now: datetime) -> datetime | None:
    """When the person signed in at the provider, as its ID token says (`auth_time`): the session counts as a recent
    confirmation only that recently, never on a provider's say-so of an older sign-in, or of none (review I2)."""
    signed_in = claims.auth_time
    if signed_in is None or signed_in > now + LEEWAY:
        return None
    return min(signed_in, now)
