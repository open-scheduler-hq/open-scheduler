"""Every request to a provider goes through here (M9 spec §2.3; part A plan, Architecture "One transport").

- A host's addresses are checked as webhooks' are (`delivery.check`: public addresses only, IPv4 inside IPv6 too),
  resolved once, and the connection is made to a checked address: a name that resolves public, then private, can't
  reach the private network. Private and loopback addresses only when the operator allowed private networks.
- `http` only to an address the private-network rule allowed: a key never travels in clear to the internet.
- No redirect is followed: a 3xx answer is refused.
- An answer is read up to 4 MiB.
- A proxy from `HTTPS_PROXY` (and `NO_PROXY`) is used for public hosts; the host is still checked first.
- Inside `deadline_scope`, the whole call ends by its deadline (M9 part B plan, decision 17): no request is sent
  after it, each phase's timeout is cut to the time left, and once the headers are in, a watchdog shuts the
  connection's socket at the deadline, so a read blocked in it ends then.

The SDKs get an `httpx2.Client` with this transport, `trust_env=False`, no redirects, and no headers of the
environment's."""

import ipaddress
import socket
import threading
import time
from collections.abc import Callable, Generator, Iterable, Iterator, Mapping
from contextlib import contextmanager, suppress
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Final

import httpcore2
import httpx2

from open_scheduler.service.delivery import Address, Unreachable, check, is_global

__all__ = [
    "MAX_ANSWER",
    "Network",
    "PinnedBackend",
    "PinnedTransport",
    "Refused",
    "deadline_scope",
    "host_resolver",
    "pinned_client",
    "proxy_for",
]

MAX_ANSWER: Final = 4 * 1024 * 1024
Resolver = Callable[[str, int, bool], list[Address]]


class Refused(httpx2.TransportError):
    """A request this transport won't make, or an answer it won't take; `code` is the provider error's code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


_END: ContextVar[float | None] = ContextVar("open_scheduler_ai_deadline", default=None)


@contextmanager
def deadline_scope(seconds: float) -> Generator[None]:
    """Requests made inside end within `seconds` from now (`time.monotonic`), in this thread or task; inside another
    scope, by the earlier of the two ends."""
    end = time.monotonic() + seconds
    outer = _END.get()
    token = _END.set(end if outer is None else min(outer, end))
    try:
        yield
    finally:
        _END.reset(token)


def _resolve(host: str, port: int, allow_private: bool) -> list[Address]:
    return check(host, port, allow_private=allow_private)


class PinnedBackend(httpcore2.NetworkBackend):
    """Connects only to addresses `resolve` checked, whatever the name resolves to by then."""

    def __init__(self, resolve: Resolver, allow_private: bool, inner: httpcore2.NetworkBackend | None = None) -> None:
        self._resolve = resolve
        self._allow_private = allow_private
        self._inner = inner or httpcore2.SyncBackend()

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore2.NetworkStream:
        try:
            addresses = self._resolve(host, port, self._allow_private)
        except Unreachable as error:
            raise httpcore2.ConnectError(f"refused: {error}") from error
        failure: Exception | None = None
        for _, sockaddr in addresses:
            try:
                return self._inner.connect_tcp(
                    str(sockaddr[0]), port, timeout=timeout, local_address=local_address, socket_options=socket_options
                )
            except (httpcore2.ConnectError, httpcore2.ConnectTimeout) as error:
                failure = error
        assert failure is not None, "a checked host has an address"
        raise failure

    def connect_unix_socket(self, *args: Any, **kwargs: Any) -> httpcore2.NetworkStream:
        raise httpcore2.ConnectError("unix sockets aren't used")

    def sleep(self, seconds: float) -> None:
        self._inner.sleep(seconds)


class _Watchdog:
    """Shuts the answer's socket at `end`, which wakes a read blocked in it (closing it from another thread
    doesn't, on every system). Only for answers that came over a socket of ours."""

    def __init__(self, response: httpx2.Response, end: float) -> None:
        stream = response.extensions.get("network_stream")
        found = stream.get_extra_info("socket") if stream is not None else None
        self._socket = found if isinstance(found, socket.socket) else None
        self._timer: threading.Timer | None = None
        if self._socket is not None:
            self._timer = threading.Timer(max(0.0, end - time.monotonic()), self._shut)
            self._timer.daemon = True
            self._timer.start()

    def _shut(self) -> None:
        assert self._socket is not None
        with suppress(OSError):  # already closed
            self._socket.shutdown(socket.SHUT_RDWR)

    def cancel(self) -> None:
        if self._timer is not None:
            self._timer.cancel()


class _Capped(httpx2.SyncByteStream):
    """An answer read up to `limit` bytes and, with an `end`, until then: past it, `httpx2.ReadTimeout`."""

    def __init__(self, inner: httpx2.SyncByteStream, limit: int, end: float | None, watchdog: _Watchdog | None) -> None:
        self._inner = inner
        self._limit = limit
        self._end = end
        self._watchdog = watchdog

    def _late(self) -> bool:
        return self._end is not None and time.monotonic() >= self._end

    def __iter__(self) -> Iterator[bytes]:
        read = 0
        try:
            for chunk in self._inner:
                if self._late():
                    raise httpx2.ReadTimeout("the deadline passed")
                read += len(chunk)
                if read > self._limit:
                    raise Refused("ai.provider_error", f"the answer is longer than {self._limit} bytes")
                yield chunk
        except (httpx2.TimeoutException, Refused):
            raise
        except Exception as error:  # the watchdog shut the socket: the read failed because the deadline passed
            if self._late():
                raise httpx2.ReadTimeout("the deadline passed") from error
            raise
        finally:
            if self._watchdog is not None:
                self._watchdog.cancel()
        if self._late():
            raise httpx2.ReadTimeout("the deadline passed")

    def close(self) -> None:
        if self._watchdog is not None:
            self._watchdog.cancel()
        self._inner.close()


def _no_proxy(host: str, rules: str) -> bool:
    for rule in (item.strip().lower() for item in rules.split(",")):
        if not rule:
            continue
        if rule == "*" or host == rule.lstrip(".") or host.endswith("." + rule.lstrip(".")):
            return True
    return False


def proxy_for(host: str, environ: Mapping[str, str]) -> str | None:
    """The proxy `HTTPS_PROXY` names for `host`, unless `NO_PROXY` exempts it."""
    proxy = environ.get("HTTPS_PROXY") or environ.get("https_proxy")
    if not proxy:
        return None
    if _no_proxy(host.lower(), environ.get("NO_PROXY") or environ.get("no_proxy") or ""):
        return None
    return proxy


@dataclass(frozen=True)
class Network:
    """How requests reach the network; tests replace parts. `resolve`: a host's checked addresses (`delivery.check`'s
    rules); `send`: the transport that sends a checked request (None: httpx2's own, dialling through
    `PinnedBackend`); `backend`: the sockets `PinnedBackend` dials with."""

    resolve: Resolver = _resolve
    send: httpx2.BaseTransport | None = None
    backend: httpcore2.NetworkBackend | None = None


def _clear_only(resolve: Resolver) -> Resolver:
    """For `http`: the addresses only when none is public, whatever the private-network rule says."""

    def checked(host: str, port: int, allow_private: bool) -> list[Address]:
        addresses = resolve(host, port, allow_private)
        if any(is_global(ipaddress.ip_address(sockaddr[0])) for _, sockaddr in addresses):
            raise Unreachable("http only reaches private networks: use https")
        return addresses

    return checked


class PinnedTransport(httpx2.BaseTransport):
    """Checks each request's host, then sends it; see the module's docstring. `keep_header` says which request
    headers go out (the rest, such as an SDK's environment-made ones, are dropped)."""

    def __init__(
        self,
        *,
        allow_private: bool,
        environ: Mapping[str, str],
        keep_header: Callable[[str], bool] | None = None,
        network: Network | None = None,
        max_answer: int = MAX_ANSWER,
    ) -> None:
        self._allow_private = allow_private
        self._environ = environ
        self._keep = keep_header
        self._network = network or Network()
        self._max_answer = max_answer
        self._own: dict[str, httpx2.BaseTransport] = {}
        self._guard = threading.Lock()

    def _pinned(self, scheme: str) -> httpx2.BaseTransport:
        """httpx2's transport over our backend, one for https and one for http (whose backend refuses public
        addresses)."""
        resolve = self._network.resolve if scheme == "https" else _clear_only(self._network.resolve)
        transport = httpx2.HTTPTransport(trust_env=False, retries=0)
        transport._pool._network_backend = PinnedBackend(resolve, self._allow_private, self._network.backend)  # pyright: ignore[reportPrivateUsage]
        return transport

    def transport_for(self, url: httpx2.URL, *, public: bool = True) -> httpx2.BaseTransport:
        """`public`: whether the host's checked addresses are all public. Only those go through `HTTPS_PROXY`: the
        proxy resolves the name again, so a private host's checked address wouldn't be the one dialled."""
        if self._network.send is not None:
            return self._network.send
        proxy = proxy_for(url.host, self._environ) if url.scheme == "https" and public else None
        key = f"proxy {proxy}" if proxy is not None else url.scheme
        with self._guard:
            found = self._own.get(key)
            if found is None:
                found = (
                    httpx2.HTTPTransport(trust_env=False, retries=0, proxy=proxy)
                    if proxy is not None
                    else self._pinned(url.scheme)
                )
                self._own[key] = found
            return found

    def check(self, url: httpx2.URL) -> list[Address]:
        """The host's checked addresses; `Refused` when the request mayn't go: its scheme, an address that doesn't
        resolve or isn't allowed, or `http` to a public address."""
        if url.scheme not in ("http", "https"):
            raise Refused("ai.address_refused", f"the scheme {url.scheme!r} isn't used")
        port = url.port or (443 if url.scheme == "https" else 80)
        resolve = self._network.resolve if url.scheme == "https" else _clear_only(self._network.resolve)
        try:
            return resolve(url.host, port, self._allow_private)
        except Unreachable as error:
            code = "ai.unreachable" if "resolve" in str(error) else "ai.address_refused"
            raise Refused(code, str(error)) from None

    def handle_request(self, request: httpx2.Request) -> httpx2.Response:
        end = _END.get()
        if end is not None:
            left = end - time.monotonic()
            if left <= 0:
                raise Refused("ai.timeout", "the deadline passed")
            given = dict(request.extensions.get("timeout") or {})
            request.extensions["timeout"] = {
                phase: left if given.get(phase) is None else min(float(given[phase]), left)
                for phase in ("connect", "read", "write", "pool")
            }
        addresses = self.check(request.url)
        if self._keep is not None:
            for name in [name for name in request.headers if not self._keep(name)]:
                del request.headers[name]
        # Uncompressed: the cap counts what is read, and a compressed answer would grow past it once decoded.
        request.headers["Accept-Encoding"] = "identity"
        public = all(is_global(ipaddress.ip_address(sockaddr[0])) for _, sockaddr in addresses)
        response = self.transport_for(request.url, public=public).handle_request(request)
        if 300 <= response.status_code < 400:
            response.close()
            raise Refused("ai.provider_error", f"the provider redirected ({response.status_code}): not followed")
        encoding = response.headers.get("Content-Encoding", "identity").strip().lower()
        if encoding not in ("", "identity"):
            response.close()
            raise Refused("ai.provider_error", f"the answer is compressed ({encoding}) though it wasn't asked to be")
        watchdog = _Watchdog(response, end) if end is not None else None
        response.stream = _Capped(response.stream, self._max_answer, end, watchdog)  # type: ignore[arg-type]
        return response

    def close(self) -> None:
        with self._guard:
            for transport in self._own.values():
                transport.close()
            self._own.clear()


def pinned_client(
    *,
    allow_private: bool,
    environ: Mapping[str, str],
    timeout: float,
    keep_header: Callable[[str], bool] | None = None,
    network: Network | None = None,
) -> httpx2.Client:
    """The client a provider's SDK gets: our transport, no redirects, nothing from the environment."""
    transport = PinnedTransport(allow_private=allow_private, environ=environ, keep_header=keep_header, network=network)
    return httpx2.Client(transport=transport, follow_redirects=False, trust_env=False, timeout=timeout)


def host_resolver(table: Mapping[str, list[str]]) -> Resolver:
    """A resolver for tests: each host's addresses from `table`, checked as `delivery.check` checks them."""

    def resolve(host: str, port: int, allow_private: bool) -> list[Address]:
        found = table.get(host)
        if not found:
            raise Unreachable("the host name doesn't resolve")
        addresses: list[Address] = [(socket.AF_INET6 if ":" in ip else socket.AF_INET, (ip, port)) for ip in found]
        if not allow_private and not all(is_global(ipaddress.ip_address(ip)) for ip in found):
            raise Unreachable("the host has an address that isn't public")
        return addresses

    return resolve
