"""A small SMTP server for the tests (part E plan, Task 5): a thread on 127.0.0.1 that speaks enough ESMTP for
`smtplib` (EHLO, STARTTLS, AUTH PLAIN, MAIL, RCPT, DATA, RSET, NOOP, QUIT), over plain TCP or implicit TLS with a
certificate from a CA of the test's own, and that refuses, stalls or drops as a test tells it."""

import base64
import contextlib
import socket
import socketserver
import ssl
import threading
import time
from collections.abc import Generator
from dataclasses import dataclass, field

import trustme

__all__ = ["Behavior", "Received", "SmtpServer", "smtp_server"]


@dataclass(frozen=True)
class Received:
    mail_from: str
    rcpt_to: tuple[str, ...]
    data: bytes
    smtputf8: bool
    tls: bool
    user: str | None


@dataclass
class Behavior:
    """What the server offers and how it answers; a test changes it between sends."""

    starttls: bool = True  # offer STARTTLS (on a plain connection)
    smtputf8: bool = True
    login: tuple[str, str] | None = None  # offer AUTH PLAIN, accepting this user and password
    rcpt_reply: str | None = None  # e.g. "550 5.1.1 <a@example.test> unknown": refuse every recipient so
    data_reply: str | None = None  # the answer to the message's end instead of 250
    drop_in_data: bool = False  # close the connection in the middle of DATA
    trickle: float | None = None  # send the greeting one byte every this many seconds


class _Connection:
    def __init__(self, sock: socket.socket) -> None:
        self.sock = sock
        self.buffer = b""
        self.tls = isinstance(sock, ssl.SSLSocket)

    def line(self) -> bytes | None:
        while b"\r\n" not in self.buffer:
            chunk = self.sock.recv(65536)
            if not chunk:
                return None
            self.buffer += chunk
        line, _, self.buffer = self.buffer.partition(b"\r\n")
        return line

    def say(self, text: str) -> None:
        self.sock.sendall(text.encode() + b"\r\n")


class _Handler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        assert isinstance(self.server, _Server)
        server = self.server.owner
        sock: socket.socket = self.request
        if server.implicit_tls:
            sock = server.server_context.wrap_socket(sock, server_side=True)
        connection = _Connection(sock)
        behavior = server.behavior
        if behavior.trickle is not None:
            for byte in b"220 test.example ESMTP ready\r\n":
                connection.sock.sendall(bytes([byte]))
                time.sleep(behavior.trickle)
            return
        connection.say("220 test.example ESMTP ready")
        mail_from: str | None = None
        recipients: list[str] = []
        smtputf8 = False
        user: str | None = None
        while (raw := connection.line()) is not None:
            command = raw.decode("utf-8", "replace")
            verb = command.split(" ", 1)[0].upper()
            if verb in ("EHLO", "HELO"):
                offered = ["test.example", "8BITMIME", "SIZE 10000000"]
                if behavior.smtputf8:
                    offered.append("SMTPUTF8")
                if behavior.starttls and not connection.tls:
                    offered.append("STARTTLS")
                if behavior.login is not None:
                    offered.append("AUTH PLAIN")
                for line in offered[:-1]:
                    connection.say(f"250-{line}")
                connection.say(f"250 {offered[-1]}")
            elif verb == "STARTTLS" and behavior.starttls and not connection.tls:
                connection.say("220 go ahead")
                connection = _Connection(server.server_context.wrap_socket(connection.sock, server_side=True))
                mail_from, recipients, user = None, [], None
            elif verb == "AUTH" and behavior.login is not None:
                parts = command.split(" ")
                try:
                    _, name, password = base64.b64decode(parts[2]).decode().split("\0")
                except (IndexError, ValueError):
                    connection.say("501 5.5.2 bad AUTH")
                    continue
                if (name, password) == behavior.login:
                    user = name
                    connection.say("235 2.7.0 accepted")
                else:
                    connection.say("535 5.7.8 credentials refused")
            elif verb == "MAIL":
                mail_from = command[len("MAIL FROM:") :].split(" ")[0].strip("<>")
                smtputf8 = " SMTPUTF8" in command.upper()
                recipients = []
                connection.say("250 2.1.0 ok")
            elif verb == "RCPT":
                address = command[len("RCPT TO:") :].split(" ")[0].strip("<>")
                if behavior.rcpt_reply is not None:
                    connection.say(behavior.rcpt_reply)
                elif not address.isascii() and not smtputf8:
                    connection.say("553 5.6.7 an address needs SMTPUTF8")
                else:
                    recipients.append(address)
                    connection.say("250 2.1.5 ok")
            elif verb == "DATA":
                if mail_from is None or not recipients:
                    connection.say("503 5.5.1 no recipients")
                    continue
                connection.say("354 end with <CRLF>.<CRLF>")
                if behavior.drop_in_data:
                    with contextlib.suppress(OSError):
                        connection.sock.shutdown(socket.SHUT_RDWR)
                    return
                lines: list[bytes] = []
                while (body := connection.line()) is not None and body != b".":
                    lines.append(body[1:] if body.startswith(b"..") else body)
                if behavior.data_reply is not None:
                    connection.say(behavior.data_reply)
                    continue
                server.received.append(
                    Received(
                        mail_from, tuple(recipients), b"\r\n".join(lines) + b"\r\n", smtputf8, connection.tls, user
                    )
                )
                mail_from, recipients = None, []
                connection.say("250 2.0.0 queued")
            elif verb in ("RSET", "NOOP"):
                if verb == "RSET":
                    mail_from, recipients = None, []
                connection.say("250 2.0.0 ok")
            elif verb == "QUIT":
                connection.say("221 2.0.0 bye")
                return
            else:
                connection.say("502 5.5.2 not implemented")


class _Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True
    owner: "SmtpServer"

    def handle_error(self, request: object, client_address: object) -> None:
        """A client that hangs up early (a test's deadline, a refused handshake) is no error of the server's."""


@dataclass
class SmtpServer:
    """A running server: its port, what it received, how it behaves, and a client context trusting its CA."""

    implicit_tls: bool
    server_context: ssl.SSLContext
    client_context: ssl.SSLContext
    behavior: Behavior = field(default_factory=Behavior)
    received: list[Received] = field(default_factory=lambda: [])
    port: int = 0
    host: str = "127.0.0.1"


@contextlib.contextmanager
def smtp_server(*, implicit_tls: bool = False, port: int = 0) -> Generator[SmtpServer]:
    """A server on 127.0.0.1 at `port` (0: a free one), until the block ends."""
    ca = trustme.CA()
    served = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    ca.issue_cert("127.0.0.1", "localhost").configure_cert(served)
    client = ssl.create_default_context()
    ca.configure_trust(client)
    found = SmtpServer(implicit_tls=implicit_tls, server_context=served, client_context=client)
    server = _Server(("127.0.0.1", port), _Handler)
    server.owner = found
    found.port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    thread.start()
    try:
        yield found
    finally:
        server.shutdown()
        server.server_close()
