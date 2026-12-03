"""The demo's webhook inbox (M3 spec §9 D): it keeps the newest deliveries in memory, each with its headers, its body
and whether one of the secrets it was given signed it, the way a receiver checks a message (Standard Webhooks).

NOT SECURE, like the rest of the demo: anyone who can reach the server can read the inbox and post to it. A message
the inbox can't check shows as not valid.
"""

import base64
import hashlib
import hmac
import json
import threading
from collections import deque
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import cast

__all__ = ["KEEP", "MAX_BODY", "TOLERANCE", "Delivery", "Inbox", "signed"]

KEEP = 500  # deliveries kept, the newest
MAX_BODY = 1024 * 1024  # bytes; a larger body is refused
TOLERANCE = timedelta(minutes=5)  # how far a message's timestamp may be from now: an old message may be replayed


@dataclass(frozen=True)
class Delivery:
    number: int  # counts up from 1 at the host's start
    received_at: datetime
    type: str | None  # the body's `type`, when the body is a JSON object with one
    valid: bool
    headers: dict[str, str]
    body: str  # as UTF-8, any invalid bytes replaced


class Inbox:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._keys: list[bytes] = []
        self._deliveries: deque[Delivery] = deque(maxlen=KEEP)
        self._received = 0

    def trust(self, secret: str) -> None:
        """Check messages against `secret` (`whsec_` and the base64 of the key) too."""
        with self._lock:
            self._keys.append(base64.b64decode(secret.removeprefix("whsec_")))

    def receive(self, headers: Mapping[str, str], body: bytes, now: datetime) -> Delivery:
        with self._lock:
            keys = list(self._keys)
        valid, kind, text = signed(keys, headers, body, now), _type(body), body.decode("utf-8", errors="replace")
        with self._lock:
            self._received += 1
            delivery = Delivery(self._received, now, kind, valid, dict(headers), text)
            self._deliveries.append(delivery)
        return delivery

    def deliveries(self) -> list[Delivery]:
        """The deliveries kept, newest first."""
        with self._lock:
            return list(reversed(self._deliveries))


def signed(keys: list[bytes], headers: Mapping[str, str], body: bytes, now: datetime) -> bool:
    """Whether one of `keys` signed the message: an HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<body>` among the
    space-separated `v1,<base64>` signatures of `webhook-signature`, with a timestamp within `TOLERANCE` of `now`.
    Header values are as Starlette gives them, decoded as Latin-1."""
    message_id = headers.get("webhook-id", "")
    timestamp = headers.get("webhook-timestamp", "")
    if not (message_id and timestamp.isascii() and timestamp.isdigit() and len(timestamp) <= 12):
        return False
    if abs(now.timestamp() - int(timestamp)) > TOLERANCE.total_seconds():
        return False
    content = f"{message_id}.{timestamp}.".encode("latin-1", errors="replace") + body
    given = [s.encode("latin-1", errors="replace") for s in headers.get("webhook-signature", "").split(" ")]
    for key in keys:
        expected = b"v1," + base64.b64encode(hmac.new(key, content, hashlib.sha256).digest())
        if any(hmac.compare_digest(expected, signature) for signature in given):
            return True
    return False


def _type(body: bytes) -> str | None:
    try:
        message = json.loads(body)
    except (ValueError, RecursionError):  # not JSON, not UTF-8, or nested too deep
        return None
    if not isinstance(message, dict):
        return None
    found = cast("dict[str, object]", message).get("type")
    return found if isinstance(found, str) else None
