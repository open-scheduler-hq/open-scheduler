"""TOTP (RFC 6238, over RFC 4226's HOTP) and recovery codes (M7 spec §5.3; part D plan, decisions 3 and 4). Ours, a
few dozen lines over the standard library, so the second factor depends on no package of its own; segno draws the
QR code."""

import base64
import hashlib
import hmac
import io
import re
import secrets
import struct
from datetime import datetime
from typing import Final
from urllib.parse import quote

import segno

__all__ = [
    "DIGITS",
    "RECOVERY_CODES",
    "SECRET_BYTES",
    "STEP",
    "WINDOW",
    "base32",
    "code_at",
    "hotp",
    "matching_step",
    "new_recovery_codes",
    "new_secret",
    "otpauth_uri",
    "qr_svg",
    "recovery_digest",
    "step_at",
]

STEP: Final = 30
DIGITS: Final = 6
WINDOW: Final = 1  # the step before and the step after count too: clocks drift, people type slowly
SECRET_BYTES: Final = 20  # 160 bits, RFC 4226's recommendation
RECOVERY_CODES: Final = 10
_RECOVERY_LENGTH: Final = 16  # base32 characters: 80 bits
_CODE: Final = re.compile(r"[0-9]{6}")
_RECOVERY: Final = re.compile(r"[A-Z2-7]{16}")


def new_secret() -> bytes:
    return secrets.token_bytes(SECRET_BYTES)


def hotp(secret: bytes, counter: int, *, digits: int = DIGITS) -> str:
    """RFC 4226: HMAC-SHA1 of the counter, dynamically truncated to `digits` digits."""
    digest = hmac.new(secret, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(value % 10**digits).zfill(digits)


def step_at(when: datetime) -> int:
    """The TOTP step `when` falls in: whole Unix seconds over STEP, rounded down."""
    return int(when.timestamp()) // STEP


def code_at(secret: bytes, step: int) -> str:
    return hotp(secret, step)


def matching_step(secret: bytes, code: str, *, now: datetime, after: int | None) -> int | None:
    """The latest step within WINDOW of `now`'s, later than `after` (the last step used: no replay), whose code is
    `code`, its spaces removed; None when there's none. Anything but 6 ASCII digits matches nothing. Every step in the
    window is compared, in constant time, so the time taken tells nothing."""
    typed = code.replace(" ", "")
    if not _CODE.fullmatch(typed) or not typed.isascii():
        return None
    current = step_at(now)
    found: int | None = None
    for step in range(max(0, current - WINDOW), current + WINDOW + 1):  # no step before the epoch's
        if hmac.compare_digest(code_at(secret, step), typed) and (after is None or step > after):
            found = step
    return found


def base32(secret: bytes) -> str:
    return base64.b32encode(secret).decode("ascii").rstrip("=")


def otpauth_uri(secret: bytes, *, account: str, issuer: str) -> str:
    """The `otpauth://` URI authenticator apps read: the label is `issuer:account`, each percent-encoded (a `:` or a
    `+` in either would change what the app reads)."""
    label = f"{quote(issuer, safe='')}:{quote(account, safe='')}"
    query = f"secret={base32(secret)}&issuer={quote(issuer, safe='')}&algorithm=SHA1&digits={DIGITS}&period={STEP}"
    return f"otpauth://totp/{label}?{query}"


def qr_svg(uri: str) -> str:
    """The URI as a QR code: an `<svg>` element alone (no XML declaration, no namespace links, no script), for the
    answer itself; it's never served at a URL of its own."""
    out = io.BytesIO()
    segno.make(uri, error="m").save(out, kind="svg", xmldecl=False, svgns=True, nl=False, scale=4, border=2)
    return out.getvalue().decode("utf-8")


def new_recovery_codes() -> list[str]:
    """RECOVERY_CODES distinct codes of 16 base32 characters (80 bits), shown as `ABCD-EFGH-IJKL-MNOP`."""
    codes: set[str] = set()
    while len(codes) < RECOVERY_CODES:
        raw = base32(secrets.token_bytes(10))  # 80 bits: exactly 16 characters
        codes.add("-".join(raw[i : i + 4] for i in range(0, _RECOVERY_LENGTH, 4)))
    return sorted(codes)


def recovery_digest(code: str) -> str | None:
    """The SHA-256 hash a recovery code is stored as, compared without case, spaces or dashes; None for what can't be
    one."""
    typed = code.replace(" ", "").replace("-", "").upper()
    if not _RECOVERY.fullmatch(typed) or not typed.isascii():
        return None
    return hashlib.sha256(typed.encode("ascii")).hexdigest()
