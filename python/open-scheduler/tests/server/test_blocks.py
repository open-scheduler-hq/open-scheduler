"""The engine's building blocks, public for an app that builds its own server (M7 spec §3.4):
the body limit, the public URL, strict CORS, `/readyz`'s probe, GET-only routes, the worker's lifespan, and extra
migration histories that start under the engine's lock and that `/readyz` checks. Built from the public names alone."""

import threading
from collections.abc import Iterator
from pathlib import Path
from textwrap import dedent

import pytest
from alembic.config import Config
from sqlalchemy import Connection, create_engine, inspect, text
from sqlalchemy.engine import make_url
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse, Response
from starlette.routing import Mount, Route
from starlette.testclient import TestClient
from starlette.types import Message, Receive, Scope, Send

import open_scheduler.server as server
from open_scheduler.plugins import Plugins
from open_scheduler.server import (
    MIGRATION_LOCK,
    BodyLimit,
    CompressedReads,
    GetOnlyRoute,
    MigrationHistory,
    PublicUrl,
    ReadinessProbe,
    cors_middleware,
    files_limit,
    prepare_database,
    readiness,
    worker_lifespan,
)
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from ..conftest import POSTGRES_URL

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


NAMES = {
    "BodyLimit",
    "CompressedReads",
    "GetOnlyRoute",
    "MIGRATION_LOCK",
    "MigrationHistory",
    "PublicUrl",
    "ReadinessProbe",
    "StrictCors",
    "cors_middleware",
    "files_limit",
    "prepare_database",
    "readiness",
    "worker_lifespan",
}


def test_the_package_lists_its_blocks() -> None:
    assert set(server.__all__) >= NAMES
    assert isinstance(MIGRATION_LOCK, int)


@pytest.mark.parametrize("kind", ["text/event-stream; charset=utf-8", "image/png"])
async def test_a_stream_or_a_picture_passes_as_it_comes(kind: str) -> None:
    """The stream's headers too, before its first event: a client is connected when it has them."""
    sent: list[Message] = []
    before_the_first_part: list[int] = []
    start = {"type": "http.response.start", "status": 200, "headers": [(b"content-type", kind.encode())]}
    parts = [
        {"type": "http.response.body", "body": b"x" * 2000, "more_body": True},
        {"type": "http.response.body", "body": b"y", "more_body": False},
    ]

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        await send(start)
        before_the_first_part.append(len(sent))
        for part in parts:
            await send(part)

    async def receive() -> Message:
        raise AssertionError("nothing is read")

    async def send(message: Message) -> None:
        sent.append(message)

    scope = {"type": "http", "method": "GET", "path": "/", "headers": [(b"accept-encoding", b"gzip")]}
    await CompressedReads(app)(scope, receive, send)
    assert before_the_first_part == [1]
    assert sent == [start, *parts]


def test_a_mounted_apps_routes_are_still_found_by_name() -> None:
    async def address(request: Request) -> Response:
        return PlainTextResponse(str(request.url_for("named", id="7")))

    inner = Starlette(routes=[Route("/address", address), Route("/things/{id}", address, name="named")])
    with TestClient(Starlette(routes=[Mount("/api", app=CompressedReads(inner))])) as client:
        assert client.get("/api/address").text == "http://testserver/api/things/7"


# --- the HTTP blocks -----------------------------------------------------------------------------------------------


async def echo(request: Request) -> Response:
    body = await request.body()
    return JSONResponse({"size": len(body), "url": str(request.url), "root_path": request.scope.get("root_path", "")})


async def ping(request: Request) -> Response:
    return PlainTextResponse("pong")


def small_app(*middleware: Middleware) -> Starlette:
    routes = [Route("/echo", echo, methods=["POST", "GET"]), Route("/ping", GetOnlyRoute(ping))]
    return Starlette(routes=routes, middleware=list(middleware))


def test_a_body_over_the_limit_is_413() -> None:
    client = TestClient(small_app(Middleware(BodyLimit, limit=10)))
    assert client.post("/echo", content=b"x" * 10).json()["size"] == 10
    response = client.post("/echo", content=b"x" * 11)
    assert response.status_code == 413
    assert response.json()["code"] == "request.too_large"


def test_the_files_route_gets_its_own_limit_and_nothing_else_does() -> None:
    """The override replaces the general limit on `POST …/v1/files` only, never on a plugin's
    route that ends the same way, and answers with its own code."""
    paths = ("/v1/files", "/v1/plugins/x/v1/files", "/v1/resources")
    app = Starlette(routes=[Route(path, echo, methods=["POST", "GET"]) for path in paths])
    client = TestClient(BodyLimit(app, limit=10, overrides=[files_limit(20)]))
    assert client.post("/v1/files", content=b"x" * 20).json()["size"] == 20
    refused = client.post("/v1/files", content=b"x" * 21)
    assert (refused.status_code, refused.json()["code"]) == (413, "files.too_large")
    assert refused.json()["params"] == {"limit": 20}
    streamed = client.post("/v1/files", content=iter([b"x" * 15, b"x" * 15]))
    assert (streamed.status_code, streamed.json()["code"]) == (413, "files.too_large")
    for path in paths[1:]:
        other = client.post(path, content=b"x" * 15)
        assert (other.status_code, other.json()["code"]) == (413, "request.too_large")


def test_the_public_url_gives_the_scheme_host_and_root_path() -> None:
    client = TestClient(small_app(Middleware(PublicUrl, url="https://scheduler.example.test/engine")))
    answer = client.get("/echo").json()
    assert answer["url"] == "https://scheduler.example.test/engine/echo"
    assert answer["root_path"] == "/engine"


def test_strict_cors_answers_listed_origins_only() -> None:
    client = TestClient(small_app(cors_middleware(["https://app.example.test"], extra_headers=("X-Tenant",))))
    listed = client.get("/ping", headers={"Origin": "https://app.example.test"})
    assert listed.headers["access-control-allow-origin"] == "https://app.example.test"
    other = client.get("/ping", headers={"Origin": "https://evil.example.test"})
    assert not any(name.startswith("access-control-") for name in other.headers)
    assert "Origin" in other.headers["vary"]
    preflight = client.options(
        "/echo",
        headers={
            "Origin": "https://app.example.test",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "X-Tenant",
        },
    )
    assert preflight.status_code == 200
    assert "x-tenant" in preflight.headers["access-control-allow-headers"].lower()


def test_a_get_only_route_answers_get_and_head_and_405_otherwise() -> None:
    client = TestClient(small_app())
    assert client.get("/ping").text == "pong"
    assert client.head("/ping").status_code == 200
    refused = client.post("/ping")
    assert (refused.status_code, refused.headers["allow"]) == (405, "GET, HEAD")
    assert refused.json()["code"] == "method_not_allowed"


# --- an extra migration history ------------------------------------------------------------------------------------

ENV = """
    from alembic import context

    connection = context.config.attributes["connection"]
    context.configure(connection=connection, version_table="xa_alembic_version")
    with context.begin_transaction():
        context.run_migrations()
"""

REVISION = """
    import sqlalchemy as sa
    from alembic import op

    revision = "x1"
    down_revision = None
    branch_labels = None
    depends_on = None


    def upgrade() -> None:
        op.create_table("xa_thing", sa.Column("id", sa.Integer, primary_key=True))


    def downgrade() -> None:
        op.drop_table("xa_thing")
"""


def extra_history(tmp_path: Path) -> MigrationHistory:
    """A host's own Alembic history, with its own version table, as an app's would be."""
    root = tmp_path / "app_migrations"
    (root / "versions").mkdir(parents=True)
    (root / "env.py").write_text(dedent(ENV))
    (root / "script.py.mako").write_text("")
    (root / "versions" / "x1_thing.py").write_text(dedent(REVISION))

    def config(connection: Connection | None) -> Config:
        made = Config()
        made.set_main_option("script_location", str(root))
        made.set_main_option("path_separator", "os")
        made.attributes["connection"] = connection
        return made

    return MigrationHistory("app", "xa_alembic_version", config)


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def empty(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[Database]:
    if request.param == "sqlite":
        database = Database(f"sqlite:///{tmp_path / 'empty.db'}")
        yield database
        database.engine.dispose()
        return
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schema = f"os_test_{threading.get_ident() % 10**8}_{id(request)}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    database = Database(make_url(POSTGRES_URL).update_query_dict({"options": f"-csearch_path={schema}"}))
    yield database
    database.engine.dispose()
    with admin.begin() as connection:
        connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
    admin.dispose()


def tables(database: Database) -> set[str]:
    with database.engine.connect() as connection:
        return set(inspect(connection).get_table_names())


def test_an_extra_history_is_checked_and_migrated_with_the_engines(empty: Database, tmp_path: Path) -> None:
    plugins = Plugins(load_entry_points=False)
    history = extra_history(tmp_path)
    prepare_database(empty, plugins, migrate=True)  # the core's and the plugins', not the app's
    assert readiness(empty, plugins) is None
    behind = readiness(empty, plugins, extra=[history])
    assert behind is not None and "app: not migrated" in behind
    prepare_database(empty, plugins, migrate=True, extra=[history])
    assert {"xa_thing", "xa_alembic_version"} <= tables(empty)
    assert readiness(empty, plugins, extra=[history]) is None
    prepare_database(empty, plugins, migrate=True, extra=[history])  # nothing left to do
    assert readiness(empty, plugins, extra=[history]) is None


def test_without_migrate_an_extra_history_behind_is_refused(empty: Database, tmp_path: Path) -> None:
    plugins = Plugins(load_entry_points=False)
    prepare_database(empty, plugins, migrate=True)
    with pytest.raises(server.DatabaseNotReady, match="app: not migrated"):
        prepare_database(empty, plugins, migrate=False, extra=[extra_history(tmp_path)])


async def test_the_readiness_probe_checks_extra_histories(empty: Database, tmp_path: Path) -> None:
    plugins = Plugins(load_entry_points=False)
    history = extra_history(tmp_path)
    prepare_database(empty, plugins, migrate=True)
    probe = ReadinessProbe(empty, plugins, extra=[history])
    assert "app: not migrated" in str(await probe())
    prepare_database(empty, plugins, migrate=True, extra=[history])
    assert await probe() is None


def test_two_engines_migrating_at_once_both_succeed(empty: Database, tmp_path: Path) -> None:
    if empty.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: the advisory lock")
    plugins = Plugins(load_entry_points=False)
    history = extra_history(tmp_path)
    errors: list[BaseException] = []
    barrier = threading.Barrier(2)

    def start() -> None:
        barrier.wait()
        try:
            prepare_database(empty, plugins, migrate=True, extra=[history])
        except BaseException as error:
            errors.append(error)

    threads = [threading.Thread(target=start) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert errors == []
    assert readiness(empty, plugins, extra=[history]) is None


# --- the worker's lifespan -----------------------------------------------------------------------------------------


def test_the_worker_lifespan_starts_and_stops_the_worker(tmp_path: Path) -> None:
    database = Database(f"sqlite:///{tmp_path / 'worker.db'}")
    prepare_database(database, Plugins(load_entry_points=False), migrate=True)
    scheduler = Scheduler(database, load_entry_points=False)
    app = Starlette(routes=[Route("/ping", ping)], lifespan=lambda app: worker_lifespan(scheduler))
    with TestClient(app) as client:
        assert client.get("/ping").text == "pong"
        assert scheduler.worker_running
    assert not scheduler.worker_running
    idle = Starlette(routes=[Route("/ping", ping)], lifespan=lambda app: worker_lifespan(scheduler, run_jobs=False))
    with TestClient(idle):
        assert not scheduler.worker_running
    database.engine.dispose()


# --- what an app built on the library reads of the engine's settings -----------------


def test_the_settings_helpers_are_public() -> None:
    from open_scheduler.api import problems

    assert "validation_problem" in problems.__all__
    for name in ("read_settings", "EngineSettings", "SettingsError", "SettingsRead", "masked_url"):
        assert name in server.__all__ and hasattr(server, name), name
    assert server.masked_url("postgresql://u:secret@db/os") == "postgresql://u:***@db/os"


@pytest.mark.parametrize(
    ("url", "origin"),
    [
        ("HTTPS://Example.test:443/x?y#z", "https://example.test"),
        ("http://example.test:8080", "http://example.test:8080"),
        ("http://[::1]:8080/setup", "http://[::1]:8080"),
        ("https://user:pw@example.test/", "https://example.test"),
    ],
)
def test_origin_of_gives_a_urls_origin(url: str, origin: str) -> None:
    assert server.origin_of(url) == origin


@pytest.mark.parametrize("url", ["null", "ftp://example.test", "https://", "https://example.test:99999", ""])
def test_origin_of_refuses_what_has_no_origin(url: str) -> None:
    with pytest.raises(ValueError):
        server.origin_of(url)


def test_database_problems_is_public(tmp_path: Path) -> None:
    assert server.database_problems(f"sqlite:///{tmp_path / 'os.db'}") == []
    assert "doesn't exist" in server.database_problems(f"sqlite:///{tmp_path / 'missing' / 'os.db'}")[0]
    assert "isn't supported" in server.database_problems("nonsense://x")[0]
