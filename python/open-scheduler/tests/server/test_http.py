"""The engine's HTTP (M6 spec §3.4): CORS, the body limit as declared and as
it streams, and the public URL that a feed's address is built from, behind a proxy that strips its path or keeps it."""

from typing import Any

import anyio
import pytest
from fastapi.testclient import TestClient
from starlette.applications import Starlette
from starlette.types import Message

from open_scheduler.plugins import PluginRoutes, hookimpl, public_router

from .conftest import Keys, bearer, engine

ORIGIN = "https://app.example.com"
EXPOSED = {"etag", "content-disposition", "www-authenticate", "retry-after", "location"}


def listed(value: str | None) -> set[str]:
    return {item.strip().lower() for item in (value or "").split(",") if item.strip()}


# --- CORS (spec §3.4) -------------------------------------------------------------------------------------------------


@pytest.fixture
def cors(minimal: dict[str, str]) -> Starlette:
    return engine(minimal, CORS_ORIGINS=f"{ORIGIN}, http://localhost:5173", CORS_HEADERS="X-Trace")


def preflight(client: TestClient, method: str, headers: str, origin: str = ORIGIN) -> Any:
    return client.options(
        "/v1/workspaces/x",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": method,
            "Access-Control-Request-Headers": headers,
        },
    )


def test_a_preflight_from_a_listed_origin_allows_the_timelines_writes(cors: Starlette) -> None:
    with TestClient(cors) as client:
        response = preflight(client, "PATCH", "if-match, content-type, authorization")
    assert response.status_code == 200, response.text
    assert response.headers["access-control-allow-origin"] == ORIGIN
    assert {"get", "post", "put", "patch", "delete"} <= listed(response.headers["access-control-allow-methods"])
    assert {"if-match", "content-type", "authorization"} <= listed(response.headers["access-control-allow-headers"])
    assert response.headers["access-control-max-age"] == "600"
    assert "access-control-allow-credentials" not in response.headers


def test_the_streams_header_and_the_configured_ones_are_allowed(cors: Starlette) -> None:
    with TestClient(cors) as client:
        assert preflight(client, "GET", "last-event-id, x-trace").status_code == 200
        assert preflight(client, "GET", "x-other").status_code == 400


def test_an_answer_exposes_the_headers_clients_read(cors: Starlette) -> None:
    with TestClient(cors) as client:
        response = client.get("/healthz", headers={"Origin": ORIGIN})
    assert response.headers["access-control-allow-origin"] == ORIGIN
    assert listed(response.headers["access-control-expose-headers"]) >= EXPOSED


def test_an_unlisted_origin_gets_no_cors_headers_and_is_still_answered(cors: Starlette) -> None:
    with TestClient(cors) as client:
        response = client.get("/healthz", headers={"Origin": "https://elsewhere.example.com"})
    assert response.status_code == 200
    assert not [name for name in response.headers if name.startswith("access-control-")]


def test_star_allows_every_origin(minimal: dict[str, str]) -> None:
    with TestClient(engine(minimal, CORS_ORIGINS="*")) as client:
        response = client.get("/healthz", headers={"Origin": "https://anywhere.example.com"})
    assert response.headers["access-control-allow-origin"] == "*"


def test_without_origins_there_are_no_cors_headers(minimal: dict[str, str]) -> None:
    with TestClient(engine(minimal)) as client:
        response = client.get("/healthz", headers={"Origin": ORIGIN})
    assert "access-control-allow-origin" not in response.headers


def test_refusals_carry_the_cors_headers(minimal: dict[str, str], keys: Keys) -> None:
    common: dict[str, Any] = {"CORS_ORIGINS": ORIGIN, "MAX_BODY_BYTES": "2000", "ROLE_MAP": '{"admins": "owner"}'}
    origin = {"Origin": ORIGIN}
    with TestClient(engine(minimal, **common)) as client:
        unauthenticated = client.get("/v1/me", headers=origin)
        forbidden = client.post("/v1/workspaces", json={"name": "Lab"}, headers=origin | bearer(keys.rsa))
        too_large = client.post("/v1/workspaces", content=b"x" * 2001, headers=origin | bearer(keys.rsa))
    no_keys: dict[str, Any] = {
        "JWT_PUBLIC_KEYS": None,
        "JWT_JWKS_URL": "http://127.0.0.1:1/jwks",
        "JWT_JWKS_ALLOW_HTTP": "true",
    }
    with TestClient(engine(minimal, **common, **no_keys)) as client:
        unavailable = client.get("/v1/me", headers=origin | bearer(keys.rsa))
    for response, status in ((unauthenticated, 401), (forbidden, 403), (too_large, 413), (unavailable, 503)):
        assert response.status_code == status, response.text
        assert response.headers["access-control-allow-origin"] == ORIGIN, status


# --- the body limit (decision 5) --------------------------------------------------------------------------------------


class Echo:
    """A plugin with a public route that takes a JSON object, counting its calls."""

    OPEN_SCHEDULER_NAME = "echo"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.calls = 0

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        routes = public_router()

        @routes.post("/echo")
        def echo(body: dict[str, Any]) -> dict[str, int]:
            self.calls += 1
            return {"size": len(body)}

        return PluginRoutes(public=routes)


ECHO = "/v1/plugins/echo/echo"


def padded(size: int) -> bytes:
    """A JSON object of exactly `size` bytes."""
    head = b'{"pad": "'
    return head + b"a" * (size - len(head) - 2) + b'"}'


def too_large(response: Any) -> None:
    assert response.status_code == 413, response.text
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json()["code"] == "request.too_large"


def test_a_body_of_exactly_the_limit_passes(minimal: dict[str, str], keys: Keys) -> None:
    echo = Echo()
    with TestClient(engine(minimal, plugins=[echo], MAX_BODY_BYTES="2000")) as client:
        passed = client.post(ECHO, content=padded(2000), headers={"Content-Type": "application/json"})
        json = {"Content-Type": "application/json"}
        invalid = client.post("/v1/workspaces", content=padded(2000), headers=json | bearer(keys.rsa))
    assert (passed.status_code, passed.json(), echo.calls) == (200, {"size": 1}, 1)
    assert invalid.status_code == 422  # read, then refused for what it holds


def test_a_declared_length_over_the_limit_is_413_before_the_api_reads_it(minimal: dict[str, str]) -> None:
    echo = Echo()
    with TestClient(engine(minimal, plugins=[echo], MAX_BODY_BYTES="2000")) as client:
        response = client.post(ECHO, content=padded(2001), headers={"Content-Type": "application/json"})
    too_large(response)
    assert echo.calls == 0
    assert response.json()["params"] == {"limit": 2000}


def call(app: Starlette, path: str, chunks: list[bytes], headers: list[tuple[bytes, bytes]]) -> tuple[int, bytes]:
    """`path` POSTed straight to the ASGI app, its body in `chunks` (as a chunked request arrives)."""
    answer: dict[str, Any] = {"status": 0, "body": b""}
    pending = list(chunks)

    async def receive() -> Message:
        if pending:
            return {"type": "http.request", "body": pending.pop(0), "more_body": bool(pending)}
        await anyio.sleep_forever()
        raise AssertionError("unreachable")

    async def send(message: Message) -> None:
        if message["type"] == "http.response.start":
            answer["status"] = message["status"]
        elif message["type"] == "http.response.body":
            answer["body"] += message.get("body", b"")

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [(b"host", b"testserver"), (b"content-type", b"application/json"), *headers],
        "server": ("testserver", 80),
        "client": ("127.0.0.1", 50000),
        "state": {},
    }

    async def main() -> None:
        with anyio.fail_after(10):
            await app(scope, receive, send)

    anyio.run(main)
    return answer["status"], answer["body"]


@pytest.mark.parametrize("path", [ECHO, "/v1/workspaces"])
def test_a_body_that_streams_past_the_limit_is_413(minimal: dict[str, str], keys: Keys, path: str) -> None:
    echo = Echo()
    app = engine(minimal, plugins=[echo], MAX_BODY_BYTES="2000")
    authorization = bearer(keys.rsa)["Authorization"].encode()
    status, body = call(
        app, path, [b'{"pad": "' + b"a" * 1100, b"a" * 1100 + b'"}'], [(b"authorization", authorization)]
    )
    assert status == 413, body
    assert b'"request.too_large"' in body
    assert echo.calls == 0


def test_a_body_under_the_limit_in_chunks_passes(minimal: dict[str, str]) -> None:
    echo = Echo()
    status, body = call(engine(minimal, plugins=[echo], MAX_BODY_BYTES="2000"), ECHO, [b'{"a"', b": 1}"], [])
    assert (status, body, echo.calls) == (200, b'{"size":1}', 1)


def test_a_declared_length_shorter_than_the_body_is_no_500(minimal: dict[str, str]) -> None:
    echo = Echo()
    with TestClient(engine(minimal, plugins=[echo], MAX_BODY_BYTES="2000")) as client:
        response = client.post(
            ECHO, content=padded(100), headers={"Content-Type": "application/json", "Content-Length": "5"}
        )
    assert response.status_code < 500, response.text


def test_a_length_that_isnt_a_number_leaves_the_limit_to_the_body(minimal: dict[str, str]) -> None:
    """HTTP servers refuse such a request; under one that doesn't, the body is still counted as it streams."""
    app = engine(minimal, plugins=[Echo()], MAX_BODY_BYTES="2000")
    assert call(app, ECHO, [b"{}"], [(b"content-length", b"lots")])[0] == 200
    assert call(app, ECHO, [padded(2001)], [(b"content-length", b"lots")])[0] == 413


# --- the public URL (decision 6) --------------------------------------------------------------------------------------


def feed_url(app: Starlette, keys: Keys, path: str) -> str:
    with TestClient(app) as client:
        response = client.post(path, json={"name": "Mine"}, headers=bearer(keys.rsa))
        assert response.status_code == 201, response.text
        url: str = response.json()["url"]
        return url


@pytest.mark.parametrize("sent", ["/api/v1/plugins/ics/feeds", "/v1/plugins/ics/feeds"])  # kept or stripped
def test_a_feeds_url_is_at_the_public_url(minimal: dict[str, str], keys: Keys, sent: str) -> None:
    app = engine(minimal, PUBLIC_URL="https://scheduler.example.com/api")
    assert feed_url(app, keys, sent).startswith("https://scheduler.example.com/api/v1/plugins/ics/f/")


def test_the_feed_is_fetched_at_its_public_path(minimal: dict[str, str], keys: Keys) -> None:
    app = engine(minimal, PUBLIC_URL="https://scheduler.example.com/api")
    url = feed_url(app, keys, "/api/v1/plugins/ics/feeds")
    path = url.removeprefix("https://scheduler.example.com")
    with TestClient(app) as client:
        kept, stripped = client.get(path), client.get(path.removeprefix("/api"))
    assert (kept.status_code, stripped.status_code) == (200, 200), kept.text
    assert kept.headers["content-type"].startswith("text/calendar")


@pytest.mark.parametrize(
    ("public", "expected"),
    [
        ("https://scheduler.example.com:8443/api", "https://scheduler.example.com:8443/api/v1/"),
        ("http://[::1]:8080", "http://[::1]:8080/v1/"),
        ("https://scheduler.example.com", "https://scheduler.example.com/v1/"),
    ],
)
def test_a_public_url_with_a_port_an_ipv6_host_or_no_path(
    minimal: dict[str, str], keys: Keys, public: str, expected: str
) -> None:
    assert feed_url(engine(minimal, PUBLIC_URL=public), keys, "/v1/plugins/ics/feeds").startswith(expected)


def test_without_a_public_url_the_requests_own_address(minimal: dict[str, str], keys: Keys) -> None:
    assert feed_url(engine(minimal), keys, "/v1/plugins/ics/feeds").startswith("http://testserver/v1/plugins/ics/f/")


def test_the_probes_answer_under_the_public_path(minimal: dict[str, str]) -> None:
    with TestClient(engine(minimal, PUBLIC_URL="https://scheduler.example.com/api")) as client:
        assert client.get("/api/healthz").status_code == 200
        assert client.get("/healthz").status_code == 200


# --- compression ------------------------------------------------------------------------------------------------------

GZIP = {"Accept-Encoding": "gzip"}


def test_reads_are_compressed_for_clients_that_take_it(minimal: dict[str, str], keys: Keys) -> None:
    with TestClient(engine(minimal, ROLE_MAP='{"admins": "owner"}')) as client:
        headers = bearer(keys.rsa, "alice", "admins")
        for n in range(20):
            made = client.post("/v1/workspaces", json={"name": f"Team {n}", "time_zone": "UTC"}, headers=headers)
            assert made.status_code == 201, made.text
        zipped = client.get("/v1/workspaces", headers=headers | GZIP)
        plain = client.get("/v1/workspaces", headers=headers | {"Accept-Encoding": "identity"})
        small = client.get("/v1/me", headers=headers | GZIP)
        document = client.get("/openapi.json", headers=GZIP)
    assert zipped.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in listed(zipped.headers["vary"])
    assert int(zipped.headers["content-length"]) < len(plain.content) / 3
    assert "content-encoding" not in plain.headers
    assert zipped.json() == plain.json()
    assert len(small.content) < 1024 and "content-encoding" not in small.headers
    assert document.headers["content-encoding"] == "gzip"


def test_an_answer_to_a_write_isnt_compressed(minimal: dict[str, str], keys: Keys) -> None:
    body = {"name": "Team", "time_zone": "UTC", "description": "a" * 2000}
    with TestClient(engine(minimal, ROLE_MAP='{"admins": "owner"}')) as client:
        made = client.post("/v1/workspaces", json=body, headers=bearer(keys.rsa, "alice", "admins") | GZIP)
    assert made.status_code == 201, made.text
    assert len(made.content) > 1024 and "content-encoding" not in made.headers
