"""Linking accounts to providers, unlinking, and re-authenticating through one (M7 spec §7.3; part E plan, decisions
20 to 22).

- A sign-in whose verified email is an account with a password or a second factor links only once the account's
  owner proves it: a pending link (a one-time code of kind `oidc_link`, 10 minutes, in the link cookie) that
  `prove_link` finishes with the password and the second factor's code. Ending all of an account's sessions ends its
  pending links (`sessions.end_sessions`).
- A signed-in, re-authenticated account links from its settings: the login's record names its session, and the
  callback links to that session's account only while the same session comes with it.
- Re-authenticating through a provider: the callback needs the account's own identity, the same session, and an
  `auth_time` within five minutes.

Every link tells the account by email (`identity_linked`)."""

import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Final, cast

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import codes
from ..errors import AppError
from ..outbox import OutgoingEmail, Pending, outgoing
from ..passwords import verify_password
from ..second_factor import Proof, check, has_second_factor
from ..sessions import LINK_LIFETIME, PENDING_TRIES, SessionStarted, start_session
from ..storage import IdentityRow, OneTimeCodeRow, SessionRow, UserRow, reading, writing
from ..throttle import account_keys, second_factor_keys
from .client import LEEWAY, Claims
from .errors import OidcRefused
from .groups import sync_groups
from .identities import find_identity, has_identity_at, identity_used, link_identity
from .providers import Provider
from .registry import all_providers, usable_provider

if TYPE_CHECKING:
    from ..state import AppState

__all__ = [
    "REAUTH_WITHIN",
    "confirm_for_session",
    "identities_of",
    "link_for_session",
    "pending_link",
    "prove_link",
    "sign_in_ways",
    "tell_linked",
    "unlink",
]

REAUTH_WITHIN: Final = timedelta(minutes=5)  # how recent a provider's `auth_time` must be to re-authenticate


def tell_linked(mail: Pending, state: "AppState", user: UserRow, provider: Provider, claims: Claims) -> None:
    """Tell the account by email that a provider's identity was linked to it, naming that identity (its email at the
    provider, else its subject), so the owner can tell their own link from someone else's (review of M7 part E, M6)."""
    values = {
        "link": f"{state.settings.public_url}/settings/sign-in",
        "provider": provider.name,
        "identity": claims.email or claims.subject,
    }
    mail.queue(OutgoingEmail("identity_linked", user.email, values, user.locale, to_name=user.display_name))


# --- a link waiting for the account's proof (decision 20) -------------------------------------------------------------


def pending_link(state: "AppState", provider: Provider, claims: Claims, user_id: uuid.UUID, next_path: str) -> str:
    """The code of a new pending link of the identity to the account `user_id`."""
    data = {
        "provider": provider.slug,
        "issuer": provider.issuer,
        "subject": claims.subject,
        "email": claims.email,
        "next": next_path,
        "groups": list(claims.groups) if claims.groups is not None else None,
        "groups_cut": claims.groups_cut,
    }
    with writing(state.database) as s:
        return codes.issue(
            s, "oidc_link", user_id=user_id, email=claims.email, data=data, lifetime=LINK_LIFETIME, clock=state.clock
        )


@dataclass(frozen=True)
class _Pending:
    user_id: uuid.UUID
    provider: str
    issuer: str
    subject: str
    email: str | None
    groups: tuple[str, ...] | None
    groups_cut: bool


def _pending(row: OneTimeCodeRow | None) -> _Pending | None:
    stored: object = row.data if row is not None else None
    if row is None or row.user_id is None or not isinstance(stored, dict):
        return None
    data = cast("dict[str, object]", stored)
    provider, issuer, subject, email = data.get("provider"), data.get("issuer"), data.get("subject"), data.get("email")
    if not isinstance(provider, str) or not isinstance(issuer, str) or not isinstance(subject, str):
        return None
    given = data.get("groups")
    groups = (
        tuple(name for name in cast("list[object]", given) if isinstance(name, str))
        if isinstance(given, list)
        else None
    )
    return _Pending(
        row.user_id,
        provider,
        issuer,
        subject,
        email if isinstance(email, str) else None,
        groups,
        data.get("groups_cut") is True,
    )


def prove_link(
    state: "AppState",
    code: str | None,
    *,
    password: str | None,
    proof: Proof,
    address: str | None,
    user_agent: str | None,
    previous: str | None,
) -> SessionStarted:
    """Finish a pending link with the account's proof: its password when it has one (403 `password.wrong`), counted
    on its sign-in limits, and its second factor's code when it has one (403 `second_factor.required` /
    `.invalid`). Each try takes one of the link's five slots; no link, a spent or ended one, a disabled account or a
    provider changed since is 401 `oidc.expired`; the identity linked meanwhile to another account is 409
    `identity.taken`, an account with an identity there already 409 `identity.exists`. Then it links, tells the
    account by email and signs in with that proof, as the provider's sign-in it was (its second factor counts when
    the provider checks one)."""
    expired = AppError(401, "oidc.expired")
    if not code:
        raise expired
    with writing(state.database) as s:
        found = _pending(codes.take_attempt(s, "oidc_link", code, clock=state.clock, tries=PENDING_TRIES))
    if found is None:
        raise expired
    with reading(state.database) as s:
        user = s.get(UserRow, found.user_id)
        provider = usable_provider(s, state, found.provider)
    if user is None or user.disabled_at is not None or provider is None or provider.issuer != found.issuer:
        raise expired
    keys = account_keys(user.email_key, address)
    attempted_at = state.throttle.check(keys)
    if user.password_hash is not None and not verify_password(user.password_hash, password or "")[0]:
        raise AppError(403, "password.wrong")
    state.throttle.succeeded(keys, attempted_at)
    second = None
    if has_second_factor(user):
        if proof.code is None and proof.recovery_code is None:
            raise AppError(403, "second_factor.required")
        second_keys = second_factor_keys(user.id, address)
        second_at = state.throttle.check(second_keys)
        second = (check(state.database, user.id, proof, box=state.box, clock=state.clock), second_keys, second_at)
    claims = Claims(found.subject, found.email, True, "", None, found.groups, found.groups_cut, None)
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        if codes.consume(s, "oidc_link", code, clock=state.clock) is None:
            raise expired
        try:
            if not _refuse_taken(s, user.id, provider, claims):
                link_identity(s, user.id, provider, claims, clock=state.clock)
        except OidcRefused as refused:
            raise AppError(409, refused.code) from None
        except IntegrityError:
            raise AppError(409, "identity.taken") from None
        tell_linked(mail, state, user, provider, claims)
        started = start_session(
            s,
            user.id,
            how=f"oidc:{provider.slug}",
            organization_id=None,
            address=address,
            user_agent=user_agent,
            previous=previous,
            settings=state.settings,
            clock=state.clock,
            proof=second[0] if second is not None else None,
            provider_checked=provider.checks_second_factor,
        )
    if second is not None:
        state.throttle.succeeded(second[1], second[2])
    sync_groups(state, provider, user.id, claims)  # only now: never before the link is proven (decision 24)
    if not isinstance(started, SessionStarted):  # the proof was given: never a pending sign-in
        raise AssertionError("a proved link asked for the second factor again")
    return started


def _refuse_taken(s: Session, user_id: uuid.UUID, provider: Provider, claims: Claims) -> bool:
    """`OidcRefused` `identity.taken` for an identity that is another account's, `identity.exists` for an account
    with another identity at the provider; True when the identity is the account's already."""
    existing = find_identity(s, provider.slug, provider.issuer, claims.subject)
    if existing is not None and existing.user_id == user_id:
        return True
    if existing is not None:
        raise OidcRefused("identity.taken", "the identity is another account's")
    if has_identity_at(s, user_id, provider):
        raise OidcRefused("identity.exists", "the account has another identity at the provider")
    return False


# --- from settings, and re-authenticating (decisions 21 and 22) -------------------------------------------------------


def _session_user(s: Session, session_id: uuid.UUID | None, recorded: str | None) -> UserRow:
    """The account of the session the login began in, when the callback came with that same session."""
    if session_id is None or recorded is None or str(session_id) != recorded:
        raise OidcRefused("oidc.failed", "the callback came without the session the login began in")
    session = s.get(SessionRow, session_id)
    user = s.get(UserRow, session.user_id) if session is not None else None
    if user is None or user.disabled_at is not None:
        raise OidcRefused("oidc.failed", "the login's session or account is gone")
    return user


def link_for_session(
    state: "AppState", provider: Provider, claims: Claims, *, session_id: uuid.UUID | None, recorded: str | None
) -> None:
    """Link the identity to the account of the session the login began in (decision 21)."""
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        user = _session_user(s, session_id, recorded)
        if _refuse_taken(s, user.id, provider, claims):
            return
        link_identity(s, user.id, provider, claims, clock=state.clock)
        tell_linked(mail, state, user, provider, claims)


def confirm_for_session(
    state: "AppState", provider: Provider, claims: Claims, *, session_id: uuid.UUID | None, recorded: str | None
) -> None:
    """Re-authenticate the session the login began in (decision 22): the provider asked for the sign-in again
    (`auth_time` within five minutes) and the identity is the account's."""
    now = state.clock.now()
    signed_in_at = claims.auth_time
    if signed_in_at is None or not now - REAUTH_WITHIN <= signed_in_at <= now + LEEWAY:
        raise OidcRefused("oidc.failed", f"the provider's auth_time {signed_in_at} isn't within five minutes")
    with writing(state.database) as s:
        user = _session_user(s, session_id, recorded)
        identity = find_identity(s, provider.slug, provider.issuer, claims.subject)
        if identity is None or identity.user_id != user.id:
            raise OidcRefused("oidc.failed", "the provider signed in another identity than the account's")
        identity_used(s, identity.id, claims.email, clock=state.clock)
        session = s.get(SessionRow, session_id)
        if session is not None:
            session.reauthenticated_at = now


# --- the account's identities -----------------------------------------------------------------------------------------


def identities_of(s: Session, user_id: uuid.UUID) -> list[IdentityRow]:
    return list(s.scalars(select(IdentityRow).where(IdentityRow.user_id == user_id).order_by(IdentityRow.created_at)))


def sign_in_ways(s: Session, state: "AppState", user_id: uuid.UUID) -> list[str]:
    """The slugs of the enabled providers the account has an identity at, in slug order."""
    usable = {(p.slug, p.issuer) for p in all_providers(s, state) if p.enabled and not p.shadowed}
    return sorted({row.provider for row in identities_of(s, user_id) if (row.provider, row.issuer) in usable})


def unlink(s: Session, state: "AppState", user: UserRow, identity_id: uuid.UUID) -> None:
    """Remove one of the account's identities: 404 `identity.not_found` for another's or none; 409
    `identity.last_way` when the account would have no password and no identity at an enabled provider left."""
    row = s.get(IdentityRow, identity_id)
    if row is None or row.user_id != user.id:
        raise AppError(404, "identity.not_found")
    usable = {(p.slug, p.issuer) for p in all_providers(s, state) if p.enabled and not p.shadowed}
    others = [i for i in identities_of(s, user.id) if i.id != row.id and (i.provider, i.issuer) in usable]
    if user.password_hash is None and not others:
        raise AppError(409, "identity.last_way")
    s.delete(row)
    s.flush()
