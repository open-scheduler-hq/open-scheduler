"""`open-scheduler serve` (M6 spec §3.1): the real command in a
subprocess, on a free port, with the test key pair and SQLite in `tmp_path`."""

import asyncio
import contextlib
import http.client
import json
import logging
import os
import queue
import signal
import socket
import subprocess
import sys
import textwrap
import threading
import time
import uuid
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import httpx2 as httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from open_scheduler import __version__
from open_scheduler.server.app import server_state
from open_scheduler.server.database import MIGRATION_LOCK
from open_scheduler.server.serve import uvicorn_server
from open_scheduler.storage.migrate import VERSION_TABLE

from ..conftest import POSTGRES_URL
from ..timing import quick
from .conftest import Keys, P, bearer, engine, settings_of

OWNER = '{"admins": "owner"}'


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
        return port


def environment(minimal: dict[str, str], port: int, **given: str | None) -> dict[str, str]:
    """The test's environment with no OPEN_SCHEDULER_ variable of the caller's, `minimal`, the port, and `given`."""
    found = {name: value for name, value in os.environ.items() if not name.startswith(P)}
    found |= minimal | {P + "PORT": str(port), P + "RUN_JOBS": "false"}
    for name, value in given.items():
        if value is None:
            found.pop(P + name, None)
        else:
            found[P + name] = value
    return found


class Engine:
    """A `serve` process, its output (stdout and stderr) read line by line in a thread."""

    def __init__(self, environ: dict[str, str], *args: str, script: str | None = None) -> None:
        self.port = int(args[args.index("--port") + 1]) if "--port" in args else int(environ[P + "PORT"])
        self.process = subprocess.Popen(
            [sys.executable, *(("-c", script) if script else ("-m", "open_scheduler.cli")), "serve", *args],
            env=environ,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        self.lines: queue.Queue[str] = queue.Queue()
        self.output: list[str] = []
        self._reader = threading.Thread(target=self._read, daemon=True)
        self._reader.start()

    def _read(self) -> None:
        assert self.process.stdout is not None
        for line in self.process.stdout:
            self.output.append(line)
            self.lines.put(line)
        self.lines.put("")

    @property
    def text(self) -> str:
        return "".join(self.output)

    def url(self, path: str) -> str:
        return f"http://127.0.0.1:{self.port}{path}"

    def ready(self, timeout: float = 30) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            assert self.process.poll() is None, self.text
            try:
                if httpx.get(self.url("/readyz"), timeout=2).status_code == 200:
                    return
            except httpx.HTTPError:
                pass
            time.sleep(0.1)
        raise AssertionError(f"the engine wasn't ready:\n{self.text}")

    def says(self, words: str, timeout: float = 30, *, times: int = 1) -> None:
        deadline = time.monotonic() + timeout
        while self.text.count(words) < times:
            assert time.monotonic() < deadline and self.process.poll() is None, self.text
            time.sleep(0.05)

    def stop(self, stop: signal.Signals = signal.SIGTERM, timeout: float = 5) -> int:
        self.process.send_signal(stop)
        code = self.process.wait(timeout)
        self._reader.join(5)  # all it said
        return code

    def close(self) -> None:
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait()


@pytest.fixture
def engines() -> Iterator[list[Engine]]:
    started: list[Engine] = []
    yield started
    for running in started:
        running.close()


def run_serve(environ: dict[str, str], *args: str) -> subprocess.CompletedProcess[str]:
    command = [sys.executable, "-m", "open_scheduler.cli", "serve", *args]
    return subprocess.run(command, env=environ, capture_output=True, text=True, timeout=120, check=False)


# --- --check ----------------------------------------------------------------------------------------------------------


def test_check_prints_every_setting_with_secrets_masked(minimal: dict[str, str]) -> None:
    done = run_serve(environment(minimal, 8080), "--check")
    assert done.returncode == 0, done.stderr
    lines = done.stdout.splitlines()
    assert f"{P}PORT: 8080" in lines
    assert any(line.startswith(f"{P}JWT_PUBLIC_KEYS: 1 key: SHA256:") for line in lines), lines
    assert f"{P}JWT_ISSUER: https://login.example.com/realms/acme" in lines
    assert all(line.startswith(P) and not line.startswith(P + P) for line in lines), lines  # one prefix each
    assert "BEGIN PUBLIC KEY" not in done.stdout + done.stderr
    assert not (Path(minimal[P + "DATABASE_URL"].removeprefix("sqlite:///"))).exists()  # nothing migrated


def test_check_lists_every_wrong_setting_and_exits_1(minimal: dict[str, str]) -> None:
    done = run_serve(environment(minimal, 8080, PORT="x", JWT_AUDIENCE=None, JWT_AUDIENCES="app"), "--check")
    assert done.returncode == 1
    for expected in (
        f"error: {P}PORT: ",
        f"error: {P}JWT_AUDIENCE is required",
        f"error: {P}JWT_AUDIENCES isn't a setting: did you mean {P}JWT_AUDIENCE?",
    ):
        assert expected in done.stderr, done.stderr
    assert "Traceback" not in done.stderr


def test_check_exits_1_for_what_would_stop_the_start(minimal: dict[str, str]) -> None:
    done = run_serve(environment(minimal, 8080, ROLE_MAP='{"admins": "ownr"}'), "--check")
    assert done.returncode == 1
    assert f"error: {P}ROLE_MAP: " in done.stderr and "ownr" in done.stderr


def test_a_plugins_own_setting_is_a_warning(minimal: dict[str, str]) -> None:
    done = run_serve(environment(minimal, 8080, TICKETS_URL="https://tickets.example.com"), "--check")
    assert done.returncode == 0, done.stderr
    assert f"warning: {P}TICKETS_URL isn't one of the engine's settings" in done.stderr


# --- serving ----------------------------------------------------------------------------------------------------------


def test_serve_migrates_says_what_it_serves_and_answers(
    minimal: dict[str, str], keys: Keys, engines: list[Engine]
) -> None:
    port = free_port()
    running = Engine(environment(minimal, free_port()), "--host", "127.0.0.1", "--port", str(port))
    engines.append(running)
    running.ready()
    me = httpx.get(running.url("/v1/me"), headers=bearer(keys.rsa))
    assert me.status_code == 200, me.text
    assert running.stop() == 0
    output = running.text
    for expected in (
        f"open-scheduler {__version__}",
        f"serving on http://127.0.0.1:{port}",
        "database: sqlite (migrated)",
        "issuer https://login.example.com/realms/acme",
        "public keys",
        "one tenant (default)",
        "plugins: ",
        "ics",
    ):
        assert expected in output, output
    assert minimal[P + "DATABASE_URL"] not in output
    assert "Traceback" not in output


@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
def test_a_stop_ends_open_streams_with_restart_at_once(
    minimal: dict[str, str], keys: Keys, engines: list[Engine], stop: signal.Signals
) -> None:
    running = Engine(environment(minimal, free_port(), ROLE_MAP=OWNER))
    engines.append(running)
    running.ready()
    admin = bearer(keys.rsa, "alice", "admins")
    workspace = httpx.post(running.url("/v1/workspaces"), json={"name": "Lab"}, headers=admin).json()["id"]
    received: queue.Queue[str] = queue.Queue()

    def listen() -> None:
        with httpx.stream("GET", running.url(f"/v1/workspaces/{workspace}/stream"), headers=admin, timeout=30) as live:
            received.put(f"status {live.status_code}")
            for line in live.iter_lines():
                received.put(line)

    threading.Thread(target=listen, daemon=True).start()
    assert received.get(timeout=10) == "status 200"
    time.sleep(0.5)  # the stream is open
    lines: list[str] = []
    with quick(2):
        running.process.send_signal(stop)
        while not (len(lines) >= 2 and lines[-2] == "event: restart"):
            lines.append(received.get(timeout=2))
    assert json.loads(lines[-1].removeprefix("data: ")) == {"reason": "closing"}
    assert running.process.wait(5) == 0
    assert "Traceback" not in running.text


# From 4.17 on anyio waits for a request's thread even once the request is cut off, and gives back its place among the
# threads only then. With this, every version does.
WAITS_FOR_THREADS = """
import asyncio, concurrent.futures, contextvars
import anyio.to_thread
pool = concurrent.futures.ThreadPoolExecutor(100)
async def run_sync(func, *args, abandon_on_cancel=False, limiter=None):
    async with limiter or anyio.to_thread.current_default_thread_limiter():
        call = asyncio.get_running_loop().run_in_executor(pool, contextvars.copy_context().run, func, *args)
        while not call.done():
            try:
                await asyncio.wait([call])
            except asyncio.CancelledError:
                pass
        return call.result()
anyio.to_thread.run_sync = run_sync
"""
FROZEN = """
import sys, threading
from open_scheduler import cli
from open_scheduler.identity import JwtHooks
from open_scheduler.server import blocks, serve
from open_scheduler.service import jobs
sys.modules["open_scheduler.server.serve"].GRACE_S = {grace}
jobs.claim = lambda *args, **options: threading.Event().wait()
def waits(*args):
    print("the request waits", flush=True)
    threading.Event().wait()
real, asked = blocks.readiness, []
def readiness(*args):  # the database answers once, and then no more
    asked.append(args)
    return real(*args) if len(asked) == 1 else waits()
blocks.readiness, JwtHooks.get_current_user = readiness, waits
cli.run()
"""


THREADS = 40  # how many requests have one at a time


def waiting(
    minimal: dict[str, str], engines: list[Engine], *, grace: int, requests: int, before: str, **given: str
) -> Engine:
    """An engine with `requests` whose threads wait for good, as its worker would (RUN_JOBS), and that gives them
    `grace` seconds; it runs `before` first."""
    running = Engine(environment(minimal, free_port(), **given), script=before + FROZEN.format(grace=grace))
    engines.append(running)
    running.ready()

    def ask() -> None:
        with contextlib.suppress(httpx.HTTPError):  # all checks share one thread, other requests have one each
            httpx.get(running.url("/readyz" if requests == 1 else "/v1/me"), timeout=60)

    for _ in range(requests):
        threading.Thread(target=ask, daemon=True).start()
    running.says("the request waits", times=min(requests, THREADS))
    return running


anyios = pytest.mark.parametrize("before", ["", WAITS_FOR_THREADS], ids=["installed", "waits for threads"])
one_or_all = pytest.mark.parametrize("requests", [1, THREADS + 2], ids=["a check", "more than threads"])


@anyios
@one_or_all
@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
def test_a_stop_ends_a_server_whose_request_waits_for_good(
    minimal: dict[str, str], engines: list[Engine], stop: signal.Signals, requests: int, before: str
) -> None:
    """Python waits for its threads, and a request's may wait for a database that no longer answers: it was killed. As
    it was where requests had all the threads, since the app's own end needs one too."""
    running = waiting(minimal, engines, grace=1, requests=requests, before=before)
    assert running.stop(stop, timeout=10) == 0
    assert f"Cancel {requests} running task" in running.text and "Traceback" not in running.text


@anyios
@one_or_all
def test_a_second_ctrl_c_ends_it_at_once(
    minimal: dict[str, str], engines: list[Engine], requests: int, before: str
) -> None:
    """It took a third, and each request that was cut off was a traceback, as was the app's own end. Nor does it wait
    for the worker then, or for a thread."""
    running = waiting(minimal, engines, grace=30, requests=requests, before=before, RUN_JOBS="true")
    running.process.send_signal(signal.SIGINT)
    running.says("CTRL+C to force quit")
    with quick(3):
        assert running.stop(signal.SIGINT) == 0
    cut_off = "1 request cut off" if requests == 1 else f"{requests} requests cut off"
    assert cut_off in running.text and "Traceback" not in running.text


def test_a_request_cancelled_by_anything_but_a_stop_is_logged(minimal: dict[str, str]) -> None:
    """The traceback of what a stop cut off is left out. Any other is a bug, in a host's middleware say."""
    app = engine(minimal)
    uvicorn_server(settings_of(minimal), app, server_state(app).scheduler)
    log, cancelled = logging.getLogger("uvicorn.error"), asyncio.CancelledError()
    error = (asyncio.CancelledError, cancelled, None)
    assert log.filter(log.makeRecord(log.name, logging.ERROR, __file__, 1, "Exception in ASGI application", (), error))


def test_a_host_that_awaits_the_server_keeps_its_loop(minimal: dict[str, str], monkeypatch: pytest.MonkeyPatch) -> None:
    """The loop is stopped a moment after the server's end for a process that ends then. A host's own goes on."""
    monkeypatch.setattr("open_scheduler.server.serve._CUT_OFF_S", 0.05)
    app = engine(minimal)
    log = logging.getLogger("uvicorn.error")

    async def host() -> str:
        server = uvicorn_server(settings_of(minimal, PORT=str(free_port())), app, server_state(app).scheduler)
        serving = asyncio.create_task(server.serve())
        while not server.started:
            assert not serving.done()
            await asyncio.sleep(0.01)
        server.should_exit = True
        await serving
        await asyncio.sleep(0.2)
        return "went on"

    before = list(log.filters)
    assert asyncio.run(host()) == "went on"
    assert log.filters == before  # nor does the server leave its filter there, which `run` takes away


def test_a_connection_a_proxy_keeps_is_still_there_after_a_pause(
    minimal: dict[str, str], engines: list[Engine]
) -> None:
    running = Engine(environment(minimal, free_port()))
    engines.append(running)
    running.ready()
    kept = http.client.HTTPConnection("127.0.0.1", running.port, timeout=5)
    kept.connect()
    kept.auto_open = 0  # it would open another one quietly
    for pause in (0, 5.5):  # uvicorn's own limit is 5 seconds
        time.sleep(pause)
        kept.request("GET", "/healthz")
        assert kept.getresponse().read()
    assert running.stop() == 0  # and it doesn't hold up a stop
    kept.close()


def test_the_access_log_is_off_and_never_holds_a_feeds_secret(
    minimal: dict[str, str], keys: Keys, engines: list[Engine]
) -> None:
    running = Engine(environment(minimal, free_port()))
    engines.append(running)
    running.ready()
    feed = httpx.post(running.url("/v1/plugins/ics/feeds"), json={"name": "Mine"}, headers=bearer(keys.rsa)).json()
    fetched = httpx.get(feed["url"])
    assert fetched.status_code == 200
    assert running.stop() == 0
    secret = feed["url"].rsplit("/", 1)[1].removesuffix(".ics")
    assert secret not in running.text
    assert '"GET /readyz HTTP/1.1"' not in running.text


def test_access_log_true_prints_access_lines(minimal: dict[str, str], engines: list[Engine]) -> None:
    running = Engine(environment(minimal, free_port(), ACCESS_LOG="true"))
    engines.append(running)
    running.ready()
    assert running.stop() == 0
    assert '"GET /readyz HTTP/1.1" 200' in running.text


# --- the public URL and proxies under uvicorn (decision 6) ------------------------------------------------------------


def test_a_public_url_with_a_path_under_uvicorn(minimal: dict[str, str], keys: Keys, engines: list[Engine]) -> None:
    port = free_port()
    public = f"http://127.0.0.1:{port}/api"
    running = Engine(environment(minimal, port, PUBLIC_URL=public))
    engines.append(running)
    running.ready()
    me = httpx.get(running.url("/api/v1/me"), headers=bearer(keys.rsa))
    assert me.status_code == 200, me.text  # no /api/api
    feed = httpx.post(running.url("/api/v1/plugins/ics/feeds"), json={"name": "Mine"}, headers=bearer(keys.rsa))
    assert feed.json()["url"].startswith(f"{public}/v1/plugins/ics/f/")
    assert httpx.get(feed.json()["url"]).status_code == 200


@pytest.mark.parametrize(("allowed", "scheme"), [("10.0.0.1", "http"), ("127.0.0.1", "https")])
def test_forwarded_headers_count_only_from_allowed_addresses(
    minimal: dict[str, str], keys: Keys, engines: list[Engine], allowed: str, scheme: str
) -> None:
    running = Engine(environment(minimal, free_port(), FORWARDED_ALLOW_IPS=allowed))
    engines.append(running)
    running.ready()
    headers = bearer(keys.rsa) | {"X-Forwarded-Proto": "https", "Host": "scheduler.example.com"}
    feed = httpx.post(running.url("/v1/plugins/ics/feeds"), json={"name": "Mine"}, headers=headers)
    assert feed.json()["url"].startswith(f"{scheme}://scheduler.example.com/v1/plugins/ics/f/"), feed.text


# --- jobs (decision 8) ------------------------------------------------------------------------------------------------


class Receiver:
    """A webhook receiver on 127.0.0.1 that keeps what it's sent."""

    def __init__(self) -> None:
        received: queue.Queue[bytes] = queue.Queue()

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                received.put(self.rfile.read(int(self.headers["Content-Length"])))
                self.send_response(204)
                self.end_headers()

            def log_message(self, format: str, *args: Any) -> None:
                return None

        self.received = received
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/in"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


def test_with_run_jobs_the_worker_runs_from_the_start(
    minimal: dict[str, str], keys: Keys, engines: list[Engine]
) -> None:
    receiver = Receiver()
    try:
        queued = engine(minimal, ROLE_MAP=OWNER, WEBHOOKS_ALLOW_PRIVATE_NETWORKS="true")
        with TestClient(queued) as client:  # jobs off: the delivery waits in the database
            admin = bearer(keys.rsa, "alice", "admins")
            assert client.post("/v1/webhooks", json={"url": receiver.url}, headers=admin).status_code == 201
            assert client.post("/v1/workspaces", json={"name": "Lab"}, headers=admin).status_code == 201
        running = Engine(environment(minimal, free_port(), RUN_JOBS="true", WEBHOOKS_ALLOW_PRIVATE_NETWORKS="true"))
        engines.append(running)
        delivered = [json.loads(receiver.received.get(timeout=20))["type"] for _ in "ab"]  # no request meanwhile
        assert sorted(delivered) == ["webhook.created", "workspace.created"]
        assert running.stop() == 0
    finally:
        receiver.close()


def test_a_worker_starts_on_what_serve_migrated_without_known_users(
    minimal: dict[str, str], engines: list[Engine]
) -> None:
    environ = environment(minimal, free_port(), KNOWN_USERS="false")
    running = Engine(environ)
    engines.append(running)
    running.ready()
    assert running.stop() == 0
    worker = subprocess.Popen(
        [sys.executable, "-m", "open_scheduler.cli", "worker"],
        env=environ,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert worker.stdout is not None
        assert worker.stdout.readline().startswith("worker started")
        worker.send_signal(signal.SIGTERM)
        _, errors = worker.communicate(timeout=30)
        assert (worker.returncode, "Traceback" in errors) == (0, False), errors
    finally:
        if worker.poll() is None:
            worker.kill()
            worker.wait()


# --- the database at the start (spec §3.5) ----------------------------------------------------------------------------


def test_a_database_newer_than_the_engine_stops_the_start(minimal: dict[str, str], engines: list[Engine]) -> None:
    environ = environment(minimal, free_port())
    running = Engine(environ)
    engines.append(running)
    running.ready()
    assert running.stop() == 0
    database = create_engine(minimal[P + "DATABASE_URL"])
    with database.begin() as connection:
        connection.execute(text(f"UPDATE {VERSION_TABLE} SET version_num = 'ffffffffffff'"))
    database.dispose()
    done = run_serve(environ)
    assert done.returncode == 1
    assert "error: the database is newer than this engine" in done.stderr, done.stderr


@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
@pytest.mark.parametrize(
    ("at", "says"),
    [
        (
            "checked_server",
            "stopped before the database was ready: no migration is half applied, and the next start goes on",
        ),
        ("_announce", "stopped before serving: the database is ready, and the next start goes on"),
    ],
)
def test_a_stop_before_it_listens_says_how_far_it_came(
    at: str, says: str, stop: signal.Signals, minimal: dict[str, str]
) -> None:
    """Between the database and listening it ended with 1 and no line; while the app was made, with a traceback. The
    second stop comes as it cleans up."""
    script = f"""
import signal, sys
from open_scheduler import cli
from open_scheduler.server import serve
serve = sys.modules["open_scheduler.server.serve"]
real, clean_up = serve.{at}, serve.clean_up
def stopped(*args, **options):
    real(*args, **options)
    signal.raise_signal(signal.{stop.name})
def again(scheduler):
    signal.raise_signal(signal.{stop.name})
    clean_up(scheduler)
serve.{at}, serve.clean_up = stopped, again
sys.argv = ["open-scheduler", "serve"]
cli.run()
"""
    env = environment(minimal, free_port())
    done = subprocess.run([sys.executable, "-c", script], env=env, capture_output=True, text=True, timeout=60)
    assert done.returncode == 1, done.stderr
    assert done.stderr.splitlines()[-1] == f"error: {says}" and "Traceback" not in done.stderr


@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
def test_a_stop_while_uvicorn_makes_its_loop_is_one_that_comes_right_after(
    stop: signal.Signals, minimal: dict[str, str]
) -> None:
    """The loop was left half made: exit code 1, and a warning of Python's about a coroutine nobody awaited."""
    # Before 0.36, whose step has another name, uvicorn itself leaves out its clean-up here and prints a traceback.
    recent = hasattr(uvicorn.Config, "get_loop_factory")
    step = "get_loop_factory" if recent else "setup_event_loop"
    script = f"""
import signal, sys, uvicorn
from open_scheduler import cli
real = uvicorn.Config.{step}
def stopped(self):
    signal.raise_signal(signal.{stop.name})
    return real(self)
uvicorn.Config.{step} = stopped
sys.argv = ["open-scheduler", "serve"]
cli.run()
"""
    env = environment(minimal, free_port())
    done = subprocess.run([sys.executable, "-c", script], env=env, capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr
    unwanted = ("error:", "Traceback", "RuntimeWarning") if recent else ("error:", "RuntimeWarning")
    assert not [word for word in unwanted if word in done.stderr], done.stderr


def test_without_migrate_an_empty_database_stops_the_start(minimal: dict[str, str]) -> None:
    done = run_serve(environment(minimal, free_port(), MIGRATE="false"))
    assert done.returncode == 1
    assert "open-scheduler db upgrade" in done.stderr, done.stderr


@pytest.mark.postgres
def test_a_stop_while_waiting_for_the_migration_lock_exits_1(minimal: dict[str, str]) -> None:
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    holder = create_engine(POSTGRES_URL).connect().execution_options(isolation_level="AUTOCOMMIT")
    schema = f"os_test_{uuid.uuid4().hex[:12]}"
    holder.execute(text(f'CREATE SCHEMA "{schema}"'))
    url = make_url(POSTGRES_URL).update_query_dict({"options": f"-csearch_path={schema}"})
    try:
        assert holder.execute(text("SELECT pg_try_advisory_lock(:key)"), {"key": MIGRATION_LOCK}).scalar_one()
        running = Engine(environment(minimal, free_port(), DATABASE_URL=url.render_as_string(hide_password=False)))
        try:
            running.says("waiting for another engine's migration")
            with quick(2):
                assert running.stop(timeout=5) == 1
            assert "stopped before the database was ready" in running.text
            assert "Traceback" not in running.text
        finally:
            running.close()
        assert holder.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": MIGRATION_LOCK}).scalar_one()
        assert holder.execute(text(f"SELECT count(*) FROM pg_tables WHERE schemaname = '{schema}'")).scalar_one() == 0
    finally:
        holder.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        holder.close()


# --- without the extras (spec §3.8) -----------------------------------------------------------------------------------

HIDE = """
    import sys

    class Hide:
        def find_spec(self, name, path=None, target=None):
            if name == {name!r} or name.startswith({name!r} + "."):
                raise ImportError(f"No module named {{name!r}} (hidden by the test)")
            return None

    sys.meta_path.insert(0, Hide())
    from open_scheduler.cli import main
    sys.exit(main(["serve"]))
"""


@pytest.mark.parametrize(("module", "extra"), [("uvicorn", "server"), ("jwt", "jwt")])
def test_without_an_extra_serve_names_it(minimal: dict[str, str], module: str, extra: str) -> None:
    script = textwrap.dedent(HIDE.format(name=module))
    environ = environment(minimal, free_port())
    done = subprocess.run(
        [sys.executable, "-c", script], env=environ, capture_output=True, text=True, timeout=60, check=False
    )
    assert done.returncode == 1, done.stderr
    assert f"pip install 'open-scheduler[{extra}]'" in done.stderr
    assert "Traceback" not in done.stderr
