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
from open_scheduler_app.org_settings import OrganizationSettings
from open_scheduler_app.sessions import SessionStarted, start_session
from open_scheduler_app.settings import AppSettings, read_app_settings
from open_scheduler_app.storage import ApiTokenRow, MembershipRow, SessionRow, UserRow, reading, writing
from open_scheduler_app.tokens import MCP_READ_ONLY_POSTS, create_token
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
            "token": str(caller.token_id) if caller.token_id else None,
            "read_only": caller.read_only,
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
        Route("/api/app/v1/me", echo, methods=METHODS),
        Route("/api/v1/things", echo, methods=METHODS),
        Route("/api/v1/plugins/notes/ui.js", module),
        Route("/api/v1/plugins/notes/public", echo, methods=["POST"]),
        Route("/api/v1/plugins/ai/mcp", echo, methods=METHODS),
        Route("/api/v1/plugins/ai/mcpx", echo, methods=METHODS),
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


# --- API tokens (part D plan, decisions 11 and 12; Review Focus 2) ----------------------------------------------------


def token_of(
    world: World, organization: uuid.UUID | None = None, *, read_only: bool = False, ends_in: timedelta | None = None
) -> dict[str, str]:
    """Alice's new token, as the header that carries it."""
    with writing(world.database) as s:
        made = create_token(
            s,
            user_id=world.alice.id,
            organization_id=organization or world.acme,
            name="Test",
            read_only=read_only,
            ends_at=world.clock.now() + ends_in if ends_in is not None else None,
            settings=OrganizationSettings(),
            clock=world.clock,
        )
    return {"Authorization": f"Bearer {made.token}"}


def test_a_token_is_its_user_in_its_organization_alone(world: World) -> None:
    header = token_of(world, world.globex)
    body = world.call("GET", "/api/v1/things", headers=header).json()
    assert (body["user"], body["organization"], body["organizations"]) == (
        str(world.alice.id),
        str(world.globex),
        [str(world.globex)],
    )
    assert body["token"] is not None and body["read_only"] is False
    evil = {**header, "Origin": "http://evil.example"}
    for method in ("POST", "PUT", "PATCH", "DELETE"):  # no CSRF token, no organization header, any origin
        assert world.call(method, "/api/v1/things", csrf=None, headers=evil).status_code == 200
    with_cookie = world.call("GET", "/api/v1/things", world.alice_session, headers=header).json()
    assert with_cookie["organization"] == str(world.globex)  # the token's, not the session's Acme


def test_the_apps_api_gives_a_token_only_its_routes(world: World) -> None:
    header = token_of(world)
    assert world.call("GET", "/api/app/v1/me", headers=header).status_code == 200
    for method in METHODS:
        assert problem(world.call(method, "/api/app/v1/echo", headers=header)) == (403, "token.session_required")
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        assert problem(world.call(method, "/api/app/v1/me", headers=header)) == (403, "token.session_required")


@pytest.mark.parametrize("path", ["/api/v1/things", "/api/app/v1/me", "/api/app/v1/echo", "/elsewhere"])
def test_a_read_only_token_reads_only(world: World, path: str) -> None:
    header = token_of(world, read_only=True)
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        assert problem(world.call(method, path, headers=header)) == (403, "token.read_only"), method
    overridden = {**header, "X-HTTP-Method-Override": "GET"}
    assert problem(world.call("POST", path, headers=overridden)) == (403, "token.read_only")
    for method in ("HEAD", "OPTIONS"):
        assert world.call(method, "/api/v1/things", headers=header).status_code in (200, 405)


def test_a_read_only_token_may_post_to_the_mcp_route_alone(world: World) -> None:
    """M9 spec §5.2; part D plan, decision 6: MCP's reads are POSTs; the route itself refuses the tools that write."""
    assert frozenset({("POST", "/api/v1/plugins/ai/mcp")}) == MCP_READ_ONLY_POSTS
    header = token_of(world, read_only=True)
    passed = world.call("POST", "/api/v1/plugins/ai/mcp", headers=header)
    assert passed.status_code == 200 and passed.json()["read_only"] is True
    for method in ("PUT", "PATCH", "DELETE"):
        assert problem(world.call(method, "/api/v1/plugins/ai/mcp", headers=header)) == (403, "token.read_only")
    for path in ("/api/v1/plugins/ai/mcpx", "/api/v1/plugins/ai/mcp/", "/api/v1/things", "/api/v1/plugins/AI/mcp"):
        assert problem(world.call("POST", path, headers=header)) == (403, "token.read_only"), path


def test_a_header_naming_another_organization(world: World) -> None:
    header = token_of(world)
    for named in (str(world.globex), str(world.initech), "nonsense"):
        refused = world.call("GET", "/api/v1/things", headers={**header, ORG: named})
        assert problem(refused) == (403, "token.other_organization"), named
    assert world.call("GET", "/api/v1/things", headers={**header, ORG: str(world.acme)}).status_code == 200


@pytest.mark.parametrize(
    "value",
    [b"Bearer", b"Bearer ", b"bearer  ", b"Bearer osat_", b"Bearer osat_\xc3\xa9", b"Bearer \xff\xfe", b"BEARER a.b.c"],
)
def test_a_malformed_bearer_is_401(world: World, value: bytes) -> None:
    for path in ("/api/v1/things", "/api/app/v1/me", "/elsewhere"):
        refused = world.call("POST" if path == "/elsewhere" else "GET", path, raw=[(b"authorization", value)])
        assert problem(refused) == (401, "token.invalid"), (path, value)
        assert refused.headers["www-authenticate"] == "Bearer"


def test_an_ended_token_or_a_disabled_user_is_401(world: World) -> None:
    ending = token_of(world, ends_in=timedelta(minutes=5))
    assert world.call("GET", "/api/v1/things", headers=ending).status_code == 200
    world.clock.advance(timedelta(minutes=5))
    assert problem(world.call("GET", "/api/v1/things", headers=ending)) == (401, "token.invalid")
    header = token_of(world)
    with writing(world.database) as s:
        user = s.get(UserRow, world.alice.id)
        assert user is not None
        user.disabled_at = world.clock.now()
    assert problem(world.call("GET", "/api/v1/things", headers=header)) == (401, "token.invalid")


def test_a_token_whose_membership_is_gone_is_401_even_without_the_foreign_key(world: World) -> None:
    if world.database.engine.dialect.name != "sqlite":
        pytest.skip("turning a foreign key off for one connection is SQLite's PRAGMA")
    header = token_of(world, world.globex)
    with world.database.engine.connect() as connection:
        connection.exec_driver_sql("PRAGMA foreign_keys = OFF")
        connection.execute(
            delete(MembershipRow).where(
                MembershipRow.user_id == world.alice.id, MembershipRow.organization_id == world.globex
            )
        )
        connection.commit()
        connection.exec_driver_sql("PRAGMA foreign_keys = ON")
    with reading(world.database) as s:
        assert s.scalar(select(func.count()).select_from(ApiTokenRow)) == 1  # the token is still there
    assert problem(world.call("GET", "/api/v1/things", headers=header)) == (401, "token.invalid")


def test_a_tokens_use_is_noted_once_a_minute(world: World) -> None:
    header = token_of(world)
    writes: list[str] = []

    def count(*args: Any) -> None:
        if "osa_api_token" in str(args[2]) and str(args[2]).lstrip().upper().startswith("UPDATE"):
            writes.append(str(args[2]))

    event.listen(world.database.engine, "before_cursor_execute", count)
    try:
        for _ in range(3):
            world.call("GET", "/api/v1/things", headers=header)
        world.clock.advance(timedelta(minutes=1))
        world.call("GET", "/api/v1/things", headers=header)
    finally:
        event.remove(world.database.engine, "before_cursor_execute", count)
    assert len(writes) == 2
