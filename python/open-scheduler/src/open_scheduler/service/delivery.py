"""Delivering webhook messages (M3 spec §7.4 to §7.6).

A delivery (`webhook.delivery`, payload `webhook_id` and `event_id`) builds its message when it runs, from the event in
the log and the webhook as they are then: a webhook deleted, switched off or no longer interested ends the job without
an attempt, and an event pruned since fails it. Each attempt is signed afresh, POSTed to an address checked first, and
logged in `os_webhook_attempt`. A 2xx answer is done, 410 switches the webhook off, and anything else runs again on the
schedule, or at the receiver's `Retry-After`; once 20 attempts in a row failed, the first of them a day or more before,
the webhook is switched off too, so a receiver gone for good stops taking the worker's time. A ping (`webhook.ping`) is
tried once, whether the webhook is on or not. Nothing is sent from inside a transaction: the webhook and the event are
read first, and the attempt written after. The secret is opened with the scheduler's key when it is sealed (M9 spec
§2.5): a process without the key sends nothing, and the delivery waits for one with it, on its schedule.
"""

import base64
import codecs
import contextlib
import hashlib
import hmac
import http.client
import ipaddress
import logging
import re
import socket
import ssl
import threading
import time
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any, Final
from urllib.parse import urlsplit

from pydantic import BaseModel
from sqlalchemy import CursorResult, delete, func, select

from .. import __version__
from ..ids import uuid7
from ..retries import WEBHOOK_RETRIES
from ..secrets import SecretError
from ..storage import Database
from ..storage.base import utcnow
from ..storage.models import Event, Webhook, WebhookAttempt
from ..storage.tenant import OSSession
from . import events, jobs
from .convert import webhook_out
from .event_reads import changed_fields, event_out, without_active_until, without_fields
from .plugin_events import await_plugin
from .webhook_errors import text_of
from .webhook_rules import DELIVERY, PING, matches, private_subject
from .webhooks import open_secret

__all__ = [
    "DEFAULT_TIMEOUT",
    "KEEP_ATTEMPTS",
    "MAX_ANSWER",
    "MAX_RETRY_AFTER",
    "MAX_TIMEOUT",
    "RETRIES",
    "SHARE",
    "SWITCH_OFF_AFTER",
    "SWITCH_OFF_FAILURES",
    "USER_AGENT",
    "Answer",
    "Unreachable",
    "check",
    "is_global",
    "lock_webhook",
    "message",
    "post",
    "prune_attempts",
    "retry_at",
    "sign",
]

DEFAULT_TIMEOUT: Final = timedelta(seconds=15)  # for the whole request (§7.5)
MAX_TIMEOUT: Final = timedelta(minutes=1)  # well inside a job's 5-minute lease, so a delivery never outlives its claim
RETRIES: Final = WEBHOOK_RETRIES  # after the 1st to 9th failed attempt (§7.5), about three days; then `failed`
MAX_RETRY_AFTER: Final = timedelta(hours=24)  # the furthest a receiver's `Retry-After` puts the next attempt
KEEP_ATTEMPTS: Final = timedelta(days=30)
MAX_ANSWER: Final = 1024  # bytes of the answer's body read, and kept with the attempt
USER_AGENT: Final = f"open-scheduler/{__version__}"
SWITCH_OFF_FAILURES: Final = 20  # failed attempts in a row that switch a webhook off, when they span
SWITCH_OFF_AFTER: Final = timedelta(days=1)  # at least this long
SHARE: Final = "webhooks"  # a tenant's deliveries and pings take at most half of a worker's threads (M3 spec §7.2)

_GLOBAL_UNICAST: Final = ipaddress.IPv6Network("2000::/3")
_NAT64: Final = ipaddress.IPv6Network("64:ff9b::/96")  # the well-known prefix; its last 32 bits are the IPv4 address
_SECONDS: Final = re.compile(r"[0-9]{1,12}")

IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
Address = tuple[socket.AddressFamily, tuple[Any, ...]]  # a family and a socket address of it, as `getaddrinfo` gives

_log = logging.getLogger(__name__)


# --- where a delivery may go (§7.6) --------------------------------------------------------------------------------


def is_global(address: IPAddress) -> bool:
    """Whether a delivery may go to the address: when Python's `ipaddress` calls it global, after unwrapping the IPv4
    addresses carried inside IPv6 ones (IPv4-mapped, NAT64's `64:ff9b::/96`, 6to4, and both of Teredo's), and never
    multicast. Other IPv6 addresses must also be global unicast (`2000::/3`), which keeps out what some Python versions
    call global though nothing routes it publicly: IPv4-compatible and site-local addresses (both deprecated),
    local-use NAT64 (`64:ff9b:1::/48`), segment routing, and ranges assigned later."""
    if isinstance(address, ipaddress.IPv4Address):
        return address.is_global and not address.is_multicast
    carried = _carried(address)
    if carried is not None:
        return all(is_global(inner) for inner in carried)
    return address in _GLOBAL_UNICAST and address.is_global


def _carried(address: ipaddress.IPv6Address) -> list[ipaddress.IPv4Address] | None:
    """The IPv4 addresses a packet to `address` ends up at, when the address carries any."""
    if address.ipv4_mapped is not None:
        return [address.ipv4_mapped]
    if address in _NAT64:
        return [ipaddress.IPv4Address(int(address) & 0xFFFFFFFF)]
    if address.sixtofour is not None:
        return [address.sixtofour]
    if address.teredo is not None:
        return list(address.teredo)  # the server and the client
    return None


class Unreachable(Exception):
    """A delivery that can't go out: its host doesn't resolve, or has an address that isn't public."""


def check(host: str, port: int, *, allow_private: bool) -> list[Address]:
    """The addresses a delivery to `host` may connect to, in the resolver's order. `Unreachable` when the host doesn't
    resolve, or, unless `allow_private`, when any of its addresses isn't global: a DNS answer that mixes one in could
    otherwise reach the private network. The error never names the address, which may be an internal one."""
    try:
        found = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
    except (OSError, UnicodeError) as error:  # gaierror, or a label too long for IDNA
        raise Unreachable(text_of("webhook.unresolved")) from error
    families = (socket.AF_INET, socket.AF_INET6)
    addresses = list(dict.fromkeys((family, sockaddr) for family, _, _, _, sockaddr in found if family in families))
    if not addresses:
        raise Unreachable(text_of("webhook.unresolved"))
    if not allow_private and not all(is_global(ipaddress.ip_address(sockaddr[0])) for _, sockaddr in addresses):
        raise Unreachable(text_of("webhook.not_public"))
    return addresses


# --- the POST (§7.5) ------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Answer:
    """What came of a POST: the receiver's status code (None: no answer), the start of its body as text (at most 1 KiB
    of it is read), why the attempt failed if it did, and the answer's `Retry-After` as sent."""

    status: int | None
    response: str = ""
    error: str | None = None
    retry_after: str | None = None

    @property
    def succeeded(self) -> bool:
        return self.status is not None and 200 <= self.status < 300


def post(
    url: str,
    body: bytes,
    headers: Mapping[str, str],
    *,
    timeout: timedelta,
    allow_private: bool,
    tls: ssl.SSLContext | None = None,
) -> Answer:
    """POST `body` to `url`, all of it within `timeout`: resolve and check the host; connect to an address it checked,
    whatever the host resolves to by then, with the URL's host in `Host` and, over https, as the name the certificate
    must hold (`tls`: the context that verifies it; default: the system's CAs); send; read the status, the headers and
    at most 1 KiB of the body. A watchdog shuts the socket at the deadline, so a receiver that answers a byte at a time
    can't hold the attempt longer. Redirects aren't followed, and the standard library's client ignores proxy settings.
    The network and the receiver never make it raise: what went wrong is the answer's `error`."""
    seconds = timeout.total_seconds()
    deadline = time.monotonic() + seconds
    parts = urlsplit(url)
    secure = parts.scheme == "https"
    host = parts.hostname or ""
    port = parts.port or (443 if secure else 80)
    target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")  # never the fragment
    try:
        addresses = check(host, port, allow_private=allow_private)
    except Unreachable as error:
        return Answer(None, error=str(error))
    context = (tls or ssl.create_default_context()) if secure else None
    connection = _Pinned(host, port, addresses, tls=context, timeout=seconds)
    watchdog = threading.Timer(max(deadline - time.monotonic(), 0.0), connection.cut)
    watchdog.daemon = True
    watchdog.start()
    try:
        connection.request("POST", target, body=body, headers=dict(headers))
        response = connection.getresponse()
        status, retry_after = response.status, response.getheader("retry-after")
        text = _text(response.read(MAX_ANSWER))
    except (OSError, http.client.HTTPException) as error:
        return Answer(None, error=_failure(error, expired=connection.expired, seconds=seconds))
    finally:
        watchdog.cancel()
        connection.close()
    if connection.expired:  # cut off: the client takes the end of the stream for the end of the answer
        return Answer(None, error=_failure(TimeoutError(), expired=True, seconds=seconds))
    return Answer(status, text, text_of("webhook.redirect") if 300 <= status < 400 else None, retry_after)


class _Pinned(http.client.HTTPConnection):
    """A connection for the URL's host that connects to addresses checked beforehand, whatever the host resolves to by
    then; over TLS, the certificate must name the URL's host. `cut()`, the watchdog, shuts the socket down, which ends
    whatever waits on it, the TLS handshake included."""

    def __init__(
        self, host: str, port: int, addresses: list[Address], *, tls: ssl.SSLContext | None, timeout: float
    ) -> None:
        super().__init__(host, port, timeout=timeout)
        self.default_port = 443 if tls is not None else 80  # `Host` leaves out the scheme's own port
        self.expired = False
        self._addresses = addresses
        self._tls = tls
        self._watched: socket.socket | None = None
        self._guard = threading.Lock()

    def connect(self) -> None:
        raw = self._dial()
        if self._tls is None:
            self.sock = raw
            return
        try:
            wrapped = self._tls.wrap_socket(raw, server_hostname=self.host, do_handshake_on_connect=False)
        except BaseException:
            raw.close()
            raise
        self.sock = wrapped
        self._watch(wrapped)
        wrapped.do_handshake()

    def _dial(self) -> socket.socket:
        """A socket connected to the first checked address that answers."""
        failure: OSError | None = None
        for family, sockaddr in self._addresses:
            raw = socket.socket(family, socket.SOCK_STREAM)
            try:
                self._watch(raw)
                raw.settimeout(self.timeout)
                raw.connect(sockaddr)
            except OSError as error:
                raw.close()
                if self.expired:
                    raise
                failure = error
                continue
            return raw
        assert failure is not None, "a checked host has an address"
        raise failure

    def _watch(self, sock: socket.socket) -> None:
        """Let the watchdog shut `sock` down; TimeoutError when the deadline passed already."""
        with self._guard:
            if self.expired:
                raise TimeoutError("the deadline passed")
            self._watched = sock

    def cut(self) -> None:
        with self._guard:
            self.expired = True
            watched = self._watched
        if watched is not None:  # not connected yet, or closed already: nothing to shut
            with contextlib.suppress(OSError):  # the plain socket's shutdown, also under TLS: the thread using the
                socket.socket.shutdown(watched, socket.SHUT_RDWR)  # TLS object keeps it


def _failure(error: OSError | http.client.HTTPException, *, expired: bool, seconds: float) -> str:
    """What went wrong, in words for the attempts' log; never an address."""
    if expired or isinstance(error, TimeoutError):
        return text_of("webhook.timeout", seconds=seconds)
    if isinstance(error, http.client.RemoteDisconnected):
        return text_of("webhook.no_answer")
    if isinstance(error, ssl.SSLCertVerificationError):
        return text_of("webhook.certificate", reason=error.verify_message)
    if isinstance(error, ssl.SSLError):
        return text_of("webhook.tls", reason=str(error.reason or error))
    if isinstance(error, ConnectionRefusedError):
        return text_of("webhook.refused")
    if isinstance(error, http.client.HTTPException):
        return text_of("webhook.not_http")
    return text_of("webhook.connection", reason=str(error.strerror or error))


def _text(data: bytes) -> str:
    """The answer's start as text: UTF-8 with invalid bytes replaced, a character cut off at the end left out, and NUL
    (which text columns can't hold) replaced."""
    return codecs.getincrementaldecoder("utf-8")(errors="replace").decode(data).replace("\x00", "�")


def retry_at(value: str | None, now: datetime) -> datetime | None:
    """When a receiver's `Retry-After` (seconds, or an HTTP date) asks for the next attempt, at most 24 hours after
    `now`; None without one, or with one that isn't valid or has passed."""
    if value is None:
        return None
    value = value.strip()
    if _SECONDS.fullmatch(value):
        wait = timedelta(seconds=min(int(value), int(MAX_RETRY_AFTER.total_seconds())))
    else:
        try:
            when = parsedate_to_datetime(value)
        except (TypeError, ValueError, IndexError, OverflowError):
            return None
        wait = min((when if when.tzinfo is not None else when.replace(tzinfo=UTC)) - now, MAX_RETRY_AFTER)
    return now + wait if wait > timedelta(0) else None


# --- the message (§7.4) ---------------------------------------------------------------------------------------------


def sign(secret: str, message_id: str, timestamp: int, body: bytes) -> str:
    """`v1,` and the base64 HMAC-SHA256 of `<message_id>.<timestamp>.<body>`, keyed with the bytes the secret holds
    (`whsec_` and their base64): the Standard Webhooks signature."""
    key = base64.b64decode(secret.removeprefix("whsec_"))
    digest = hmac.new(key, b"%s.%d.%s" % (message_id.encode(), timestamp, body), hashlib.sha256).digest()
    return "v1," + base64.b64encode(digest).decode("ascii")


def message(row: Event, *, include_private: bool) -> tuple[bytes, bool] | None:
    """The event as a webhook gets it: as the log shows it to a reader who may see everything, or, without
    `include_private`, nothing about a private subject and no private fields or comments; a webhook's event never
    holds its `url`, which often holds the receiver's token. Returns the body and whether it holds private data
    (anything a webhook without `include_private` wouldn't get); None when the event doesn't go to the webhook."""
    public = _public(row)
    if not include_private:
        return None if public is None else (public, False)
    everything = _body(row, row.data, row.changes, row.comment)
    return None if everything is None else (everything, everything != public)


def _public(row: Event) -> bytes | None:
    """The body a webhook without `include_private` gets: private fields leave bookings, series and resources as a
    reader without `view_private` sees them, with the fields of the state before the change too."""
    kind, facts = row.subject_kind, row.facts
    if private_subject(kind, facts):
        return None
    hidden: set[str] = set()
    if kind in ("booking", "series"):
        states: list[Mapping[str, Any] | None] = [facts.get("before"), facts.get("after")]
        hidden = {key for state in states if state is not None for key in state["private_keys"]}
    elif kind == "resource":
        hidden = set(facts.get("private_keys", []))
    data, changes = row.data, row.changes
    if hidden:
        data = without_fields(data, hidden)
        changes = None if changes is None else changed_fields(changes, data, hidden)
    if kind == "resource" and facts.get("people"):  # a person's last day, private as their private fields
        data, changes = without_active_until(data, changes)
    return _body(row, data, changes, None)


def _body(row: Event, data: dict[str, Any], changes: dict[str, Any] | None, comment: str | None) -> bytes | None:
    if row.subject_kind == "webhook":
        data = {key: value for key, value in data.items() if key != "url"}
        changes = None if changes is None else {key: value for key, value in changes.items() if key != "url"}
    if row.type.endswith(".updated") and changes == {}:
        return None  # all that changed is left out
    return event_out(row, data, changes, comment).model_dump_json().encode()


class _Ping(BaseModel):
    """A ping's message: no change, so it has no `seq` and isn't in the log."""

    id: uuid.UUID
    type: str
    occurred_at: datetime
    webhook_id: uuid.UUID


# --- the jobs -------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Target:
    """Where an attempt goes, read before it's sent."""

    webhook_id: uuid.UUID
    url: str
    secret: str


def _deliver(running: jobs.Running) -> None:
    payload = running.job.payload
    webhook_id, event_id = uuid.UUID(payload["webhook_id"]), uuid.UUID(payload["event_id"])
    with running.ctx.read() as s:
        webhook = s.get(Webhook, webhook_id)
        if webhook is None:
            return  # deleted, with its attempts
        row = s.get(Event, event_id)
        if row is None:
            raise jobs.GiveUp(f"event {event_id} was pruned from the log before it was delivered")
        if not matches(webhook, row.type, row.workspace_id):
            return  # switched off, or no longer interested
        await_plugin(running.ctx.plugins, row)
        built = message(row, include_private=webhook.include_private)
        if built is None:
            return  # nothing of it may go to the webhook now
        target, event_type = _target(running, webhook), row.type
    body, private = built
    _attempt(running, target, event_id, event_type, body, private=private, at=running.ctx.now())


def _ping(running: jobs.Running) -> None:
    payload = running.job.payload
    webhook_id, message_id = uuid.UUID(payload["webhook_id"]), uuid.UUID(payload["message_id"])
    with running.ctx.read() as s:
        webhook = s.get(Webhook, webhook_id)
        if webhook is None:
            return
        target = _target(running, webhook)
    at = running.ctx.now()
    body = _Ping(id=message_id, type=PING, occurred_at=at, webhook_id=webhook_id).model_dump_json().encode()
    _attempt(running, target, message_id, PING, body, private=False, at=at)


def _target(running: jobs.Running, webhook: Webhook) -> _Target:
    """Where the attempt goes, with the secret opened. Without the key a sealed secret needs, nothing is sent: the job
    runs again on its schedule, and the log says what the process lacks (never a key)."""
    try:
        secret = open_secret(running.scheduler.secrets, webhook.secret, webhook.id)
    except SecretError as error:
        _log.error("webhook %s of tenant %r can't be signed: %s", webhook.id, running.job.tenant_id, error)
        raise jobs.Retry(f"the secret can't be opened: {error}") from None
    return _Target(webhook.id, webhook.url, secret)


@dataclass(frozen=True)
class _Logged:
    """What logging an attempt found: the webhook deleted meanwhile, or failing for so long that it's now off."""

    deleted: bool = False
    switched_off: bool = False


def _attempt(
    running: jobs.Running,
    target: _Target,
    message_id: uuid.UUID,
    message_type: str,
    body: bytes,
    *,
    private: bool,
    at: datetime,
) -> None:
    """Sign and send one attempt, log it, then settle the job: return when the receiver took it; on 410, or when the
    attempt is the 20th failure in a row and the first of them was a day or more before, switch the webhook off and give
    up; otherwise run again (when `Retry-After` says, if later than the schedule)."""
    scheduler = running.scheduler
    timestamp = int(at.timestamp())
    headers = {
        "content-type": "application/json",
        "user-agent": USER_AGENT,
        "webhook-id": str(message_id),
        "webhook-timestamp": str(timestamp),
        "webhook-signature": sign(target.secret, str(message_id), timestamp, body),
    }
    started = time.monotonic()
    answer = post(
        target.url,
        body,
        headers,
        timeout=scheduler.webhook_timeout,
        allow_private=scheduler.webhooks_allow_private_networks,
    )
    duration_ms = round((time.monotonic() - started) * 1000)
    gone = answer.status == 410

    def log_attempt() -> _Logged:
        with running.ctx.write() as s:
            webhook = lock_webhook(s, target.webhook_id, update=not answer.succeeded)
            if webhook is None:
                return _Logged(deleted=True)
            s.add(
                WebhookAttempt(
                    id=uuid7(),
                    webhook_id=webhook.id,
                    message_id=message_id,
                    type=message_type,
                    attempt=running.job.attempt,
                    attempted_at=at,
                    duration_ms=duration_ms,
                    status_code=answer.status,
                    error=answer.error,
                    response=answer.response,
                    succeeded=answer.succeeded,
                    private=private,
                )
            )
            switched_off = False
            if not answer.succeeded and not gone and webhook.active:
                s.flush()
                switched_off = _failing_for_a_day(s, webhook.id, at)
            if (gone or switched_off) and webhook.active:
                before = webhook_out(webhook)
                webhook.active = False
                webhook.updated_at = utcnow()
                # by `open-scheduler`
                events.updated(s, "webhook", before, webhook_out(webhook), workspace_id=None)
            return _Logged(switched_off=switched_off)

    logged = jobs.record(log_attempt)  # the receiver has it: an attempt that isn't logged would be sent again
    if logged.deleted:
        return  # while the attempt was out
    if answer.succeeded:
        return
    if gone:
        raise jobs.GiveUp("the receiver answered 410 Gone: the webhook is switched off")
    if logged.switched_off:
        failed = f"{SWITCH_OFF_FAILURES} attempts in a row failed, the first more than a day ago"
        raise jobs.GiveUp(f"{failed}: the webhook is switched off")
    raise jobs.Retry(
        answer.error or f"the receiver answered {answer.status}", not_before=retry_at(answer.retry_after, at)
    )


def _failing_for_a_day(s: OSSession, webhook_id: uuid.UUID, now: datetime) -> bool:
    """Whether the webhook's attempts since its last success (all those kept, without one) are 20 or more failures, the
    first of them a day or more before `now`."""
    mine = WebhookAttempt.webhook_id == webhook_id
    succeeded = s.scalar(select(func.max(WebhookAttempt.attempted_at)).where(mine, WebhookAttempt.succeeded))
    since = [mine, WebhookAttempt.attempted_at > succeeded] if succeeded is not None else [mine]
    count, first = s.execute(select(func.count(), func.min(WebhookAttempt.attempted_at)).where(*since)).one()
    return count >= SWITCH_OFF_FAILURES and now - first >= SWITCH_OFF_AFTER  # with a count, a first


def lock_webhook(s: OSSession, id: uuid.UUID, *, update: bool) -> Webhook | None:
    """The webhook, locked until the write ends against deletion (`FOR KEY SHARE`), and against other writers too when
    the write changes it (`FOR NO KEY UPDATE`); None when it's gone. `Webhooks.delete` locks it first, so an attempt
    is either logged before a delete, which then takes it along, or not at all."""
    statement = select(Webhook).where(Webhook.id == id)
    locked = (
        statement.with_for_update(key_share=True) if update else statement.with_for_update(read=True, key_share=True)
    )
    return s.scalars(locked).first()


def prune_attempts(db: Database, now: datetime) -> int:
    """Delete the attempts, of every tenant, logged more than 30 days before `now` (M3 spec §7.5); returns how many.
    The worker runs it daily."""
    with db.system_write() as connection:
        result: CursorResult[Any] = connection.execute(
            delete(WebhookAttempt).where(WebhookAttempt.attempted_at < now - KEEP_ATTEMPTS)
        )
        return result.rowcount


def _lane(payload: dict[str, Any]) -> str:
    """A webhook's deliveries and pings go one at a time (M3 spec §7.2): a receiver that doesn't answer holds one of
    the worker's threads, and other webhooks' deliveries go on."""
    return f"webhook:{payload['webhook_id']}"


jobs.KINDS[DELIVERY] = jobs.Kind(_deliver, retries=RETRIES, jitter=0.1, lane=_lane, share=SHARE)
jobs.KINDS[PING] = jobs.Kind(_ping, lane=_lane, share=SHARE)  # tried once
