"""The mount (M6 spec §6; part C plan, decisions 1 and 6): werkzeug's `DispatcherMiddleware` sends `/scheduler` to Open
Scheduler's API through a2wsgi; `mount_asgi` also ends the stream of a client that went away."""

import gc
import time
from pathlib import Path

import pytest
from a2wsgi import ASGIMiddleware
from flask import Flask
from flask.testing import FlaskClient
from open_scheduler.api import scheduler_of
from starlette.applications import Starlette
from starlette.background import BackgroundTask
from starlette.requests import Request
from starlette.responses import PlainTextResponse
from starlette.routing import Route
from werkzeug.middleware.dispatcher import DispatcherMiddleware

from scheduler_app.mount import mount_asgi
from tests.support import sign_in


def problem(content_type: str | None) -> bool:
    return (content_type or "").startswith("application/problem+json")


@pytest.mark.parametrize("path", ["/scheduler", "/scheduler/", "/scheduler/nothing"])
def test_paths_under_the_mount_are_the_api_s(client: FlaskClient, path: str) -> None:
    answer = client.get(path)
    assert answer.status_code == 404
    assert problem(answer.content_type), answer.content_type


@pytest.mark.parametrize("path", ["/schedulerx", "/scheduler.html", "/nothing"])
def test_other_paths_are_flask_s(client: FlaskClient, path: str) -> None:
    answer = client.get(path)
    assert answer.status_code == 404
    assert (answer.content_type or "").startswith("text/html")


def test_the_api_reads_queries_and_percent_encoded_paths(client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    assert client.get("/scheduler/v1/me?x=1").status_code == 200
    assert client.get("/scheduler/v1/%6De").status_code == 200


def test_a_feed_url_holds_the_mount(client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    answer = client.post("/scheduler/v1/plugins/ics/feeds", json={"name": "Mine"})
    assert answer.status_code == 201, answer.text
    assert answer.json["url"].startswith("http://localhost/scheduler/v1/plugins/ics/")


def test_under_a_script_root_the_feed_url_holds_it(client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    answer = client.post(
        "/scheduler/v1/plugins/ics/feeds", json={"name": "Mine"}, environ_overrides={"SCRIPT_NAME": "/outer"}
    )
    assert answer.status_code == 201, answer.text
    assert answer.json["url"].startswith("http://localhost/outer/scheduler/v1/plugins/ics/")


def test_the_bundle_is_served_and_a_missing_file_is_404(client: FlaskClient) -> None:
    answer = client.get("/elements/os-elements.js")
    assert answer.status_code == 200
    assert answer.text == "// the elements' bundle\n"
    assert client.get("/elements/missing.js").status_code == 404
    assert client.get("/elements/../pyproject.toml").status_code == 404


def test_without_run_jobs_the_worker_waits_and_with_it_starts_at_the_api_s_first_request(
    database_url: str, elements_dir: Path
) -> None:
    from scheduler_app import create_app

    for run_jobs in (False, True):
        app = create_app(database_url, secret_key="k" * 32, elements_dir=elements_dir, run_jobs=run_jobs, debug=True)
        scheduler = scheduler_of(app.extensions["open_scheduler"])
        app.test_client().get("/scheduler/v1/me")
        assert scheduler.worker_running is run_jobs
        scheduler.stop_worker()
        scheduler.db.engine.dispose()


def first_ping(answer: object) -> bytes:
    chunks = iter(getattr(answer, "response"))  # noqa: B009
    seen = b""
    deadline = time.monotonic() + 5
    while b"event: ping" not in seen and time.monotonic() < deadline:
        seen += next(chunks)
    return seen


def make_workspace(client: FlaskClient) -> str:
    answer = client.post("/scheduler/v1/workspaces", json={"name": "Rooms"})
    assert answer.status_code == 201, answer.text
    return str(answer.json["id"])


def wait_for_no_streams(app: Flask, seconds: float) -> frozenset[str]:
    hub = scheduler_of(app.extensions["open_scheduler"]).hub
    deadline = time.monotonic() + seconds
    while hub.tenants and time.monotonic() < deadline:
        time.sleep(0.05)
    return hub.tenants


def test_a_live_stream_reaches_the_browser_and_leaves_the_hub_when_closed(app: Flask, client: FlaskClient) -> None:
    sign_in(client, "alice", "alice-password")
    workspace = make_workspace(client)
    scheduler_of(app.extensions["open_scheduler"]).hub.ping_every = 0.2
    answer = client.get(f"/scheduler/v1/workspaces/{workspace}/stream", buffered=False)
    assert answer.status_code == 200
    assert (answer.content_type or "").startswith("text/event-stream")
    assert b"event: ping" in first_ping(answer)
    answer.close()  # what waitress does when the browser has gone
    assert wait_for_no_streams(app, 2) == frozenset()


def test_without_mount_asgi_a2wsgi_keeps_a_closed_stream(app: Flask, client: FlaskClient) -> None:
    """Why `mount_asgi` exists: a2wsgi alone never ends the stream of a client that went away, so it stays in the hub
    (and its task waits) for good. If this test fails, a2wsgi has learnt it, and `mount_asgi` can go."""
    sign_in(client, "alice", "alice-password")
    workspace = make_workspace(client)
    api = app.extensions["open_scheduler"]
    scheduler_of(api).hub.ping_every = 0.2
    plain = Flask("plain")
    plain.wsgi_app = DispatcherMiddleware(plain.wsgi_app, {"/scheduler": ASGIMiddleware(api)})  # type: ignore[method-assign]
    cookie = client.get_cookie("session")
    assert cookie is not None
    answer = plain.test_client(use_cookies=False).get(
        f"/scheduler/v1/workspaces/{workspace}/stream", headers={"Cookie": f"session={cookie.value}"}, buffered=False
    )
    assert b"event: ping" in first_ping(answer)
    answer.close()
    assert wait_for_no_streams(app, 1) == frozenset({"default"})
    scheduler_of(api).hub.close()  # ends the stream the test left


def test_a_stream_dropped_unread_leaves_the_hub_too(app: Flask, client: FlaskClient) -> None:
    """A server that drops the response without calling `close()`: the iterator's end still ends the stream."""
    sign_in(client, "alice", "alice-password")
    workspace = make_workspace(client)
    scheduler_of(app.extensions["open_scheduler"]).hub.ping_every = 0.2
    answer = client.get(f"/scheduler/v1/workspaces/{workspace}/stream", buffered=False)
    assert b"event: ping" in first_ping(answer)
    del answer
    gc.collect()
    assert wait_for_no_streams(app, 2) == frozenset()


def test_a_finished_response_s_work_after_it_runs(tmp_path: Path) -> None:
    """`mount_asgi` cancels only a response that didn't end: work an app does after its response (a background task)
    still runs, and a2wsgi waits for it before the response's iterator ends."""
    done: list[str] = []

    def after() -> None:
        time.sleep(0.3)
        done.append("after")

    async def endpoint(request: Request) -> PlainTextResponse:
        return PlainTextResponse("ok", background=BackgroundTask(after))

    host = Flask("host")
    host.wsgi_app = DispatcherMiddleware(  # type: ignore[method-assign]
        host.wsgi_app, {"/asgi": mount_asgi(Starlette(routes=[Route("/", endpoint)]))}
    )
    answer = host.test_client().get("/asgi/", buffered=True)
    assert answer.text == "ok"
    assert done == ["after"]
