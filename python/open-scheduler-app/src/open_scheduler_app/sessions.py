"""Sessions (M7 spec §5.1; part C plan, decision 6). This module alone makes session rows and sets the cookie: every
route that signs someone in calls `start_session`, then `signed_in`.

A session's id is 32 random bytes, base64url in the cookie, stored as its SHA-256 hash. Its CSRF token is stored as
given: it's no credential alone, and the web app reads it back. A session ends `SESSION_IDLE` after it was last
seen or `SESSION_MAX` after it began, whichever is first.

A user with a second factor (part D) gets no session from a password alone: `start_session` then makes a pending
sign-in, a one-time code of kind `second_factor` carried in a cookie of its own, and starts the session only when
it's given a proof checked for that user, which it uses up in the same write."""

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal, cast

from sqlalchemy import CursorResult, delete, select, update
from sqlalchemy.orm import Session
from starlette.responses import Response

from open_scheduler.storage import Database

from . import codes
from .clock import Clock
from .errors import AppError
from .settings import AppSettings
from .storage import SessionRow, UserRow, writing

if TYPE_CHECKING:
    from .second_factor import Checked

__all__ = [
    "LINK_LIFETIME",
    "LOGIN_LIFETIME",
    "PENDING_LIFETIME",
    "PENDING_TRIES",
    "SecondFactorNeeded",
    "SessionStarted",
    "clear_cookie",
    "clear_link_cookie",
    "clear_login_cookie",
    "clear_pending_cookie",
    "cookie_name",
    "end_session",
    "end_sessions",
    "ended",
    "find_session",
    "link_cookie_name",
    "login_cookie_name",
    "lookup",
    "pending_cookie_name",
    "pending_proved_at",
    "seen",
    "set_cookie",
    "set_link_cookie",
    "set_login_cookie",
    "signed_in",
    "start_session",
]

SEEN_EVERY: Final = timedelta(minutes=1)
PENDING_LIFETIME: Final = timedelta(minutes=5)  # a pending sign-in waits this long for the second factor
PENDING_TRIES: Final = 5  # and takes at most this many guesses
LOGIN_LIFETIME: Final = timedelta(minutes=10)  # a provider login's record and cookie (part E plan, decision 17)
LINK_LIFETIME: Final = timedelta(minutes=10)  # a link waiting for the account's proof (part E plan, decision 20)
_ADDRESS: Final = 64
_USER_AGENT: Final = 256


@dataclass(frozen=True, repr=False)
class SessionStarted:
    """A new session: the cookie's value and the CSRF token, given once."""

    session_id: str
    csrf_token: str
    ends_at: datetime
    row_id: uuid.UUID

    def __repr__(self) -> str:
        return f"SessionStarted(row_id={self.row_id}, ends_at={self.ends_at.isoformat()})"


@dataclass(frozen=True, repr=False)
class SecondFactorNeeded:
    """The password was right, and the user has a second factor to give first (part D): the pending sign-in's code,
    for its cookie."""

    pending_code: str

    def __repr__(self) -> str:
        return "SecondFactorNeeded(...)"


def _hashed(session_id: str) -> str:
    return hashlib.sha256(session_id.encode()).hexdigest()


def start_session(
    s: Session,
    user_id: uuid.UUID,
    *,
    how: str,
    organization_id: uuid.UUID | None,
    address: str | None,
    user_agent: str | None,
    settings: AppSettings,
    clock: Clock,
    previous: str | None = None,
    proof: "Checked | None" = None,
    provider_checked: bool = False,
    proved_at: "datetime | Literal['now'] | None" = "now",
) -> SessionStarted | SecondFactorNeeded:
    """Sign the user in: always a new session (no fixation); `previous`, the cookie the request came with, ends.

    A user with a second factor needs `proof`, checked for them (`second_factor.check`) and claimed here: without one,
    the answer is a pending sign-in (`SecondFactorNeeded`), and `previous` stays until the second factor passes. A
    proof claimed meanwhile is 403 `second_factor.invalid`; one for a user who has since lost their second factor or
    been disabled, 401 `second_factor.expired`. A proof for another user is a programming error (ValueError). Every
    session counts as a proof of who's there (`reauthenticated_at`), and notes the user's last sign-in.
    `provider_checked` (part E plan, decision 23): an identity provider that enforces a second factor signed them
    in, so no code is asked, and the session counts as having passed one (`second_factor_by_provider`).
    `proved_at`: when the user last proved who they are, for a recent confirmation (`reauthenticated_at`): now (a
    password), or for a sign-in through a provider its `auth_time`, None when it didn't say (review I2); a pending
    sign-in keeps it until its code passes."""
    from .second_factor import claim, has_second_factor  # it ends sessions itself: imported here, not at the top

    if proof is not None and proof.user_id != user_id:
        raise ValueError("a proof of another user's second factor")
    # Locked (FOR NO KEY UPDATE on PostgreSQL): an enrolment finishing meanwhile waits, then ends this session, so a
    # sign-in that read the user just before can't keep a session without a second factor (review of M7 part D, M2).
    # Loaded again (`populate_existing`): the OIDC, rehash and reset sign-ins read the user earlier in this write.
    user = s.get(UserRow, user_id, with_for_update={"key_share": True}, populate_existing=True)
    if user is None:
        raise ValueError(f"no user {user_id}")
    if has_second_factor(user):
        if proof is not None:
            claim(s, proof, clock=clock)
        elif not provider_checked:
            pending = codes.issue(
                s,
                "second_factor",
                user_id=user_id,
                organization_id=organization_id,
                data={"how": how} if proved_at == "now" else {"how": how, "proved_at": _iso(proved_at)},
                lifetime=PENDING_LIFETIME,
                clock=clock,
            )
            return SecondFactorNeeded(pending_code=pending)
    elif proof is not None:
        raise AppError(401, "second_factor.expired")
    if previous:
        s.execute(delete(SessionRow).where(SessionRow.id_hash == _hashed(previous)))
    session_id = secrets.token_urlsafe(32)
    now = clock.now()
    user.last_sign_in_at = now
    user.last_sign_in_how = how
    row = SessionRow(
        id=uuid.uuid4(),
        id_hash=_hashed(session_id),
        user_id=user_id,
        organization_id=organization_id,
        how=how,
        csrf_token=secrets.token_urlsafe(32),
        address=(address or "")[:_ADDRESS],
        user_agent=(user_agent or "")[:_USER_AGENT],
        created_at=now,
        last_seen_at=now,
        ends_at=now + settings.session_max,
        reauthenticated_at=now if proved_at == "now" else proved_at,
        second_factor_by_provider=provider_checked,
    )
    s.add(row)
    s.flush()
    return SessionStarted(session_id=session_id, csrf_token=row.csrf_token, ends_at=row.ends_at, row_id=row.id)


def _iso(moment: datetime | None) -> str | None:
    return moment.isoformat() if moment is not None else None


def pending_proved_at(data: object) -> "datetime | Literal['now'] | None":
    """A pending sign-in's `proved_at` (`start_session`), from its code's data: now unless a provider began it."""
    found = cast("dict[str, object]", data) if isinstance(data, dict) else {}
    if "proved_at" not in found:
        return "now"
    value = found["proved_at"]
    if not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def lookup(s: Session, session_id: str) -> SessionRow | None:
    """The session row of a cookie's value, ended or not."""
    return s.scalar(select(SessionRow).where(SessionRow.id_hash == _hashed(session_id)))


def ended(row: SessionRow, settings: AppSettings, now: datetime) -> bool:
    return now >= row.ends_at or now >= row.last_seen_at + settings.session_idle


def find_session(s: Session, session_id: str, *, settings: AppSettings, clock: Clock) -> SessionRow | None:
    """The session of a cookie's value, while it lasts."""
    row = lookup(s, session_id)
    return row if row is not None and not ended(row, settings, clock.now()) else None


def seen(database: Database, row: SessionRow, *, clock: Clock) -> int:
    """Note the session was used now, at most once a minute; how many rows were written (0 or 1)."""
    now = clock.now()
    if now - row.last_seen_at < SEEN_EVERY:
        return 0
    with writing(database) as s:
        result = s.execute(
            update(SessionRow)
            .where(SessionRow.id == row.id, SessionRow.last_seen_at <= now - SEEN_EVERY)
            .values(last_seen_at=now)
            .execution_options(synchronize_session=False)
        )
        return cast("CursorResult[Any]", result).rowcount


def end_session(s: Session, row_id: uuid.UUID) -> None:
    s.execute(delete(SessionRow).where(SessionRow.id == row_id).execution_options(synchronize_session=False))


def end_sessions(s: Session, user_id: uuid.UUID, *, except_id: uuid.UUID | None = None, clock: Clock) -> int:
    """End the user's sessions, but `except_id`; how many ended. Their pending sign-ins, email changes, links waiting
    for the account's proof and provider logins started from a session stop too (part D plan, decision 10; part E
    plan, decision 20): one asked by someone who knew the old password can't finish after the owner took the account
    back."""
    codes.invalidate(s, user_id, "second_factor", "change_email", "oidc_link", "oidc_login", clock=clock)
    statement = delete(SessionRow).where(SessionRow.user_id == user_id)
    if except_id is not None:
        statement = statement.where(SessionRow.id != except_id)
    result = s.execute(statement.execution_options(synchronize_session=False))
    return cast("CursorResult[Any]", result).rowcount


# --- the cookie -------------------------------------------------------------------------------------------------------


def cookie_name(settings: AppSettings) -> str:
    """`__Host-os_session` over https (the browser then insists on `Secure`, `Path=/` and no domain), else
    `os_session`."""
    return "__Host-os_session" if settings.https else "os_session"


def set_cookie(response: Response, settings: AppSettings, started: SessionStarted, *, clock: Clock) -> None:
    max_age = max(0, int((started.ends_at - clock.now()).total_seconds()))
    response.set_cookie(
        cookie_name(settings),
        started.session_id,
        max_age=max_age,
        path="/",
        secure=settings.https,
        httponly=True,
        samesite="lax",
    )


def clear_cookie(response: Response, settings: AppSettings) -> None:
    response.delete_cookie(cookie_name(settings), path="/", secure=settings.https, httponly=True, samesite="lax")


def pending_cookie_name(settings: AppSettings) -> str:
    """The pending sign-in's cookie (part D plan, decision 6): `__Host-os_pending` over https, else `os_pending`."""
    return "__Host-os_pending" if settings.https else "os_pending"


def clear_pending_cookie(response: Response, settings: AppSettings) -> None:
    response.delete_cookie(
        pending_cookie_name(settings), path="/", secure=settings.https, httponly=True, samesite="strict"
    )


def signed_in(
    response: Response, settings: AppSettings, result: SessionStarted | SecondFactorNeeded, *, clock: Clock
) -> dict[str, str]:
    """The answer of a route that signed someone in: the cookie and the CSRF token, or (part D) the request for the
    second factor, with the pending sign-in's cookie alone: strict, so no other site's page sends it."""
    if isinstance(result, SecondFactorNeeded):
        response.set_cookie(
            pending_cookie_name(settings),
            result.pending_code,
            max_age=int(PENDING_LIFETIME.total_seconds()),
            path="/",
            secure=settings.https,
            httponly=True,
            samesite="strict",
        )
        return {"status": "second_factor"}
    set_cookie(response, settings, result, clock=clock)
    return {"status": "signed_in", "csrf_token": result.csrf_token}


def login_cookie_name(settings: AppSettings) -> str:
    """A provider login's cookie (part E plan, decision 17): `__Host-os_oidc` over https, else `os_oidc`."""
    return "__Host-os_oidc" if settings.https else "os_oidc"


def set_login_cookie(response: Response, settings: AppSettings, record_id: uuid.UUID) -> None:
    """The login record's id, `SameSite=Lax`: the provider's redirect back is a cross-site navigation."""
    response.set_cookie(
        login_cookie_name(settings),
        str(record_id),
        max_age=int(LOGIN_LIFETIME.total_seconds()),
        path="/",
        secure=settings.https,
        httponly=True,
        samesite="lax",
    )


def clear_login_cookie(response: Response, settings: AppSettings) -> None:
    response.delete_cookie(login_cookie_name(settings), path="/", secure=settings.https, httponly=True, samesite="lax")


def link_cookie_name(settings: AppSettings) -> str:
    """A link waiting for the account's proof (part E plan, decision 20): `__Host-os_link` over https, else
    `os_link`."""
    return "__Host-os_link" if settings.https else "os_link"


def set_link_cookie(response: Response, settings: AppSettings, code: str) -> None:
    """The pending link's code, strict as the pending sign-in's: only the app's own page sends it back."""
    response.set_cookie(
        link_cookie_name(settings),
        code,
        max_age=int(LINK_LIFETIME.total_seconds()),
        path="/",
        secure=settings.https,
        httponly=True,
        samesite="strict",
    )


def clear_link_cookie(response: Response, settings: AppSettings) -> None:
    response.delete_cookie(
        link_cookie_name(settings), path="/", secure=settings.https, httponly=True, samesite="strict"
    )
