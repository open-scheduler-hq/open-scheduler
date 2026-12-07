"""Sessions (M7 spec §5.1; part C plan, decision 6). This module alone makes session rows and sets the cookie: every
route that signs someone in calls `start_session`, then `signed_in`.

A session's id is 32 random bytes, base64url in the cookie, stored as its SHA-256 hash. Its CSRF token is stored as
given: it's no credential alone, and the web app reads it back. A session ends `SESSION_IDLE` after it was last
seen or `SESSION_MAX` after it began, whichever is first."""

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, cast

from sqlalchemy import CursorResult, delete, select, update
from sqlalchemy.orm import Session
from starlette.responses import Response

from open_scheduler.storage import Database

from .clock import Clock
from .settings import AppSettings
from .storage import SessionRow, writing

__all__ = [
    "SecondFactorNeeded",
    "SessionStarted",
    "clear_cookie",
    "cookie_name",
    "end_session",
    "end_sessions",
    "ended",
    "find_session",
    "lookup",
    "seen",
    "set_cookie",
    "signed_in",
    "start_session",
]

SEEN_EVERY: Final = timedelta(minutes=1)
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
    """The password was right, and the user has a second factor to give first (part D)."""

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
) -> SessionStarted | SecondFactorNeeded:
    """Sign the user in: always a new session (no fixation); `previous`, the cookie the request came with, ends."""
    if previous:
        s.execute(delete(SessionRow).where(SessionRow.id_hash == _hashed(previous)))
    session_id = secrets.token_urlsafe(32)
    now = clock.now()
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
        reauthenticated_at=now,
    )
    s.add(row)
    s.flush()
    return SessionStarted(session_id=session_id, csrf_token=row.csrf_token, ends_at=row.ends_at, row_id=row.id)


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


def end_sessions(s: Session, user_id: uuid.UUID, *, except_id: uuid.UUID | None = None) -> int:
    """End the user's sessions, but `except_id`; how many ended."""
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


def signed_in(
    response: Response, settings: AppSettings, result: SessionStarted | SecondFactorNeeded, *, clock: Clock
) -> dict[str, str]:
    """The answer of a route that signed someone in: the cookie and the CSRF token, or (part D) the request for the
    second factor, without a cookie."""
    if isinstance(result, SecondFactorNeeded):
        return {"status": "second_factor"}
    set_cookie(response, settings, result, clock=clock)
    return {"status": "signed_in", "csrf_token": result.csrf_token}
