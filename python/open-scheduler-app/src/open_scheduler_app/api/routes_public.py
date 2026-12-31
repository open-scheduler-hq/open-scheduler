"""The app's routes that need no session (M7 spec §6.1). Each guess (a password, a code) is
counted by the throttle before it's checked, in a write of its own (decision 9); a password is verified outside any
transaction; emails go out only once the request's write committed."""

import uuid
from datetime import datetime

from fastapi import APIRouter, BackgroundTasks, Request, Response
from sqlalchemy.orm import Session

from .. import invitations
from ..accounts import (
    change_email,
    check_email,
    check_name,
    create_user,
    email_key,
    new_password,
    password_changed,
    prepare_reset,
    reset_password,
    unproven,
    user_by_email,
    verify_email,
)
from ..clock import Clock
from ..codes import RESET_LIFETIME, VERIFY_LIFETIME, consume, data_text, find, issue, link, take_attempt
from ..errors import AppError
from ..instance import instance, setup_step
from ..mail.config import smtp_config
from ..oidc.registry import all_providers
from ..org_settings import accepted_language
from ..organizations import auto_join, memberships
from ..outbox import OutgoingEmail, outgoing
from ..passwords import verify_password
from ..people import link_everywhere
from ..second_factor import Checked, Proof, check, has_second_factor
from ..sessions import (
    PENDING_TRIES,
    SecondFactorNeeded,
    clear_pending_cookie,
    pending_cookie_name,
    pending_proved_at,
    signed_in,
    start_session,
)
from ..setup import run_setup
from ..state import AppState
from ..storage import OrganizationRow, UserRow, reading, writing
from ..throttle import Key, account_keys, code_keys, second_factor_keys
from ..users import end_feed_addresses
from .deps import CallerDep, State, cookie_of, throttled
from .schemas import (
    CheckEmailOut,
    CodeIn,
    EmailIn,
    InvitationOut,
    LoginIn,
    ProviderOut,
    ResetIn,
    SecondFactorIn,
    SetupIn,
    SignedInOut,
    SignUpIn,
    StatusOut,
    VerifiedOut,
)

__all__ = ["LOCALES", "public"]

LOCALES = ["en", "de"]

public = APIRouter(prefix="/v1")


def _user_agent(request: Request) -> str | None:
    return request.headers.get("user-agent")


@public.get("/status")
def get_status(state: State) -> StatusOut:
    """What the sign-in screen needs: whether setup is still to do, the installation's name, whether people may sign
    up, the sign-in providers, whether emails go out, and the languages."""
    with reading(state.database) as s:
        found = instance(s)
        step = setup_step(s)
        providers = [
            ProviderOut(slug=provider.slug, name=provider.name)
            for provider in all_providers(s, state)
            if provider.enabled and not provider.shadowed
        ]
    return StatusOut(
        setup_required=step != "done",
        instance_name=found.name,
        sign_up=found.sign_up,
        providers=providers,
        smtp=smtp_config(state) is not None,
        locales=LOCALES,
    )


@public.post("/setup", response_model_exclude_none=True)
def first_setup(body: SetupIn, request: Request, response: Response, state: State, caller: CallerDep) -> SignedInOut:
    """Set up the installation with the code the app logged at its start (or `SETUP_CODE`): the instance admin and
    the first organization, then sign the admin in. A retry with the same code resumes an interrupted setup."""
    admin = run_setup(
        state.database,
        state.scheduler,
        body,
        address=caller.address,
        settings=state.settings,
        throttle=state.throttle,
        clock=state.clock,
    )
    state.started.setup_code = None
    with writing(state.database) as s:
        joined = memberships(s, admin)
        started = start_session(
            s,
            admin,
            how="setup",
            organization_id=joined[0].id if joined else None,
            address=caller.address,
            user_agent=_user_agent(request),
            previous=cookie_of(request, state),
            settings=state.settings,
            clock=state.clock,
        )
    return SignedInOut.model_validate(signed_in(response, state.settings, started, clock=state.clock))


@public.post("/auth/login", response_model_exclude_none=True)
def login(body: LoginIn, request: Request, response: Response, state: State, caller: CallerDep) -> SignedInOut:
    """Sign in with an email and a password. An unknown email, a wrong password and a disabled account answer alike
    (401 `auth.invalid`), after the same work; guesses past the limits wait (429 `throttle.wait`). An account with a
    second factor gets `{"status": "second_factor"}` and a pending sign-in's cookie instead of a session: then
    `POST /auth/login/second-factor`."""
    keys = account_keys(email_key(body.email), caller.address)
    attempted_at = throttled(state, keys)
    with reading(state.database) as s:
        user = user_by_email(s, body.email)
    usable = user is not None and user.disabled_at is None
    ok, rehash = verify_password(user.password_hash if user is not None and usable else None, body.password)
    if not ok or user is None:
        raise AppError(401, "auth.invalid")
    state.throttle.succeeded(keys, attempted_at)
    with writing(state.database) as s:
        if rehash is not None:
            stored = s.get(UserRow, user.id)
            if stored is not None:
                stored.password_hash = rehash
        started = start_session(
            s,
            user.id,
            how="password",
            organization_id=None,
            address=caller.address,
            user_agent=_user_agent(request),
            previous=cookie_of(request, state),
            settings=state.settings,
            clock=state.clock,
        )
    return SignedInOut.model_validate(signed_in(response, state.settings, started, clock=state.clock))


@public.post("/auth/login/second-factor", response_model_exclude_none=True)
def login_second_factor(
    body: SecondFactorIn, request: Request, response: Response, state: State, caller: CallerDep
) -> SignedInOut:
    """Finish a pending sign-in with the code the authenticator app shows, or a recovery code. Each guess takes one of
    the pending sign-in's five slots first, then counts on the user's and the address's limits; no pending sign-in, an
    ended or spent one, or a user disabled or without a second factor since, is 401 `second_factor.expired`; a wrong
    code, 403 `second_factor.invalid`."""
    pending = request.cookies.get(pending_cookie_name(state.settings))
    if not pending:
        raise AppError(401, "second_factor.expired")
    with writing(state.database) as s:
        slot = take_attempt(s, "second_factor", pending, clock=state.clock, tries=PENDING_TRIES)
        found = (
            (slot.user_id, slot.organization_id, data_text(slot, "how"), pending_proved_at(slot.data))
            if slot is not None and slot.user_id is not None
            else None
        )
    if found is None:
        raise AppError(401, "second_factor.expired")
    user_id, organization_id, how, proved_at = found
    keys = second_factor_keys(user_id, caller.address)
    attempted_at = throttled(state, keys)
    proof = Proof(code=body.code, recovery_code=body.recovery_code)
    checked = check(state.database, user_id, proof, box=state.box, clock=state.clock)
    with writing(state.database) as s:
        if consume(s, "second_factor", pending, clock=state.clock) is None:
            raise AppError(401, "second_factor.expired")
        started = start_session(
            s,
            user_id,
            how=how or "password",
            organization_id=organization_id,
            address=caller.address,
            user_agent=_user_agent(request),
            previous=cookie_of(request, state),
            settings=state.settings,
            clock=state.clock,
            proof=checked,
            proved_at=proved_at,
        )
    state.throttle.succeeded(keys, attempted_at)
    clear_pending_cookie(response, state.settings)
    return SignedInOut.model_validate(signed_in(response, state.settings, started, clock=state.clock))


@public.post(
    "/auth/sign-up",
    status_code=202,
    response_model=CheckEmailOut | SignedInOut,
    response_model_exclude_none=True,
    responses={200: {"description": "Signed in: the account came with an invitation.", "model": SignedInOut}},
)
def sign_up(
    body: SignUpIn, request: Request, response: Response, state: State, caller: CallerDep
) -> CheckEmailOut | SignedInOut:
    """Make an account. With an invitation (open or not), it's verified by the invitation, joins its organization
    and signs in (200). Without, when sign-up is open, it answers 202 `check_email` whether the email is new or
    taken: a new account gets a verification email, a taken one a note that someone tried."""
    if body.invitation is not None:
        return _sign_up_invited(body, body.invitation, request, response, state, caller)
    with reading(state.database) as s:
        if not instance(s).sign_up:
            raise AppError(403, "sign_up.closed")
    address = check_email(body.email)
    check_name(body.name)
    state.throttle.sign_up(caller.address)  # open sign-ups from one address, in a fixed window (decision 23)
    password = new_password(body.password, address)  # the hash every answer waits for, made outside a transaction
    public_url = state.settings.public_url
    language = accepted_language(request.headers.get("accept-language"))
    with outgoing(state.outbox) as mail:
        with reading(state.database) as s:
            existing = user_by_email(s, address)
        if existing is None:
            allowed = state.throttle.allow_email(email_key(address))
            try:
                with writing(state.database) as s:
                    user = create_user(s, email=address, name=body.name, password=password, clock=state.clock)
                    code = issue(
                        s,
                        "verify_email",
                        user_id=user.id,
                        email=user.email,
                        lifetime=VERIFY_LIFETIME,
                        clock=state.clock,
                    )
            except AppError as error:
                if error.code != "email.taken":  # made at the same time by another request: as a taken one
                    raise
            else:
                if allowed:
                    values = {"link": link(public_url, "verify-email", code)}
                    mail.queue(
                        OutgoingEmail(
                            "verify_email", user.email, values, user.locale or language, to_name=user.display_name
                        )
                    )
                return CheckEmailOut()
        else:
            if existing.disabled_at is None and state.throttle.allow_email(existing.email_key):
                values = {"link": f"{public_url}/sign-in"}
                mail.queue(
                    OutgoingEmail(
                        "sign_up_existing", existing.email, values, existing.locale, to_name=existing.display_name
                    )
                )
    return CheckEmailOut()


def _sign_up_invited(
    body: SignUpIn, code: str, request: Request, response: Response, state: State, caller: CallerDep
) -> SignedInOut:
    keys = code_keys("invitation", caller.address)
    attempted_at = throttled(state, keys)
    with reading(state.database) as s:
        invitation = invitations.inspect(s, code, clock=state.clock)
    if invitation is None:
        raise AppError(400, "invitation.invalid")
    state.throttle.succeeded(keys, attempted_at)
    address = check_email(body.email)
    with reading(state.database) as s:
        found = invitations.grants(s, code, address, clock=state.clock)
        if user_by_email(s, address) is not None:  # before the library makes anyone an owner
            raise AppError(409, "email.taken")
    check_name(body.name)
    password = new_password(body.password, address)
    invitations.check_grants(state, found)  # as the inviter, before the account is made (decision 19)
    user_id = uuid.uuid4()
    if found.owner:  # as setup does: the library's owner first, the app's write after (decision 20)
        state.scheduler.bootstrap_owner(str(found.organization_id), str(user_id))
    try:
        with writing(state.database) as s:
            user = create_user(s, email=address, name=body.name, password=password, user_id=user_id, clock=state.clock)
            membership = invitations.accept(s, code, user, clock=state.clock)  # verifies the email, unless handed
            started = start_session(
                s,
                user.id,
                how="invitation",
                organization_id=membership.organization_id,
                address=caller.address,
                user_agent=_user_agent(request),
                previous=cookie_of(request, state),
                settings=state.settings,
                clock=state.clock,
            )
    except AppError:
        if found.owner:  # the account wasn't made: its owner role names nobody
            invitations.forget_owner(state, found.organization_id, user_id)
        raise
    invitations.assign(state, found, user_id)
    link_everywhere(state, user_id, invited_to=found.organization_id, person_id=found.person_id)
    response.status_code = 200
    return SignedInOut.model_validate(signed_in(response, state.settings, started, clock=state.clock))


def _needs_holder(s: Session, code: str, clock: Clock) -> uuid.UUID | None:
    """The account whose holder must be signed in to use this code, as a click proves the mailbox, not the account:
    every sign-up's verification and every confirmed email change. Whoever made an account with someone else's
    address holds its password, so a click by the address's owner would hand them a verified account, which joins
    organizations (auto-join), links to a person in People (M10 spec §4.2) and is trusted for the address; the owner
    takes the account with a reset instead, then verifies. None for a code that isn't one (it's refused after)."""
    for kind in ("change_email", "verify_email"):
        found = find(s, kind, code, clock=clock)
        if found is not None and found.user_id is not None:
            return found.user_id
    return None


@public.post("/auth/verify-email")
def verify(body: CodeIn, request: Request, state: State, caller: CallerDep) -> VerifiedOut:
    """Verify the email a code was sent to (400 `code.invalid` for one that isn't, used or ended). A code sent to a
    new address (`PATCH /me {email}`) changes the account's email to it, while it's free (409 `email.taken`), and
    tells the old address. The sign-up's verification joins the organizations that claim the address's domain
    (auto-join); nothing else does. Only the account's holder may verify: a click on the link proves the mailbox, not
    the account, so a request without the account's session is 403 `verification.sign_in_required`, and the code
    stays usable for when they've signed in (the address's owner who didn't make the account resets its password
    first). A verified member is then linked to their person in People (M10 spec §4.2)."""
    keys = code_keys("verify_email", caller.address)
    attempted_at = throttled(state, keys)
    first = False
    with reading(state.database) as s:
        changing = find(s, "change_email", body.code, clock=state.clock) is not None
        holder = _needs_holder(s, body.code, state.clock)
    if holder is not None and holder != caller.user_id:
        state.throttle.succeeded(keys, attempted_at)  # the code was right
        raise AppError(403, "verification.sign_in_required")
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        if changing:
            user, old = change_email(s, body.code, clock=state.clock)
            values = {"link": f"{state.settings.public_url}/sign-in"}
            language = user.locale or accepted_language(request.headers.get("accept-language"))
            mail.queue(OutgoingEmail("email_changed", old, values, language, to_name=user.display_name))
        else:
            user, first = verify_email(s, body.code, clock=state.clock)
    state.throttle.succeeded(keys, attempted_at)
    if first and caller.user_id == user.id:  # the holder: a domain claimed since the check above joins nobody else
        auto_join(state, user.id)
    link_everywhere(state, user.id)
    return VerifiedOut()


@public.post("/auth/forgot-password", status_code=202)
def forgot_password(body: EmailIn, request: Request, state: State, background: BackgroundTasks) -> CheckEmailOut:
    """Email a reset link (valid an hour) to the account's stored address, if there's an account: 202 either way.
    The answer comes first and the work after it, so its time can't tell whether the email has an account."""
    background.add_task(_send_reset_link, state, body.email, accepted_language(request.headers.get("accept-language")))
    return CheckEmailOut()


def _send_reset_link(state: AppState, email: str, language: str | None) -> None:
    with outgoing(state.outbox) as mail:
        with reading(state.database) as s:
            user = user_by_email(s, email)
        if user is not None and user.disabled_at is None and state.throttle.allow_email(user.email_key):
            with writing(state.database) as s:
                code = issue(
                    s, "reset_password", user_id=user.id, email=user.email, lifetime=RESET_LIFETIME, clock=state.clock
                )
            values = {"link": link(state.settings.public_url, "reset-password", code)}
            locale = user.locale or language
            mail.queue(OutgoingEmail("reset_password", user.email, values, locale, to_name=user.display_name))


@public.post("/auth/reset-password", response_model_exclude_none=True)
def reset(body: ResetIn, request: Request, response: Response, state: State, caller: CallerDep) -> SignedInOut:
    """Set the password with a reset code: every session, API token and calendar feed address of the account ends, and
    this session begins. An account whose email is unverified loses its identities at providers and its second factor
    too, which isn't asked for: whoever made it may not be the address's owner, whose mailbox the code reached.
    An account with a second factor gives its code or a recovery code in the same request:
    without, 403 `second_factor.required`, the reset code left alone; each guess takes one of the reset code's five
    slots and counts on the user's limits, and a wrong one is 403 `second_factor.invalid`."""
    keys = code_keys("reset_password", caller.address)
    attempted_at = throttled(state, keys)
    password = prepare_reset(state.database, body.code, body.password, clock=state.clock)
    checked = _reset_proof(state, body, caller.address)
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        user = reset_password(s, body.code, password, clock=state.clock)
        end_feed_addresses(state.scheduler.plugins, s, user.id)
        started = start_session(
            s,
            user.id,
            how="reset",
            organization_id=None,
            address=caller.address,
            user_agent=_user_agent(request),
            previous=cookie_of(request, state),
            settings=state.settings,
            clock=state.clock,
            proof=checked[0] if checked is not None else None,
        )
        if isinstance(started, SecondFactorNeeded):  # a second factor set up since it was read: no reset without it
            raise AppError(403, "second_factor.required")
        language = accepted_language(request.headers.get("accept-language"))
        mail.queue(password_changed(user, state.settings.public_url, language))
    state.throttle.succeeded(keys, attempted_at)
    if checked is not None:
        state.throttle.succeeded(checked[1], checked[2])
    state.throttle.end_second_factor_lockout(user.id)  # whoever guessed codes knew the old password, not the new one
    return SignedInOut.model_validate(signed_in(response, state.settings, started, clock=state.clock))


def _reset_proof(state: AppState, body: ResetIn, address: str) -> tuple[Checked, list[Key], datetime] | None:
    """The second factor a reset needs, checked (with its throttle keys and when they were counted); None for an
    account without one, or whose email is unverified: its reset removes the second factor (`reset_password`). Should
    it be verified by the write, `start_session` finds the second factor still there and the reset is refused."""
    with reading(state.database) as s:
        found = find(s, "reset_password", body.code, clock=state.clock)
        user = s.get(UserRow, found.user_id) if found is not None and found.user_id is not None else None
    if user is None or not has_second_factor(user) or unproven(user):
        return None
    proof = Proof(code=body.totp_code, recovery_code=body.recovery_code)
    if proof.code is None and proof.recovery_code is None:
        raise AppError(403, "second_factor.required")
    with writing(state.database) as s:
        slot = take_attempt(s, "reset_password", body.code, clock=state.clock, tries=PENDING_TRIES)
    if slot is None:
        raise AppError(400, "code.invalid")
    keys = second_factor_keys(user.id, address, daily=False)  # the reset code proved the mailbox: no day's lockout
    attempted_at = throttled(state, keys)
    return check(state.database, user.id, proof, box=state.box, clock=state.clock), keys, attempted_at


@public.post("/invitations/inspect")
def inspect_invitation(body: CodeIn, state: State, caller: CallerDep) -> InvitationOut:
    """What an invitation is for, without using it: the organization's name, the invited email, who invited."""
    keys = code_keys("invitation", caller.address)
    attempted_at = throttled(state, keys)
    with reading(state.database) as s:
        invitation = invitations.inspect(s, body.code, clock=state.clock)
        if invitation is None:
            raise AppError(400, "invitation.invalid")
        organization = s.get(OrganizationRow, invitation.organization_id)
        inviter = s.get(UserRow, invitation.invited_by) if invitation.invited_by is not None else None
        found = InvitationOut(
            organization_name=organization.name if organization is not None else "",
            email=invitation.email,
            invited_by=inviter.display_name if inviter is not None else None,
        )
    state.throttle.succeeded(keys, attempted_at)
    return found
