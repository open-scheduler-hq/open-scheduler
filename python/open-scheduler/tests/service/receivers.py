"""Webhook receivers for the delivery tests: an HTTP one that records what it gets and answers as told, raw ones that
misbehave, and a resolver whose answers the test chooses."""

import socket
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest


@dataclass(frozen=True)
class Received:
    path: str
    headers: dict[str, str]  # names in lower case
    body: bytes


@dataclass(frozen=True)
class Reply:
    status: int = 200
    headers: dict[str, str] = field(default_factory=dict[str, str])
    body: bytes = b"ok"
    before: Callable[[], None] | None = None  # runs before the receiver answers


class Receiver:
    """Receives on 127.0.0.1, in threads of its own: records each POST, then answers with the next of `replies`, or
    200 "ok" when there are none left."""

    def __init__(self) -> None:
        self.received: list[Received] = []
        self.replies: list[Reply] = []
        receiver = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers.get("content-length", "0")))
                headers = {name.lower(): value for name, value in self.headers.items()}
                receiver.received.append(Received(self.path, headers, body))
                reply = receiver.replies.pop(0) if receiver.replies else Reply()
                if reply.before is not None:
                    reply.before()
                self.send_response(reply.status)
                for name, value in reply.headers.items():
                    self.send_header(name, value)
                self.send_header("content-length", str(len(reply.body)))
                self.end_headers()
                self.wfile.write(reply.body)

            def log_message(self, format: str, *args: Any) -> None:
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._server.server_port
        self.url = f"http://127.0.0.1:{self.port}"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


class Raw:
    """Listens on 127.0.0.1 and hands each connection to `serve`, one at a time, in a thread of its own. What `serve`
    raises (the client hung up) is kept in `failed`."""

    def __init__(self, serve: Callable[[socket.socket], None]) -> None:
        self._listener = socket.create_server(("127.0.0.1", 0))
        self._listener.settimeout(0.05)
        self.port: int = self._listener.getsockname()[1]
        self.failed: list[OSError] = []
        self._serve = serve
        self._closing = threading.Event()
        self._thread = threading.Thread(target=self._accept, daemon=True)
        self._thread.start()

    def _accept(self) -> None:
        while not self._closing.is_set():
            try:
                connection, _ = self._listener.accept()
            except TimeoutError:
                continue
            with connection:
                connection.settimeout(10)
                try:
                    self._serve(connection)
                except OSError as error:
                    self.failed.append(error)

    def close(self) -> None:
        self._closing.set()
        self._thread.join(15)
        self._listener.close()


def read_request(connection: socket.socket) -> bytes:
    """One HTTP request, read whole (as long as its Content-Length says)."""
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = connection.recv(65536)
        if not chunk:
            return data
        data += chunk
    head, _, body = data.partition(b"\r\n\r\n")
    lengths = [line.split(b":", 1)[1] for line in head.split(b"\r\n") if line.lower().startswith(b"content-length:")]
    length = int(lengths[0]) if lengths else 0
    while len(body) < length:
        chunk = connection.recv(65536)
        if not chunk:
            break
        body += chunk
    return head + b"\r\n\r\n" + body


AddressInfo = tuple[socket.AddressFamily, socket.SocketKind, int, str, tuple[Any, ...]]


class Resolver:
    """Answers `socket.getaddrinfo` for the host names in `addresses` (an empty list: the name doesn't resolve); other
    names resolve as usual. `asked` lists the names it answered for, in order."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, addresses: dict[str, list[str]]) -> None:
        self.addresses = addresses
        self.asked: list[str] = []
        real = socket.getaddrinfo

        def getaddrinfo(
            host: str | bytes | None,
            port: str | int | None,
            family: int = 0,
            type: int = 0,
            proto: int = 0,
            flags: int = 0,
        ) -> list[AddressInfo]:
            if not isinstance(host, str) or host not in self.addresses:
                return real(host, port, family, type, proto, flags)
            self.asked.append(host)
            if not self.addresses[host]:
                raise socket.gaierror(socket.EAI_NONAME, "nodename nor servname provided, or not known")
            assert isinstance(port, int)
            return [_entry(address, port) for address in self.addresses[host]]

        monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)


def _entry(address: str, port: int) -> AddressInfo:
    if ":" in address:
        return (socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (address, port, 0, 0))
    return (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (address, port))
