"""The app's routes that need no session (M7 spec §6.1; part C plan, decision 15). Each guess (a password, a code) is
counted by the throttle before it's checked, in a write of its own (decision 9); a password is verified outside any
transaction; emails go out only once the request's write committed."""

from fastapi import APIRouter, BackgroundTasks, Request, Response

from .. import invitations
from ..accounts import (
    check_email,
    check_name,
    create_user,
    email_key,
    new_password,
    prepare_reset,
    reset_password,
    user_by_email,
    verify_email,
)
from ..codes import RESET_LIFETIME, VERIFY_LIFETIME, issue, link
from ..errors import AppError
from ..instance import instance, setup_step
from ..organizations import memberships
from ..outbox import OutgoingEmail, outgoing
from ..passwords import verify_password
from ..sessions import signed_in, start_session
from ..setup import run_setup
from ..state import AppState
from ..storage import OrganizationRow, UserRow, reading, writing
from ..throttle import account_keys, code_keys
from .deps import CallerDep, State, cookie_of, throttled
from .schemas import (
    CheckEmailOut,
    CodeIn,
    EmailIn,
    InvitationOut,
    LoginIn,
    ResetIn,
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
    return StatusOut(
        setup_required=step != "done",
        instance_name=found.name,
        sign_up=found.sign_up,
        providers=[],
        smtp=False,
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
    (401 `auth.invalid`), after the same work; guesses past the limits wait (429 `throttle.wait`)."""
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
    password = new_password(body.password, address)  # the hash every answer waits for, made outside a transaction
    public_url = state.settings.public_url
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
                    mail.queue(OutgoingEmail("verify_email", user.email, values, user.locale))
                return CheckEmailOut()
        else:
            if existing.disabled_at is None and state.throttle.allow_email(existing.email_key):
                values = {"link": f"{public_url}/sign-in"}
                mail.queue(OutgoingEmail("sign_up_existing", existing.email, values, existing.locale))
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
    if email_key(address) != invitation.email_key:
        raise AppError(403, "invitation.email_mismatch")
    check_name(body.name)
    password = new_password(body.password, address)
    with writing(state.database) as s:
        user = create_user(s, email=address, name=body.name, password=password, email_verified=True, clock=state.clock)
        membership = invitations.accept(s, code, user, clock=state.clock)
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
    response.status_code = 200
    return SignedInOut.model_validate(signed_in(response, state.settings, started, clock=state.clock))


@public.post("/auth/verify-email")
def verify(body: CodeIn, state: State, caller: CallerDep) -> VerifiedOut:
    """Verify the email a code was sent to (400 `code.invalid` for one that isn't, used or ended)."""
    keys = code_keys("verify_email", caller.address)
    attempted_at = throttled(state, keys)
    with writing(state.database) as s:
        verify_email(s, body.code, clock=state.clock)
    state.throttle.succeeded(keys, attempted_at)
    return VerifiedOut()


@public.post("/auth/forgot-password", status_code=202)
def forgot_password(body: EmailIn, state: State, background: BackgroundTasks) -> CheckEmailOut:
    """Email a reset link (valid an hour) to the account's stored address, if there's an account: 202 either way.
    The answer comes first and the work after it, so its time can't tell whether the email has an account."""
    background.add_task(_send_reset_link, state, body.email)
    return CheckEmailOut()


def _send_reset_link(state: AppState, email: str) -> None:
    with outgoing(state.outbox) as mail:
        with reading(state.database) as s:
            user = user_by_email(s, email)
        if user is not None and user.disabled_at is None and state.throttle.allow_email(user.email_key):
            with writing(state.database) as s:
                code = issue(
                    s, "reset_password", user_id=user.id, email=user.email, lifetime=RESET_LIFETIME, clock=state.clock
                )
            values = {"link": link(state.settings.public_url, "reset-password", code)}
            mail.queue(OutgoingEmail("reset_password", user.email, values, user.locale))


@public.post("/auth/reset-password", response_model_exclude_none=True)
def reset(body: ResetIn, request: Request, response: Response, state: State, caller: CallerDep) -> SignedInOut:
    """Set the password with a reset code: every session of the account ends, and this one begins."""
    keys = code_keys("reset_password", caller.address)
    attempted_at = throttled(state, keys)
    password = prepare_reset(state.database, body.code, body.password, clock=state.clock)
    with writing(state.database) as s:
        user = reset_password(s, body.code, password, clock=state.clock)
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
        )
    state.throttle.succeeded(keys, attempted_at)
    return SignedInOut.model_validate(signed_in(response, state.settings, started, clock=state.clock))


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
