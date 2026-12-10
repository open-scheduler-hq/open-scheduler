"""The deadline bounds the whole call (M9 part B plan, decision 17; part A's deferred minor #3): a provider that answers
a byte at a time, or a chunk and then nothing, is cut at the deadline, not after a read timeout per read."""

import socket
import threading
import time
from collections.abc import Iterator

import httpx2
import pytest

from open_scheduler_ai.providers import Message, Network, ProviderError, ProviderSettings
from open_scheduler_ai.providers.anthropic import AnthropicProvider
from open_scheduler_ai.providers.openai import OpenAIProvider
from open_scheduler_ai.providers.transport import deadline_scope, host_resolver, pinned_client

from .wire import KEY, booking

HEAD = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 100000\r\n\r\n"


class Slow:
    """A local server whose answers come slowly: `drip` sends a byte every 0.2 s for 3 s; `stall` sends a chunk at
    once, then nothing for 10 s. Counts the connections it got."""

    def __init__(self, mode: str) -> None:
        self.mode = mode
        self.connections = 0
        self._stop = threading.Event()
        self._listener = socket.socket()
        self._listener.bind(("127.0.0.1", 0))
        self._listener.listen()
        self._listener.settimeout(0.1)
        self.port = self._listener.getsockname()[1]
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self) -> None:
        while not self._stop.is_set():
            try:
                connection, _ = self._listener.accept()
            except TimeoutError:
                continue
            except OSError:
                return
            self.connections += 1
            threading.Thread(target=self._answer, args=(connection,), daemon=True).start()

    def _answer(self, connection: socket.socket) -> None:
        with connection:
            try:
                received = b""
                while b"\r\n\r\n" not in received:
                    received += connection.recv(65536)
                connection.sendall(HEAD)
                if self.mode == "drip":
                    for _ in range(15):
                        connection.sendall(b" ")
                        if self._stop.wait(0.2):
                            return
                else:
                    connection.sendall(b" " * 64)
                    self._stop.wait(10)
            except OSError:
                return

    def close(self) -> None:
        self._stop.set()
        self._listener.close()


@pytest.fixture
def drip() -> Iterator[Slow]:
    server = Slow("drip")
    yield server
    server.close()


@pytest.fixture
def stall() -> Iterator[Slow]:
    server = Slow("stall")
    yield server
    server.close()


def network() -> Network:
    return Network(resolve=host_resolver({"slow.test": ["127.0.0.1"]}))


def read_all(server: Slow) -> None:
    with (
        pinned_client(allow_private=True, environ={}, timeout=30, network=network()) as client,
        client.stream("GET", f"http://slow.test:{server.port}/") as response,
    ):
        for _ in response.iter_bytes():
            pass


def test_deadline_cuts_an_answer_that_drips(drip: Slow) -> None:
    started = time.monotonic()
    with deadline_scope(1.0), pytest.raises(httpx2.ReadTimeout):
        read_all(drip)
    assert time.monotonic() - started < 1.5


def test_deadline_cuts_an_answer_that_stalls_after_a_chunk(stall: Slow) -> None:
    """A read blocked in the socket, with a read timeout of 30 s, ends at the deadline."""
    started = time.monotonic()
    with deadline_scope(1.0), pytest.raises(httpx2.ReadTimeout):
        read_all(stall)
    assert time.monotonic() - started < 1.5


def test_deadline_passed_refuses_before_connecting(drip: Slow) -> None:
    with deadline_scope(0.0), pytest.raises(httpx2.TransportError) as raised:
        read_all(drip)
    assert getattr(raised.value, "code", None) == "ai.timeout" and drip.connections == 0


def test_deadline_scopes_nest_to_the_earlier_end(drip: Slow) -> None:
    started = time.monotonic()
    with deadline_scope(1.0), deadline_scope(60.0), pytest.raises(httpx2.ReadTimeout):
        read_all(drip)
    assert time.monotonic() - started < 1.5


def test_deadline_outside_a_scope_changes_nothing(stall: Slow) -> None:
    """Without a scope, the client's own timeouts hold: a read timeout of 0.5 s ends the stalled answer."""
    with (
        pinned_client(allow_private=True, environ={}, timeout=0.5, network=network()) as client,
        pytest.raises(httpx2.ReadTimeout),
        client.stream("GET", f"http://slow.test:{stall.port}/") as response,
    ):
        for _ in response.iter_bytes():
            pass


@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("kind", ["anthropic", "openai_compatible"])
def test_deadline_bounds_an_adapters_call(drip: Slow, stall: Slow, kind: str, stream: bool) -> None:
    """The review's case: a 2 s deadline took 9.3 s. Through each adapter, streamed or not."""
    for server in (drip, stall):
        settings = ProviderSettings(kind=kind, model="m", key=KEY, base_url=f"http://slow.test:{server.port}")
        provider_type = AnthropicProvider if kind == "anthropic" else OpenAIProvider
        provider = provider_type(settings, allow_private=True, environ={}, network=network())
        request = booking(deadline=1.0, stream=stream, messages=[Message("user", "x")])
        started = time.monotonic()
        try:
            with pytest.raises(ProviderError) as raised:
                provider.complete(request)
        finally:
            provider.close()
        assert raised.value.code == "ai.timeout", (server.mode, raised.value.code)
        assert time.monotonic() - started < 1.5, server.mode
