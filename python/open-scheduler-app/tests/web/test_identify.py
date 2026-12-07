"""`Identify` (part C plan, decisions 4 and 7): who calls, in which organization, and the CSRF and Origin rules, on
a small app whose routes echo the caller (Review Focus 1 and 2)."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import delete, event, func, select
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route, WebSocketRoute
from starlette.testclient import TestClient
from starlette.websockets import WebSocket, WebSocketDisconnect

from open_scheduler.storage import Database
from open_scheduler_app.sessions import SessionStarted, start_session
from open_scheduler_app.settings import AppSettings, read_app_settings
from open_scheduler_app.storage import MembershipRow, SessionRow, UserRow, reading, writing
from open_scheduler_app.web import Caller, Identify, SecurityHeaders, caller_of

from ..conftest import FakeClock, Secrets
from ..helpers import make_organization, make_user

LOCAL = "http://localhost:8080"
ORG = "X-Open-Scheduler-Organization"


async def echo(request: Request) -> Response:
    caller = caller_of(request)
    return JSONResponse(
        {
            "user": str(caller.user_id) if caller.user_id else None,
            "name": caller.display_name,
            "organization": str(caller.organization_id) if caller.organization_id else None,
            "organizations": [str(found) for found in caller.organization_ids],
            "groups": list(caller.groups),
            "address": caller.address,
        }
    )


async def module(request: Request) -> Response:
    return Response("export default {}", headers={"Cache-Control": "public, max-age=300"})


async def socket(websocket: WebSocket) -> None:
    await websocket.accept()
    await websocket.close()


METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"]


def needs_organization(path: str) -> bool:
    return path.startswith("/api/v1/") and not path.startswith("/api/v1/plugins/")


def small_app(settings: AppSettings, database: Database, clock: FakeClock) -> Starlette:
    routes = [
        Route("/api/app/v1/echo", echo, methods=METHODS),
        Route("/api/v1/things", echo, methods=METHODS),
        Route("/api/v1/plugins/notes/ui.js", module),
        Route("/api/v1/plugins/notes/public", echo, methods=["POST"]),
        Route("/elsewhere", echo, methods=METHODS),
        Route("/healthz", echo),
        WebSocketRoute("/api/app/v1/socket", socket),
    ]
    middleware = [
        Middleware(SecurityHeaders, https=settings.https),
        Middleware(Identify, settings=settings, database=database, clock=clock, needs_organization=needs_organization),
    ]
    return Starlette(routes=routes, middleware=middleware)


@dataclass
class World:
    client: TestClient
    settings: AppSettings
    database: Database
    clock: FakeClock
    alice: UserRow
    acme: uuid.UUID
    globex: uuid.UUID
    initech: uuid.UUID
    alice_session: SessionStarted

    def sign_in(self, user: UserRow, organization: uuid.UUID | None = None) -> SessionStarted:
        with writing(self.database) as s:
            started = start_session(
                s,
                user.id,
                how="password",
                organization_id=organization,
                address="192.0.2.7",
                user_agent="test",
                settings=self.settings,
                clock=self.clock,
            )
        assert isinstance(started, SessionStarted)
        return started

    def call(
        self,
        method: str,
        path: str,
        session: SessionStarted | None = None,
        *,
        csrf: str | bytes | None = "auto",
        headers: dict[str, str] | None = None,
        raw: list[tuple[bytes, bytes]] | None = None,
    ) -> Any:
        sent: list[tuple[bytes, bytes]] = [
            (name.lower().encode(), value.encode()) for name, value in (headers or {}).items()
        ]
        if session is not None:
            sent.append((b"cookie", f"os_session={session.session_id}".encode()))
            if csrf == "auto":
                csrf = session.csrf_token
        if csrf not in (None, "auto"):
            sent.append((b"x-csrf-token", csrf if isinstance(csrf, bytes) else csrf.encode()))
        return self.client.request(method, path, headers=sent + (raw or []))


@pytest.fixture
def world(database: Database, clock: FakeClock, tmp_path: Path, secrets: Secrets) -> Iterator[World]:
    settings = read_app_settings({"OPEN_SCHEDULER_DATA_DIR": str(tmp_path)})[0]
    alice = make_user(database, clock, "alice@x.example", "Alice")
    acme = make_organization(database, clock, "Acme", alice).id
    clock.advance(timedelta(seconds=1))
    globex = make_organization(database, clock, "Globex", alice).id
    mallory = make_user(database, clock, "mallory@x.example")
    initech = make_organization(database, clock, "Initech", mallory).id
    client = TestClient(small_app(settings, database, clock), base_url=LOCAL)
    found = World(client, settings, database, clock, alice, acme, globex, initech, None)  # type: ignore[arg-type]
    found.alice_session = found.sign_in(alice, acme)
    secrets.secret(found.alice_session.session_id)
    secrets.secret(found.alice_session.csrf_token)
    with client:
        yield found


def problem(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["code"]


# --- who calls, in which organization (Review Focus 1) ---------------------------------------------------------------


def test_no_cookie_is_no_one(world: World) -> None:
    body = world.call("GET", "/api/app/v1/echo").json()
    assert body["user"] is None and body["organization"] is None and body["address"] == "testclient"


def test_a_session_reads_in_its_current_organization(world: World) -> None:
    body = world.call("GET", "/api/app/v1/echo", world.alice_session).json()
    assert body["user"] == str(world.alice.id) and body["name"] == "Alice"
    assert body["organization"] == str(world.acme)
    assert body["organizations"] == [str(world.acme), str(world.globex)]


def test_the_header_names_the_organization(world: World) -> None:
    named = world.call("GET", "/api/v1/things", world.alice_session, headers={ORG: str(world.globex)})
    assert named.json()["organization"] == str(world.globex)
    for other in (str(world.initech), "not-a-uuid", str(uuid.uuid4()), ""):
        refused = world.call("GET", "/api/v1/things", world.alice_session, headers={ORG: other})
        if other == "":
            assert refused.status_code == 200  # an empty header is no header
        else:
            assert problem(refused) == (403, "organization.not_member")
    on_the_app = world.call("GET", "/api/app/v1/echo", world.alice_session, headers={ORG: str(world.initech)})
    assert problem(on_the_app) == (403, "organization.not_member")


def test_a_left_current_organization_falls_back_to_the_oldest_membership(world: World) -> None:
    with writing(world.database) as s:
        s.execute(delete(MembershipRow).where(MembershipRow.organization_id == world.acme))
    body = world.call("GET", "/api/v1/things", world.alice_session).json()
    assert body["organization"] == str(world.globex) and body["organizations"] == [str(world.globex)]


def test_a_user_in_no_organization(world: World) -> None:
    bob = make_user(world.database, world.clock, "bob@x.example")
    session = world.sign_in(bob)
    assert problem(world.call("GET", "/api/v1/things", session)) == (403, "organization.none")
    assert world.call("GET", "/api/app/v1/echo", session).json()["organization"] is None
    assert world.call("GET", "/api/v1/plugins/notes/ui.js", session).status_code == 200


def test_a_cookie_write_to_the_library_names_its_organization(world: World) -> None:
    session = world.alice_session
    assert problem(world.call("POST", "/api/v1/things", session)) == (403, "organization.required")
    written = world.call("POST", "/api/v1/things", session, headers={ORG: str(world.globex)})
    assert written.json()["organization"] == str(world.globex)
    assert world.call("POST", "/api/app/v1/echo", session).status_code == 200  # the app's routes read it themselves


def test_a_disabled_users_session_is_no_session(world: World) -> None:
    with writing(world.database) as s:
        stored = s.get(UserRow, world.alice.id)
        assert stored is not None
        stored.disabled_at = world.clock.now()
    assert world.call("GET", "/api/app/v1/echo", world.alice_session).json()["user"] is None


def test_an_ended_session_is_no_session_and_is_removed(world: World) -> None:
    world.clock.advance(world.settings.session_idle)
    assert world.call("GET", "/api/app/v1/echo", world.alice_session).json()["user"] is None
    with reading(world.database) as s:
        assert s.scalar(select(func.count()).select_from(SessionRow)) == 0


def test_last_seen_is_written_once_a_minute_through_requests(world: World) -> None:
    def seen_at() -> Any:
        with reading(world.database) as s:
            return s.scalar(select(SessionRow.last_seen_at))

    first = seen_at()
    world.clock.advance(timedelta(seconds=30))
    world.call("GET", "/api/app/v1/echo", world.alice_session)
    assert seen_at() == first
    world.clock.advance(timedelta(seconds=31))
    world.call("GET", "/api/app/v1/echo", world.alice_session)
    assert seen_at() == world.clock.now()


# --- CSRF (Review Focus 2) -------------------------------------------------------------------------------------------


@pytest.mark.parametrize("path", ["/api/app/v1/echo", "/elsewhere"])
@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_a_cookie_write_needs_the_sessions_token(world: World, path: str, method: str) -> None:
    other = world.sign_in(world.alice, world.acme)
    session = world.alice_session
    for token in (None, "", "wrong", other.csrf_token, session.csrf_token + "x", "é".encode()):
        assert problem(world.call(method, path, session, csrf=token)) == (403, "csrf.failed"), token
    assert world.call(method, path, session).status_code == 200


def test_method_override_headers_change_nothing(world: World) -> None:
    refused = world.call(
        "POST", "/api/app/v1/echo", world.alice_session, csrf=None, headers={"X-HTTP-Method-Override": "GET"}
    )
    assert problem(refused) == (403, "csrf.failed")


def test_reads_need_no_token(world: World) -> None:
    for method in ("GET", "HEAD", "OPTIONS"):
        assert world.call(method, "/elsewhere", world.alice_session, csrf=None).status_code in (200, 405)


def test_a_bearer_is_judged_alone(world: World) -> None:
    refused = world.call("GET", "/api/app/v1/echo", world.alice_session, headers={"Authorization": "Bearer nope"})
    assert problem(refused) == (401, "token.invalid")
    assert refused.headers["www-authenticate"].startswith("Bearer")


# --- Origin, for writes without a session ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("headers", "allowed"),
    [
        ({}, False),
        ({"Origin": LOCAL}, True),
        ({"Origin": "http://127.0.0.1:8080"}, True),
        ({"Origin": "http://[::1]:8080"}, True),
        ({"Origin": "null"}, False),
        ({"Origin": "http://localhost:9999"}, False),
        ({"Origin": "https://localhost:8080"}, False),
        ({"Origin": "http://evil.example"}, False),
        ({"Referer": f"{LOCAL}/setup?x=1"}, True),
        ({"Referer": "http://evil.example/setup"}, False),
        ({"Origin": "http://evil.example", "Referer": f"{LOCAL}/setup"}, False),
    ],
)
def test_a_write_without_a_session_comes_from_the_apps_origin(
    world: World, headers: dict[str, str], allowed: bool
) -> None:
    response = world.call("POST", "/api/app/v1/echo", headers=headers)
    assert response.status_code == 200 if allowed else problem(response) == (403, "origin.mismatch")


def test_the_librarys_public_routes_take_posts_from_anywhere(world: World) -> None:
    assert (
        world.call("POST", "/api/v1/plugins/notes/public", headers={"Origin": "http://evil.example"}).status_code == 200
    )


# --- what it reads, and what it refuses ------------------------------------------------------------------------------


def test_health_and_pages_read_no_database(world: World) -> None:
    statements: list[str] = []

    def count(*args: Any) -> None:
        statements.append(str(args[2]))

    event.listen(world.database.engine, "before_cursor_execute", count)
    try:
        world.call("GET", "/healthz", world.alice_session)
        world.call("GET", "/elsewhere", world.alice_session)
    finally:
        event.remove(world.database.engine, "before_cursor_execute", count)
    assert statements == []


def test_a_websocket_is_refused(world: World) -> None:
    with pytest.raises(WebSocketDisconnect), world.client.websocket_connect("/api/app/v1/socket"):
        pass


def test_a_callers_repr_holds_no_secret(world: World) -> None:
    caller = Caller(user_id=world.alice.id, display_name="Alice", session_id=uuid.uuid4(), address="192.0.2.7")
    assert str(caller.session_id) not in repr(caller)
    assert world.alice_session.session_id not in repr(world.alice_session)
