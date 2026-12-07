"""The app's routes for a signed-in user (M7 spec §6.2; part C plan, decision 15). `Identify` checked the session,
the CSRF token of a write and the organization a request names; these answer 401 `auth.required` without a
session."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import invitations
from ..accounts import change_password, check_name, prepare_change
from ..codes import VERIFY_LIFETIME, issue, link
from ..errors import AppError, field_error
from ..instance import instance
from ..organizations import create_organization, member, memberships, people
from ..outbox import OutgoingEmail, outgoing
from ..sessions import clear_cookie, end_session, end_sessions, ended
from ..storage import SessionRow, UserRow, reading, writing
from ..throttle import account_keys, code_keys
from ..web import Caller
from .deps import SignedIn, State, throttled, user_id
from .schemas import (
    AcceptedOut,
    CheckEmailOut,
    CodeIn,
    CreateOrganizationIn,
    MeOut,
    MePatchIn,
    OrganizationOut,
    PasswordChangeIn,
    PeopleOut,
    PersonOut,
    SessionItemOut,
    SessionOut,
    SessionsOut,
    SwitchOrganizationIn,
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
    return MeOut(**_user_out(user).model_dump(), created_at=user.created_at)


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
        second_factor_required=False,  # part D
    )


# --- the session ------------------------------------------------------------------------------------------------------


@signed_in_routes.get("/session")
def get_session(state: State, caller: SignedIn) -> SessionOut:
    """The user, their organizations (oldest membership first), the current one, this session's CSRF token, and
    whether they are an instance admin."""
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


@signed_in_routes.post("/invitations/accept")
def accept_invitation(body: CodeIn, state: State, caller: SignedIn) -> AcceptedOut:
    """Join the organization an invitation is for, when this account's email is the invited one (which it verifies)."""
    keys = code_keys("invitation", caller.address)
    attempted_at = throttled(state, keys)
    with writing(state.database) as s:
        membership = invitations.accept(s, body.code, _user(s, caller), clock=state.clock)
        joined = membership.organization_id
    state.throttle.succeeded(keys, attempted_at)
    return AcceptedOut(organization_id=joined)


# --- the account ------------------------------------------------------------------------------------------------------


@signed_in_routes.get("/me")
def get_me(state: State, caller: SignedIn) -> MeOut:
    with reading(state.database) as s:
        return _me_out(_user(s, caller))


@signed_in_routes.patch("/me")
def patch_me(body: MePatchIn, state: State, caller: SignedIn) -> MeOut:
    """Change the name, the locale or the time zone; a field left out stays, `null` clears the locale or the zone."""
    given = body.model_fields_set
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
        return _me_out(user)


@signed_in_routes.post("/me/password", status_code=204)
def change_my_password(body: PasswordChangeIn, state: State, caller: SignedIn) -> None:
    """Change the password, given the current one: the user's other sessions end, this one stays."""
    with reading(state.database) as s:
        key = _user(s, caller).email_key
    keys = account_keys(key, caller.address)
    attempted_at = throttled(state, keys)
    password = prepare_change(state.database, user_id(caller), body.current, body.new)
    with writing(state.database) as s:
        change_password(s, user_id(caller), password, keep_session_id=caller.session_id, clock=state.clock)
    state.throttle.succeeded(keys, attempted_at)


@signed_in_routes.post("/me/verify-email", status_code=202)
def send_verification(state: State, caller: SignedIn) -> CheckEmailOut:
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
            mail.queue(OutgoingEmail("verify_email", user.email, values, user.locale))
    return CheckEmailOut()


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
        end_sessions(s, user_id(caller), except_id=caller.session_id)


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


@signed_in_routes.get("/organization/people")
def list_people(
    state: State,
    caller: SignedIn,
    q: Annotated[str | None, Query(max_length=100)] = None,
    cursor: Annotated[str | None, Query(max_length=100)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> PeopleOut:
    """The members of the organization the request acts in, by id: their ids and display names (no emails), those
    whose name contains `q` (any case)."""
    if caller.organization_id is None:
        raise AppError(403, "organization.none")
    with reading(state.database) as s:
        found, following = people(s, caller.organization_id, q=q, cursor=cursor, limit=limit)
    return PeopleOut(items=[PersonOut(id=p.id, display_name=p.display_name) for p in found], next_cursor=following)
