"""Who passes an organization's `require_2fa` through their providers (M7 spec §5.3): `checks_second_factor` says a
provider enforces a second factor itself. Read live on each request, never stored, so it ends at once when an admin
changes or disables the provider, or the account gains another way in."""

from collections.abc import Sequence
from typing import Final

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..storage import IdentityRow, OidcProviderRow, SessionRow, UserRow
from .providers import Provider

__all__ = ["checked_by_provider"]

_HOW: Final = "oidc:"  # a session's `how` is `oidc:<slug>` when it began at a provider


def _checking(s: Session, environment: Sequence[Provider]) -> set[tuple[str, str]]:
    """The slug and issuer of each enabled provider that checks a second factor itself: the environment's, then the
    saved ones it doesn't shadow."""
    slugs = {provider.slug for provider in environment}
    saved = s.execute(
        select(OidcProviderRow.slug, OidcProviderRow.issuer).where(
            OidcProviderRow.enabled, OidcProviderRow.checks_second_factor
        )
    )
    return {(p.slug, p.issuer) for p in environment if p.enabled and p.checks_second_factor} | {
        (slug, issuer) for slug, issuer in saved if slug not in slugs
    }


def checked_by_provider(
    s: Session, environment: Sequence[Provider], user: UserRow, session: SessionRow | None = None
) -> bool:
    """Whether a provider checks the second factor of `user`, asked with `session`, or with an API token (None). The
    account is exempt, however it asks, when it has no password, at least one identity, and every identity at an
    enabled provider that checks one. Otherwise only a session is, that such a provider began and while it still
    checks. A password's session never is: its account has a password. At most two reads, none for a password's
    session or for the token of an account with a password."""
    began = session is not None and session.second_factor_by_provider and session.how.startswith(_HOW)
    if user.password_hash is not None and not began:
        return False
    checking = _checking(s, environment)
    if session is not None and began and session.how.removeprefix(_HOW) in {slug for slug, _ in checking}:
        return True
    if user.password_hash is not None or not checking:
        return False
    rows = s.execute(select(IdentityRow.provider, IdentityRow.issuer).where(IdentityRow.user_id == user.id))
    identities = {(provider, issuer) for provider, issuer in rows}
    return bool(identities) and identities <= checking
