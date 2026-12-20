"""Accounts' identities at providers (M7 spec §7.3): one person per (provider slug,
issuer, `sub`), one identity per account at a provider and issuer.

Resolving a sign-in, in this order, so the answers tell nobody which emails have accounts (decision 19): a known
identity is its account; an email missing or unverified is `oidc.email_unverified`, whether or not an account has it;
a verified email of an account links (`link_by_email` only, never an instance admin's, never an account whose own
email is unverified, at once only when the account has neither a password nor a second factor); a verified email of
no account makes one when an invitation is for it, the provider is open to sign-ups or an organization auto-joins its
domain. Everything else is `oidc.not_allowed`."""

import logging
import uuid
from dataclasses import dataclass
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..accounts import create_user, email_key, user_by_email
from ..clock import Clock
from ..errors import AppError
from ..invitations import Grants, accept_by_email, assign, check_grants, forget_owner, grants_of, pending_invitations
from ..org_settings import LANGUAGES
from ..organizations import auto_join, claimed_by, join_organization
from ..people import link_everywhere
from ..second_factor import has_second_factor
from ..storage import IdentityRow, UserRow, reading, writing
from .client import Claims
from .errors import OidcRefused
from .providers import Provider

if TYPE_CHECKING:
    from ..state import AppState

__all__ = [
    "NewAccount",
    "PendingLink",
    "Resolved",
    "SignIn",
    "create_account",
    "find_identity",
    "has_identity_at",
    "identity_used",
    "link_identity",
    "resolve",
]

_log = logging.getLogger(__name__)


@dataclass(frozen=True)
class SignIn:
    """An account to sign in: through its identity, or (`identity_id` None) one whose identity is linked now."""

    user_id: uuid.UUID
    identity_id: uuid.UUID | None


@dataclass(frozen=True)
class PendingLink:
    """An account the identity links to once its owner proves it (decision 20)."""

    user_id: uuid.UUID


@dataclass(frozen=True)
class NewAccount:
    """An account to make, with the invitations for its email."""

    invitations: tuple[uuid.UUID, ...]


Resolved = SignIn | PendingLink | NewAccount


def find_identity(s: Session, provider: str, issuer: str, subject: str) -> IdentityRow | None:
    return s.scalar(
        select(IdentityRow).where(
            IdentityRow.provider == provider, IdentityRow.issuer == issuer, IdentityRow.subject == subject
        )
    )


def identity_used(s: Session, identity_id: uuid.UUID, email: str | None, *, clock: Clock) -> None:
    """Note a sign-in with the identity: the provider's email as last seen, never the account's."""
    row = s.get(IdentityRow, identity_id)
    if row is not None:
        row.email = email
        row.last_used_at = clock.now()


def link_identity(s: Session, user_id: uuid.UUID, provider: Provider, claims: Claims, *, clock: Clock) -> IdentityRow:
    """A new identity of the account; the unique keys refuse one taken meanwhile (`IntegrityError`)."""
    now = clock.now()
    row = IdentityRow(
        id=uuid.uuid4(),
        user_id=user_id,
        provider=provider.slug,
        issuer=provider.issuer,
        subject=claims.subject,
        email=claims.email,
        created_at=now,
        last_used_at=now,
    )
    s.add(row)
    s.flush()
    return row


def has_identity_at(s: Session, user_id: uuid.UUID, provider: Provider) -> bool:
    """Whether the account has an identity at the provider and its issuer."""
    return (
        s.scalar(
            select(IdentityRow.id).where(
                IdentityRow.user_id == user_id,
                IdentityRow.provider == provider.slug,
                IdentityRow.issuer == provider.issuer,
            )
        )
        is not None
    )


def _by_email(s: Session, provider: Provider, claims: Claims, user: UserRow) -> SignIn | PendingLink:
    """A verified email of an account (decision 19)."""
    if not provider.link_by_email:
        raise OidcRefused("oidc.not_allowed", f"{provider.slug!r} doesn't link by email, and the email has an account")
    if user.instance_admin:
        raise OidcRefused("oidc.link_from_settings", "the email is an instance admin's: they link from their settings")
    if user.email_verified_at is None:
        raise OidcRefused("oidc.not_allowed", "the account's own email isn't verified: it may not be its owner's")
    if user.disabled_at is not None:
        raise OidcRefused("user.disabled", "the account of the email is disabled")
    if has_identity_at(s, user.id, provider):  # another `sub` there: the provider gave the email to someone else
        raise OidcRefused("oidc.not_allowed", f"the account has another identity at {provider.slug!r}")
    if user.password_hash is not None or has_second_factor(user):
        return PendingLink(user.id)
    return SignIn(user.id, None)


def resolve(state: "AppState", provider: Provider, claims: Claims) -> Resolved:
    """What a sign-in with these claims is (decision 19), read with no write open; `OidcRefused` for a refusal."""
    with reading(state.database) as s:
        identity = find_identity(s, provider.slug, provider.issuer, claims.subject)
        if identity is not None:
            user = s.get(UserRow, identity.user_id)
            if user is None or user.disabled_at is not None:
                raise OidcRefused("user.disabled", f"the account of the identity {claims.subject!r} is disabled")
            return SignIn(user.id, identity.id)
        if claims.email is None or not claims.email_verified:
            raise OidcRefused("oidc.email_unverified", "the provider gave no verified email")
        user = user_by_email(s, claims.email)
        if user is not None:
            return _by_email(s, provider, claims, user)
        invited = pending_invitations(s, email_key(claims.email), clock=state.clock)
        if invited or provider.allow_sign_up or claimed_by(s, claims.email):
            return NewAccount(tuple(invitation.id for invitation in invited))
    raise OidcRefused("oidc.not_allowed", f"no account, invitation or open sign-up for the email at {provider.slug!r}")


def _language(locale: str | None) -> str | None:
    primary = (locale or "").replace("_", "-").partition("-")[0].lower()
    return primary if primary in LANGUAGES else None


def _accepted(state: "AppState", plan: NewAccount) -> list[Grants]:
    """The invitations whose inviters may still give what they give (part D's `check_grants`), with no write open;
    the others are skipped and logged."""
    usable: list[Grants] = []
    for invitation_id in plan.invitations:
        with reading(state.database) as s:
            found = grants_of(s, invitation_id, clock=state.clock)
        if found is None:
            continue
        try:
            check_grants(state, found)
        except AppError as error:
            _log.warning("invitation %s skipped at a sign-up through a provider: %s", invitation_id, error.code)
            continue
        usable.append(found)
    return usable


def create_account(state: "AppState", provider: Provider, claims: Claims, plan: NewAccount) -> SignIn:
    """Make the account a verified email of no account stands for (decision 19): no password, its email verified,
    its identity at the provider. It joins each invitation's organization through part D's acceptance (the owner
    invitation's role first; the roles after the commit), the organizations auto-joining its domain, and the
    provider's organization, with the provider's default groups, else that organization's, when the provider is open
    to sign-ups or that organization invited it (not when another organization did). `OidcRefused`
    `oidc.failed` when another request made an account of that email (or that identity) meanwhile."""
    if claims.email is None:
        raise ValueError("an account needs the provider's verified email")
    usable = _accepted(state, plan)
    user_id = uuid.uuid4()
    owners = [grants.organization_id for grants in usable if grants.owner]
    for organization_id in owners:  # as part D's sign-up: the library's owner first, the app's write after
        state.scheduler.bootstrap_owner(str(organization_id), str(user_id))
    joined: list[Grants] = []
    try:
        with writing(state.database) as s:
            name = claims.name or claims.email.partition("@")[0]
            user = create_user(
                s, email=claims.email, name=name, password=None, email_verified=True, user_id=user_id, clock=state.clock
            )
            user.locale = _language(claims.locale)
            identity = link_identity(s, user.id, provider, claims, clock=state.clock)
            for grants in usable:
                if accept_by_email(s, grants.invitation_id, user, clock=state.clock) is None:
                    _log.warning("invitation %s was used or withdrawn meanwhile", grants.invitation_id)
                    continue
                joined.append(grants)
            home = provider.organization_id
            # The provider's organization takes in whom the provider admits on its own (allow_sign_up), or whom that
            # organization invited: never someone another organization invited.
            if home is not None and (provider.allow_sign_up or any(g.organization_id == home for g in joined)):
                join_organization(s, home, user.id, provider.default_groups, clock=state.clock)
            identity_id = identity.id
    except (AppError, IntegrityError) as error:
        for organization_id in owners:  # the account wasn't made: its owner roles name nobody
            forget_owner(state, organization_id, user_id)
        reason = error.code if isinstance(error, AppError) else "a unique key"
        raise OidcRefused("oidc.failed", f"the account couldn't be made ({reason}): another request made it?") from None
    for grants in usable:
        if grants.owner and grants not in joined:
            forget_owner(state, grants.organization_id, user_id)
    for grants in joined:
        assign(state, grants, user_id)
    auto_join(state, user_id)
    link_everywhere(state, user_id)
    return SignIn(user_id, identity_id)
