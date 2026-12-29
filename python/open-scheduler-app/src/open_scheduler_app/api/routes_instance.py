"""The instance admin's routes (M7 spec §6.5): the installation's settings, its
organizations (their owners and auto-join domains) and its accounts. They need a session with the instance admin
flag, and their writes a recent confirmation. They see every organization by design."""

import uuid
from typing import Annotated, Any, cast

from fastapi import APIRouter, Query
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from sqlalchemy import delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import invitations
from ..accounts import check_email, check_name
from ..admins import lock_organization
from ..ai import keep_unshared
from ..codes import INVITATION_LIFETIME, RESET_LIFETIME, issue, link
from ..errors import AppError
from ..instance import Instance, instance, store_instance
from ..mail.config import (
    DEFAULT_PORTS,
    SMTP_KEY,
    SmtpConfig,
    check_sender,
    read_saved,
    saved_value,
    smtp_config,
    smtp_problems,
)
from ..mail.plugin import send_now
from ..mail.smtp import SendFailed
from ..oidc.discovery import check_discovery
from ..oidc.providers import Provider, ProviderIn, ProviderPatchIn
from ..oidc.registry import all_providers, create_provider, delete_provider, update_provider
from ..organizations import add_owner, check_domains, create_organization, member_count, organizations_page
from ..outbox import OutgoingEmail, outgoing
from ..people import link_everywhere
from ..second_factor import has_second_factor
from ..state import AppState
from ..storage import InvitationRow, OrganizationRow, SettingRow, UserRow, reading, writing
from ..users import (
    delete_user,
    end_feed_addresses,
    find_user,
    remove_second_factor,
    set_flags,
    user_organizations,
    users_page,
)
from ..web import Caller
from .deps import InstanceAdmin, InstanceWrite, State, user_id
from .schemas import (
    CursorText,
    InstanceOrganizationCreatedOut,
    InstanceOrganizationIn,
    InstanceOrganizationOut,
    InstanceOrganizationPatchIn,
    InstanceOrganizationsOut,
    InstanceOut,
    InstancePatchIn,
    InstanceUserOut,
    InstanceUserPatchIn,
    InstanceUsersOut,
    LinkOut,
    OidcProviderOut,
    OidcProvidersOut,
    OrganizationOut,
    OwnerIn,
    OwnerOut,
    QueryText,
    SmtpIn,
    SmtpOut,
    SmtpTestOut,
)

__all__ = ["instance_routes"]

instance_routes = APIRouter(prefix="/v1", tags=["instance"])


def _no_nulls(body: Any, fields: tuple[str, ...]) -> None:
    """422 for a field given as null that can't be one: leaving it out keeps it."""
    for field in fields:
        if field in body.model_fields_set and getattr(body, field) is None:
            raise AppError(
                422, "value.required", errors=[{"code": "value.required", "path": ["body", field], "params": {}}]
            )


def _name(value: str, *path: str) -> str:
    try:
        return check_name(value)
    except AppError:
        raise AppError(
            422, "name.invalid", errors=[{"code": "name.invalid", "path": ["body", *path], "params": {"max": 100}}]
        ) from None


def _address(value: str, *path: str) -> str:
    try:
        return check_email(value)
    except AppError:
        raise AppError(
            422, "email.invalid", errors=[{"code": "email.invalid", "path": ["body", *path], "params": {}}]
        ) from None


def _user_ref(state: AppState, user_id: uuid.UUID, *path: str) -> UserRow:
    """An account a body names: 422 `user.not_found` at its place."""
    with reading(state.database) as s:
        user = s.get(UserRow, user_id)
    if user is None:
        raise AppError(
            422, "user.not_found", errors=[{"code": "user.not_found", "path": ["body", *path], "params": {}}]
        )
    return user


# --- the installation -------------------------------------------------------------------------------------------------


def _instance_out(settings: Instance) -> InstanceOut:
    return InstanceOut(
        instance_name=settings.name,
        sign_up="open" if settings.sign_up else "closed",
        organization_creation=settings.organization_creation,
    )


@instance_routes.get("/instance")
def get_instance(state: State, caller: InstanceAdmin) -> InstanceOut:
    """The installation's name, whether anyone may sign up, and who may create organizations."""
    with reading(state.database) as s:
        return _instance_out(instance(s))


@instance_routes.patch("/instance")
def patch_instance(body: InstancePatchIn, state: State, caller: InstanceWrite) -> InstanceOut:
    """Change the installation's settings; one left out stays. Open sign-up lets anyone make an account (counted per
    address); `organization_creation: everyone` lets every signed-in user create organizations."""
    _no_nulls(body, ("instance_name", "sign_up", "organization_creation"))
    name = _name(body.instance_name, "instance_name") if body.instance_name is not None else None
    closing = body.organization_creation == "instance_admins"
    if closing:
        with reading(state.database) as s:
            was_open = instance(s).organization_creation == "everyone"
        if was_open:
            keep_unshared(state, by=str(user_id(caller)))
    with writing(state.database) as s:
        current = instance(s)
        changed = Instance(
            name=name if name is not None else current.name,
            sign_up=body.sign_up == "open" if body.sign_up is not None else current.sign_up,
            organization_creation=body.organization_creation or current.organization_creation,
            was_open=current.was_open or (closing and current.organization_creation == "everyone"),
        )
        store_instance(s, changed)
    return _instance_out(changed)


# --- email -----------------------------------------------------------------------------------------------------------


def _smtp_out(config: SmtpConfig | None) -> SmtpOut:
    if config is None:
        return SmtpOut(
            source="none", host=None, port=None, security=None, username=None, password_set=False, sender=None
        )
    return SmtpOut(
        source=config.source,
        host=config.host,
        port=config.port,
        security=config.security,
        username=config.username,
        password_set=config.password is not None,
        sender=config.sender,
    )


def _not_from_the_environment(state: AppState) -> None:
    if state.settings.smtp is not None:
        raise AppError(409, "smtp.environment")


@instance_routes.get("/instance/smtp")
def get_smtp(state: State, caller: InstanceAdmin) -> SmtpOut:
    """The SMTP server the installation sends email through: the environment's settings, which win as a whole, else
    those an instance admin saved, else none. Never the password: only whether there is one."""
    return _smtp_out(state.settings.smtp or read_saved(state))


@instance_routes.put("/instance/smtp")
def put_smtp(body: SmtpIn, state: State, caller: InstanceWrite) -> SmtpOut:
    """Save the SMTP settings (409 `smtp.environment` while the environment sets them). `port` left out follows
    `security`; `password` left out keeps the saved one (with a username) while the host, the port and the username
    stay the same, else it's 422 with `value.required` at `password`: the saved one would go to another server, or be
    tried for another account (a `security` whose usual port is another one, `port` left out, changes the port too).
    Null removes it. A username with security `none` is refused unless the host is this machine: the password would
    cross the network in clear."""
    _not_from_the_environment(state)
    port = body.port if body.port is not None else DEFAULT_PORTS[body.security]
    if "password" in body.model_fields_set:
        password = body.password
    else:
        current = read_saved(state)
        password = current.password if current is not None and body.username is not None else None
        if (
            current is not None
            and password is not None
            and (current.host.lower(), current.port, current.username) != (body.host.lower(), port, body.username)
        ):
            raise AppError(
                422, "value.required", errors=[{"code": "value.required", "path": ["body", "password"], "params": {}}]
            )
    problems = smtp_problems(
        host=body.host,
        port=port,
        security=body.security,
        username=body.username,
        password=password,
        sender=body.sender,
    )
    if problems:
        errors: list[dict[str, object]] = [
            {"code": found.code, "path": ["body", field], "params": {}} for field, found in problems.items()
        ]
        raise AppError(422, "validation_failed", errors=errors)
    config = SmtpConfig(
        host=body.host,
        port=port,
        security=body.security,
        username=body.username,
        password=password,
        sender=check_sender(body.sender),
        source="saved",
    )
    sealed = state.box.seal_setting(password.encode(), SMTP_KEY, "password") if password is not None else None
    with writing(state.database) as s:
        row = s.get(SettingRow, SMTP_KEY)
        if row is None:
            s.add(SettingRow(key=SMTP_KEY, value=saved_value(config, sealed)))
        else:
            row.value = saved_value(config, sealed)
    state.saved_smtp.forget()
    return _smtp_out(config)


@instance_routes.delete("/instance/smtp", status_code=204)
def delete_smtp(state: State, caller: InstanceWrite) -> None:
    """Remove the saved SMTP settings: the installation sends no email until there are others (409
    `smtp.environment` while the environment sets them)."""
    _not_from_the_environment(state)
    with writing(state.database) as s:
        s.execute(delete(SettingRow).where(SettingRow.key == SMTP_KEY))
    state.saved_smtp.forget()


@instance_routes.post("/instance/smtp/test")
def test_smtp(state: State, caller: InstanceWrite) -> SmtpTestOut:
    """Send a test email to the calling admin, and only to them, now: 200 once the server took it, 409 `smtp.off`
    without SMTP, 502 `smtp.failed` with the server's reply (its code and first line, addresses left out) when it
    didn't, within a minute."""
    config = smtp_config(state)
    if config is None:
        raise AppError(409, "smtp.off")
    with reading(state.database) as s:
        admin = s.get(UserRow, user_id(caller))
        if admin is None:
            raise AppError(401, "auth.required")
        name = instance(s).name
    message = OutgoingEmail("smtp_test", admin.email, {}, admin.locale, to_name=admin.display_name)
    try:
        send_now(state, config, message, instance_name=name, fallback_locale=None)
    except SendFailed as failure:
        raise AppError(502, "smtp.failed", params={"reply": failure.reply}) from None
    return SmtpTestOut(to=admin.email)


# --- organizations ----------------------------------------------------------------------------------------------------


def _organization_out(row: OrganizationRow, members: int) -> InstanceOrganizationOut:
    stored: object = row.auto_join_domains
    domains = cast("list[object]", stored) if isinstance(stored, list) else []
    return InstanceOrganizationOut(
        id=row.id,
        name=row.name,
        members=members,
        auto_join_domains=[str(domain) for domain in domains],
        created_at=row.created_at,
    )


@instance_routes.get("/instance/organizations")
def list_organizations(
    state: State,
    caller: InstanceAdmin,
    q: Annotated[QueryText | None, Query()] = None,
    cursor: Annotated[CursorText | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> InstanceOrganizationsOut:
    """Every organization by id, those whose name contains `q` (any case), with its member count."""
    with reading(state.database) as s:
        found, following = organizations_page(s, q=q, cursor=cursor, limit=limit)
        items = [_organization_out(row, members) for row, members in found]
    return InstanceOrganizationsOut(items=items, next_cursor=following)


def _owner_invitation(
    s: Session, state: AppState, caller: Caller, organization: OrganizationRow, address: str, mail: Any
) -> str:
    """A new owner invitation of the organization, in place of any pending one (whose code stops); emailed, and its
    link answered: the instance admin saw the code, so accepting it verifies nothing."""
    s.execute(
        delete(InvitationRow)
        .where(
            InvitationRow.organization_id == organization.id,
            InvitationRow.owner.is_(True),
            InvitationRow.accepted_at.is_(None),
        )
        .execution_options(synchronize_session=False)
    )
    _, code = invitations.create(
        s,
        organization_id=organization.id,
        email=address,
        invited_by=caller.user_id,
        owner=True,
        handed=True,
        lifetime=INVITATION_LIFETIME,
        clock=state.clock,
    )
    found = link(state.settings.public_url, "invitation", code)
    values = {"link": found, "organization": organization.name, "invited_by": caller.display_name}
    mail.queue(OutgoingEmail("invitation", address, values, None, organization_id=organization.id))
    return found


@instance_routes.post("/instance/organizations", status_code=201, response_model_exclude_none=True)
def create_organization_for(
    body: InstanceOrganizationIn, state: State, caller: InstanceWrite
) -> InstanceOrganizationCreatedOut:
    """Create an organization with its first owner: an account (who becomes its member and the owner of its tenant)
    or an address (an owner invitation: emailed, and its link answered)."""
    name = _name(body.name, "name")
    organization_id = uuid.uuid4()
    if body.owner.user_id is not None:
        user = _user_ref(state, body.owner.user_id, "owner", "user_id")
        state.scheduler.bootstrap_owner(str(organization_id), str(user.id))  # the library's owner first, as setup
        with writing(state.database) as s:
            row = create_organization(s, organization_id=organization_id, name=name, owner=user, clock=state.clock)
            return InstanceOrganizationCreatedOut(**_organization_out(row, 1).model_dump())
    assert body.owner.email is not None
    address = _address(body.owner.email, "owner", "email")
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        row = OrganizationRow(id=organization_id, name=name, created_at=state.clock.now())
        s.add(row)
        s.flush()
        found = _owner_invitation(s, state, caller, row, address, mail)
        return InstanceOrganizationCreatedOut(**_organization_out(row, 0).model_dump(), link=found)


@instance_routes.patch("/instance/organizations/{organization_id}")
def patch_organization_for(
    organization_id: uuid.UUID, body: InstanceOrganizationPatchIn, state: State, caller: InstanceWrite
) -> InstanceOrganizationOut:
    """Rename an organization, or set its auto-join domains: verified addresses at exactly these domains join it as
    members when they sign up, with its default groups. Only instance admins set them: an organization claiming a
    mail provider's domain would otherwise pull in people who never chose it."""
    _no_nulls(body, ("name", "auto_join_domains"))
    name = _name(body.name, "name") if body.name is not None else None
    domains = check_domains(body.auto_join_domains) if body.auto_join_domains is not None else None
    with writing(state.database) as s:
        row = lock_organization(s, organization_id)
        if name is not None:
            row.name = name
        if domains is not None:
            row.auto_join_domains = domains
        s.flush()
        return _organization_out(row, member_count(s, organization_id))


@instance_routes.post("/instance/organizations/{organization_id}/owner", response_model_exclude_none=True)
def give_owner(organization_id: uuid.UUID, body: OwnerIn, state: State, caller: InstanceWrite) -> OwnerOut:
    """Give the organization an owner: an account (its leftovers there go, it becomes the tenant's owner and a
    member), or an address, whose owner invitation replaces any pending one. How an organization whose admins are
    gone gets one back."""
    with reading(state.database) as s:
        if s.get(OrganizationRow, organization_id) is None:
            raise AppError(404, "organization.not_found")
    if body.user_id is not None:
        user = _user_ref(state, body.user_id, "user_id")
        add_owner(state, organization_id, user.id)
        link_everywhere(state, user.id)
        return OwnerOut()
    assert body.email is not None
    address = _address(body.email, "email")
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        row = lock_organization(s, organization_id)
        return OwnerOut(link=_owner_invitation(s, state, caller, row, address, mail))


# --- accounts ---------------------------------------------------------------------------------------------------------


def _user_out(user: UserRow, organizations: list[OrganizationRow]) -> InstanceUserOut:
    return InstanceUserOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        email_verified=user.email_verified_at is not None,
        instance_admin=user.instance_admin,
        disabled=user.disabled_at is not None,
        totp=has_second_factor(user),
        organizations=[OrganizationOut(id=row.id, name=row.name) for row in organizations],
        created_at=user.created_at,
        last_sign_in_at=user.last_sign_in_at,
    )


def _one_user(state: AppState, user_id: uuid.UUID) -> InstanceUserOut:
    with reading(state.database) as s:
        user = find_user(s, user_id)
        return _user_out(user, user_organizations(s, [user_id])[user_id])


@instance_routes.get("/instance/users")
def list_users(
    state: State,
    caller: InstanceAdmin,
    q: Annotated[QueryText | None, Query()] = None,
    cursor: Annotated[CursorText | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> InstanceUsersOut:
    """Every account by name, those whose name or email contains `q` (any case), with its organizations."""
    with reading(state.database) as s:
        found, following = users_page(s, q=q, cursor=cursor, limit=limit)
        organizations = user_organizations(s, [user.id for user in found])
        items = [_user_out(user, organizations[user.id]) for user in found]
    return InstanceUsersOut(items=items, next_cursor=following)


@instance_routes.patch("/instance/users/{user_id}")
def patch_user(user_id: uuid.UUID, body: InstanceUserPatchIn, state: State, caller: InstanceWrite) -> InstanceUserOut:
    """Disable or enable an account (disabling ends its sessions, and its tokens and calendar feed addresses stop, for
    good), make it an instance admin or not (the last active one stays: 409 `instance.last_admin`), or set its email
    verified or not (for an installation without email; it joins nothing)."""
    _no_nulls(body, ("disabled", "instance_admin", "email_verified"))
    with writing(state.database) as s:
        set_flags(
            s,
            user_id,
            disabled=body.disabled,
            instance_admin=body.instance_admin,
            email_verified=body.email_verified,
            clock=state.clock,
        )
        if body.disabled is True:
            end_feed_addresses(state.scheduler.plugins, s, user_id)
    if body.email_verified is True or body.disabled is False:  # a verified member now: People may link them
        link_everywhere(state, user_id)
    return _one_user(state, user_id)


@instance_routes.post("/instance/users/{user_id}/reset-link")
def reset_link(user_id: uuid.UUID, state: State, caller: InstanceWrite) -> LinkOut:
    """A link that sets the account's password once, within an hour, for an installation without email: as the
    CLI's. Its holder still needs the account's second factor, unless the account's email is unverified: then the
    second factor and its identities at providers go, as with an emailed reset. It verifies nothing. 409
    `user.disabled`."""
    with writing(state.database) as s:
        user = find_user(s, user_id)
        if user.disabled_at is not None:
            raise AppError(409, "user.disabled")
        code = issue(
            s,
            "reset_password",
            user_id=user.id,
            email=user.email,
            lifetime=RESET_LIFETIME,
            clock=state.clock,
        )
    return LinkOut(link=link(state.settings.public_url, "reset-password", code))


@instance_routes.delete("/instance/users/{user_id}/second-factor", status_code=204)
def remove_users_second_factor(user_id: uuid.UUID, state: State, caller: InstanceWrite) -> None:
    """Switch off the second factor of an account whose owner lost it (spec §5.3): its secret and recovery codes go,
    its sessions end, and, when one was on, the owner is told by email."""
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        was_on = remove_second_factor(s, user_id, clock=state.clock)
        user = find_user(s, user_id)
        if was_on:
            values = {"link": f"{state.settings.public_url}/sign-in"}
            mail.queue(
                OutgoingEmail("second_factor_removed", user.email, values, user.locale, to_name=user.display_name)
            )


@instance_routes.delete("/instance/users/{user_id}", status_code=204)
def delete_account(user_id: uuid.UUID, state: State, caller: InstanceWrite) -> None:
    """Delete an account (GDPR): its memberships, groups, sessions, tokens and codes, and the library's roles of it
    in each organization; its bookings keep its id. Refused for the last instance admin (409
    `instance.last_admin`) and an organization's last admin (409 `member.last_admin`, naming the organization)."""
    delete_user(state, user_id)


# --- identity providers -----------------------------------------------------------------------------------------------


def redirect_uri(state: AppState, slug: str) -> str:
    """What the admin gives the provider as the redirect URI (M7 spec §7.1)."""
    return f"{state.settings.public_url}/api/app/v1/auth/oidc/{slug}/callback"


def _provider_out(state: AppState, provider: Provider) -> OidcProviderOut:
    return OidcProviderOut(
        id=provider.id,
        slug=provider.slug,
        name=provider.name,
        issuer=provider.issuer,
        client_id=provider.client_id,
        has_client_secret=provider.has_client_secret,
        scopes=list(provider.scopes),
        email_verified_claim=provider.email_verified_claim,
        allow_sign_up=provider.allow_sign_up,
        link_by_email=provider.link_by_email,
        checks_second_factor=provider.checks_second_factor,
        enabled=provider.enabled,
        organization_id=provider.organization_id,
        default_groups=list(provider.default_groups),
        groups_claim=provider.groups_claim,
        sync_groups=provider.sync_groups,
        email_domains=list(provider.email_domains),
        source=provider.source,
        shadowed=provider.shadowed,
        redirect_uri=redirect_uri(state, provider.slug),
    )


@instance_routes.get("/instance/oidc-providers")
def list_oidc_providers(state: State, caller: InstanceAdmin) -> OidcProvidersOut:
    """Every identity provider: the environment's (read-only) first, then the saved ones by slug; a saved one whose
    slug the environment's has is `shadowed`. Never a client secret."""
    with reading(state.database) as s:
        return OidcProvidersOut(items=[_provider_out(state, provider) for provider in all_providers(s, state)])


@instance_routes.post("/instance/oidc-providers", status_code=201)
def create_oidc_provider(body: ProviderIn, state: State, caller: InstanceWrite) -> OidcProviderOut:
    """Save an identity provider, once its discovery document (`<issuer>/.well-known/openid-configuration`) was read
    and can be used (422 `oidc.discovery_failed`, its reason in the item's params). 409 `oidc.slug_taken` for a slug
    either source has; the client secret is kept sealed and never shown."""
    with reading(state.database) as s:  # the cheap refusals first, without reaching the provider
        if any(provider.slug == body.slug for provider in all_providers(s, state)):
            raise AppError(409, "oidc.slug_taken")
    check_discovery(state, body.issuer)
    try:
        with writing(state.database) as s:
            provider = create_provider(s, state, body, clock=state.clock)
    except IntegrityError:  # saved meanwhile by another admin
        raise AppError(409, "oidc.slug_taken") from None
    return _provider_out(state, provider)


@instance_routes.patch("/instance/oidc-providers/{provider_id}")
def update_oidc_provider(
    provider_id: str, body: ProviderPatchIn, state: State, caller: InstanceWrite
) -> OidcProviderOut:
    """Change a saved provider: the fields given change, the others stay; `client_secret` null makes it a public
    client. Its slug and issuer are fixed (422 `value.fixed`): delete it and make another. 409
    `oidc.from_environment` for one of the environment's."""
    try:
        with writing(state.database) as s:
            provider = update_provider(s, state, provider_id, body, clock=state.clock)
    except ValidationError as error:
        wrong = error.errors(include_url=False, include_input=False, include_context=False)
        raise RequestValidationError([dict(item) | {"loc": ("body", *item["loc"])} for item in wrong]) from None
    return _provider_out(state, provider)


@instance_routes.delete("/instance/oidc-providers/{provider_id}", status_code=204)
def delete_oidc_provider(provider_id: str, state: State, caller: InstanceWrite) -> None:
    """Delete a saved provider: the identities people had there go (they sign in otherwise, or reset their
    password), and the groups it synced become manual ones. 409 `oidc.from_environment` for one of the
    environment's."""
    with writing(state.database) as s:
        delete_provider(s, state, provider_id)
