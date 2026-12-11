"""API tokens (M7 spec §5.4; part D plan, decisions 11 and 12): `osat_` and 43 base64url characters (256 bits), for
integrations and M9's MCP server. A token is its user in one organization, read-only or not, until its end; it's
stored as its SHA-256 hash with a hint (the 8 characters after `osat_`), shown once when made. `Identify` judges it
(`web.identify`); the routes making, listing and revoking them need a session."""

import hashlib
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, cast

from sqlalchemy import CursorResult, delete, func, or_, select, update
from sqlalchemy.orm import Session

from open_scheduler.storage import Database

from .accounts import check_name
from .clock import Clock
from .errors import AppError, field_error
from .org_settings import OrganizationSettings
from .storage import ApiTokenRow, MembershipRow, UserRow, writing

__all__ = [
    "MAX_TOKENS",
    "MCP_READ_ONLY_POSTS",
    "PREFIX",
    "TOKEN_ROUTES",
    "USED_EVERY",
    "NewToken",
    "create_token",
    "find_token",
    "revoke",
    "revoke_all",
    "token_used",
]

PREFIX: Final = "osat_"
MAX_TOKENS: Final = 100
USED_EVERY: Final = timedelta(minutes=1)
TOKEN_ROUTES: Final = frozenset({("GET", "/api/app/v1/me"), ("GET", "/api/app/v1/organization/people")})
"""The app's routes a token reaches (decision 12): the account it is, and the organization's directory of people."""

MCP_READ_ONLY_POSTS: Final = frozenset({("POST", "/api/v1/plugins/ai/mcp")})
"""The one unsafe request a read-only token may make (M9 spec §5.2; part D plan, decision 6): MCP's reads are POSTs.
The route itself offers such a token only the tools that read, and refuses the others."""

_SHAPE: Final = re.compile(r"osat_[A-Za-z0-9_-]{43}")


@dataclass(frozen=True, repr=False)
class NewToken:
    """A token just made: its row, and the token itself, which nothing shows again."""

    row: ApiTokenRow
    token: str


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_token(
    s: Session,
    *,
    user_id: uuid.UUID,
    organization_id: uuid.UUID,
    name: str,
    read_only: bool,
    ends_at: datetime | None,
    settings: OrganizationSettings,
    clock: Clock,
) -> NewToken:
    """A new token of the user's in `organization_id`, one of theirs (403 `organization.not_member`). Its end is in
    the future (422 `token.ends_invalid`), and within the organization's `token_max_days`, which is also the end when
    none is given; a user has at most `MAX_TOKENS` (409 `token.limit`)."""
    trimmed = check_name(name)
    now = clock.now()
    if s.get(MembershipRow, (organization_id, user_id)) is None:
        raise AppError(403, "organization.not_member")
    cap = now + timedelta(days=settings.token_max_days) if settings.token_max_days is not None else None
    if ends_at is None:
        ends_at = cap
    elif ends_at <= now:
        raise field_error("token.ends_invalid", "ends_at")
    elif cap is not None and ends_at > cap:
        raise field_error("token.ends_invalid", "ends_at", max_days=settings.token_max_days)
    # One count at a time (PostgreSQL); FOR NO KEY UPDATE, so rows whose keys name the user can still be added.
    s.execute(select(UserRow.id).where(UserRow.id == user_id).with_for_update(key_share=True))
    held = s.scalar(select(func.count()).select_from(ApiTokenRow).where(ApiTokenRow.user_id == user_id)) or 0
    if held >= MAX_TOKENS:
        raise AppError(409, "token.limit", params={"max": MAX_TOKENS})
    token = PREFIX + secrets.token_urlsafe(32)
    row = ApiTokenRow(
        id=uuid.uuid4(),
        user_id=user_id,
        organization_id=organization_id,
        name=trimmed,
        token_hash=_digest(token),
        hint=token[len(PREFIX) : len(PREFIX) + 8],
        read_only=read_only,
        created_at=now,
        last_used_at=None,
        ends_at=ends_at,
    )
    s.add(row)
    s.flush()
    return NewToken(row, token)


def find_token(s: Session, token: str) -> ApiTokenRow | None:
    """The token's row, by its hash; None for an unknown token or anything not shaped like one."""
    if not _SHAPE.fullmatch(token):
        return None
    return s.scalar(select(ApiTokenRow).where(ApiTokenRow.token_hash == _digest(token)))


def token_used(database: Database, row: ApiTokenRow, *, clock: Clock) -> int:
    """Note the token was used now, at most once a minute; how many rows were written (0 or 1)."""
    now = clock.now()
    if row.last_used_at is not None and now - row.last_used_at < USED_EVERY:
        return 0
    with writing(database) as s:
        result = s.execute(
            update(ApiTokenRow)
            .where(
                ApiTokenRow.id == row.id,
                or_(ApiTokenRow.last_used_at.is_(None), ApiTokenRow.last_used_at <= now - USED_EVERY),
            )
            .values(last_used_at=now)
            .execution_options(synchronize_session=False)
        )
        return cast("CursorResult[Any]", result).rowcount


def revoke(s: Session, user_id: uuid.UUID, token_id: uuid.UUID) -> None:
    """Delete one of the user's tokens; 404 `token.not_found` for one that isn't theirs (or is gone)."""
    result = s.execute(
        delete(ApiTokenRow)
        .where(ApiTokenRow.id == token_id, ApiTokenRow.user_id == user_id)
        .execution_options(synchronize_session=False)
    )
    if cast("CursorResult[Any]", result).rowcount == 0:
        raise AppError(404, "token.not_found")


def revoke_all(s: Session, user_id: uuid.UUID, *, organization_id: uuid.UUID | None = None) -> int:
    """Delete every token of the user's, or of theirs in one organization; how many."""
    query = delete(ApiTokenRow).where(ApiTokenRow.user_id == user_id)
    if organization_id is not None:
        query = query.where(ApiTokenRow.organization_id == organization_id)
    result = s.execute(query.execution_options(synchronize_session=False))
    return cast("CursorResult[Any]", result).rowcount
