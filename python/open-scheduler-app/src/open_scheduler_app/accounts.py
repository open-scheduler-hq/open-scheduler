"""Accounts (M7 spec §4.5): emails compared by their
key, display names checked, passwords set, changed and reset, email addresses verified and changed."""

import re
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Final

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from open_scheduler.storage import Database

from . import codes
from .clock import Clock
from .errors import AppError, field_error
from .outbox import OutgoingEmail, outgoing
from .passwords import MAX_LENGTH, MIN_LENGTH, hash_password, normalized, verify_password
from .second_factor import disable
from .sessions import end_sessions
from .storage import IdentityRow, UserRow, reading, writing

if TYPE_CHECKING:
    from .state import AppState

__all__ = [
    "CHANGE_EMAIL_LIFETIME",
    "NewPassword",
    "change_email",
    "change_password",
    "check_email",
    "check_name",
    "check_new_password",
    "create_user",
    "email_key",
    "new_password",
    "prepare_change",
    "prepare_reset",
    "request_email_change",
    "reset_password",
    "set_password",
    "unproven",
    "user_by_email",
    "verify_email",
]

_EMAIL: Final = re.compile(r"[^@\s]+@[^@\s]+")
_MAX_EMAIL: Final = 320
_MAX_NAME: Final = 100
CHANGE_EMAIL_LIFETIME: Final = timedelta(days=1)


def email_key(email: str) -> str:
    """How emails are compared: NFC, then casefolded (so `ß` and `ss` are one), without surrounding spaces."""
    return unicodedata.normalize("NFC", email.strip()).casefold()


def check_email(email: str) -> str:
    """The address, trimmed; 422 `email.invalid` when it isn't one, or when it or its key is longer than the column
    (casefolding lengthens some: `ß` becomes `ss`)."""
    trimmed = email.strip()
    if max(len(trimmed), len(email_key(trimmed))) > _MAX_EMAIL or not _EMAIL.fullmatch(trimmed):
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


@dataclass(frozen=True, repr=False)
class NewPassword:
    """A new password, its rules checked and its hash made before any transaction opens: hashing takes
    a tenth of a second and may wait for one of the slots, and SQLite has one writer. `email_key` is the email its
    rules were checked against; `replaces`, the hash the current password was verified against."""

    hash: str
    email_key: str
    replaces: str | None = None

    def __repr__(self) -> str:
        return "NewPassword(...)"


def new_password(password: str, email: str, *, replaces: str | None = None) -> NewPassword:
    """A new password for the account with `email`: its rules checked (422), its hash made. Call it with no
    transaction open."""
    check_new_password(password, email)
    return NewPassword(hash=hash_password(password), email_key=email_key(email), replaces=replaces)


def user_by_email(s: Session, email: str) -> UserRow | None:
    return s.scalar(select(UserRow).where(UserRow.email_key == email_key(email)))


def create_user(
    s: Session,
    *,
    email: str,
    name: str,
    password: NewPassword | None,
    instance_admin: bool = False,
    email_verified: bool = False,
    user_id: uuid.UUID | None = None,
    clock: Clock,
) -> UserRow:
    """A new account, with a password `new_password` made before the transaction; 409 `email.taken` when the email
    has one, also when another request made it at the same time (PostgreSQL's unique key then refuses the insert).
    `user_id`, when the caller needed the id before (an owner invitation's `bootstrap_owner`), else a new one."""
    address = check_email(email)
    display_name = check_name(name)
    if password is not None and password.email_key != email_key(address):
        raise ValueError("the new password's rules were checked against another email")
    if user_by_email(s, address) is not None:
        raise AppError(409, "email.taken")
    now = clock.now()
    user = UserRow(
        id=user_id or uuid.uuid4(),
        email=address,
        email_key=email_key(address),
        email_verified_at=now if email_verified else None,
        display_name=display_name,
        password_hash=password.hash if password is not None else None,
        password_changed_at=now if password is not None else None,
        instance_admin=instance_admin,
        created_at=now,
    )
    s.add(user)
    try:
        s.flush()
    except IntegrityError:
        raise AppError(409, "email.taken") from None
    return user


def _store_password(s: Session, user: UserRow, new: NewPassword, clock: Clock) -> None:
    user.password_hash = new.hash
    user.password_changed_at = clock.now()
    codes.invalidate(s, user.id, "reset_password", clock=clock)
    s.flush()


def prepare_change(database: Database, user_id: uuid.UUID, current: str, new: str) -> NewPassword:
    """The user's new password, once the current one is verified (403 `password.wrong`), with no transaction open."""
    with reading(database) as s:
        stored = s.get(UserRow, user_id)
    if stored is None or not verify_password(stored.password_hash, current)[0]:
        raise AppError(403, "password.wrong")
    return new_password(new, stored.email, replaces=stored.password_hash)


def change_password(
    s: Session, user_id: uuid.UUID, new: NewPassword, *, keep_session_id: uuid.UUID | None, clock: Clock
) -> None:
    """Store a password `prepare_change` made: ends the user's other sessions and makes their reset codes unusable.
    403 `password.wrong` when the password, or the email, changed since it was verified."""
    stored = s.get(UserRow, user_id)
    if stored is None or stored.password_hash != new.replaces or stored.email_key != new.email_key:
        raise AppError(403, "password.wrong")
    _store_password(s, stored, new, clock)
    end_sessions(s, stored.id, except_id=keep_session_id, clock=clock)


def password_changed(user: UserRow, public_url: str, language: str | None = None) -> OutgoingEmail:
    """The email that tells an account its password changed (spec §4.5); in `language`,
    the request's, when the account chose none."""
    return OutgoingEmail(
        "password_changed",
        user.email,
        {"link": f"{public_url}/sign-in"},
        user.locale or language,
        to_name=user.display_name,
    )


def set_password(s: Session, user: UserRow, new: NewPassword, *, clock: Clock) -> None:
    """The user's new password, without the current one (a reset): ends every session and reset code, and deletes
    every API token of the user (spec §4.5): whoever took the account back holds it alone."""
    stored = s.get(UserRow, user.id)
    if stored is None or stored.email_key != new.email_key:
        raise AppError(400, "code.invalid")
    from .tokens import revoke_all  # tokens check their names here: imported when used, not in a cycle

    _store_password(s, stored, new, clock)
    end_sessions(s, stored.id, clock=clock)
    revoke_all(s, stored.id)


def prepare_reset(database: Database, code: str, new: str, *, clock: Clock) -> NewPassword:
    """The new password for a reset code's account, with no transaction open: 400 `code.invalid` for a code that
    isn't, or a disabled account's. Its rules are checked before the code is used, so a too-short password doesn't
    spend it."""
    with reading(database) as s:
        found = codes.find(s, "reset_password", code, clock=clock)
        user = s.get(UserRow, found.user_id) if found is not None and found.user_id is not None else None
    if user is None or user.disabled_at is not None:
        raise AppError(400, "code.invalid")
    return new_password(new, user.email)


def reset_password(s: Session, code: str, new: NewPassword, *, clock: Clock) -> UserRow:
    """Use a reset code and store the password `prepare_reset` made for it; 400 `code.invalid` for a code that isn't
    (used meanwhile, or the account disabled). An account whose email is unverified may not be its address's owner's
    (spec §4.5): whoever made it, through a sign-up or a provider that doesn't vouch for the address, set up its ways
    in. So its reset, the mailbox's proof, removes them all: its identities at providers and its second factor, which
    the reset doesn't ask for (`unproven`)."""
    used = codes.consume(s, "reset_password", code, clock=clock)
    user = s.get(UserRow, used.user_id) if used is not None and used.user_id is not None else None
    if user is None or user.disabled_at is not None:
        raise AppError(400, "code.invalid")
    taken_whole = unproven(user)
    set_password(s, user, new, clock=clock)
    if taken_whole:
        s.execute(delete(IdentityRow).where(IdentityRow.user_id == user.id))
        disable(s, user.id)
    return user


def unproven(user: UserRow) -> bool:
    """Whether the account's email is unverified, so a reset takes it whole (`reset_password`): no second factor is
    asked for, and it and the identities go."""
    return user.email_verified_at is None


def verify_email(s: Session, code: str, *, clock: Clock) -> tuple[UserRow, bool]:
    """Verify the address a code was sent to, while it's still the user's; 400 `code.invalid` otherwise. The user,
    and whether this verified the account (it wasn't): a `verify_email` code only ever goes to the address the account
    signed up with, so that's its sign-up's verification, which auto-join waits for."""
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
    first = user.email_verified_at is None
    if first:
        user.email_verified_at = clock.now()
        s.flush()
    return user, first


def request_email_change(state: "AppState", user_id: uuid.UUID, email: str, language: str | None = None) -> None:
    """The work of `PATCH /me {email}`, done after the answer, so its time tells nothing:
    the new address gets a code (kind `change_email`, a day; in `language`, the request's, when the account chose
    none), or a note when another account has it. Nothing for the account's own address, nor past the emails'
    limit."""
    key = email_key(email)
    with outgoing(state.outbox) as mail:
        with reading(state.database) as s:
            user = s.get(UserRow, user_id)
            existing = user_by_email(s, email)
        if user is None or user.disabled_at is not None or key == user.email_key or not state.throttle.allow_email(key):
            return
        if existing is not None:
            values = {"link": f"{state.settings.public_url}/sign-in"}
            mail.queue(
                OutgoingEmail(
                    "change_email_taken", existing.email, values, existing.locale, to_name=existing.display_name
                )
            )
            return
        with writing(state.database) as s:
            code = codes.issue(
                s,
                "change_email",
                user_id=user.id,
                email=email,
                data={"email": email},
                lifetime=CHANGE_EMAIL_LIFETIME,
                clock=state.clock,
            )
        values = {"link": codes.link(state.settings.public_url, "verify-email", code)}
        mail.queue(OutgoingEmail("change_email", email, values, user.locale or language, to_name=user.display_name))


def change_email(s: Session, code: str, *, clock: Clock) -> tuple[UserRow, str]:
    """Use a `change_email` code: the account's email becomes the address it was sent to, verified, while that
    address is free (409 `email.taken` otherwise, the code left unused); the user's other `change_email`,
    `verify_email` and `reset_password` codes stop. The user and the old address. 400 `code.invalid` for a code that
    isn't (used, ended, stopped, or the account disabled)."""
    used = codes.consume(s, "change_email", code, clock=clock)
    user = s.get(UserRow, used.user_id) if used is not None and used.user_id is not None else None
    new = codes.data_text(used, "email") if used is not None else None
    if user is None or user.disabled_at is not None or not isinstance(new, str):
        raise AppError(400, "code.invalid")
    other = user_by_email(s, new)
    if other is not None and other.id != user.id:
        raise AppError(409, "email.taken")
    old = user.email
    user.email = new
    user.email_key = email_key(new)
    user.email_verified_at = clock.now()
    codes.invalidate(s, user.id, "change_email", "verify_email", "reset_password", clock=clock)
    try:
        s.flush()
    except IntegrityError:
        raise AppError(409, "email.taken") from None
    return user, old
