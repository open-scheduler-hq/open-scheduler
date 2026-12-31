"""The app's routes for a signed-in user (M7 spec §6.2). `Identify` checked the session,
the CSRF token of a write and the organization a request names; these answer 401 `auth.required` without a
session."""

import uuid
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import invitations
from ..accounts import (
    change_password,
    check_email,
    check_name,
    email_key,
    password_changed,
    prepare_change,
    request_email_change,
)
from ..codes import VERIFY_LIFETIME, issue, link
from ..errors import AppError, field_error
from ..instance import instance
from ..oidc.linking import sign_in_ways
from ..org_settings import accepted_language, organization_settings
from ..organizations import (
    create_organization,
    delete_organization,
    member,
    member_by_email,
    memberships,
    people,
    still_owner,
)
from ..outbox import OutgoingEmail, outgoing
from ..passwords import verify_password
from ..people import link_everywhere
from ..second_factor import Proof, begin, check, claim, disable, finish, has_second_factor, regenerate
from ..sessions import clear_cookie, end_session, end_sessions, ended
from ..storage import ApiTokenRow, OrganizationRow, SessionRow, UserRow, reading, writing
from ..throttle import account_keys, code_keys, second_factor_keys
from ..tokens import create_token, revoke
from ..web import Caller
from .deps import (
    REAUTH_FOR,
    Authenticated,
    OrgMember,
    Reauthenticated,
    SignedIn,
    State,
    recently_confirmed,
    throttled,
    user_id,
)
from .schemas import (
    AcceptedOut,
    CheckEmailOut,
    CodeIn,
    ConfirmedOut,
    ConfirmIn,
    CreateOrganizationIn,
    CursorText,
    EnrollmentOut,
    MemberLookupIn,
    MemberLookupOut,
    MeOut,
    MePatchIn,
    OrganizationDeleteIn,
    OrganizationOut,
    PasswordChangeIn,
    PeopleOut,
    PersonOut,
    QueryText,
    RecoveryCodesOut,
    SessionItemOut,
    SessionOut,
    SessionsOut,
    SwitchOrganizationIn,
    TokenCreatedOut,
    TokenIn,
    TokenOut,
    TokensOut,
    TotpCodeIn,
    UserOut,
)

__all__ = ["signed_in_routes"]

signed_in_routes = APIRouter(prefix="/v1")


def _user(s: Session, caller: Caller) -> UserRow:
    found = s.get(UserRow, user_id(caller))
    if found is None:  # removed while the request ran
        raise AppError(401, "auth.required")
    return found


def _session_row(s: Session, caller: Caller) -> SessionRow:
    found = s.get(SessionRow, caller.session_id) if caller.session_id is not None else None
    if found is None:
        raise AppError(401, "auth.required")
    return found


def _user_out(user: UserRow) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        locale=user.locale,
        time_zone=user.time_zone,
        email_verified=user.email_verified_at is not None,
    )


def _me_out(user: UserRow) -> MeOut:
    return MeOut(
        **_user_out(user).model_dump(),
        created_at=user.created_at,
        totp=has_second_factor(user),
        has_password=user.password_hash is not None,
    )


def _session_out(s: Session, caller: Caller) -> SessionOut:
    user = _user(s, caller)
    row = _session_row(s, caller)
    organizations = memberships(s, user.id)
    ids = [organization.id for organization in organizations]
    current = row.organization_id if row.organization_id in ids else (ids[0] if ids else None)
    return SessionOut(
        user=_user_out(user),
        organizations=[OrganizationOut(id=o.id, name=o.name) for o in organizations],
        current_organization=current,
        csrf_token=row.csrf_token,
        instance_admin=user.instance_admin,
        totp=has_second_factor(user),
        second_factor_required=caller.second_factor_required,
        may_create_organization=user.instance_admin or instance(s).organization_creation == "everyone",
    )


# --- the session ------------------------------------------------------------------------------------------------------


@signed_in_routes.get("/session")
def get_session(state: State, caller: SignedIn) -> SessionOut:
    """The user, their organizations (oldest membership first), the current one, this session's CSRF token, whether
    they are an instance admin, and whether they may create an organization (`organization_creation`)."""
    with reading(state.database) as s:
        return _session_out(s, caller)


@signed_in_routes.put("/session/organization")
def switch_organization(body: SwitchOrganizationIn, state: State, caller: SignedIn) -> SessionOut:
    """Make an organization of the user's this session's current one: what reads without
    `X-Open-Scheduler-Organization` act in. Writes to the library's API name theirs anyway (decision 4)."""
    with writing(state.database) as s:
        if member(s, body.organization_id, user_id(caller)) is None:
            raise AppError(403, "organization.not_member")
        _session_row(s, caller).organization_id = body.organization_id
        s.flush()
        return _session_out(s, caller)


@signed_in_routes.post("/auth/logout", status_code=204)
def logout(response: Response, state: State, caller: SignedIn) -> None:
    """End this session."""
    assert caller.session_id is not None
    with writing(state.database) as s:
        end_session(s, caller.session_id)
    clear_cookie(response, state.settings)


@signed_in_routes.post("/auth/confirm")
def confirm(body: ConfirmIn, state: State, caller: SignedIn) -> ConfirmedOut:
    """Prove it's still you: the password, counted as a sign-in, and with a second factor
    its code or a recovery code, counted on the user's limits. The routes that change how one signs in then pass for
    ten minutes. An account without a password confirms through its provider (409 `reauth.needs_provider`, naming
    the providers it can use: `POST /auth/confirm/oidc/{slug}`)."""
    with reading(state.database) as s:
        user = _user(s, caller)
        ways = sign_in_ways(s, state, user.id) if user.password_hash is None else []
    if user.password_hash is None:
        raise AppError(409, "reauth.needs_provider", params={"providers": ways})
    keys = account_keys(user.email_key, caller.address)
    attempted_at = throttled(state, keys)
    if not verify_password(user.password_hash, body.password)[0]:
        raise AppError(401, "auth.invalid")
    state.throttle.succeeded(keys, attempted_at)
    second = None
    if has_second_factor(user):
        proof = Proof(code=body.code, recovery_code=body.recovery_code)
        if proof.code is None and proof.recovery_code is None:
            raise AppError(403, "second_factor.required")
        second_keys = second_factor_keys(user.id, caller.address)
        second_at = throttled(state, second_keys)
        second = (check(state.database, user.id, proof, box=state.box, clock=state.clock), second_keys, second_at)
    now = state.clock.now()
    with writing(state.database) as s:
        if second is not None:
            claim(s, second[0], clock=state.clock)
        _session_row(s, caller).reauthenticated_at = now
        s.flush()
    if second is not None:
        state.throttle.succeeded(second[1], second[2])
    return ConfirmedOut(until=now + REAUTH_FOR)


@signed_in_routes.post("/invitations/accept")
def accept_invitation(body: CodeIn, state: State, caller: SignedIn) -> AcceptedOut:
    """Join the organization an invitation is for, when this account's email is the invited one (which an emailed
    code verifies), with its groups and roles; 403 `invitation.not_allowed` when its inviter can't give them any
    more, nothing joined and the code unused."""
    keys = code_keys("invitation", caller.address)
    attempted_at = throttled(state, keys)
    with reading(state.database) as s:
        user = _user(s, caller)
        found = invitations.grants(s, body.code, user.email, clock=state.clock)
    invitations.check_grants(state, found)
    invitations.forget_leftovers(state, found.organization_id, user.id)
    given = state.scheduler.bootstrap_owner(str(found.organization_id), str(user.id)) if found.owner else None
    try:
        with writing(state.database) as s:
            membership = invitations.accept(s, body.code, _user(s, caller), clock=state.clock)
            joined = membership.organization_id
    except Exception:
        if given is not None:  # withdrawn or used since, or it broke: the role goes, but for what they held before
            invitations.take_back_owner(state, found, user.id, given)
        raise
    if found.owner:
        still_owner(state, joined, user.id)
    invitations.assign(state, found, user.id)
    state.throttle.succeeded(keys, attempted_at)
    link_everywhere(state, user.id, invited_to=found.organization_id, person_id=found.person_id)
    return AcceptedOut(organization_id=joined)


# --- the account ------------------------------------------------------------------------------------------------------


@signed_in_routes.get("/me")
def get_me(state: State, caller: Authenticated) -> MeOut:
    with reading(state.database) as s:
        return _me_out(_user(s, caller))


@signed_in_routes.patch("/me")
def patch_me(body: MePatchIn, request: Request, state: State, caller: SignedIn, background: BackgroundTasks) -> MeOut:
    """Change the name, the locale or the time zone; a field left out stays, `null` clears the locale or the zone.
    A new `email` (re-authenticated) changes nothing yet: after the answer, the address gets a code that changes it
    (or a note, when another account has it), so the answer is the same either way."""
    given = body.model_fields_set
    new_email = None
    if "email" in given and body.email is not None:
        recently_confirmed(caller, state.clock)
        new_email = check_email(body.email)
    with writing(state.database) as s:
        user = _user(s, caller)
        if "display_name" in given:
            try:
                user.display_name = check_name(body.display_name or "")
            except AppError:
                raise field_error("name.invalid", "display_name", max=100) from None
        if "locale" in given:
            user.locale = body.locale
        if "time_zone" in given:
            user.time_zone = body.time_zone
        s.flush()
        answer = _me_out(user)
    if new_email is not None:
        language = accepted_language(request.headers.get("accept-language"))
        background.add_task(request_email_change, state, user_id(caller), new_email, language)
    return answer


@signed_in_routes.post("/me/password", status_code=204)
def change_my_password(body: PasswordChangeIn, request: Request, state: State, caller: SignedIn) -> None:
    """Change the password, given the current one: the user's other sessions end, this one stays. With a second
    factor, the session must be re-authenticated too (the password alone would be one factor)."""
    if caller.totp:
        recently_confirmed(caller, state.clock)
    with reading(state.database) as s:
        key = _user(s, caller).email_key
    keys = account_keys(key, caller.address)
    attempted_at = throttled(state, keys)
    try:
        password = prepare_change(state.database, user_id(caller), body.current, body.new)
    except AppError as error:  # the rules name the body's field `new` (part C's M3)
        if error.status != 422:
            raise
        renamed = [
            {**item, "path": ["body", "new"]} if item.get("path") == ["body", "password"] else item
            for item in error.errors
        ]
        raise AppError(error.status, error.code, params=error.params, errors=renamed) from None
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        change_password(s, user_id(caller), password, keep_session_id=caller.session_id, clock=state.clock)
        language = accepted_language(request.headers.get("accept-language"))
        mail.queue(password_changed(_user(s, caller), state.settings.public_url, language))
    state.throttle.succeeded(keys, attempted_at)


@signed_in_routes.post("/me/verify-email", status_code=202)
def send_verification(request: Request, state: State, caller: SignedIn) -> CheckEmailOut:
    """Send a new verification link to an unverified account's email (at most three an hour)."""
    with outgoing(state.outbox) as mail:
        with reading(state.database) as s:
            user = _user(s, caller)
        if user.email_verified_at is not None:
            raise AppError(409, "email.verified")
        if state.throttle.allow_email(user.email_key):
            with writing(state.database) as s:
                code = issue(
                    s, "verify_email", user_id=user.id, email=user.email, lifetime=VERIFY_LIFETIME, clock=state.clock
                )
            values = {"link": link(state.settings.public_url, "verify-email", code)}
            locale = user.locale or accepted_language(request.headers.get("accept-language"))
            mail.queue(OutgoingEmail("verify_email", user.email, values, locale, to_name=user.display_name))
    return CheckEmailOut()


# --- the second factor ------------------------------------------------------------------------------------------------


@signed_in_routes.post("/me/totp")
def enroll_totp(state: State, caller: Reauthenticated) -> EnrollmentOut:
    """Set up a second factor, step one: a new secret, shown once as text, an `otpauth://` URI and a QR code; it's
    pending until `POST /me/totp/confirm`. A second call replaces it. 409 `totp.enabled` when one is on, 409
    `email.unverified` until the account's email is verified (an unverified account may not be its address's
    owner's, whom a second factor would keep from a reset)."""
    with writing(state.database) as s:
        found = begin(s, user_id(caller), box=state.box, issuer=instance(s).name)
    return EnrollmentOut(secret=found.secret, uri=found.uri, qr_svg=found.qr_svg)


@signed_in_routes.post("/me/totp/confirm")
def confirm_totp(body: TotpCodeIn, state: State, caller: Reauthenticated) -> RecoveryCodesOut:
    """Set up a second factor, step two: a code from the app turns it on, the user's other sessions and pending
    sign-ins end, and the ten recovery codes are shown, once. Wrong codes are counted on the user's limits. 409
    `email.unverified` until the account's email is verified."""
    keys = second_factor_keys(user_id(caller), caller.address)
    attempted_at = throttled(state, keys)
    codes = finish(
        state.database,
        user_id(caller),
        body.code,
        box=state.box,
        keep_session_id=caller.session_id,
        clock=state.clock,
    )
    state.throttle.succeeded(keys, attempted_at)
    return RecoveryCodesOut(recovery_codes=codes)


@signed_in_routes.delete("/me/totp", status_code=204)
def disable_totp(state: State, caller: Reauthenticated) -> None:
    """Switch the second factor off: its secret and recovery codes are gone."""
    with writing(state.database) as s:
        disable(s, user_id(caller))


@signed_in_routes.post("/me/recovery-codes")
def new_recovery_codes(state: State, caller: Reauthenticated) -> RecoveryCodesOut:
    """Ten new recovery codes in place of the old ones, shown once. 409 `totp.disabled` without a second factor."""
    with writing(state.database) as s:
        return RecoveryCodesOut(recovery_codes=regenerate(s, user_id(caller)))


# --- API tokens -------------------------------------------------------------------------------------------------------


def _token_out(row: ApiTokenRow, organization_name: str) -> TokenOut:
    return TokenOut(
        id=row.id,
        name=row.name,
        hint=row.hint,
        organization_id=row.organization_id,
        organization_name=organization_name,
        read_only=row.read_only,
        created_at=row.created_at,
        last_used_at=row.last_used_at,
        ends_at=row.ends_at,
    )


@signed_in_routes.get("/me/tokens")
def list_tokens(state: State, caller: SignedIn) -> TokensOut:
    """The user's API tokens, oldest first: their names, hints, organizations and ends, never the tokens."""
    with reading(state.database) as s:
        found = s.execute(
            select(ApiTokenRow, OrganizationRow.name)
            .join(OrganizationRow, OrganizationRow.id == ApiTokenRow.organization_id)
            .where(ApiTokenRow.user_id == user_id(caller))
            .order_by(ApiTokenRow.created_at, ApiTokenRow.id)
        ).all()
        return TokensOut(items=[_token_out(row, name) for row, name in found])


@signed_in_routes.post("/me/tokens", status_code=201)
def make_token(body: TokenIn, state: State, caller: Reauthenticated) -> TokenCreatedOut:
    """A new API token (re-authenticated), in one of the user's organizations, by default the one the request acts
    in; the answer holds the token, which nothing shows again. 403 `organization.not_member`, 422
    `token.ends_invalid` for an end past or beyond the organization's `token_max_days`, 409 `token.limit`."""
    organization_id = body.organization_id or caller.organization_id
    if organization_id is None:
        raise AppError(403, "organization.none")
    with writing(state.database) as s:
        organization = s.get(OrganizationRow, organization_id)
        if organization is None:
            raise AppError(403, "organization.not_member")
        made = create_token(
            s,
            user_id=user_id(caller),
            organization_id=organization_id,
            name=body.name,
            read_only=body.read_only,
            ends_at=body.ends_at,
            settings=organization_settings(organization),
            clock=state.clock,
        )
        return TokenCreatedOut(**_token_out(made.row, organization.name).model_dump(), token=made.token)


@signed_in_routes.delete("/me/tokens/{token_id}", status_code=204)
def revoke_token(token_id: uuid.UUID, state: State, caller: SignedIn) -> None:
    """Revoke one of the user's API tokens: it stops at once. 404 `token.not_found` for one that isn't theirs."""
    with writing(state.database) as s:
        revoke(s, user_id(caller), token_id)


@signed_in_routes.get("/me/sessions")
def list_sessions(state: State, caller: SignedIn) -> SessionsOut:
    """The user's sessions that haven't ended, oldest first: device, address, last seen, and which is this one."""
    now = state.clock.now()
    with reading(state.database) as s:
        rows = s.scalars(
            select(SessionRow)
            .where(SessionRow.user_id == user_id(caller))
            .order_by(SessionRow.created_at, SessionRow.id)
        ).all()
        items = [
            SessionItemOut(
                id=row.id,
                how=row.how,
                address=row.address,
                user_agent=row.user_agent,
                created_at=row.created_at,
                last_seen_at=row.last_seen_at,
                current=row.id == caller.session_id,
            )
            for row in rows
            if not ended(row, state.settings, now)
        ]
    return SessionsOut(items=items)


@signed_in_routes.delete("/me/sessions/{session_id}", status_code=204)
def end_one_session(session_id: uuid.UUID, response: Response, state: State, caller: SignedIn) -> None:
    """End one of the user's sessions (this one signs out)."""
    with writing(state.database) as s:
        row = s.get(SessionRow, session_id)
        if row is None or row.user_id != user_id(caller):
            raise AppError(404, "session.not_found")
        end_session(s, row.id)
    if session_id == caller.session_id:
        clear_cookie(response, state.settings)


@signed_in_routes.delete("/me/sessions", status_code=204)
def end_other_sessions(state: State, caller: SignedIn) -> None:
    """End every session of the user but this one."""
    with writing(state.database) as s:
        end_sessions(s, user_id(caller), except_id=caller.session_id, clock=state.clock)


# --- organizations ----------------------------------------------------------------------------------------------------


@signed_in_routes.post("/organizations", status_code=201)
def create_my_organization(body: CreateOrganizationIn, state: State, caller: SignedIn) -> OrganizationOut:
    """Create an organization, when the installation lets this user (`organization_creation`: instance admins by
    default): the user becomes its member and the owner of its tenant, and it becomes this session's current one."""
    with reading(state.database) as s:
        user = _user(s, caller)
        allowed = user.instance_admin or instance(s).organization_creation == "everyone"
    if not allowed:
        raise AppError(403, "organization.creation_refused")
    try:
        name = check_name(body.name)
    except AppError:
        raise field_error("name.invalid", "name", max=100) from None
    organization_id = uuid.uuid4()
    # The owner role first: a failure after it leaves a role in a tenant nobody reaches, never an organization
    # nobody can administer (decision 15).
    state.scheduler.bootstrap_owner(str(organization_id), str(user.id))
    with writing(state.database) as s:
        organization = create_organization(s, organization_id=organization_id, name=name, owner=user, clock=state.clock)
        _session_row(s, caller).organization_id = organization.id
        return OrganizationOut(id=organization.id, name=organization.name)


@signed_in_routes.delete("/organizations/{organization_id}", status_code=204)
def delete_an_organization(
    organization_id: uuid.UUID, body: OrganizationDeleteIn, state: State, caller: Reauthenticated
) -> None:
    """Delete an organization with everything in it, its library tenant included (M10 spec §3.14), naming it in
    `name` to confirm. An instance admin may delete any; the organization's owner (given its `owner` role directly)
    their own. 403 `organization.delete_refused` for anyone else, 422 `organization.name_mismatch` for another name,
    409 `organization.only` for the installation's only organization. Its members' sessions in it have none after."""
    delete_organization(state, user_id(caller), caller.instance_admin, organization_id, body.name)


@signed_in_routes.post("/organization/member-lookup")
def member_lookup(body: MemberLookupIn, state: State, caller: OrgMember) -> MemberLookupOut:
    """The enabled member of the organization the request acts in with this exact email (any case, no surrounding
    spaces): their id and name, for a member choosing a substitute; 404 for anyone else
    alike. It tells only someone who already knows the address, as the people search does; lookups are counted per
    user (`OPEN_SCHEDULER_THROTTLE_LOOKUPS`)."""
    if caller.organization_id is None:
        raise AppError(403, "organization.none")
    state.throttle.member_lookup(user_id(caller))  # its own short write, before the read
    with reading(state.database) as s:
        found = member_by_email(s, caller.organization_id, email_key(body.email))
    if found is None:
        raise AppError(404, "member.not_found")
    return MemberLookupOut(id=found.id, name=found.display_name)


@signed_in_routes.get("/organization/people")
def list_people(
    state: State,
    caller: OrgMember,
    q: Annotated[QueryText | None, Query()] = None,
    cursor: Annotated[CursorText | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> PeopleOut:
    """The members of the organization the request acts in, by name: their ids and display names (no emails), those
    whose name contains `q` (any case)."""
    if caller.organization_id is None:
        raise AppError(403, "organization.none")
    with reading(state.database) as s:
        found, following = people(s, caller.organization_id, q=q, cursor=cursor, limit=limit)
    return PeopleOut(items=[PersonOut(id=p.id, display_name=p.display_name) for p in found], next_cursor=following)
