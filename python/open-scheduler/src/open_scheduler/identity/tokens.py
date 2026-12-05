"""Checking a bearer JWT (M6 spec §2.1, §2.3, §2.6): `TokenChecker.check` reads `Authorization`, checks the token
against the settings and a key ring, and answers a `Checked` (the user, the tenant, when the token expires), a
`Refusal` with the reason the 401 names, or None when there's no bearer token at all.

PyJWT checks the signature, `exp`, `nbf`, `iat` and `aud`. This module picks the one algorithm and the keys, and
checks what PyJWT doesn't, or doesn't on every version the floor allows: header keys and `crit`, `iss` character for
character, the shapes and ranges of the times, required claims, and the claims the user is read from. Refusals are
logged at `info` with the token's `kid`, `iss` and user claim (escaped, cut to 100 characters), at most 10 a minute one
by one, the rest counted; the token itself never is."""

import base64
import binascii
import json
import logging
import math
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Final, cast

from ..hooks import User, reserved_user_id
from .keys import KeyRing, fits
from .settings import JwtSettings

try:
    import jwt
except ImportError as error:  # pragma: no cover - tested in a subprocess
    raise ImportError("open_scheduler.identity checks tokens with PyJWT: pip install 'open-scheduler[jwt]'") from error

__all__ = [
    "ALGORITHM",
    "AUDIENCE",
    "EXPIRED",
    "ISSUER",
    "MALFORMED",
    "NOT_YET",
    "NO_KEY",
    "NO_TENANT",
    "NO_USER",
    "REQUIRED",
    "SIGNATURE",
    "TOO_MANY_GROUPS",
    "Checked",
    "Refusal",
    "TokenChecker",
]

EXPIRED: Final = "the token has expired"
NOT_YET: Final = "the token is not valid yet"
SIGNATURE: Final = "the token's signature is not valid"
ISSUER: Final = "the token is from another issuer"
AUDIENCE: Final = "the token is for another audience"
REQUIRED: Final = "the token lacks a required claim"
ALGORITHM: Final = "the token's algorithm is not allowed"
NO_KEY: Final = "the token has no key that fits"
NO_USER: Final = "the token has no user"
NO_TENANT: Final = "the token has no tenant"
TOO_MANY_GROUPS: Final = "the token has too many groups"
MALFORMED: Final = "the token is malformed"

MAX_TOKEN: Final = 8 * 1024  # characters
MAX_TEXT: Final = 255  # a user id, a name, a group
MAX_TENANT: Final = 64
MAX_GROUPS: Final = 1000
LOG_PER_MINUTE: Final = 10
_LATEST: Final = 253402300799  # 9999-12-31T23:59:59Z: what a datetime holds
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_BASE64URL = re.compile(r"[A-Za-z0-9_-]*")

_log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Checked:
    """A token that passed: its user (id, name, groups), the tenant, when it expires, and when it was issued."""

    user: User
    tenant_id: str
    expires_at: datetime
    issued_at: datetime | None


@dataclass(frozen=True)
class Refusal:
    """A token that didn't pass, and why: one of the reasons the 401 names (M6 spec §2.6)."""

    reason: str


@dataclass
class _Seen:
    """What the unchecked token showed, for the log."""

    header: dict[str, object] = field(default_factory=dict[str, object])
    claims: dict[str, object] = field(default_factory=dict[str, object])


class _Refused(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class TokenChecker:
    """Checks bearer tokens against `settings` with the keys of `keys`. `monotonic` times the refusal log's minutes.
    `check` may raise `KeysUnavailable` (the key ring has no keys): that's no refusal of the token."""

    def __init__(
        self, settings: JwtSettings, keys: KeyRing, *, monotonic: Callable[[], float] = time.monotonic
    ) -> None:
        self.settings = settings
        self.keys = keys
        self._allowed = settings.allowed_algorithms
        self._log = _RefusalLog(monotonic)

    def check(self, authorization: str | None) -> Checked | Refusal | None:
        """The token in `authorization` (`Bearer <token>`, the scheme in any case) checked; None without one."""
        token = _bearer(authorization)
        if token is None:
            return None
        seen = _Seen()
        try:
            return self._check(token, seen)
        except _Refused as refused:
            self._log.refused(refused.reason, seen, self.settings.user_claim)
            return Refusal(refused.reason)

    def _check(self, token: str, seen: _Seen) -> Checked:
        if len(token) > MAX_TOKEN:
            raise _Refused(MALFORMED)
        parts = token.split(".")
        if len(parts) != 3:  # a JWE has five
            raise _Refused(MALFORMED)
        seen.header = _object(parts[0])
        seen.claims = _object(parts[1])
        header, unchecked = seen.header, seen.claims
        alg = header.get("alg")
        if not isinstance(alg, str) or not alg:
            raise _Refused(MALFORMED)
        if "crit" in header or _has_lone_surrogate(header) or _has_lone_surrogate(unchecked):
            raise _Refused(MALFORMED)
        if alg not in self._allowed:
            raise _Refused(ALGORITHM)
        kid = header.get("kid")
        if kid is not None and not isinstance(kid, str):
            raise _Refused(MALFORMED)
        _time(unchecked, "exp", required=True)  # PyJWT takes a numeric string, a boolean, 1e30 …
        _time(unchecked, "iat")
        _time(unchecked, "nbf")
        # The rings check this too; a host's own ring may not, and PyJWT answers a misfit with a bare TypeError.
        keys = [c.key for c in self.keys.candidates(kid, alg) if fits(c.key, alg)]
        if not keys:
            raise _Refused(NO_KEY)
        claims = self._verified(token, alg, kid, keys)
        return self._read(claims)

    def _verified(self, token: str, alg: str, kid: str | None, keys: list[object]) -> dict[str, object]:
        """The claims, once a key's signature and PyJWT's checks pass."""
        settings = self.settings
        options: dict[str, object] = {
            "require": ["exp"],
            "verify_aud": not settings.any_audience,
            "verify_iss": False,  # compared below, character for character
            "verify_sub": False,  # read below, by the settings' rules
            "verify_jti": False,
        }
        audience = list(settings.audience) or None
        for key in keys:
            try:
                found = jwt.decode(
                    token,
                    key,  # pyright: ignore[reportArgumentType] - the keys' own types, chosen to fit `alg`
                    algorithms=[alg],
                    audience=audience,
                    leeway=settings.leeway,
                    options=options,  # pyright: ignore[reportArgumentType]
                )
            except jwt.InvalidSignatureError:
                continue
            except jwt.ExpiredSignatureError:
                raise _Refused(EXPIRED) from None
            except jwt.ImmatureSignatureError:
                raise _Refused(NOT_YET) from None
            except jwt.InvalidAudienceError:
                raise _Refused(AUDIENCE) from None
            except jwt.MissingRequiredClaimError as missing:
                raise _Refused(AUDIENCE if missing.claim == "aud" else MALFORMED) from None
            except (jwt.PyJWTError, TypeError, ValueError, OverflowError, RecursionError):
                raise _Refused(MALFORMED) from None
            return cast(dict[str, object], found)
        if kid is not None:
            self.keys.note_failure(kid)  # a provider may have reused the kid for a new key
        raise _Refused(SIGNATURE)

    def _read(self, claims: dict[str, object]) -> Checked:
        settings = self.settings
        iss = claims.get("iss")
        if iss is not None and not isinstance(iss, str):
            raise _Refused(MALFORMED)
        if iss != settings.issuer:
            raise _Refused(ISSUER)
        issued = _time(claims, "iat")
        if issued is not None and issued > time.time() + settings.leeway.total_seconds():
            raise _Refused(NOT_YET)  # PyJWT checks it too, though not on every version the floor allows
        for name, wanted in settings.required_claims.items():
            if not _holds(_claim(claims, name), wanted, split=name == "scope"):
                raise _Refused(REQUIRED)
        user = self._user(claims)
        tenant = self._tenant(claims)
        expires = _time(claims, "exp", required=True)
        assert expires is not None
        return Checked(
            user,
            tenant,
            datetime.fromtimestamp(expires, UTC),
            None if issued is None else datetime.fromtimestamp(issued, UTC),
        )

    def _user(self, claims: dict[str, object]) -> User:
        settings = self.settings
        sub = _claim(claims, settings.user_claim)
        if isinstance(sub, str) and _CONTROL.search(sub):
            raise _Refused(MALFORMED)
        if not isinstance(sub, str) or not 1 <= len(sub) <= MAX_TEXT or reserved_user_id(sub):
            raise _Refused(NO_USER)
        name = ""
        for claim in settings.name_claims:
            value = _claim(claims, claim)
            if isinstance(value, str) and value:
                # Only shown, never matched: a control character becomes a space instead of refusing the token.
                name = _CONTROL.sub(" ", value[:MAX_TEXT])
                break
        return User(id=sub, display_name=name, groups=self._groups(claims))

    def _groups(self, claims: dict[str, object]) -> tuple[str, ...]:
        value = _claim(claims, self.settings.groups_claim)
        if isinstance(value, str):
            entries: list[object] = [value]
        elif isinstance(value, list):
            entries = cast(list[object], value)
        else:
            return ()
        if len(entries) > MAX_GROUPS:  # never cut: a mapped group mustn't go missing
            raise _Refused(TOO_MANY_GROUPS)
        groups: dict[str, None] = {}  # in order, once each
        for entry in entries:
            if not isinstance(entry, str):
                continue
            if _CONTROL.search(entry):
                raise _Refused(MALFORMED)
            if 1 <= len(entry) <= MAX_TEXT:
                groups[entry] = None
        return tuple(groups)

    def _tenant(self, claims: dict[str, object]) -> str:
        settings = self.settings
        if settings.tenant_claim is None:
            return settings.fixed_tenant or "default"
        tenant = _claim(claims, settings.tenant_claim)
        if isinstance(tenant, str) and _CONTROL.search(tenant):
            raise _Refused(MALFORMED)
        if not isinstance(tenant, str) or not 1 <= len(tenant) <= MAX_TENANT:
            raise _Refused(NO_TENANT)
        return tenant


def _bearer(authorization: str | None) -> str | None:
    if authorization is None:
        return None
    scheme, _, rest = authorization.strip().partition(" ")
    if scheme.lower() != "bearer":
        return None
    return rest.strip() or None


def _object(part: str) -> dict[str, object]:
    """A token part's JSON object; malformed otherwise."""
    if not _BASE64URL.fullmatch(part):
        raise _Refused(MALFORMED)
    try:
        data = base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))
        found: object = json.loads(data.decode("utf-8"))
    except (binascii.Error, ValueError, RecursionError):
        raise _Refused(MALFORMED) from None
    if not isinstance(found, dict):
        raise _Refused(MALFORMED)
    return cast(dict[str, object], found)


def _time(claims: dict[str, object], name: str, *, required: bool = False) -> float | None:
    """A time claim as seconds since 1970, which must be a number from 1970 to 9999; None when absent."""
    if name not in claims:
        if required:
            raise _Refused(MALFORMED)
        return None
    value = claims[name]
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise _Refused(MALFORMED)
    if not (math.isfinite(value) and 0 <= value <= _LATEST):
        raise _Refused(MALFORMED)
    return float(value)


def _claim(claims: dict[str, object], name: str) -> object:
    """A claim by its exact name; when there's none and the name holds dots, a path into nested objects."""
    if name in claims:
        return claims[name]
    if "." not in name:
        return None
    node: object = claims
    for piece in name.split("."):
        if not isinstance(node, dict):
            return None
        entries = cast(dict[object, object], node)
        if piece not in entries:
            return None
        node = entries[piece]
    return node


def _holds(value: object, wanted: str, *, split: bool) -> bool:
    """Whether a claim equals `wanted` or, as a list (or a space-separated `scope`), holds it."""
    if isinstance(value, str):
        return wanted in value.split() if split else value == wanted
    if isinstance(value, list):
        return wanted in [entry for entry in cast(list[object], value) if isinstance(entry, str)]
    return False


def _has_lone_surrogate(value: object) -> bool:
    """Whether any text in a JSON value, keys included, holds a lone surrogate (JSON's `\\ud800` escapes make them)."""
    stack: list[object] = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, str):
            try:
                item.encode("utf-8")
            except UnicodeEncodeError:
                return True
        elif isinstance(item, dict):
            entries = cast(dict[object, object], item)
            stack.extend(entries.keys())
            stack.extend(entries.values())
        elif isinstance(item, list):
            stack.extend(cast(list[object], item))
    return False


def _shown(value: object) -> str:
    """A value from an unchecked token, for the log: escaped, and cut to 100 characters."""
    return repr(value)[:100]


class _RefusalLog:
    """Logs refusals: 10 a minute one by one; past that, a count at the first refusal of a later minute."""

    def __init__(self, monotonic: Callable[[], float]) -> None:
        self._monotonic = monotonic
        self._lock = threading.Lock()
        self._began: float | None = None
        self._logged = 0
        self._skipped = 0

    def refused(self, reason: str, seen: _Seen, user_claim: str) -> None:
        with self._lock:
            now = self._monotonic()
            skipped = 0
            if self._began is None or now - self._began >= timedelta(minutes=1).total_seconds():
                skipped, self._skipped = self._skipped, 0
                self._began, self._logged = now, 0
            alone = self._logged < LOG_PER_MINUTE
            if alone:
                self._logged += 1
            else:
                self._skipped += 1
        if skipped:
            _log.info("%d more tokens were refused in the minute before, not logged one by one", skipped)
        if alone:
            _log.info(
                "refused a token: %s (kid %s, iss %s, %s %s)",
                reason,
                _shown(seen.header.get("kid")),
                _shown(seen.claims.get("iss")),
                user_claim,
                _shown(_claim(seen.claims, user_claim)),
            )
