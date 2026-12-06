"""`uv run serve` (part C plan, decisions 2 and 3): uvicorn, whose stop ends open streams at once, and which trusts a
proxy's `X-Forwarded-Proto` from the addresses it is told."""

import http.client
import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
import uvicorn
from django.contrib.auth.models import User as DjangoUser
from django.test import Client

from scheduler_site import serve
from scheduler_site.site import SchedulerSite


@pytest.fixture
def running(site: SchedulerSite) -> Iterator[tuple[uvicorn.Server, int]]:
    server = serve.make_server(site, host="127.0.0.1", port=0, forwarded_allow_ips="127.0.0.1")
    thread = threading.Thread(target=server.run)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.02)
    assert server.started
    port: int = server.servers[0].sockets[0].getsockname()[1]
    yield server, port
    server.should_exit = True
    thread.join(10)


def session_of(user: DjangoUser) -> str:
    client = Client()
    client.force_login(user)
    return client.cookies["sessionid"].value


def request(
    port: int, method: str, path: str, *, cookie: str, body: str | None = None, **headers: str
) -> tuple[int, str]:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    sent = {"Cookie": f"sessionid={cookie}", **({"Content-Type": "application/json"} if body else {}), **headers}
    connection.request(method, path, body=body, headers=sent)
    answer = connection.getresponse()
    text = answer.read().decode()
    connection.close()
    return answer.status, text


def test_a_stop_ends_open_streams_with_restart_at_once(
    running: tuple[uvicorn.Server, int], site: SchedulerSite, alice: DjangoUser
) -> None:
    server, port = running
    cookie = session_of(alice)
    status, text = request(port, "POST", "/scheduler/v1/workspaces", cookie=cookie, body='{"name": "Rooms"}')
    assert status == 201, text
    workspace = text.split('"id":"')[1].split('"')[0]
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    connection.request("GET", f"/scheduler/v1/workspaces/{workspace}/stream", headers={"Cookie": f"sessionid={cookie}"})
    stream = connection.getresponse()
    assert stream.status == 200
    deadline = time.monotonic() + 5
    while not site.scheduler.hub.tenants and time.monotonic() < deadline:
        time.sleep(0.02)
    stopped = time.monotonic()
    server.should_exit = True
    lines: list[str] = []
    while not any(line.startswith("event: restart") for line in lines):
        line = stream.fp.readline().decode()
        if not line:
            break
        lines.append(line)
    assert any(line.startswith("event: restart") for line in lines), lines
    assert time.monotonic() - stopped < 2
    connection.close()


def test_behind_a_proxy_a_feed_url_holds_the_public_scheme_and_host(
    running: tuple[uvicorn.Server, int], bob: DjangoUser
) -> None:
    _, port = running
    status, text = request(
        port,
        "POST",
        "/scheduler/v1/plugins/ics/feeds",
        cookie=session_of(bob),
        body='{"name": "Mine"}',
        Host="scheduler.example.com",
        **{"X-Forwarded-Proto": "https", "X-Forwarded-For": "203.0.113.7"},
    )
    assert status == 201, text
    assert '"url":"https://scheduler.example.com/scheduler/v1/plugins/ics/' in text


def test_without_the_bundle_serve_says_to_build_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(serve, "ELEMENTS_DIR", tmp_path)  # nothing built there
    assert serve.main([]) == 1
    assert "just build" in capsys.readouterr().err


def test_under_a_proxy_s_path_the_feed_url_holds_it(site: SchedulerSite, bob: DjangoUser) -> None:
    """A proxy that serves the site under `/outer` and strips it: `--root-path /outer`."""
    server = serve.make_server(site, host="127.0.0.1", port=0, root_path="/outer")
    thread = threading.Thread(target=server.run)
    thread.start()
    try:
        deadline = time.monotonic() + 10
        while not server.started and time.monotonic() < deadline:
            time.sleep(0.02)
        port: int = server.servers[0].sockets[0].getsockname()[1]
        status, text = request(
            port, "POST", "/scheduler/v1/plugins/ics/feeds", cookie=session_of(bob), body='{"name": "Mine"}'
        )
        assert status == 201, text
        assert f'"url":"http://127.0.0.1:{port}/outer/scheduler/v1/plugins/ics/' in text
        status, text = request(port, "GET", "/", cookie=session_of(bob))
        assert status == 200
        assert '"apiBase": "/outer/scheduler"' in text
    finally:
        server.should_exit = True
        thread.join(10)


def test_ctrl_c_stops_serve_quietly(monkeypatch: pytest.MonkeyPatch, elements_dir: Path) -> None:
    """uvicorn stops gracefully, then raises the signal again (KeyboardInterrupt for Ctrl+C), as `uvicorn.run` expects
    to swallow: `main` does the same, so a stop ends with 0 and no traceback."""

    class Stopped:
        def run(self) -> None:
            raise KeyboardInterrupt

    monkeypatch.setattr(serve, "ELEMENTS_DIR", elements_dir)
    monkeypatch.setattr(serve, "build_site", lambda: object())
    monkeypatch.setattr(serve, "make_server", lambda site, **options: Stopped())  # pyright: ignore[reportUnknownLambdaType]
    assert serve.main([]) == 0
