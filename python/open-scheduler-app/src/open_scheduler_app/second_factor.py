"""The second factor (M7 spec §5.3): TOTP and recovery codes.

Setting one up takes two steps: `begin` seals a new secret in `osa_user.totp_secret` (pending while `totp_enabled_at`
is null), and `finish` enables it with a code from the app, answering the recovery codes once. Signing in, resetting
and re-authenticating then need a proof: `check` matches it with no transaction open (opening the secret and comparing
codes while SQLite's one write lock is free), and `claim` uses it up in the caller's write with conditional updates,
so of two requests with one code exactly one passes."""

import uuid
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, cast

from sqlalchemy import ColumnElement, CursorResult, and_, delete, exists, or_, select, update
from sqlalchemy.orm import Session

from open_scheduler.storage import Database

from .clock import Clock
from .errors import AppError
from .outbox import OutgoingEmail, outgoing
from .secrets import EncryptedColumn, SecretBox
from .sessions import end_sessions
from .storage import RecoveryCodeRow, UserRow, reading, writing
from .totp import base32, matching_step, new_recovery_codes, new_secret, otpauth_uri, qr_svg, recovery_digest

if TYPE_CHECKING:
    from .state import AppState

__all__ = [
    "TOTP_SECRET",
    "Checked",
    "Enrollment",
    "Proof",
    "begin",
    "check",
    "claim",
    "disable",
    "finish",
    "has_second_factor",
    "regenerate",
    "tell_locked",
]

TOTP_SECRET: Final = EncryptedColumn("osa_user", "totp_secret")


@dataclass(frozen=True, repr=False)
class Enrollment:
    """A pending second factor's secret (base32), its `otpauth://` URI and that URI as a QR code, shown once."""

    secret: str
    uri: str
    qr_svg: str

    def __repr__(self) -> str:
        return "Enrollment(...)"


@dataclass(frozen=True, repr=False)
class Proof:
    """What the user typed: a code from the app, or a recovery code."""

    code: str | None = None
    recovery_code: str | None = None

    def __repr__(self) -> str:
        return "Proof(...)"


@dataclass(frozen=True, repr=False)
class Checked:
    """A proof that matched for one user, not yet used: the step of its code, or its recovery code's hash."""

    user_id: uuid.UUID
    step: int | None
    recovery_hash: str | None

    def __repr__(self) -> str:
        return f"Checked(user_id={self.user_id}, by={'code' if self.step is not None else 'recovery code'})"


def has_second_factor(user: UserRow) -> bool:
    return user.totp_enabled_at is not None and user.totp_secret is not None


def _usable(user_id: uuid.UUID) -> ColumnElement[bool]:
    """The user still has a second factor and isn't disabled."""
    return and_(
        UserRow.id == user_id,
        UserRow.totp_enabled_at.is_not(None),
        UserRow.totp_secret.is_not(None),
        UserRow.disabled_at.is_(None),
    )


def _store_codes(s: Session, user_id: uuid.UUID, codes: list[str]) -> None:
    """Replace the user's recovery codes with these, stored as their hashes."""
    s.execute(delete(RecoveryCodeRow).where(RecoveryCodeRow.user_id == user_id))
    for code in codes:
        digest = recovery_digest(code)
        assert digest is not None
        s.add(RecoveryCodeRow(user_id=user_id, code_hash=digest))
    s.flush()


def begin(s: Session, user_id: uuid.UUID, *, box: SecretBox, issuer: str) -> Enrollment:
    """Seal a new pending secret for the user, replacing a pending one; 409 `totp.enabled` when one is on, 409
    `email.unverified` while the user's email is unverified: such an account may not be its address's owner's, and a
    second factor would keep the owner from taking it back with a reset."""
    user = s.get(UserRow, user_id)
    if user is None:
        raise ValueError(f"no user {user_id}")
    if has_second_factor(user):
        raise AppError(409, "totp.enabled")
    if user.email_verified_at is None:
        raise AppError(409, "email.unverified")
    secret = new_secret()
    user.totp_secret = box.seal(secret, where=TOTP_SECRET, row_id=user.id)
    user.totp_enabled_at = None
    user.totp_last_step = None
    s.flush()
    uri = otpauth_uri(secret, account=user.email, issuer=issuer)
    return Enrollment(secret=base32(secret), uri=uri, qr_svg=qr_svg(uri))


def finish(
    database: Database,
    user_id: uuid.UUID,
    code: str,
    *,
    box: SecretBox,
    keep_session_id: uuid.UUID | None,
    clock: Clock,
) -> list[str]:
    """Enable the pending second factor with a code of it: its step becomes the last used, the user's other sessions
    and pending sign-ins end, and the recovery codes are answered, once. The code is matched with no transaction
    open; the write enables only the secret that was matched, so a `begin` in between makes it 400. 400
    `second_factor.invalid` for a wrong code or no pending secret, 409 `totp.enabled` when one is on, 409
    `email.unverified` while the user's email is unverified (as `begin`)."""
    with reading(database) as s:
        user = s.get(UserRow, user_id)
    if user is not None and has_second_factor(user):
        raise AppError(409, "totp.enabled")
    if user is not None and user.email_verified_at is None:
        raise AppError(409, "email.unverified")
    if user is None or user.disabled_at is not None or user.totp_secret is None:
        raise AppError(400, "second_factor.invalid")
    sealed = user.totp_secret
    step = matching_step(box.open(sealed, where=TOTP_SECRET, row_id=user_id), code, now=clock.now(), after=None)
    if step is None:
        raise AppError(400, "second_factor.invalid")
    recovery = new_recovery_codes()
    with writing(database) as s:
        result = cast(
            "CursorResult[Any]",
            s.execute(
                update(UserRow)
                .where(
                    UserRow.id == user_id,
                    UserRow.totp_enabled_at.is_(None),
                    UserRow.totp_secret == sealed,
                    UserRow.disabled_at.is_(None),
                )
                .values(totp_enabled_at=clock.now(), totp_last_step=step)
                .execution_options(synchronize_session=False)
            ),
        )
        if result.rowcount != 1:
            stored = s.get(UserRow, user_id)
            if stored is not None and has_second_factor(stored):
                raise AppError(409, "totp.enabled")
            raise AppError(400, "second_factor.invalid")
        _store_codes(s, user_id, recovery)
        end_sessions(s, user_id, except_id=keep_session_id, clock=clock)
    return recovery


def check(database: Database, user_id: uuid.UUID, proof: Proof, *, box: SecretBox, clock: Clock) -> Checked:
    """Match a proof for the user, with no transaction open, without using it: 403 `second_factor.required` without
    one, 403 `second_factor.invalid` for a wrong one (a code of a step used already is wrong), 401
    `second_factor.expired` when the user has no second factor (any more) or is disabled."""
    if proof.code is None and proof.recovery_code is None:
        raise AppError(403, "second_factor.required")
    recovery_hash = recovery_digest(proof.recovery_code) if proof.code is None and proof.recovery_code else None
    with reading(database) as s:
        user = s.get(UserRow, user_id)
        if user is None or user.disabled_at is not None or not has_second_factor(user):
            raise AppError(401, "second_factor.expired")
        sealed, last_step = cast(str, user.totp_secret), user.totp_last_step
        unused = recovery_hash is not None and s.scalar(
            select(RecoveryCodeRow.id).where(
                RecoveryCodeRow.user_id == user_id,
                RecoveryCodeRow.code_hash == recovery_hash,
                RecoveryCodeRow.used_at.is_(None),
            )
        )
    if proof.code is not None:
        secret = box.open(sealed, where=TOTP_SECRET, row_id=user_id)
        step = matching_step(secret, proof.code, now=clock.now(), after=last_step)
        if step is None:
            raise AppError(403, "second_factor.invalid")
        return Checked(user_id=user_id, step=step, recovery_hash=None)
    if not unused:
        raise AppError(403, "second_factor.invalid")
    return Checked(user_id=user_id, step=None, recovery_hash=recovery_hash)


def claim(s: Session, checked: Checked, *, clock: Clock) -> None:
    """Use a checked proof up, in the caller's write: its step becomes the last used (when it's later than that), or
    its recovery code is marked used, each by a conditional update that also asks the user still has a second factor
    and isn't disabled. 401 `second_factor.expired` when they don't or are; 403 `second_factor.invalid` when another
    request used the proof first."""
    usable = _usable(checked.user_id)
    if checked.step is not None:
        statement = (
            update(UserRow)
            .where(usable, or_(UserRow.totp_last_step.is_(None), UserRow.totp_last_step < checked.step))
            .values(totp_last_step=checked.step)
        )
    elif checked.recovery_hash is not None:
        statement = (
            update(RecoveryCodeRow)
            .where(
                RecoveryCodeRow.user_id == checked.user_id,
                RecoveryCodeRow.code_hash == checked.recovery_hash,
                RecoveryCodeRow.used_at.is_(None),
                exists(select(UserRow.id).where(usable)),
            )
            .values(used_at=clock.now())
        )
    else:
        raise ValueError("a checked proof without a step or a recovery code")
    result = cast("CursorResult[Any]", s.execute(statement.execution_options(synchronize_session=False)))
    if result.rowcount == 1:
        return
    if s.scalar(select(UserRow.id).where(usable)) is None:
        raise AppError(401, "second_factor.expired")
    raise AppError(403, "second_factor.invalid")


def disable(s: Session, user_id: uuid.UUID) -> bool:
    """Switch the user's second factor off: the secret (a pending one too), the last step and the recovery codes go.
    True when one was on. Ending sessions is the caller's choice (an admin's removal does, decision 10)."""
    user = s.get(UserRow, user_id)
    if user is None:
        return False
    was_on = has_second_factor(user)
    user.totp_secret = None
    user.totp_enabled_at = None
    user.totp_last_step = None
    s.execute(delete(RecoveryCodeRow).where(RecoveryCodeRow.user_id == user_id))
    s.flush()
    return was_on


def regenerate(s: Session, user_id: uuid.UUID) -> list[str]:
    """New recovery codes in place of all the old ones, answered once; 409 `totp.disabled` without a second factor."""
    user = s.get(UserRow, user_id)
    if user is None or not has_second_factor(user):
        raise AppError(409, "totp.disabled")
    codes = new_recovery_codes()
    _store_codes(s, user_id, codes)
    return codes


def tell_locked(state: "AppState", user_id: uuid.UUID) -> None:
    """Email the account that its second factor's wrong codes reached the day's limit (the throttle's `sfd` key): once
    a lockout, whoever typed them knew the password. Call it with no transaction open."""
    with reading(state.database) as s:
        user = s.get(UserRow, user_id)
    if user is None or user.disabled_at is not None:
        return
    values = {"link": f"{state.settings.public_url}/settings/password"}
    with outgoing(state.outbox) as mail:
        mail.queue(OutgoingEmail("second_factor_locked", user.email, values, user.locale, to_name=user.display_name))
