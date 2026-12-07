"""Accounts (M7 spec §4.5; part C plan, decisions 5, 8 and 11): emails compared by their key, display names checked,
passwords set, changed and reset, and email addresses verified."""

import re
import unicodedata
import uuid
from typing import Final

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import codes
from .clock import Clock
from .errors import AppError, field_error
from .passwords import MAX_LENGTH, MIN_LENGTH, hash_password, normalized, verify_password
from .sessions import end_sessions
from .storage import UserRow

__all__ = [
    "change_password",
    "check_email",
    "check_name",
    "check_new_password",
    "create_user",
    "email_key",
    "reset_password",
    "set_password",
    "user_by_email",
    "verify_email",
]

_EMAIL: Final = re.compile(r"[^@\s]+@[^@\s]+")
_MAX_EMAIL: Final = 320
_MAX_NAME: Final = 100


def email_key(email: str) -> str:
    """How emails are compared: NFC, then casefolded (so `ß` and `ss` are one), without surrounding spaces."""
    return unicodedata.normalize("NFC", email.strip()).casefold()


def check_email(email: str) -> str:
    """The address, trimmed; 422 `email.invalid` when it isn't one."""
    trimmed = email.strip()
    if len(trimmed) > _MAX_EMAIL or not _EMAIL.fullmatch(trimmed):
        raise field_error("email.invalid", "email")
    return trimmed


def check_name(name: str) -> str:
    """A display name, trimmed: 1 to 100 characters, no control characters; 422 `name.invalid` otherwise."""
    trimmed = name.strip()
    if not 1 <= len(trimmed) <= _MAX_NAME or any(unicodedata.category(c) in ("Cc", "Zl", "Zp") for c in trimmed):
        raise field_error("name.invalid", "name", max=_MAX_NAME)
    return trimmed


def check_new_password(password: str, email: str) -> None:
    """A new password's rules: 10 to 256 characters after NFKC, and not the account's email."""
    found = normalized(password)
    if len(found) < MIN_LENGTH:
        raise field_error("password.too_short", "password", min=MIN_LENGTH)
    if len(found) > MAX_LENGTH:
        raise field_error("password.too_long", "password", max=MAX_LENGTH)
    if email_key(found) == email_key(email):
        raise field_error("password.is_email", "password")


def user_by_email(s: Session, email: str) -> UserRow | None:
    return s.scalar(select(UserRow).where(UserRow.email_key == email_key(email)))


def create_user(
    s: Session,
    *,
    email: str,
    name: str,
    password: str | None,
    instance_admin: bool = False,
    email_verified: bool = False,
    clock: Clock,
) -> UserRow:
    """A new account; 409 `email.taken` when the email has one."""
    address = check_email(email)
    display_name = check_name(name)
    if password is not None:
        check_new_password(password, address)
    if user_by_email(s, address) is not None:
        raise AppError(409, "email.taken")
    now = clock.now()
    user = UserRow(
        id=uuid.uuid4(),
        email=address,
        email_key=email_key(address),
        email_verified_at=now if email_verified else None,
        display_name=display_name,
        password_hash=hash_password(password) if password is not None else None,
        password_changed_at=now if password is not None else None,
        instance_admin=instance_admin,
        created_at=now,
    )
    s.add(user)
    s.flush()
    return user


def _store_password(s: Session, user: UserRow, new: str, clock: Clock) -> None:
    check_new_password(new, user.email)
    user.password_hash = hash_password(new)
    user.password_changed_at = clock.now()
    codes.invalidate(s, user.id, "reset_password", clock=clock)
    s.flush()


def change_password(
    s: Session, user: UserRow, current: str, new: str, *, keep_session_id: uuid.UUID | None, clock: Clock
) -> None:
    """The user's new password, given the current one (403 `password.wrong`); ends their other sessions and makes
    their reset codes unusable."""
    stored = s.get(UserRow, user.id)
    if stored is None or not verify_password(stored.password_hash, current)[0]:
        raise AppError(403, "password.wrong")
    _store_password(s, stored, new, clock)
    end_sessions(s, stored.id, except_id=keep_session_id)


def set_password(s: Session, user: UserRow, new: str, *, clock: Clock) -> None:
    """The user's new password, without the current one (a reset): ends every session and reset code. (Part D:
    revokes the API tokens too.)"""
    stored = s.get(UserRow, user.id)
    if stored is None:
        raise AppError(400, "code.invalid")
    _store_password(s, stored, new, clock)
    end_sessions(s, stored.id)


def reset_password(s: Session, code: str, new: str, *, clock: Clock) -> UserRow:
    """Set a password by a reset code; 400 `code.invalid` for a code that isn't, or a disabled account's. The
    password's rules are checked before the code is used, so a too-short password doesn't spend it."""
    found = codes.find(s, "reset_password", code, clock=clock)
    user = s.get(UserRow, found.user_id) if found is not None and found.user_id is not None else None
    if user is None or user.disabled_at is not None:
        raise AppError(400, "code.invalid")
    check_new_password(new, user.email)
    if codes.consume(s, "reset_password", code, clock=clock) is None:
        raise AppError(400, "code.invalid")
    set_password(s, user, new, clock=clock)
    return user


def verify_email(s: Session, code: str, *, clock: Clock) -> UserRow:
    """Verify the address a code was sent to, while it's still the user's; 400 `code.invalid` otherwise."""
    used = codes.consume(s, "verify_email", code, clock=clock)
    user = s.get(UserRow, used.user_id) if used is not None and used.user_id is not None else None
    if (
        used is None
        or user is None
        or user.disabled_at is not None
        or used.email is None
        or email_key(used.email) != user.email_key
    ):
        raise AppError(400, "code.invalid")
    if user.email_verified_at is None:
        user.email_verified_at = clock.now()
        s.flush()
    return user
