"""Where the keys that check tokens come from (M6 spec §2.2): PEM public keys, a shared secret, a JWKS fetched and
kept, or the JWKS the issuer's OpenID discovery document names.

A key ring answers `KeyCandidate`s for a token's `kid` and `alg`: only keys that fit the algorithm (an RSA key of at
least 2048 bits for RS*/PS*, the curve ES* names, Ed25519 for EdDSA, a secret long enough for HS*), and, for a JWKS
key that names an `alg` of its own, only that algorithm.

A JWKS is fetched at the first token and kept for an hour. It's fetched again, at most once every 30 seconds, for a
`kid` it doesn't hold, after a known `kid` failed its signature (`note_failure`), and after a failed fetch. One fetch
runs at a time: with keys, a request doesn't wait for it; without, it waits for it, as long as a fetch may take. A
failed fetch keeps the keys there are, for 24 hours after their last good fetch; without keys, `KeysUnavailable`
(503, `Retry-After: 30`).
"""

import http.client
import ipaddress
import json
import logging
import re
import socket
import ssl
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from types import MappingProxyType
from typing import Any, Final, Protocol, cast
from urllib.parse import urlencode, urlsplit

from ..errors import ServiceUnavailable
from ..service.delivery import USER_AGENT, is_global
from .settings import HMAC_MIN_BYTES, url_problems

try:
    from cryptography.exceptions import UnsupportedAlgorithm
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec, ed25519, rsa
    from jwt.algorithms import ECAlgorithm, OKPAlgorithm, RSAAlgorithm
except ImportError as error:  # pragma: no cover - tested in a subprocess
    raise ImportError("open_scheduler.identity checks tokens with PyJWT: pip install 'open-scheduler[jwt]'") from error

__all__ = [
    "FETCH_DEADLINE",
    "FETCH_LIMIT",
    "DiscoveredKeys",
    "FetchError",
    "JwksKeys",
    "KeyCandidate",
    "KeyRing",
    "KeysUnavailable",
    "SecretKey",
    "StaticKeys",
    "default_fetch",
    "fits",
    "http_problem",
]

FETCH_DEADLINE: Final = 5.0  # seconds for a whole fetch
FETCH_LIMIT: Final = 1 << 20  # bytes
KEEP_FOR: Final = 3600.0  # seconds a JWKS is kept before it's fetched again
FETCH_EVERY: Final = 30.0  # seconds at least between two fetches
GIVE_UP: Final = timedelta(hours=24)  # keys this long past their last good fetch aren't used
MAX_UNNAMED: Final = 10  # the most keys a token without `kid` is tried with
MIN_RSA_BITS: Final = 2048
_CHUNK = 64 * 1024

_CURVES: Final[Mapping[str, type[ec.EllipticCurve]]] = {
    "ES256": ec.SECP256R1,
    "ES384": ec.SECP384R1,
    "ES512": ec.SECP521R1,
}
_RSA: Final = frozenset({"RS256", "RS384", "RS512", "PS256", "PS384", "PS512"})
_HMAC_BYTES: Final = HMAC_MIN_BYTES  # RFC 7518 §3.2
_PRIVATE_MEMBERS: Final = frozenset({"d", "p", "q", "dp", "dq", "qi", "oth", "k"})

_log = logging.getLogger(__name__)


def _utc_now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class KeyCandidate:
    """A key a token may be checked with: the key (a `cryptography` public key, or a secret's bytes), its `kid`, and
    the `alg` it names for itself (None: any it fits)."""

    key: object = field(repr=False)  # a secret's bytes must never show
    kid: str | None
    alg: str | None


class KeyRing(Protocol):
    """A source of keys: `candidates` for a token's `kid` and `alg` (it may fetch, and raise `KeysUnavailable`);
    `note_failure` when a key it offered under `kid` failed the token's signature."""

    def candidates(self, kid: str | None, alg: str) -> Sequence[KeyCandidate]: ...

    def note_failure(self, kid: str | None) -> None: ...


class KeysUnavailable(ServiceUnavailable):
    """No keys to check tokens with: none fetched yet, or the last ones more than 24 hours old (M6 spec §2.2). The API
    answers 503 with `Retry-After: 30`, so clients wait instead of asking the user to sign in again."""

    default_code = "identity.keys_unavailable"

    def __init__(self, detail: str) -> None:
        super().__init__(detail, headers={"Retry-After": "30"})


# --- which key fits which algorithm -----------------------------------------------------------------------------------


def fits(key: object, alg: str) -> bool:
    """Whether a token signed with `alg` may be checked with `key` (M6 spec §2.2)."""
    if alg in _RSA:
        return isinstance(key, rsa.RSAPublicKey) and key.key_size >= MIN_RSA_BITS
    curve = _CURVES.get(alg)
    if curve is not None:
        return isinstance(key, ec.EllipticCurvePublicKey) and isinstance(key.curve, curve)
    if alg == "EdDSA":
        return isinstance(key, ed25519.Ed25519PublicKey)
    length = _HMAC_BYTES.get(alg)
    return length is not None and isinstance(key, bytes) and len(key) >= length


def _unusable(key: object) -> str | None:
    """Why a public key can't check any token, or None."""
    if isinstance(key, rsa.RSAPublicKey):
        bits = key.key_size
        return None if bits >= MIN_RSA_BITS else f"an RSA key of {bits} bits (at least {MIN_RSA_BITS})"
    if isinstance(key, ec.EllipticCurvePublicKey):
        name = key.curve.name
        return None if any(isinstance(key.curve, c) for c in _CURVES.values()) else f"an EC key on the curve {name}"
    if isinstance(key, ed25519.Ed25519PublicKey):
        return None
    return f"a key of a kind tokens aren't checked with ({type(key).__name__.lstrip('_')})"


def _offered(candidate: KeyCandidate, alg: str) -> bool:
    return (candidate.alg is None or candidate.alg == alg) and fits(candidate.key, alg)


_PEM_BLOCK = re.compile(r"-----BEGIN [A-Z0-9 ]+-----.*?-----END [A-Z0-9 ]+-----", re.DOTALL)  # one key


# --- keys given ------------------------------------------------------------------------------------------------------


class StaticKeys:
    """PEM public keys (RSA of at least 2048 bits, EC on P-256, P-384 or P-521, or Ed25519), one or more to a text:
    a token signed with any of them passes, so a key can be rotated. `ValueError` for one that isn't such a key,
    without quoting it."""

    def __init__(self, pems: Sequence[str]) -> None:
        loaded: list[KeyCandidate] = []
        # A text may hold several keys, one PEM block after another, as a file of the keys in use does.
        texts = [block for given in pems for block in (_PEM_BLOCK.findall(given) or [given])]
        for n, text in enumerate(texts, 1):
            try:
                key: object = serialization.load_pem_public_key(text.encode())
            except (ValueError, TypeError, UnsupportedAlgorithm):
                raise ValueError(f"public_keys: key {n} isn't a PEM public key") from None
            problem = _unusable(key)
            if problem is not None:
                raise ValueError(f"public_keys: key {n} is {problem}")
            loaded.append(KeyCandidate(key, None, None))
        if not loaded:
            raise ValueError("public_keys: give at least one key")
        self._keys = tuple(loaded)

    def candidates(self, kid: str | None, alg: str) -> Sequence[KeyCandidate]:
        return [candidate for candidate in self._keys if fits(candidate.key, alg)]

    def note_failure(self, kid: str | None) -> None:
        pass


class SecretKey:
    """A shared secret for HMAC: offered to HS256 from 32 bytes, HS384 from 48 and HS512 from 64."""

    def __init__(self, secret: bytes) -> None:
        self._candidate = KeyCandidate(secret, None, None)

    def __repr__(self) -> str:
        return "SecretKey(<hidden>)"

    def candidates(self, kid: str | None, alg: str) -> Sequence[KeyCandidate]:
        return [self._candidate] if fits(self._candidate.key, alg) else []

    def note_failure(self, kid: str | None) -> None:
        pass


# --- fetching ---------------------------------------------------------------------------------------------------------


ERROR_BODY: Final = 2048  # bytes of an error answer's body kept in `FetchError.body`
_BAD_HEADER = re.compile(r"[\r\n\x00]")


class FetchError(OSError):
    """A fetch failed; the text says why. For an answer that came (an error status, a redirect), `status` is its status
    and `body` the first 2 KiB of its body, decoded as UTF-8 with replacement: a token endpoint's error code is there.
    The body is never in the text, which gets logged."""

    def __init__(self, message: str, *, status: int | None = None, body: str | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.body = body


def default_fetch(
    url: str,
    *,
    form: Mapping[str, str] | None = None,
    headers: Mapping[str, str] | None = None,
    deadline_s: float = FETCH_DEADLINE,
    limit: int = FETCH_LIMIT,
) -> bytes:
    """GET `url` (http or https only), or POST `form` there as `application/x-www-form-urlencoded`, and return the
    body, all within `deadline_s` seconds and at most `limit` bytes (M6 spec §2.2; M7 part B, decision 9). `headers`
    add to the request's, such as `Authorization` for a token endpoint (`client_secret_basic`) or userinfo (`Bearer`);
    `Content-Type` isn't one of them (`ValueError`), nor a name or value with a line break (`ValueError`, without
    quoting it). Redirects aren't followed. Proxies come from the environment (`HTTPS_PROXY`, `NO_PROXY`, …), and TLS
    trusts what OpenSSL is given (`SSL_CERT_FILE`, `SSL_CERT_DIR`) or the system's CAs. A watchdog shuts the connection
    at the deadline, so a server that answers a byte at a time can't hold it longer. `FetchError` says what failed."""
    added = dict(headers or {})
    for name, value in added.items():
        if name.lower() == "content-type":
            raise ValueError("headers can't set Content-Type: a form is sent as application/x-www-form-urlencoded")
        if _BAD_HEADER.search(name) or _BAD_HEADER.search(value):
            raise ValueError(f"the header {name.strip()[:40]!r} holds a line break or NUL")
    scheme = urlsplit(url).scheme
    if scheme not in ("http", "https"):
        raise FetchError(f"only http and https URLs are fetched, not {scheme!r}")
    watch = _Watch(deadline_s)
    opener = urllib.request.OpenerDirector()
    for handler in (
        urllib.request.ProxyHandler(urllib.request.getproxies_environment()),
        _HttpHandler(watch),
        _HttpsHandler(watch, ssl.create_default_context()),
        urllib.request.HTTPDefaultErrorHandler(),
        urllib.request.HTTPErrorProcessor(),
    ):
        opener.add_handler(handler)
    sent = {"User-Agent": USER_AGENT, "Accept": "application/json", **added}
    if form is None:
        request = urllib.request.Request(url, headers=sent)
    else:
        sent["Content-Type"] = "application/x-www-form-urlencoded"
        request = urllib.request.Request(url, data=urlencode(form).encode("ascii"), headers=sent, method="POST")
    watch.start()
    try:
        response = opener.open(request, timeout=deadline_s)
        if response is None:  # no handler took the URL
            raise FetchError(f"only http and https URLs are fetched, not {scheme!r}")
        with response:
            return _read(response, watch, limit)
    except FetchError:
        raise
    except urllib.error.HTTPError as error:
        body = _error_body(error)
        if 300 <= error.code < 400:
            message = f"the answer was a redirect ({error.code}), and redirects aren't followed"
            raise FetchError(message, status=error.code, body=body) from None
        raise FetchError(f"the answer was {error.code}", status=error.code, body=body) from None
    except urllib.error.URLError as error:
        raise _failure(error.reason, watch) from None
    except (OSError, http.client.HTTPException, ValueError) as error:
        raise _failure(error, watch) from None
    finally:
        watch.stop()


def _error_body(error: urllib.error.HTTPError) -> str | None:
    """The first `ERROR_BODY` bytes of an error answer's body, decoded; None when it can't be read."""
    try:
        raw = error.read(ERROR_BODY)
    except (OSError, http.client.HTTPException, ValueError):
        return None
    finally:
        error.close()
    return raw.decode("utf-8", errors="replace")


def _read(response: Any, watch: "_Watch", limit: int) -> bytes:
    chunks: list[bytes] = []
    size = 0
    while True:
        if watch.left() <= 0:
            raise _late(watch)
        chunk: bytes = response.read1(_CHUNK)  # at most one read of the socket
        if not chunk:
            break
        size += len(chunk)
        if size > limit:
            raise FetchError(f"the answer holds more than {_size(limit)}")
        chunks.append(chunk)
    if watch.cut:  # cut off: the end of the stream isn't the end of the answer
        raise _late(watch)
    return b"".join(chunks)


def _failure(reason: object, watch: "_Watch") -> FetchError:
    if watch.cut or isinstance(reason, TimeoutError):
        return _late(watch)
    if isinstance(reason, ssl.SSLCertVerificationError):
        return FetchError(f"the certificate was refused: {reason.verify_message}")
    return FetchError(f"the fetch failed: {reason}")


def _late(watch: "_Watch") -> FetchError:
    return FetchError(f"no whole answer within the {watch.seconds:g}-second deadline")


def _size(limit: int) -> str:
    return f"{limit >> 20} MiB" if limit and limit % (1 << 20) == 0 else f"{limit} bytes"


class _Watch:
    """A fetch's deadline: connections made for it are shut when it passes."""

    def __init__(self, seconds: float) -> None:
        self.seconds = seconds
        self.cut = False
        self._end = time.monotonic() + seconds
        self._lock = threading.Lock()
        self._connections: list[http.client.HTTPConnection] = []
        self._timer = threading.Timer(seconds, self._cut)
        self._timer.daemon = True

    def left(self) -> float:
        return self._end - time.monotonic()

    def start(self) -> None:
        self._timer.start()

    def stop(self) -> None:
        self._timer.cancel()

    def add(self, connection: http.client.HTTPConnection) -> None:
        with self._lock:
            self._connections.append(connection)

    def _cut(self) -> None:
        with self._lock:
            self.cut = True
            connections = list(self._connections)
        for connection in connections:
            sock = connection.sock
            if sock is not None:
                with suppress(OSError):  # already closed
                    sock.shutdown(socket.SHUT_RDWR)


def _watched(base: type[http.client.HTTPConnection], watch: _Watch) -> type[http.client.HTTPConnection]:
    class Watched(base):  # type: ignore[valid-type,misc]
        def connect(self) -> None:
            watch.add(self)
            self.timeout = max(watch.left(), 0.001)  # each wait on the socket ends by the deadline
            super().connect()

    return Watched


class _HttpHandler(urllib.request.HTTPHandler):
    def __init__(self, watch: _Watch) -> None:
        super().__init__()
        self._connection = _watched(http.client.HTTPConnection, watch)

    def http_open(self, req: urllib.request.Request) -> http.client.HTTPResponse:
        return self.do_open(self._connection, req)


class _HttpsHandler(urllib.request.HTTPSHandler):
    def __init__(self, watch: _Watch, tls: ssl.SSLContext) -> None:
        super().__init__(context=tls)
        self._tls = tls
        self._connection = _watched(http.client.HTTPSConnection, watch)

    def https_open(self, req: urllib.request.Request) -> http.client.HTTPResponse:
        return self.do_open(self._connection, req, context=self._tls)


def http_problem(url: str) -> str | None:
    """Why keys may not be fetched over http from `url`'s host, or None: every address the host resolves to must be
    non-global (`delivery.is_global`: loopback, private, shared and the like), for a JWKS on a compose network."""
    parts = urlsplit(url)
    host = parts.hostname or ""
    try:
        found = socket.getaddrinfo(host, parts.port or 80, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        return f"the host {host!r} doesn't resolve"
    addresses = {str(info[4][0]).split("%", 1)[0] for info in found}
    if not addresses:
        return f"the host {host!r} doesn't resolve"
    for address in sorted(addresses):
        if is_global(ipaddress.ip_address(address)):
            return f"the host {host!r} has a global address ({address}): http goes only to private addresses"
    return None


# --- a JWKS -----------------------------------------------------------------------------------------------------------

Fetch = Callable[[str], bytes]


class _Fetched:
    """The cache, limits and locking a JWKS shares with discovery; subclasses fetch (`_fetch_now`)."""

    def __init__(
        self,
        *,
        allow_http: bool,
        clock: Callable[[], datetime],
        monotonic: Callable[[], float],
        fetch: Fetch,
    ) -> None:
        self._allow_http = allow_http
        self._clock = clock
        self._monotonic = monotonic
        self._fetch = fetch
        self._fetching = threading.Lock()  # one fetch at a time
        self._state = threading.Lock()  # what follows
        self._named: dict[str, list[KeyCandidate]] = {}
        self._all: list[KeyCandidate] = []
        self._good_at: datetime | None = None  # the last good fetch, on the clock
        self._good_since: float | None = None  # and on the monotonic clock
        self._attempted: float | None = None  # the last fetch, good or not
        self._failed = False  # the last fetch failed
        self._wanted = False  # a known kid failed its signature

    def candidates(self, kid: str | None, alg: str) -> Sequence[KeyCandidate]:
        self._refresh(kid)
        with self._state:
            if self._good_at is None or self._clock() - self._good_at > GIVE_UP:
                raise KeysUnavailable("there are no keys to check tokens with: the JWKS couldn't be fetched")
            if kid is not None:
                return [c for c in self._named.get(kid, ()) if _offered(c, alg)]
            return [c for c in self._all if _offered(c, alg)][:MAX_UNNAMED]

    def note_failure(self, kid: str | None) -> None:
        with self._state:
            if kid is None or kid not in self._named:
                return
            self._wanted = True
        self._refresh(kid)

    def _due(self, kid: str | None) -> bool:
        """Whether to fetch now; under `_state`."""
        now = self._monotonic()
        if self._attempted is not None and now - self._attempted < FETCH_EVERY:
            return False
        if self._good_since is None or now - self._good_since >= KEEP_FOR:
            return True
        return self._failed or self._wanted or (kid is not None and kid not in self._named)

    def _refresh(self, kid: str | None) -> None:
        with self._state:
            have, due = self._good_at is not None, self._due(kid)
        if have and not due:
            return
        # With keys, a request doesn't wait for another's fetch. Without, it waits for the one under way, as long as a
        # fetch may take, even when it may not fetch itself: the first requests all get the first fetch's keys.
        acquired = self._fetching.acquire(timeout=FETCH_DEADLINE + 1) if not have else self._fetching.acquire(False)
        if not acquired:
            return
        try:
            with self._state:
                if not self._due(kid):  # another thread fetched while this one waited
                    return
                self._attempted = self._monotonic()
                self._wanted = False
            self._fetch_now()
        finally:
            self._fetching.release()

    def _fetch_now(self) -> None:
        raise NotImplementedError

    def _url_problem(self, url: str) -> str | None:
        found = url_problems("the URL", url, allow_http=self._allow_http)
        if found:
            return found[0]
        return http_problem(url) if urlsplit(url).scheme == "http" else None

    def _get_json(self, url: str) -> object:
        problem = self._url_problem(url)
        if problem is not None:
            raise FetchError(problem)
        body = self._fetch(url)
        try:
            return json.loads(body)
        except (ValueError, UnicodeDecodeError):
            raise ValueError("the answer isn't JSON") from None

    def _fetch_jwks(self, url: str) -> bool:
        """Fetches the JWKS at `url` and keeps its keys; False when that failed (logged), keeping the keys there are."""
        try:
            named, everyone = _read_jwks(self._get_json(url))
        except Exception as error:  # a host's own fetcher may raise anything: a failed fetch all the same
            _log.warning("the JWKS at %s couldn't be fetched: %s; the keys there are stay in use", url, error)
            with self._state:
                self._failed = True
            return False
        with self._state:
            self._named, self._all = named, everyone
            self._good_at, self._good_since = self._clock(), self._monotonic()
            self._failed = False
        return True


class JwksKeys(_Fetched):
    """The keys of the JWKS at `url` (https, or http with `allow_http` to a host with non-global addresses only).
    `clock` (aware UTC now) and `monotonic` time the cache; `fetch(url) -> bytes` fetches (default `default_fetch`).
    Nothing is fetched until the first `candidates`."""

    def __init__(
        self,
        url: str,
        *,
        allow_http: bool = False,
        clock: Callable[[], datetime] = _utc_now,
        monotonic: Callable[[], float] = time.monotonic,
        fetch: Fetch = default_fetch,
    ) -> None:
        super().__init__(allow_http=allow_http, clock=clock, monotonic=monotonic, fetch=fetch)
        self.url = url

    def _fetch_now(self) -> None:
        self._fetch_jwks(self.url)


class DiscoveredKeys(_Fetched):
    """The keys of the JWKS the issuer's OpenID discovery document names (`<issuer>/.well-known/openid-configuration`).
    The document must name the same issuer, and a `jwks_uri` that follows the rule for `jwks_url`; it's read at the
    first `candidates`, and again whenever a JWKS fetch fails. Otherwise as `JwksKeys`. `metadata()` hands out the
    document."""

    def __init__(
        self,
        issuer: str,
        *,
        allow_http: bool = False,
        clock: Callable[[], datetime] = _utc_now,
        monotonic: Callable[[], float] = time.monotonic,
        fetch: Fetch = default_fetch,
    ) -> None:
        super().__init__(allow_http=allow_http, clock=clock, monotonic=monotonic, fetch=fetch)
        self.issuer = issuer
        self.document_url = issuer.rstrip("/") + "/.well-known/openid-configuration"
        self._jwks_uri: str | None = None
        self._document: Mapping[str, object] | None = None

    def metadata(self) -> Mapping[str, object]:
        """The last good discovery document, read-only: read first if none was yet, as `candidates` does, at most once
        every 30 seconds. Only `issuer` (the same issuer) and `jwks_uri` were checked; the other endpoints' URLs, such
        as `token_endpoint`, are the caller's to vet. `KeysUnavailable` when none could be read."""
        self._refresh(None)
        with self._state:
            document = self._document
        if document is None:
            raise KeysUnavailable("the issuer's discovery document couldn't be read")
        return document

    def _fetch_now(self) -> None:
        known = self._jwks_uri
        if known is not None and self._fetch_jwks(known):
            return
        found = self._discover()
        if found is None:
            with self._state:
                self._failed = True
            return
        self._jwks_uri = found
        if found != known:  # the same URL just failed: the next attempt tries again
            self._fetch_jwks(found)

    def _discover(self) -> str | None:
        """The JWKS URL the document names, or None (logged)."""
        try:
            document = self._get_json(self.document_url)
        except Exception as error:  # a host's own fetcher may raise anything: a failed fetch all the same
            _log.warning("the issuer's discovery document %s couldn't be read: %s", self.document_url, error)
            return None
        if not isinstance(document, dict):
            _log.warning("the issuer's discovery document %s isn't a JSON object", self.document_url)
            return None
        found = cast(dict[str, object], document)
        if found.get("issuer") != self.issuer:
            _log.warning(
                "the discovery document %s names another issuer (%.100r): its keys aren't used",
                self.document_url,
                found.get("issuer"),
            )
            return None
        uri = found.get("jwks_uri")
        if not isinstance(uri, str):
            _log.warning("the discovery document %s has no jwks_uri", self.document_url)
            return None
        problems = url_problems("jwks_uri", uri, allow_http=self._allow_http)
        if problems:
            _log.warning(
                "the discovery document %s names a jwks_uri that isn't used: %s", self.document_url, problems[0]
            )
            return None
        with self._state:
            self._document = MappingProxyType(dict(found))
        return uri


def _read_jwks(document: object) -> tuple[dict[str, list[KeyCandidate]], list[KeyCandidate]]:
    """The signature keys of a JWKS: by `kid`, and all of them. Entries that aren't such keys are skipped, logged."""
    if not isinstance(document, dict):
        raise ValueError("the JWKS isn't a JSON object with a list of keys")
    entries = cast(dict[str, object], document).get("keys")
    if not isinstance(entries, list):
        raise ValueError("the JWKS has no list of keys")
    named: dict[str, list[KeyCandidate]] = {}
    everyone: list[KeyCandidate] = []
    for entry in cast(list[object], entries):
        found = _key(entry)
        if isinstance(found, str):
            kid = cast(dict[str, object], entry).get("kid") if isinstance(entry, dict) else None
            _log.info("a JWKS key was skipped (kid %.100r): %s", kid, found)
            continue
        everyone.append(found)
        if found.kid is not None:
            named.setdefault(found.kid, []).append(found)
    return named, everyone


def _key(entry: object) -> KeyCandidate | str:
    """A JWKS entry's key, or why it's skipped."""
    if not isinstance(entry, dict):
        return "an entry that isn't a JSON object"
    jwk = cast(dict[str, object], entry)
    kid, use, alg, kty = jwk.get("kid"), jwk.get("use"), jwk.get("alg"), jwk.get("kty")
    if kid is not None and not isinstance(kid, str):
        return "a kid that isn't text"
    if not isinstance(kty, str):
        return "a key type (kty) that isn't text"
    if alg is not None and not isinstance(alg, str):
        return "an alg that isn't text"
    if use is not None and use != "sig":
        return f"a key for {use!r:.40}, not signatures"
    if kty == "oct":
        return "a symmetric (oct) key"
    if _PRIVATE_MEMBERS & jwk.keys():
        return "a private key"
    readers: Mapping[object, Callable[[Any], object]] = {
        "RSA": RSAAlgorithm.from_jwk,
        "EC": ECAlgorithm.from_jwk,
        "OKP": OKPAlgorithm.from_jwk,
    }
    reader = readers.get(kty)
    if reader is None:
        return f"a key of the type {kty!r:.40}"
    try:
        key = reader(jwk)
    except Exception:  # a document from elsewhere: whatever a malformed key makes the reader raise
        return "a malformed key"
    problem = _unusable(key)
    if problem is not None:
        return problem
    return KeyCandidate(key, kid, alg)
