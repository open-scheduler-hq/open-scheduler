"""Passwords (M7 spec §4.5; part C plan, decision 8): argon2id with argon2-cffi's defaults, rehashed on sign-in when
they change. Every hash and verify waits for one of four slots, so the process never needs more than about 256 MiB
for them; a dummy hash is verified when there's no user or the account is disabled, so all three answer alike."""

import secrets
import threading
import unicodedata
from typing import Final, Protocol

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

__all__ = ["HASHER", "MAX_LENGTH", "MIN_LENGTH", "hash_password", "normalized", "verify_password"]

MIN_LENGTH: Final = 10
MAX_LENGTH: Final = 256
SLOTS: Final = 4


class Hasher(Protocol):
    def hash(self, password: str) -> str: ...
    def verify(self, hash: str, password: str) -> bool: ...
    def check_needs_rehash(self, hash: str) -> bool: ...


HASHER: Hasher = PasswordHasher()  # tests swap it for cheaper costs
_slots = threading.BoundedSemaphore(SLOTS)
_dummy_lock = threading.Lock()
_dummy: dict[Hasher, str] = {}


def normalized(password: str) -> str:
    return unicodedata.normalize("NFKC", password)


def _dummy_hash(hasher: Hasher) -> str:
    """A hash of no one's password, made the first time it's needed, so commands that never check one don't pay."""
    with _dummy_lock:
        if hasher not in _dummy:
            _dummy[hasher] = hasher.hash(secrets.token_urlsafe(24))
        return _dummy[hasher]


def hash_password(password: str) -> str:
    with _slots:
        return HASHER.hash(normalized(password))


def verify_password(stored: str | None, password: str) -> tuple[bool, str | None]:
    """Whether `password` matches `stored`, and a new hash to store when the costs changed. With `stored` None (no
    such user, or a disabled one), a dummy hash is verified, so the time spent is the same, and the answer is no."""
    hasher = HASHER
    dummy = _dummy_hash(hasher) if stored is None else None
    with _slots:
        try:
            hasher.verify(stored or dummy or "", normalized(password))
        except (VerificationError, InvalidHashError):
            return False, None
        if stored is None:
            return False, None
        return True, hasher.hash(normalized(password)) if hasher.check_needs_rehash(stored) else None
