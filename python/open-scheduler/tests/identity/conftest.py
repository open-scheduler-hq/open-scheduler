"""Keys, a clock the tests move, and a JWKS server on 127.0.0.1 (over TLS with a trustme CA) that answers as told."""

import json
import ssl
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import jwt
import pytest
import trustme
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, rsa
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePrivateKey
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey
from jwt.algorithms import ECAlgorithm, OKPAlgorithm, RSAAlgorithm

PrivateKey = rsa.RSAPrivateKey | ec.EllipticCurvePrivateKey | ed25519.Ed25519PrivateKey
PublicKey = rsa.RSAPublicKey | ec.EllipticCurvePublicKey | ed25519.Ed25519PublicKey


@pytest.fixture(autouse=True)
def _before_the_bookings(before_the_bookings: None) -> None:
    """The process runs from 2026-12-01 (../conftest.py)."""


@dataclass(frozen=True)
class Keys:
    rsa: RSAPrivateKey
    rsa_other: RSAPrivateKey
    rsa_1024: RSAPrivateKey
    p256: EllipticCurvePrivateKey
    p384: EllipticCurvePrivateKey
    p521: EllipticCurvePrivateKey
    ed25519: Ed25519PrivateKey

    def for_algorithm(self, alg: str) -> PrivateKey:
        if alg.startswith(("RS", "PS")):
            return self.rsa
        return {"ES256": self.p256, "ES384": self.p384, "ES512": self.p521, "EdDSA": self.ed25519}[alg]


@pytest.fixture(scope="session")
def keys() -> Keys:
    return Keys(
        rsa=rsa.generate_private_key(65537, 2048),
        rsa_other=rsa.generate_private_key(65537, 2048),
        rsa_1024=rsa.generate_private_key(65537, 1024),
        p256=ec.generate_private_key(ec.SECP256R1()),
        p384=ec.generate_private_key(ec.SECP384R1()),
        p521=ec.generate_private_key(ec.SECP521R1()),
        ed25519=ed25519.Ed25519PrivateKey.generate(),
    )


def pem(key: PrivateKey) -> str:
    """The key's public half as PEM."""
    return (
        key.public_key()
        .public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        .decode()
    )


def jwk(key: PrivateKey, **extra: Any) -> dict[str, Any]:
    """The key's public half as a JWK, with `extra` members (None leaves one out)."""
    public = key.public_key()
    if isinstance(public, rsa.RSAPublicKey):
        found = RSAAlgorithm.to_jwk(public, as_dict=True)
    elif isinstance(public, ec.EllipticCurvePublicKey):
        found = ECAlgorithm.to_jwk(public, as_dict=True)
    else:
        found = OKPAlgorithm.to_jwk(public, as_dict=True)
    return {**found, **{name: value for name, value in extra.items() if value is not None}}


def private_jwk(key: rsa.RSAPrivateKey, **extra: Any) -> dict[str, Any]:
    return {**RSAAlgorithm.to_jwk(key, as_dict=True), **extra}


def sign(key: PrivateKey | bytes, alg: str, **headers: Any) -> str:
    return jwt.encode({"sub": "alice"}, key, algorithm=alg, headers=headers or None)


def signed_by(token: str, key: object, alg: str) -> bool:
    try:
        jwt.decode(token, key, algorithms=[alg])  # type: ignore[arg-type]
    except jwt.PyJWTError:
        return False
    return True


class Clock:
    """Wall-clock and monotonic time that move only when told."""

    def __init__(self) -> None:
        self.wall = datetime(2026, 12, 5, 9, tzinfo=UTC)
        self.mono = 1000.0

    def now(self) -> datetime:
        return self.wall

    def monotonic(self) -> float:
        return self.mono

    def advance(self, seconds: float) -> None:
        self.wall += timedelta(seconds=seconds)
        self.mono += seconds


@pytest.fixture
def clock() -> Clock:
    return Clock()


@dataclass
class Reply:
    status: int = 200
    body: bytes = b""
    headers: dict[str, str] = field(default_factory=dict[str, str])
    drip: float | None = None  # seconds between the body's bytes
    hold: threading.Event | None = None  # the answer waits for it


class Server:
    """Answers GETs and POSTs on 127.0.0.1 in threads of its own: `replies[path]`, or 404. `requests` lists the paths
    asked; `posted` each POST's path, headers and body."""

    def __init__(self, tls: ssl.SSLContext | None = None) -> None:
        self.replies: dict[str, Reply] = {}
        self.requests: list[str] = []
        self.posted: list[tuple[str, dict[str, str], bytes]] = []
        self.arrived = threading.Condition()
        server = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers.get("content-length", "0")))
                server.posted.append((self.path, {k.lower(): v for k, v in self.headers.items()}, body))
                self.do_GET()

            def do_GET(self) -> None:
                with server.arrived:
                    server.requests.append(self.path)
                    server.arrived.notify_all()
                reply = server.replies.get(self.path, Reply(404, b"not found"))
                if reply.hold is not None:
                    reply.hold.wait(30)
                self.send_response(reply.status)
                for name, value in reply.headers.items():
                    self.send_header(name, value)
                self.send_header("content-length", str(len(reply.body)))
                self.end_headers()
                try:
                    if reply.drip is None:
                        self.wfile.write(reply.body)
                        return
                    for byte in reply.body:
                        self.wfile.write(bytes([byte]))
                        self.wfile.flush()
                        time.sleep(reply.drip)
                except OSError:  # the client gave up
                    pass

            def log_message(self, format: str, *args: Any) -> None:
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        if tls is not None:
            self._server.socket = tls.wrap_socket(self._server.socket, server_side=True)
        self.port = self._server.server_port
        self.base = f"{'https' if tls else 'http'}://127.0.0.1:{self.port}"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def json(self, path: str, document: object, **reply: Any) -> None:
        self.replies[path] = Reply(body=json.dumps(document).encode(), **reply)

    def jwks(self, *entries: object, path: str = "/certs") -> str:
        self.json(path, {"keys": list(entries)})
        return self.base + path

    def wait_for(self, count: int) -> None:
        with self.arrived:
            assert self.arrived.wait_for(lambda: len(self.requests) >= count, 10), self.requests

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


@pytest.fixture
def server() -> Iterator[Server]:
    found = Server()
    yield found
    found.close()


@dataclass(frozen=True)
class Tls:
    server: Server
    ca_file: Path


@pytest.fixture
def tls(tmp_path: Path) -> Iterator[Tls]:
    """A server over TLS with a certificate for 127.0.0.1 from a CA of the test's own; `ca_file` holds the CA."""
    ca = trustme.CA()
    served = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    ca.issue_cert("127.0.0.1").configure_cert(served)
    ca_file = tmp_path / "ca.pem"
    ca.cert_pem.write_to_path(str(ca_file))
    found = Server(served)
    yield Tls(found, ca_file)
    found.close()


Fetcher = Callable[[str], bytes]
