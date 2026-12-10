"""The support servers of the app's end-to-end tests (part F plan, decision 18), on the loopback only.

One HTTP server holds the test identity provider (part E's `IdentityProvider`, with the real clock) under `/idp`: its
discovery document, JWKS, token and userinfo endpoints, and `/idp/authorize`, which approves at once as the person
last set through `POST /control/identity` (`{subject, email, name, email_verified, deny}`; with `deny` it answers
`error=access_denied`). Its issuer is `http://localhost:<port>/idp`, while the app is on `127.0.0.1`: another site,
so the cookies' SameSite rules take part. The test SMTP server (part E's, without STARTTLS) keeps what it receives:
`GET /control/mail` lists it (to, subject, the text part), `DELETE /control/mail` empties it. `GET /control/ready`
answers once both listen.

The AI stub (M9 part A, Task 7) is an OpenAI-compatible endpoint under `/llm/v1`: `GET /llm/v1/models` lists
`stub-model`, and `POST /llm/v1/chat/completions` answers every request with the JSON object last set through
`POST /control/llm` (`{"ok": true}` at first, the provider test's answer). `{"answers": [...]}` sets several, answered
in turn with the last repeating (M9 part B: a setup's repairs). `GET /control/llm` says how many completions it
answered.

    uv run python -m tests.e2e_servers --http-port 9091 --smtp-port 9025   (from python/open-scheduler-app)
"""

import argparse
import contextlib
import email
import email.policy
import json
import signal
import threading
from collections.abc import Generator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, cast
from urllib.parse import parse_qsl, urlencode, urlsplit

from open_scheduler.identity.keys import FetchError

from .oidc_provider import IdentityProvider
from .smtp_server import Behavior, SmtpServer, smtp_server

__all__ = ["Servers", "running", "serve"]

HOST = "127.0.0.1"
PREFIX = "/idp"
LLM = "/llm/v1"
STUB_MODEL = "stub-model"


@dataclass
class Servers:
    """The running servers: the provider (whose `subject` and `claims` `/control/identity` sets) and the mail."""

    provider: IdentityProvider
    smtp: SmtpServer
    http_host: str
    http_port: int
    smtp_port: int
    deny: bool = False
    llm_answers: list[dict[str, Any]] = field(default_factory=lambda: [{"ok": True}])
    llm_next: int = 0
    llm_requests: int = 0

    @property
    def issuer(self) -> str:
        return self.provider.issuer


def _mail(received: bytes) -> dict[str, str]:
    message = email.message_from_bytes(received, policy=email.policy.default)
    body = message.get_body(preferencelist=("plain",))
    text = cast(EmailMessage, body).get_content() if body is not None else ""
    return {"to": str(message["To"] or ""), "subject": str(message["Subject"] or ""), "text": str(text)}


class _Handler(BaseHTTPRequestHandler):
    @property
    def servers(self) -> Servers:
        return cast(_HttpServer, self.server).servers

    def log_message(self, format: str, *args: Any) -> None:
        """Quiet: the Playwright run shows the app's own log."""

    def _send(self, status: int, body: bytes = b"", content_type: str = "application/json", **headers: str) -> None:
        self.send_response(status)
        if body:
            self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, value: object, status: int = 200) -> None:
        self._send(status, json.dumps(value).encode())

    def _body(self) -> bytes:
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def do_GET(self) -> None:
        servers = self.servers
        path, _, query = self.path.partition("?")
        if path == "/control/ready":
            return self._json({"ready": True})
        if path == "/control/mail":
            return self._json([_mail(found.data) for found in servers.smtp.received])
        if path == "/control/llm":
            return self._json({"requests": servers.llm_requests})
        if path == f"{LLM}/models":
            return self._json(
                {"object": "list", "data": [{"id": STUB_MODEL, "object": "model", "created": 0, "owned_by": "e2e"}]}
            )
        if path == f"{PREFIX}/authorize":
            return self._authorize(query)
        if path.startswith(PREFIX + "/"):
            return self._provider(path, None)
        return self._send(404)

    def do_POST(self) -> None:
        servers = self.servers
        path = self.path.partition("?")[0]
        if path == "/control/identity":
            given = cast(dict[str, Any], json.loads(self._body() or b"{}"))
            servers.provider.subject = str(given["subject"])
            servers.provider.claims = {
                "email": given.get("email"),
                "email_verified": given.get("email_verified", True),
                "name": given.get("name") or str(given["subject"]).title(),
            }
            servers.deny = bool(given.get("deny", False))
            return self._send(204)
        if path == "/control/llm":
            given = cast(dict[str, Any], json.loads(self._body() or b"{}"))
            answers = given.get("answers")
            many = isinstance(answers, list) and answers and set(given) == {"answers"}
            servers.llm_answers = cast(list[dict[str, Any]], answers) if many else [given]
            servers.llm_next = 0
            return self._send(204)
        if path == f"{LLM}/chat/completions":
            return self._completion()
        if path.startswith(PREFIX + "/"):
            form = dict(parse_qsl(self._body().decode()))
            return self._provider(path, form)
        return self._send(404)

    def do_DELETE(self) -> None:
        if self.path.partition("?")[0] == "/control/mail":
            self.servers.smtp.received.clear()
            return self._send(204)
        return self._send(404)

    def _completion(self) -> None:
        """A chat completion whose message is the set answer, as JSON."""
        servers = self.servers
        request = cast(dict[str, Any], json.loads(self._body() or b"{}"))
        servers.llm_requests += 1
        content = json.dumps(servers.llm_answers[min(servers.llm_next, len(servers.llm_answers) - 1)])
        servers.llm_next += 1
        return self._json(
            {
                "id": f"chatcmpl-{servers.llm_requests}",
                "object": "chat.completion",
                "created": int(datetime.now(UTC).timestamp()),
                "model": str(request.get("model") or STUB_MODEL),
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "stop",
                        "message": {"role": "assistant", "content": content, "refusal": None},
                    }
                ],
                "usage": {"prompt_tokens": 42, "completion_tokens": 7, "total_tokens": 49},
            }
        )

    def _provider(self, path: str, form: dict[str, str] | None) -> None:
        """The provider's own endpoints, by its URL (whatever host the request named)."""
        provider = self.servers.provider
        url = provider.issuer + path[len(PREFIX) :]
        headers = {name: value for name, value in self.headers.items()}
        try:
            body = provider.answer(url, form, headers)
        except FetchError as error:
            return self._send(error.status or 500, (error.body or "").encode())
        return self._send(200, body)

    def _authorize(self, query: str) -> None:
        """The provider's sign-in page: approves at once (or denies) and goes back to the redirect URI."""
        servers = self.servers
        given = dict(parse_qsl(query))
        redirect = given.get("redirect_uri", "")
        if servers.deny:
            answer = {"error": "access_denied", "state": given.get("state", "")}
        else:
            answer = servers.provider.approve(f"{servers.provider.issuer}/authorize?{query}")
        separator = "&" if urlsplit(redirect).query else "?"
        return self._send(302, Location=f"{redirect}{separator}{urlencode(answer)}")


class _HttpServer(ThreadingHTTPServer):
    daemon_threads = True
    servers: Servers


@contextlib.contextmanager
def running(http_port: int, smtp_port: int) -> Generator[Servers]:
    """Both servers on 127.0.0.1 (a port of 0: a free one) until the block ends."""
    with smtp_server(port=smtp_port) as smtp:
        smtp.behavior = Behavior(starttls=False)
        http = _HttpServer((HOST, http_port), _Handler)
        port = http.server_address[1]
        provider = IdentityProvider(issuer=f"http://localhost:{port}{PREFIX}", clock=lambda: datetime.now(UTC))
        http.servers = Servers(provider=provider, smtp=smtp, http_host=HOST, http_port=port, smtp_port=smtp.port)
        thread = threading.Thread(target=http.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            yield http.servers
        finally:
            http.shutdown()
            http.server_close()


def serve(http_port: int, smtp_port: int) -> None:
    """Runs both until Ctrl+C or SIGTERM."""
    stop = threading.Event()

    def stopped(number: int, frame: object) -> None:
        stop.set()

    signal.signal(signal.SIGTERM, stopped)
    with running(http_port, smtp_port) as servers:
        print(f"identity provider {servers.issuer}, SMTP {HOST}:{servers.smtp_port}", flush=True)
        with contextlib.suppress(KeyboardInterrupt):
            stop.wait()


def main() -> None:
    parser = argparse.ArgumentParser(description="The support servers of the app's end-to-end tests.")
    parser.add_argument("--http-port", type=int, required=True)
    parser.add_argument("--smtp-port", type=int, required=True)
    arguments = parser.parse_args()
    serve(arguments.http_port, arguments.smtp_port)


if __name__ == "__main__":
    main()
