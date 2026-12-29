"""Serving the built web app (M7 spec §4.1): the client's routes answer `index.html`,
`/assets/…` are immutable, nothing leaves the folder, and the APIs stay the APIs."""

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import anyio
import pytest
from starlette.testclient import TestClient
from starlette.types import Message, Scope

from open_scheduler.storage import Database
from open_scheduler_app import create_app, read_app_settings
from open_scheduler_app.web.headers import CONTENT_SECURITY_POLICY
from open_scheduler_app.web.static import web_app

from .conftest import FakeClock
from .helpers import LOCAL, RecordingOutbox, app_environ

INDEX = b"<!doctype html><title>Open Scheduler</title><div id=root></div>"
ASSET = b"export const x = 1;\n" * 200  # 4 KB, compressible


@pytest.fixture
def web_dist(tmp_path: Path) -> Path:
    folder = tmp_path / "web_dist"
    (folder / "assets").mkdir(parents=True)
    (folder / "index.html").write_bytes(INDEX)
    (folder / "assets" / "app-1.js").write_bytes(ASSET)
    (folder / "favicon.svg").write_bytes(b"<svg xmlns='http://www.w3.org/2000/svg'/>")
    (folder / "LICENSE").write_bytes(b"MIT License\n")
    (folder / "THIRD_PARTY_NOTICES.md").write_bytes(b"# Third-party notices\n")
    (tmp_path / "hatch_build.py").write_bytes(b"secret = 1\n")  # beside the folder: must never be served
    return folder


def _client(database: Database, clock: FakeClock, tmp_path: Path, web_dist: Path) -> Iterator[TestClient]:
    settings = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    app = create_app(settings, clock=clock, outbox=RecordingOutbox(), web_dist=web_dist)
    with TestClient(app, base_url=LOCAL) as found:
        yield found


@pytest.fixture
def client(database: Database, clock: FakeClock, tmp_path: Path, web_dist: Path) -> Iterator[TestClient]:
    yield from _client(database, clock, tmp_path, web_dist)


@pytest.mark.parametrize("path", ["/", "/index.html", "/o/x/w/y?view=list", "/sign-in/second-factor"])
def test_a_client_route_answers_the_index(client: TestClient, path: str) -> None:
    response = client.get(path)
    assert response.status_code == 200
    assert response.content == INDEX
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-cache"
    assert "default-src 'self'" in response.headers["content-security-policy"]


@pytest.mark.parametrize("path", ["/book", "/visit"])
def test_a_visitors_page_is_neither_indexed_nor_cached(client: TestClient, path: str) -> None:
    """Their addresses hold a code (M10 spec §6.5); the policy is every page's."""
    response = client.get(path)
    assert (response.status_code, response.content) == (200, INDEX)
    assert (response.headers["cache-control"], response.headers["x-robots-tag"]) == ("no-store", "noindex")
    assert response.headers["content-security-policy"] == CONTENT_SECURITY_POLICY
    assert "x-robots-tag" not in client.get("/sign-in").headers


def test_an_asset_is_immutable(client: TestClient) -> None:
    response = client.get("/assets/app-1.js", headers={"Accept-Encoding": "gzip"})
    assert response.status_code == 200
    assert response.content == ASSET  # httpx decodes it
    assert response.headers["content-type"].startswith("text/javascript")
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert response.headers["content-encoding"] == "gzip"
    raw = client.get("/assets/app-1.js", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in raw.headers and raw.content == ASSET


def test_a_missing_asset_is_404_not_the_index(client: TestClient) -> None:
    response = client.get("/assets/app-2.js")
    assert response.status_code == 404
    assert response.content != INDEX


def test_a_top_file_is_served(client: TestClient) -> None:
    response = client.get("/favicon.svg")
    assert response.status_code == 200 and response.content.startswith(b"<svg")
    assert response.headers["content-type"].startswith("image/svg+xml")
    assert response.headers["cache-control"] == "public, max-age=3600"


@pytest.mark.parametrize(("name", "kind"), [("LICENSE", "text/plain"), ("THIRD_PARTY_NOTICES.md", "text/markdown")])
def test_the_licenses_are_text_a_browser_shows(client: TestClient, name: str, kind: str) -> None:
    response = client.get(f"/{name}")
    assert response.status_code == 200
    assert response.headers["content-type"] == f"{kind}; charset=utf-8"  # not a download


def test_head_answers_without_a_body(client: TestClient) -> None:
    response = client.head("/o/x")
    assert response.status_code == 200 and response.content == b""
    assert response.headers["content-type"].startswith("text/html")


def test_writes_are_a_405_problem(client: TestClient) -> None:
    response = client.post("/")
    assert response.status_code == 405
    assert response.headers["content-type"].startswith("application/problem+json")
    assert response.headers["allow"] == "GET, HEAD"


def test_api_paths_stay_the_apis(client: TestClient) -> None:
    for path in ("/api/v1/nope", "/api/app/v1/nope"):
        response = client.get(path)
        assert response.status_code == 404, path
        assert response.headers["content-type"].startswith("application/problem+json"), path
    assert client.get("/healthz").json() == {"status": "ok"}


async def _ask(app: Any, raw_path: bytes) -> int:
    """The status of a GET whose path reaches the app as given: a client would normalise dot segments."""
    path = raw_path.decode("latin-1")
    scope: Scope = {
        "type": "http",
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": raw_path,
        "root_path": "",
        "query_string": b"",
        "headers": [(b"host", b"localhost:8080")],
        "client": ("127.0.0.1", 1),
        "server": ("localhost", 8080),
    }
    status: list[int] = []

    async def receive() -> Message:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: Message) -> None:
        if message["type"] == "http.response.start":
            status.append(message["status"])

    await app(scope, receive, send)
    return status[0]


@pytest.mark.parametrize(
    "path", ["/assets/../hatch_build.py", "/assets/../../hatch_build.py", "/assets/a\\b", "/assets/a\x00b", "/assets/"]
)
def test_names_never_leave_the_folder(web_dist: Path, path: str) -> None:
    app = web_app(web_dist)
    assert anyio.run(_ask, app, path.encode("latin-1")) == 404


def test_without_a_build_the_page_says_how(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    empty = tmp_path / "empty"
    empty.mkdir()
    for client in _client(database, clock, tmp_path, empty):
        response = client.get("/o/x")
        assert response.status_code == 503
        assert response.headers["content-type"].startswith("text/html")
        assert b"just app-web" in response.content
        assert client.get("/readyz").json() == {"status": "ready"}
        assert client.get("/assets/app-1.js").status_code == 404
