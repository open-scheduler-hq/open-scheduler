"""Throttling (M7 spec §5.5).

Each guess is counted **before** the expensive check, in a short write of its own committed at once, so requests in
flight together can't pass a limit: the sixth sees the count the first five wrote. A success refunds it. The rule
itself (`on_attempt`, `on_success`, `on_email`) is plain functions of a key's state, the database layer around
them only locks, reads and writes the rows.

- `aa` (an account from an address) and `code` (a kind of code from an address): after `limit` guesses, waits of 1,
  2, 4 … minutes, at most an hour.
- `a` (an account from anywhere): after `limit`, a minute between guesses. A pair that signed in within 30 days skips
  it, so an attacker rotating addresses slows sign-ins from new places, never from the owner's.
- `ip` (an address, whatever it guesses): after `limit`, a quarter hour.
- `sfd` (a user's second-factor guesses, from anywhere): after `limit` (20 a day), a day; the owner hears of it once
  by email. A pair that passed the second factor within 30 days skips it, as `a`, so the owner's usual place keeps
  working; a password reset (its code proves the mailbox) ends it.
- `mail` (emails to an address), `inv` (invitations of an organization), `su` (accounts made without an invitation
  from an address) and `oidc` (provider sign-ins started from an address): at most `limit` a window, then refused.

A key's count starts over once its window has passed, and a window past its last block, so guesses timed to each
block's end keep doubling the wait. Keys are stored as SHA-256 hashes."""

import hashlib
import ipaddress
import logging
import math
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Any, Final, Literal, cast

from sqlalchemy import CursorResult, delete, or_, select
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from open_scheduler.server.settings import PREFIX
from open_scheduler.storage import Database

from .clock import Clock
from .errors import AppError
from .settings import Limit, ThrottleLimits
from .storage import ThrottleRow, writing

__all__ = [
    "RULES",
    "Key",
    "Rule",
    "State",
    "Throttle",
    "account_keys",
    "address_key",
    "code_keys",
    "email_keys",
    "on_attempt",
    "on_email",
    "on_success",
    "second_factor_keys",
    "sign_up_keys",
]

KeyKind = Literal["aa", "a", "ip", "mail", "inv", "code", "su", "oidc", "ml", "sfd"]
_log: Final = logging.getLogger("open_scheduler_app.throttle")
_HOUR: Final = timedelta(hours=1)
_REMEMBERED: Final = timedelta(days=30)  # how long a pair's success skips the account's key
_UNKNOWN: Final = "unknown"
_SAME_INSTANT: Final = timedelta(milliseconds=1)  # what a stored time may lose


# --- keys -------------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Key:
    kind: KeyKind
    value: str

    @property
    def hashed(self) -> str:
        return hashlib.sha256(f"{self.kind}:{self.value}".encode()).hexdigest()


def address_key(address: str | None) -> str:
    """What one client can't change about its address: an IPv6 address's /64, an IPv4-mapped one's IPv4 address;
    `unknown` without an address."""
    if not address:
        return _UNKNOWN
    try:
        parsed = ipaddress.ip_address(address)
    except ValueError:
        return address.lower()[:64]
    if isinstance(parsed, ipaddress.IPv6Address):
        if parsed.ipv4_mapped is not None:
            return str(parsed.ipv4_mapped)
        return str(ipaddress.IPv6Network((parsed, 64), strict=False))
    return str(parsed)


def account_keys(email_key: str, address: str | None) -> list[Key]:
    """The keys of a sign-in: the account from this address, the account, the address."""
    where = address_key(address)
    return [Key("aa", f"{email_key}|{where}"), Key("a", email_key), Key("ip", where)]


def code_keys(kind: str, address: str | None) -> list[Key]:
    """The keys of a guess at a code of `kind` (setup, verification, reset, invitation)."""
    where = address_key(address)
    return [Key("code", f"{kind}|{where}"), Key("ip", where)]


def email_keys(email_key: str) -> list[Key]:
    return [Key("mail", email_key)]


def second_factor_keys(user_id: uuid.UUID, address: str | None, *, daily: bool = True) -> list[Key]:
    """The keys of a guess at a user's second factor: the user from this address, the user, the address, and (unless
    `daily` is False: a reset, whose code proves the mailbox) the user's day. By the user's id, not the email: the
    guess comes after the password, and the email may change."""
    where = address_key(address)
    keys = [Key("aa", f"2fa|{user_id}|{where}"), Key("a", f"2fa|{user_id}"), Key("ip", where)]
    return [*keys, _second_factor_day(user_id)] if daily else keys


def _second_factor_day(user_id: uuid.UUID) -> Key:
    return Key("sfd", str(user_id))


def sign_up_keys(address: str | None) -> list[Key]:
    """The key of an account made without an invitation: its address."""
    return [Key("su", address_key(address))]


# --- the rule ---------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class State:
    window_start: datetime
    failures: int
    blocked_until: datetime | None = None
    succeeded_at: datetime | None = None


@dataclass(frozen=True)
class Rule:
    kind: KeyKind
    limit: Limit
    block: Callable[[int, int], timedelta] | None  # (failures, limit) → how long, once failures reach the limit


def _doubling(failures: int, limit: int) -> timedelta:
    steps = failures - limit
    return _HOUR if steps >= 6 else min(timedelta(minutes=1) * 2**steps, _HOUR)


def _fixed(length: timedelta) -> Callable[[int, int], timedelta]:
    return lambda failures, limit: length


RULES: Final[dict[str, Callable[[ThrottleLimits], Rule]]] = {
    "aa": lambda limits: Rule("aa", limits.account_address, _doubling),
    "code": lambda limits: Rule("code", limits.account_address, _doubling),
    "a": lambda limits: Rule("a", limits.account, _fixed(timedelta(minutes=1))),
    "ip": lambda limits: Rule("ip", limits.address, _fixed(timedelta(minutes=15))),
    "mail": lambda limits: Rule("mail", limits.emails, None),
    "inv": lambda limits: Rule("inv", limits.invitations, None),
    "su": lambda limits: Rule("su", limits.sign_ups, None),
    "oidc": lambda limits: Rule("oidc", limits.oidc_start, None),
    "ml": lambda limits: Rule("ml", limits.member_lookups, None),
    "sfd": lambda limits: Rule("sfd", limits.second_factor_day, _fixed(timedelta(days=1))),
}


def _fresh(state: State | None, rule: Rule, now: datetime) -> State:
    """The state with its count started over when its window, and a window after its last block, have passed."""
    if state is None:
        return State(window_start=now, failures=0)
    window = rule.limit.window
    quiet = state.blocked_until is None or now >= state.blocked_until + window
    if now >= state.window_start + window and quiet:
        return replace(state, window_start=now, failures=0)
    return state


def on_attempt(state: State | None, rule: Rule, now: datetime) -> tuple[State, timedelta | None]:
    """A guess: refused with the wait while a block is in force (nothing changes); else counted in advance, setting
    a block once the count reaches the limit, and None."""
    if state is not None and state.blocked_until is not None and state.blocked_until > now:
        return state, state.blocked_until - now
    current = _fresh(state, rule, now)
    failures = current.failures + 1
    blocked = current.blocked_until
    if rule.block is not None and failures >= rule.limit.count:
        until = now + rule.block(failures, rule.limit.count)
        blocked = until if blocked is None or until > blocked else blocked
    return replace(current, failures=failures, blocked_until=blocked), None


def on_success(state: State, rule: Rule, now: datetime, *, attempted_at: datetime) -> State:
    """The guess counted at `attempted_at` was right: a pair (or a code's key) starts over and remembers the success;
    an account's or an address's count takes back the guess, and the block it set in advance, if no wrong guess has
    set a later one since: that block then ends where the guess began, which keeps the count from starting over
    sooner than it would have."""
    if rule.kind in ("aa", "code"):
        return State(window_start=now, failures=0, blocked_until=None, succeeded_at=now)
    failures = max(0, state.failures - 1)
    blocked = state.blocked_until
    if failures < rule.limit.count:
        blocked = None
    elif blocked is not None and rule.block is not None:
        own = attempted_at + rule.block(state.failures, rule.limit.count)
        if abs(blocked - own) <= _SAME_INSTANT:
            blocked = attempted_at
    return replace(state, failures=failures, blocked_until=blocked)


def on_email(state: State | None, rule: Rule, now: datetime) -> tuple[State, bool]:
    """An email to send: counted and allowed below the limit, else refused (nothing changes)."""
    current = _fresh(state, rule, now)
    if current.failures >= rule.limit.count:
        return current, False
    return replace(current, failures=current.failures + 1), True


# --- the database -----------------------------------------------------------------------------------------------------


def _state(row: ThrottleRow) -> State:
    return State(row.window_start, row.failures, row.blocked_until, row.succeeded_at)


def _store(row: ThrottleRow, state: State) -> None:
    row.window_start, row.failures = state.window_start, state.failures
    row.blocked_until, row.succeeded_at = state.blocked_until, state.succeeded_at


def _refuse(wait: timedelta | None) -> None:
    """429 `throttle.wait`, with `Retry-After`, when there is a `wait`."""
    if wait is not None:
        seconds = max(1, math.ceil(wait.total_seconds()))
        raise AppError(429, "throttle.wait", params={"seconds": seconds}, headers={"Retry-After": str(seconds)})


class Throttle:
    """The throttle on a database. Each call is a short write of its own: call it before the request opens its own
    transaction, never inside one (SQLite has one writer)."""

    def __init__(self, database: Database, limits: ThrottleLimits, clock: Clock) -> None:
        self._database = database
        self._limits = limits
        self._clock = clock
        self._rules = {kind: make(limits) for kind, make in RULES.items()}
        self._warned = False
        self._lockout: Callable[[uuid.UUID], None] | None = None

    def _locked(self, s: Session, keys: Sequence[Key], now: datetime) -> dict[str, ThrottleRow]:
        """Each key's row, made if missing, locked in the order of their hashes (so two writers never deadlock)."""
        hashes = sorted({key.hashed for key in keys})
        values = [{"key_hash": hashed, "window_start": now, "failures": 0} for hashed in hashes]
        if self._database.dialect_name == "postgresql":
            s.execute(postgresql_insert(ThrottleRow).values(values).on_conflict_do_nothing(index_elements=["key_hash"]))
        else:
            s.execute(sqlite_insert(ThrottleRow).values(values).on_conflict_do_nothing(index_elements=["key_hash"]))
        found = s.scalars(
            select(ThrottleRow).where(ThrottleRow.key_hash.in_(hashes)).order_by(ThrottleRow.key_hash).with_for_update()
        )
        return {row.key_hash: row for row in found}

    def _counted(self, keys: Sequence[Key], rows: dict[str, ThrottleRow], now: datetime) -> list[Key]:
        """The keys that count: without the account's (and its second factor's day) when the pair signed in within
        30 days."""
        remembered = any(
            key.kind == "aa"
            and (succeeded := rows[key.hashed].succeeded_at) is not None
            and now - succeeded < _REMEMBERED
            for key in keys
        )
        return [key for key in keys if not (remembered and key.kind in ("a", "sfd"))]

    def attempt(self, keys: Sequence[Key]) -> timedelta | None:
        """Count a guess before checking it: None to go ahead, or the longest wait among the keys (nothing counted)."""
        return self._attempt(keys, self._clock.now())

    def _attempt(self, keys: Sequence[Key], now: datetime) -> timedelta | None:
        locked: list[str] = []
        with writing(self._database) as s:
            rows = self._locked(s, keys, now)
            counted = self._counted(keys, rows, now)
            outcomes = {key: on_attempt(_state(rows[key.hashed]), self._rules[key.kind], now) for key in counted}
            waits = [wait for _, wait in outcomes.values() if wait is not None]
            if waits:
                return max(waits)
            for key, (state, _) in outcomes.items():
                if key.kind == "ip" and state.blocked_until is not None and state.blocked_until > now:
                    self._warn()
                if key.kind == "sfd" and state.failures == self._rules["sfd"].limit.count:
                    locked.append(key.value)  # this guess reached the day's limit: the lockout begins
                _store(rows[key.hashed], state)
        for value in locked:  # after the count committed: whoever hears of it may write
            self._tell_lockout(uuid.UUID(value))
        return None

    def on_second_factor_lockout(self, callback: Callable[[uuid.UUID], None]) -> None:
        """Call `callback` with the user's id when their second factor's guesses reach the day's limit (once a
        lockout: the guess that reaches it), after the count is stored; its errors are logged, never raised."""
        self._lockout = callback

    def _tell_lockout(self, user_id: uuid.UUID) -> None:
        if self._lockout is None:
            return
        try:
            self._lockout(user_id)
        except Exception:
            _log.exception("telling a user of their second factor's lockout failed")

    def end_second_factor_lockout(self, user_id: uuid.UUID) -> None:
        """Forget the user's second-factor guesses of the day (a reset proved the mailbox and set a new password)."""
        with writing(self._database) as s:
            s.execute(delete(ThrottleRow).where(ThrottleRow.key_hash == _second_factor_day(user_id).hashed))

    def check(self, keys: Sequence[Key]) -> datetime:
        """`attempt`, refusing with 429 `throttle.wait` and `Retry-After` while a key waits; the time the guess was
        counted at, for `succeeded`."""
        attempted_at = self._clock.now()
        wait = self._attempt(keys, attempted_at)
        if wait is not None:
            seconds = max(1, math.ceil(wait.total_seconds()))
            raise AppError(429, "throttle.wait", params={"seconds": seconds}, headers={"Retry-After": str(seconds)})
        return attempted_at

    def succeeded(self, keys: Sequence[Key], attempted_at: datetime) -> None:
        """The guess counted at `attempted_at` was right: take it back."""
        now = self._clock.now()
        with writing(self._database) as s:
            rows = self._locked(s, keys, now)
            for key in self._counted(keys, rows, now):
                row = rows[key.hashed]
                _store(row, on_success(_state(row), self._rules[key.kind], now, attempted_at=attempted_at))

    def allow_email(self, email_key: str) -> bool:
        """Count an email to this address: False past the limit (the caller answers as if it was sent)."""
        return self._allow(email_keys(email_key)[0])

    def allow_invitation(self, organization_id: uuid.UUID) -> bool:
        """Count an invitation emailed by this organization: False past the limit (part C's `invitations`)."""
        return self._allow(Key("inv", str(organization_id)))

    def allow_sign_up(self, address: str | None) -> bool:
        """Count an account made from this address without an invitation: False past the limit, in a fixed window."""
        return self._allow(sign_up_keys(address)[0])

    def sign_up(self, address: str | None) -> None:
        """`allow_sign_up`, refusing with 429 `throttle.wait` and `Retry-After` (until the window ends) past the limit;
        never refunded."""
        _refuse(self._spend(sign_up_keys(address)[0]))

    def oidc_start(self, address: str | None) -> None:
        """Count a provider sign-in started from this address, refusing with 429 `throttle.wait` past the limit
        (`oidc_start`, 300 in 10 minutes by default: an office behind one address); never refunded."""
        _refuse(self._spend(Key("oidc", address_key(address))))

    def member_lookup(self, user_id: uuid.UUID) -> None:
        """Count a colleague looked up by email by this user, refusing with 429 `throttle.wait` past the limit
        (`member_lookups`, 30 an hour by default); never refunded, found or not."""
        _refuse(self._spend(Key("ml", str(user_id))))

    def _allow(self, key: Key) -> bool:
        return self._spend(key) is None

    def _spend(self, key: Key) -> timedelta | None:
        """Count one against `key`'s fixed window: None while below its limit, else how long until the window ends."""
        now = self._clock.now()
        rule = self._rules[key.kind]
        with writing(self._database) as s:
            row = self._locked(s, [key], now)[key.hashed]
            state, allowed = on_email(_state(row), rule, now)
            _store(row, state)
        return None if allowed else state.window_start + rule.limit.window - now

    def prune(self) -> int:
        """Remove the rows that count nothing any more: their windows and blocks past, no recent success."""
        now = self._clock.now()
        longest = max(make(self._limits).limit.window for make in RULES.values())
        old = now - longest
        with writing(self._database) as s:
            result = s.execute(
                delete(ThrottleRow)
                .where(
                    ThrottleRow.window_start <= old,
                    or_(ThrottleRow.blocked_until.is_(None), ThrottleRow.blocked_until <= old),
                    or_(ThrottleRow.succeeded_at.is_(None), ThrottleRow.succeeded_at <= now - _REMEMBERED),
                )
                .execution_options(synchronize_session=False)
            )
            return cast("CursorResult[Any]", result).rowcount

    def _warn(self) -> None:
        if self._warned:
            return
        self._warned = True
        _log.warning(
            "an address was blocked for a quarter hour after %d guesses. If every client seems to come from one "
            "address, the app sees a proxy's: set %sFORWARDED_ALLOW_IPS to the proxy's address",
            self._limits.address.count,
            PREFIX,
        )
