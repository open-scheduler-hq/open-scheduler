"""The app's API through `TestClient` (part C plan, Task 8): an app on the test database with a recording outbox and
the test clock, a client whose requests come from the app's own origin and from an address each test may change, and
helpers that make users and sign them in through the routes."""

import json
import re
import threading
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import pytest
from sqlalchemy import Engine, event
from starlette.testclient import TestClient
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from open_scheduler.storage import Database
from open_scheduler_app import create_app, passwords, read_app_settings
from open_scheduler_app.sessions import SessionStarted
from open_scheduler_app.state import AppState, app_state
from open_scheduler_app.storage import SettingRow, UserRow, writing

from ..conftest import FakeClock, Secrets
from ..helpers import (
    LOCAL,
    PASSWORD,
    RecordingOutbox,
    app_environ,
    make_organization,
    make_user,
    signed_in_client,
    writes,
)

ORG = "X-Open-Scheduler-Organization"
ADDRESS = "X-Test-Address"


SECRET_FIELDS = ("password", "current", "new", "code", "invitation")


def addressed(app: ASGIApp, secrets: Secrets | None = None) -> ASGIApp:
    """The app, with each request's client address taken from `X-Test-Address` (as a proxy's would be). With
    `secrets`, every password and code a request body carries, and every session cookie and CSRF token an answer
    gives, is recorded, so that a log line holding one fails the test (Review Focus 5)."""

    async def wrapper(scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            for name, value in scope["headers"]:
                if name == b"x-test-address":
                    scope["client"] = (value.decode(), 1234)
        if secrets is None or scope["type"] != "http":
            await app(scope, receive, send)
            return
        recorder = secrets

        async def reading() -> Message:
            message = await receive()
            if message["type"] == "http.request":
                try:
                    body = json.loads(message.get("body", b"") or b"null")
                except ValueError:
                    body = None
                if isinstance(body, dict):
                    for field_name in SECRET_FIELDS:
                        value = cast("dict[str, object]", body).get(field_name)
                        if isinstance(value, str):
                            recorder.secret(value)
            return message

        async def sending(message: Message) -> None:
            if message["type"] == "http.response.start":
                for name, value in message.get("headers", []):
                    if name.lower() == b"set-cookie":
                        cookie = value.decode().split(";", 1)[0].partition("=")[2].strip('"')
                        if cookie:
                            recorder.secret(cookie)
            elif message["type"] == "http.response.body":
                for token in re.findall(rb'"csrf_token":"([^"]+)"', message.get("body", b"")):
                    recorder.secret(token.decode())
            await send(message)

        await app(scope, reading, sending)

    return wrapper


class CountingHasher:
    """The test's fast hasher, counting what it's asked, and noting each call made while its thread held one of the
    watched engine's connections: a password is hashed or verified with no transaction open, so SQLite's one write
    lock isn't held through argon2's work and the wait for a slot (review I3)."""

    def __init__(self, hasher: passwords.Hasher) -> None:
        self.hasher = hasher
        self.hashed = 0
        self.verified = 0
        self.in_transaction: list[str] = []
        self._held = threading.local()

    def watch(self, engine: Engine) -> None:
        def checkout(*_: object) -> None:
            self._held.count = getattr(self._held, "count", 0) + 1

        def checkin(*_: object) -> None:
            self._held.count = getattr(self._held, "count", 0) - 1

        event.listen(engine, "checkout", checkout)
        event.listen(engine, "checkin", checkin)

    def _note(self, what: str) -> None:
        if getattr(self._held, "count", 0) > 0:
            self.in_transaction.append(what)

    def hash(self, password: str) -> str:
        self.hashed += 1
        self._note("hash")
        return self.hasher.hash(password)

    def verify(self, hash: str, password: str) -> bool:
        self.verified += 1
        self._note("verify")
        return self.hasher.verify(hash, password)

    def check_needs_rehash(self, hash: str) -> bool:
        return self.hasher.check_needs_rehash(hash)


@dataclass
class World:
    client: TestClient
    database: Database
    clock: FakeClock
    state: AppState
    outbox: RecordingOutbox
    hasher: CountingHasher
    secrets: Secrets
    sessions: dict[uuid.UUID, SessionStarted] = field(default_factory=dict[uuid.UUID, SessionStarted])

    def user(self, email: str, name: str = "", **options: Any) -> UserRow:
        return make_user(self.database, self.clock, email, name, **options)

    def organization(self, name: str, owner: UserRow) -> uuid.UUID:
        return make_organization(self.database, self.clock, name, owner).id

    def sign_in(self, user: UserRow, organization: uuid.UUID | None = None) -> SessionStarted:
        """Signed in directly (`start_session`), the cookie in the client."""
        started = signed_in_client(self.client, self.database, self.state.settings, self.clock, user, organization)
        self.secrets.secret(started.session_id)
        self.secrets.secret(started.csrf_token)
        self.sessions[user.id] = started
        return started

    def use_cookie(self, session_id: str) -> None:
        """Send this session cookie from now on, and no other."""
        self.client.cookies.clear()
        self.client.cookies.set("os_session", session_id)

    def login(self, email: str, password: str = PASSWORD, *, address: str = "192.0.2.7") -> Any:
        """Sign in through the route, from a sign-in page: without a cookie."""
        self.client.cookies.clear()
        return self.client.post(
            "/api/app/v1/auth/login", json={"email": email, "password": password}, headers={ADDRESS: address}
        )

    def call(
        self,
        method: str,
        path: str,
        body: Any = None,
        *,
        session: SessionStarted | None = None,
        organization: uuid.UUID | None = None,
        headers: dict[str, str] | None = None,
        address: str = "192.0.2.7",
    ) -> Any:
        """A request as `session` (its cookie and CSRF token), or as nobody (no cookie) without one."""
        self.client.cookies.clear()
        if session is not None:
            self.client.cookies.set("os_session", session.session_id)
        sent = {ADDRESS: address, **(writes(session, organization) if session is not None else {}), **(headers or {})}
        if session is None and organization is not None:
            sent[ORG] = str(organization)
        return self.client.request(method, path, json=body, headers=sent)

    def settings(self, key: str, value: Any) -> None:
        """An installation setting, written directly (part D's routes come later)."""
        with writing(self.database) as s:
            found = s.get(SettingRow, key)
            if found is None:
                s.add(SettingRow(key=key, value=value))
            else:
                found.value = value


@pytest.fixture
def world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[World]:
    """The app on `database`, its client from the app's own origin; every password, code, session cookie and CSRF
    token that passes is recorded, so a log line holding one fails the test."""
    hasher = CountingHasher(passwords.HASHER)
    monkeypatch.setattr(passwords, "HASHER", hasher)
    settings = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    secrets.secret(PASSWORD)
    secrets.allow_line("enter the setup code")  # the one line that holds a secret, by design (decision 13)
    outbox = RecordingOutbox(on_code=secrets.secret)
    app = create_app(settings, clock=clock, outbox=outbox)
    state = app_state(app)
    hasher.watch(state.database.engine)
    with TestClient(addressed(app, secrets), base_url=LOCAL, headers={"Origin": LOCAL}) as client:
        yield World(client, database, clock, state, outbox, hasher, secrets)
    assert hasher.in_transaction == [], "a password was hashed or verified inside a transaction"


def problem(response: Any, status: int, code: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"].startswith("application/problem+json"), response.headers
    body = response.json()
    assert body["code"] == code, body
    return body


def fragment_code(link: str) -> str:
    """The code of an emailed link: in its fragment, never its path or query."""
    assert "#code=" in link and "?" not in link, link
    return link.split("#code=", 1)[1]
