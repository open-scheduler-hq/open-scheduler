"""The providers the app signs in with: the environment's, read-only, then the instance
admin's saved ones (`osa_oidc_provider`), one list. A slug is unique across both; a saved one whose slug the
environment gains is `shadowed`: listed, never used, and logged at the start. A saved provider's slug and issuer are
fixed once made, since identities and synced groups name them. Deleting one deletes its identities and turns the
groups it synced into manual ones, unless the environment has the same provider.

The saved client secret is sealed (`OIDC_CLIENT_SECRET`) and opened only to sign in (`usable_provider`)."""

import logging
import uuid
from collections.abc import Collection
from typing import TYPE_CHECKING, Final

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from ..clock import Clock
from ..errors import AppError, error_item
from ..organizations import MANUAL, check_group_ids
from ..secrets import OIDC_CLIENT_SECRET, SecretError
from ..storage import GroupRow, IdentityRow, OidcProviderRow, OrganizationRow
from .providers import NULLABLE, Provider, ProviderIn, ProviderPatchIn

if TYPE_CHECKING:
    from ..state import AppState

__all__ = [
    "ENVIRONMENT_ID",
    "all_providers",
    "create_provider",
    "delete_provider",
    "group_source",
    "provider_slugs",
    "shadowed_warnings",
    "synced",
    "update_provider",
    "usable_provider",
]

ENVIRONMENT_ID: Final = "env:"  # an environment provider's id: `env:<slug>`

_log: Final = logging.getLogger("open_scheduler_app.oidc")


def group_source(slug: str) -> str:
    """The `source` of the groups a provider syncs (decision 24)."""
    return f"oidc:{slug}"


def synced(group: GroupRow, providers: Collection[str]) -> bool:
    """Whether a provider sets the group's members: its source names one of `providers` (slugs, those that exist).
    A group of a provider that no longer exists counts as manual, without being rewritten (decision 24)."""
    prefix = group_source("")
    return group.source.startswith(prefix) and group.source[len(prefix) :] in providers


def provider_slugs(s: Session, state: "AppState") -> set[str]:
    """The slugs of the providers that exist, enabled or not, from either source."""
    return {provider.slug for provider in all_providers(s, state)}


def _of_row(row: OidcProviderRow, *, shadowed: bool, secret: str | None = None) -> Provider:
    return Provider(
        id=str(row.id),
        slug=row.slug,
        name=row.name,
        issuer=row.issuer,
        client_id=row.client_id,
        client_secret=secret,
        scopes=tuple(row.scopes),
        email_verified_claim=row.email_verified_claim,
        allow_sign_up=row.allow_sign_up,
        link_by_email=row.link_by_email,
        checks_second_factor=row.checks_second_factor,
        enabled=row.enabled,
        organization_id=row.organization_id,
        default_groups=tuple(uuid.UUID(group) for group in row.default_groups),
        groups_claim=row.groups_claim,
        sync_groups=row.sync_groups,
        source="saved",
        shadowed=shadowed,
        has_client_secret=row.client_secret is not None,
        email_domains=tuple(row.email_domains),
    )


def _environments(state: "AppState") -> dict[str, Provider]:
    return {provider.slug: provider for provider in state.settings.oidc_providers}


def all_providers(s: Session, state: "AppState") -> list[Provider]:
    """The environment's providers in its order, then the saved ones by slug; no saved secret is opened."""
    environment = _environments(state)
    rows = s.scalars(select(OidcProviderRow).order_by(OidcProviderRow.slug))
    return [*environment.values(), *(_of_row(row, shadowed=row.slug in environment) for row in rows)]


def usable_provider(s: Session, state: "AppState", slug: str) -> Provider | None:
    """The enabled, unshadowed provider of `slug`, with its client secret; None otherwise, or when its sealed secret
    can't be opened (logged)."""
    found = _environments(state).get(slug)
    if found is not None:
        return found if found.enabled else None
    row = s.scalar(select(OidcProviderRow).where(OidcProviderRow.slug == slug))
    if row is None or not row.enabled:
        return None
    secret: str | None = None
    if row.client_secret is not None:
        try:
            secret = state.box.open(row.client_secret, where=OIDC_CLIENT_SECRET, row_id=row.id).decode()
        except (SecretError, UnicodeDecodeError):
            _log.warning("the client secret of the OIDC provider %r can't be opened (the secret key changed?)", slug)
            return None
    return _of_row(row, shadowed=False, secret=secret)


def shadowed_warnings(s: Session, state: "AppState") -> list[str]:
    """One warning per saved provider the environment's of the same slug shadows."""
    return [
        f"the saved OIDC provider {provider.slug!r} is shadowed by OPEN_SCHEDULER_OIDC_PROVIDERS's of that slug: "
        "it isn't used; delete it or give it another slug"
        for provider in all_providers(s, state)
        if provider.shadowed
    ]


def _check_organization(s: Session, state: "AppState", given: ProviderIn) -> None:
    """`organization_id` names an organization, and `default_groups` its manual groups (as its own settings): 422
    `organization.not_found`, `group.not_found`, `group.synced` or `value.duplicate` at the field."""
    if given.organization_id is None:
        return
    if s.get(OrganizationRow, given.organization_id) is None:
        raise AppError(
            422, "organization.not_found", errors=[error_item("organization.not_found", ["body", "organization_id"])]
        )
    groups = check_group_ids(s, given.organization_id, list(given.default_groups), "default_groups")
    slugs = provider_slugs(s, state)
    for position, group in enumerate(groups):
        if synced(group, slugs):
            raise AppError(
                422, "group.synced", errors=[error_item("group.synced", ["body", "default_groups", position])]
            )


def _seal(state: "AppState", secret: str | None, row_id: uuid.UUID) -> str | None:
    return None if secret is None else state.box.seal(secret.encode(), where=OIDC_CLIENT_SECRET, row_id=row_id)


def _slug_free(s: Session, state: "AppState", slug: str) -> None:
    taken = s.scalar(select(OidcProviderRow.id).where(OidcProviderRow.slug == slug))
    if slug in _environments(state) or taken is not None:
        raise AppError(409, "oidc.slug_taken")


def create_provider(s: Session, state: "AppState", body: ProviderIn, *, clock: Clock) -> Provider:
    """A saved provider (its discovery checked by the caller, outside the transaction): 409 `oidc.slug_taken` for a
    slug either source has; 422 for an organization or groups it can't use."""
    _slug_free(s, state, body.slug)
    _check_organization(s, state, body)
    now = clock.now()
    row_id = uuid.uuid4()
    row = OidcProviderRow(
        id=row_id,
        slug=body.slug,
        name=body.name,
        issuer=body.issuer,
        client_id=body.client_id,
        client_secret=_seal(state, body.client_secret, row_id),
        scopes=list(body.scopes),
        email_verified_claim=body.email_verified_claim,
        allow_sign_up=body.allow_sign_up,
        link_by_email=body.link_by_email,
        checks_second_factor=body.checks_second_factor,
        enabled=body.enabled,
        organization_id=body.organization_id,
        default_groups=[str(group) for group in body.default_groups],
        groups_claim=body.groups_claim,
        sync_groups=body.sync_groups,
        email_domains=list(body.email_domains),
        created_at=now,
        updated_at=now,
    )
    s.add(row)
    s.flush()
    return _of_row(row, shadowed=False)


def _row(s: Session, state: "AppState", provider_id: str) -> OidcProviderRow:
    """The saved provider `provider_id` names, locked: 409 `oidc.from_environment` for one of the environment's, 404
    `oidc.not_found` for none."""
    if provider_id.startswith(ENVIRONMENT_ID):
        if provider_id.removeprefix(ENVIRONMENT_ID) in _environments(state):
            raise AppError(409, "oidc.from_environment")
        raise AppError(404, "oidc.not_found")
    try:
        row_id = uuid.UUID(provider_id)
    except ValueError:
        raise AppError(404, "oidc.not_found") from None
    row = s.scalar(select(OidcProviderRow).where(OidcProviderRow.id == row_id).with_for_update())
    if row is None:
        raise AppError(404, "oidc.not_found")
    return row


def update_provider(
    s: Session, state: "AppState", provider_id: str, body: ProviderPatchIn, *, clock: Clock
) -> Provider:
    """Change a saved provider: 422 `value.fixed` for another slug or issuer, `value.required` for a null that can't
    be; pydantic's `ValidationError` (locations in the body) when the result isn't a provider."""
    row = _row(s, state, provider_id)
    given = body.model_fields_set
    for field in ("slug", "issuer"):
        if field in given and getattr(body, field) != getattr(row, field):
            raise AppError(422, "value.fixed", errors=[error_item("value.fixed", ["body", field])])
    for field in sorted(given - NULLABLE):
        if getattr(body, field) is None:
            raise AppError(422, "value.required", errors=[error_item("value.required", ["body", field])])
    current = _of_row(row, shadowed=False)
    merged = {
        "slug": row.slug,
        "name": current.name,
        "issuer": row.issuer,
        "client_id": current.client_id,
        "scopes": list(current.scopes),
        "email_verified_claim": current.email_verified_claim,
        "allow_sign_up": current.allow_sign_up,
        "link_by_email": current.link_by_email,
        "checks_second_factor": current.checks_second_factor,
        "enabled": current.enabled,
        "organization_id": current.organization_id,
        "default_groups": list(current.default_groups),
        "groups_claim": current.groups_claim,
        "sync_groups": current.sync_groups,
        "email_domains": list(current.email_domains),
    } | {field: getattr(body, field) for field in given if field != "client_secret"}
    result = ProviderIn.model_validate(merged)  # ValidationError: the caller's 422
    if {"organization_id", "default_groups"} & given:
        _check_organization(s, state, result)
    row.name = result.name
    row.client_id = result.client_id
    row.scopes = list(result.scopes)
    row.email_verified_claim = result.email_verified_claim
    row.allow_sign_up = result.allow_sign_up
    row.link_by_email = result.link_by_email
    row.checks_second_factor = result.checks_second_factor
    row.enabled = result.enabled
    row.organization_id = result.organization_id
    row.default_groups = [str(group) for group in result.default_groups]
    row.groups_claim = result.groups_claim
    row.sync_groups = result.sync_groups
    row.email_domains = list(result.email_domains)
    if "client_secret" in given:
        row.client_secret = _seal(state, body.client_secret, row.id)
    row.updated_at = clock.now()
    s.flush()
    return _of_row(row, shadowed=row.slug in _environments(state))


def delete_provider(s: Session, state: "AppState", provider_id: str) -> None:
    """Delete a saved provider, its identities and its hold on the groups it synced; both stay when the environment
    has a provider of the same slug (and, for identities, issuer)."""
    row = _row(s, state, provider_id)
    twin = _environments(state).get(row.slug)
    if twin is None or twin.issuer != row.issuer:
        s.execute(delete(IdentityRow).where(IdentityRow.provider == row.slug, IdentityRow.issuer == row.issuer))
    if twin is None:
        s.execute(update(GroupRow).where(GroupRow.source == group_source(row.slug)).values(source=MANUAL))
    s.delete(row)
    s.flush()
