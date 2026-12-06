"""`uv run serve` (part C plan, decisions 1 and 6): waitress, with as many threads as open timelines need, and a
trusted proxy's `X-Forwarded-*` headers. Some tests run a real waitress server on a free port."""

import http.client
import json
import re
import signal
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from flask import Flask
from flask.testing import FlaskClient
from open_scheduler.api import scheduler_of
from waitress import wasyncore

from scheduler_app import serve
from tests.support import sign_in


class FakeServer:
    def __init__(self, application: object, **options: Any) -> None:
        self.application = application
        self.options = options
        self.ran = False
        self.handlers: dict[signal.Signals, object] = {}

    def print_listen(self, format_str: str) -> None:
        pass

    def run(self) -> None:
        self.ran = True
        self.handlers = {number: signal.getsignal(number) for number in (signal.SIGINT, signal.SIGTERM)}


@pytest.fixture
def made(monkeypatch: pytest.MonkeyPatch, database_url: str, elements_dir: Path) -> list[FakeServer]:
    """`serve.main`'s environment, with waitress's `create_server` recording what it was given instead of serving."""
    monkeypatch.setenv("EXAMPLE_DB", database_url.removeprefix("sqlite:///"))
    monkeypatch.setenv("FLASK_SECRET_KEY", "a-key-for-the-serve-tests")
    monkeypatch.setattr(serve, "ELEMENTS_DIR", elements_dir)
    servers: list[FakeServer] = []

    def create_server(application: object, **options: Any) -> FakeServer:
        servers.append(FakeServer(application, **options))
        return servers[-1]

    monkeypatch.setattr(serve, "create_server", create_server)
    return servers


def test_without_the_bundle_main_exits_1_naming_just_build(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(serve, "ELEMENTS_DIR", tmp_path / "missing")
    assert serve.main([]) == 1
    assert "just build" in capsys.readouterr().err


def test_main_serves_on_localhost_with_32_threads_and_trusts_no_proxy(made: list[FakeServer]) -> None:
    assert serve.main([]) == 0
    (server,) = made
    assert server.ran
    assert server.options["host"] == "127.0.0.1"
    assert server.options["port"] == 8000
    assert server.options["threads"] == 32
    assert server.options["channel_request_lookahead"] == 1  # a closed tab is seen at once
    assert "trusted_proxy" not in server.options


def test_main_gives_waitress_the_threads_and_the_proxy(made: list[FakeServer]) -> None:
    args = ["--host", "0.0.0.0", "--port", "8123", "--threads", "4", "--trusted-proxy", "10.0.0.2"]
    assert serve.main([*args, "--url-prefix", "/outer"]) == 0
    options = made[0].options
    assert (options["host"], options["port"], options["threads"]) == ("0.0.0.0", 8123, 4)
    assert options["trusted_proxy"] == "10.0.0.2"
    assert options["trusted_proxy_headers"] == {"x-forwarded-proto", "x-forwarded-host", "x-forwarded-for"}
    assert options["clear_untrusted_proxy_headers"] is True
    assert options["url_prefix"] == "/outer"


@pytest.fixture
def running(app: Flask) -> Iterator[Any]:
    """`make_server`'s waitress on a free port; `serving(...)` starts one. Its loop runs in a thread that also closes
    it at the end: closing waitress's sockets from another thread races its loop."""
    stop = threading.Event()
    threads: list[threading.Thread] = []

    def loop(server: Any) -> None:
        while not stop.is_set():
            server.asyncore.loop(timeout=0.05, map=server._map, count=1)
        server.task_dispatcher.shutdown(timeout=2)
        wasyncore.close_all(server._map)

    def serving(**options: Any) -> Any:
        server = serve.make_server(app, host="127.0.0.1", port=0, threads=4, **options)
        threads.append(threading.Thread(target=loop, args=(server,), daemon=True))
        threads[-1].start()
        return server

    yield serving
    stop.set()
    for thread in threads:
        thread.join(5)


def request(server: Any, method: str, path: str, *, headers: dict[str, str], body: object = None) -> tuple[int, str]:
    connection = http.client.HTTPConnection("127.0.0.1", server.effective_port, timeout=10)
    try:
        data = None if body is None else json.dumps(body)
        sent = {**headers, **({"Content-Type": "application/json"} if data is not None else {})}
        connection.request(method, path, body=data, headers=sent)
        answer = connection.getresponse()
        return answer.status, answer.read().decode()
    finally:
        connection.close()


def cookie_of(client: FlaskClient) -> dict[str, str]:
    cookie = client.get_cookie("session")
    assert cookie is not None
    return {"Cookie": f"session={cookie.value}"}


PROXIED = {"X-Forwarded-Proto": "https", "X-Forwarded-Host": "scheduler.example.com", "X-Forwarded-For": "203.0.113.9"}


def test_behind_a_trusted_proxy_a_feed_url_has_the_public_scheme_and_host(running: Any, client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    server = running(trusted_proxy="127.0.0.1")
    status, text = request(
        server, "POST", "/scheduler/v1/plugins/ics/feeds", headers={**cookie_of(client), **PROXIED}, body={"name": "M"}
    )
    assert status == 201, text
    assert json.loads(text)["url"].startswith("https://scheduler.example.com/scheduler/v1/plugins/ics/")


def test_without_a_trusted_proxy_the_forwarded_headers_count_for_nothing(running: Any, client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    server = running()
    status, text = request(
        server, "POST", "/scheduler/v1/plugins/ics/feeds", headers={**cookie_of(client), **PROXIED}, body={"name": "M"}
    )
    assert status == 201, text
    assert json.loads(text)["url"].startswith(f"http://127.0.0.1:{server.effective_port}/scheduler/v1/plugins/ics/")


def test_under_a_url_prefix_the_page_and_the_feed_url_hold_it(running: Any, client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    server = running(url_prefix="/outer")
    status, text = request(
        server, "POST", "/outer/scheduler/v1/plugins/ics/feeds", headers=cookie_of(client), body={"name": "M"}
    )
    assert status == 201, text
    assert f"127.0.0.1:{server.effective_port}/outer/scheduler/v1/plugins/ics/" in json.loads(text)["url"]
    status, page = request(server, "GET", "/outer/", headers=cookie_of(client))
    assert status == 200, page
    found = re.search(r'<script id="scheduler-config" type="application/json">(.*?)</script>', page)
    assert found is not None
    assert json.loads(found[1])["apiBase"] == "/outer/scheduler"


def open_stream(
    server: Any, app: Flask, client: FlaskClient, *, ping_every: float = 0.2
) -> tuple[http.client.HTTPConnection, Any]:
    """Alice's timeline's live stream through `server`, once its first ping has arrived."""
    sign_in(client, "alice", "alice-password")
    workspace = client.post("/scheduler/v1/workspaces", json={"name": "Rooms"}).json["id"]
    scheduler_of(app.extensions["open_scheduler"]).hub.ping_every = ping_every
    connection = http.client.HTTPConnection("127.0.0.1", server.effective_port, timeout=10)
    connection.request("GET", f"/scheduler/v1/workspaces/{workspace}/stream", headers=cookie_of(client))
    stream = connection.getresponse()
    assert stream.status == 200
    seen = b""
    while b"event: ping" not in seen:
        seen += stream.read1(1024)
    return connection, stream


def test_a_browser_that_goes_away_frees_its_stream_at_the_next_ping(
    running: Any, app: Flask, client: FlaskClient
) -> None:
    """Through waitress and `mount_asgi`: waitress sees the close at once (it keeps reading a busy connection), the
    stream's next ping fails, waitress closes the response, and the stream leaves the hub, freeing its thread. Without
    the reading, only failed writes show the close: two or three pings (up to 45 s at the 15 s default); with a2wsgi
    alone, never."""
    hub = scheduler_of(app.extensions["open_scheduler"]).hub
    connection, stream = open_stream(running(), app, client, ping_every=1.0)
    assert hub.tenants == frozenset({"default"})
    stream.close()  # the response holds the socket too
    connection.close()
    closed = time.monotonic()
    while hub.tenants and time.monotonic() - closed < 5:
        time.sleep(0.02)
    assert hub.tenants == frozenset()
    assert time.monotonic() - closed < 1.8  # one ping (1 s) and a margin, not two or three


def test_a_stop_ends_open_streams_with_restart_at_once(running: Any, app: Flask, client: FlaskClient) -> None:
    """What waitress does at Ctrl+C (its dispatcher's shutdown): the open streams end first, with `restart`, so the
    browser reconnects to the next server, and their threads are free, so the stop doesn't wait for them."""
    server = running()
    connection, stream = open_stream(server, app, client)
    started = time.monotonic()
    stopping = threading.Thread(target=server.task_dispatcher.shutdown, kwargs={"timeout": 5})
    stopping.start()
    seen = b""
    while b"event: restart" not in seen and time.monotonic() - started < 2:
        seen += stream.read1(1024)
    stopping.join(5)
    assert b"event: restart" in seen
    assert time.monotonic() - started < 2
    stream.close()
    connection.close()


def test_ctrl_c_and_sigterm_stop_it_even_when_started_with_sigint_ignored(made: list[FakeServer]) -> None:
    """A shell script's `serve &` starts it with SIGINT ignored, and then Python raises no KeyboardInterrupt, which is
    what stops waitress: `main` sets its own handlers for both signals while it serves, and puts the old ones back."""
    previous = signal.signal(signal.SIGINT, signal.SIG_IGN)
    try:
        assert serve.main([]) == 0
        assert signal.getsignal(signal.SIGINT) is signal.SIG_IGN
    finally:
        signal.signal(signal.SIGINT, previous)
    for number in (signal.SIGINT, signal.SIGTERM):
        handler = made[0].handlers[number]
        assert callable(handler)
        with pytest.raises(KeyboardInterrupt):
            handler(number, None)
