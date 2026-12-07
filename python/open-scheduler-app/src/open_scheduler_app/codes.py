"""One-time codes (M7 spec §6.3; part C plan, decision 11): 16 random bytes, base64url, sent by email in a link's
fragment and stored as their SHA-256 hash. A code works once, even when two requests race for it."""

import hashlib
import secrets
import uuid
from datetime import timedelta
from typing import Any, Final, Literal, cast

from sqlalchemy import CursorResult, select, update
from sqlalchemy.orm import Session

from .clock import Clock
from .storage import OneTimeCodeRow

__all__ = ["Kind", "consume", "digest", "find", "invalidate", "issue", "link"]

Kind = Literal["verify_email", "reset_password", "invitation"]  # parts D and E add theirs
RESET_LIFETIME: Final = timedelta(hours=1)
VERIFY_LIFETIME: Final = timedelta(days=1)
INVITATION_LIFETIME: Final = timedelta(days=7)


def digest(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def issue(
    s: Session,
    kind: Kind,
    *,
    user_id: uuid.UUID | None = None,
    email: str | None = None,
    organization_id: uuid.UUID | None = None,
    data: dict[str, Any] | None = None,
    lifetime: timedelta,
    clock: Clock,
) -> str:
    """A new code of `kind`; only its hash is stored."""
    code = secrets.token_urlsafe(16)
    now = clock.now()
    s.add(
        OneTimeCodeRow(
            kind=kind,
            code_hash=digest(code),
            user_id=user_id,
            email=email,
            organization_id=organization_id,
            data=data,
            created_at=now,
            ends_at=now + lifetime,
        )
    )
    s.flush()
    return code


def find(s: Session, kind: Kind, code: str, *, clock: Clock) -> OneTimeCodeRow | None:
    """The unused, unended code of `kind`, without using it."""
    return s.scalar(
        select(OneTimeCodeRow).where(
            OneTimeCodeRow.code_hash == digest(code),
            OneTimeCodeRow.kind == kind,
            OneTimeCodeRow.used_at.is_(None),
            OneTimeCodeRow.ends_at > clock.now(),
        )
    )


def consume(s: Session, kind: Kind, code: str, *, clock: Clock) -> OneTimeCodeRow | None:
    """Use the code: the row, now marked used, or None when it's unknown, of another kind, used or ended. One update
    decides, so of two requests racing for it one gets the row and the other None (no `RETURNING`: SQLite 3.35)."""
    now = clock.now()
    hashed = digest(code)
    result = cast(
        "CursorResult[Any]",
        s.execute(
            update(OneTimeCodeRow)
            .where(
                OneTimeCodeRow.code_hash == hashed,
                OneTimeCodeRow.kind == kind,
                OneTimeCodeRow.used_at.is_(None),
                OneTimeCodeRow.ends_at > now,
            )
            .values(used_at=now)
            .execution_options(synchronize_session=False)
        ),
    )
    if result.rowcount != 1:
        return None
    row = s.scalar(select(OneTimeCodeRow).where(OneTimeCodeRow.code_hash == hashed))
    if row is not None:
        s.refresh(row)
    return row


def invalidate(s: Session, user_id: uuid.UUID, kind: Kind, *, clock: Clock) -> None:
    """Mark the user's unused codes of `kind` used."""
    s.execute(
        update(OneTimeCodeRow)
        .where(OneTimeCodeRow.user_id == user_id, OneTimeCodeRow.kind == kind, OneTimeCodeRow.used_at.is_(None))
        .values(used_at=clock.now())
        .execution_options(synchronize_session=False)
    )


def link(public_url: str, page: str, code: str) -> str:
    """A page's link with the code in the fragment, which browsers never send to a server or in a Referer."""
    return f"{public_url}/{page}#code={code}"
