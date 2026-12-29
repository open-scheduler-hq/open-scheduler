"""The app's assembly (M7 spec §4): the library's API under `/api/v1`, the app's
under `/api/app/v1`, health and readiness, and a start that opens nothing until it's served."""

import logging
import threading
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

import anyio
import anyio.to_thread
import pytest
from sqlalchemy import Engine, event
from starlette.testclient import TestClient

from open_scheduler.storage import Database
from open_scheduler_app import create_app, read_app_settings
from open_scheduler_app.app import app_state, migrate_app
from open_scheduler_app.housekeeping import THREAD_NAME

from .conftest import FakeClock
from .helpers import (
    LOCAL,
    RecordingOutbox,
    app_environ,
    make_organization,
    make_user,
    signed_in_client,
    writes,
)

ORG = "X-Open-Scheduler-Organization"


def problem(response: Any, status: int, code: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"].startswith("application/problem+json")
    body = response.json()
    assert body["code"] == code, body
    return body


@pytest.fixture
def client(database: Database, clock: FakeClock, tmp_path: Path) -> Iterator[TestClient]:
    settings = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    app = create_app(settings, clock=clock, outbox=RecordingOutbox())
    with TestClient(app, base_url=LOCAL) as found:
        yield found


def test_health_answers_without_the_database(client: TestClient) -> None:
    response = client.get("/healthz")
    assert response.status_code == 200 and response.json() == {"status": "ok"}
    assert response.headers["cache-control"] == "no-store"


def test_create_app_opens_nothing(tmp_path: Path) -> None:
    connections: list[object] = []

    def connected(*args: object) -> None:
        connections.append(args)

    event.listen(Engine, "connect", connected)
    try:
        settings = read_app_settings({"OPEN_SCHEDULER_DATA_DIR": str(tmp_path / "data")})[0]
        create_app(settings)
    finally:
        event.remove(Engine, "connect", connected)
    assert connections == []
    assert not (tmp_path / "data").exists()  # neither the directory, the database nor the key


def test_until_migrated_the_app_answers_503_then_starts_without_a_restart(
    empty_database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    settings = read_app_settings(app_environ(empty_database, tmp_path / "data"))[0]
    with TestClient(create_app(settings, clock=clock), base_url=LOCAL) as client:
        ready = client.get("/readyz")
        assert ready.status_code == 503 and ready.json()["reason"] == "the database isn't up to date"
        for path in ("/api/app/v1/status", "/api/v1/me"):
            refused = problem(client.get(path), 503, "app.not_ready")
            assert "open-scheduler app migrate" in refused["detail"]
        assert client.get("/healthz").status_code == 200
        migrate_app(settings)  # as `open-scheduler app migrate`, in another process
        assert client.get("/readyz").json() == {"status": "ready"}
        status = client.get("/api/app/v1/status")
        assert status.status_code == 200 and status.json()["setup_required"] is True


def test_readyz_tells_anyone_only_a_coarse_reason_and_logs_the_histories_once(
    empty_database: Database, clock: FakeClock, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """`/readyz` asks for no sign-in: its answer names no history or revision; the log does, once per reason."""
    settings = read_app_settings(app_environ(empty_database, tmp_path / "data"))[0]
    with caplog.at_level(logging.WARNING), TestClient(create_app(settings, clock=clock), base_url=LOCAL) as client:
        answers = [client.get("/readyz") for _ in range(3)]
    for answer in answers:
        assert answer.status_code == 503 and answer.headers["cache-control"] == "no-store"
        assert answer.json() == {"status": "not_ready", "reason": "the database isn't up to date"}
    logged = [record.getMessage() for record in caplog.records if "/readyz" in record.getMessage()]
    assert len(logged) == 1 and "app: not migrated" in logged[0]


def test_readyz_says_when_the_database_doesnt_answer(clock: FakeClock, tmp_path: Path) -> None:
    gone = Database(f"sqlite:///{tmp_path / 'missing' / 'app.db'}")  # a directory that isn't there: no connection
    settings = read_app_settings(app_environ(gone, tmp_path / "data"))[0]
    with TestClient(create_app(settings, clock=clock), base_url=LOCAL) as client:
        answer = client.get("/readyz")
    assert answer.status_code == 503
    assert answer.json() == {"status": "not_ready", "reason": "the database doesn't answer"}


def test_a_database_set_up_with_another_key_stops_the_start(
    database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    first = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    with TestClient(create_app(first, clock=clock), base_url=LOCAL):
        pass  # stores the key's fingerprint
    other = read_app_settings(app_environ(database, tmp_path / "data", SECRET_KEY="another-key-" + "x" * 30))[0]
    with pytest.raises(Exception, match="another secret key"), TestClient(create_app(other, clock=clock)):
        pass


def test_the_library_answers_signed_in_members(
    client: TestClient, database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    settings = app_state(client.app).settings  # type: ignore[arg-type]
    alice = make_user(database, clock, "alice@x.example", "Alice")
    acme = make_organization(database, clock, "Acme", alice).id
    problem(client.get("/api/v1/me"), 401, "unauthenticated")
    signed_in_client(client, database, settings, clock, alice, acme)
    me = client.get("/api/v1/me")
    assert me.status_code == 200 and me.json()["user"]["id"] == str(alice.id)
    assert me.json()["user"]["display_name"] == "Alice"
    bob = make_user(database, clock, "bob@x.example")
    signed_in_client(client, database, settings, clock, bob)
    problem(client.get("/api/v1/me"), 403, "organization.none")
    assert client.get("/api/v1/plugins/nothing/ui.js").status_code == 404  # public: no organization needed


def test_each_plugin_says_its_name_and_what_it_is_for(
    client: TestClient, database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    """In English and German, as the page of plugins shows them; and each permission its name and its sentence."""
    settings = app_state(client.app).settings  # type: ignore[arg-type]
    alice = make_user(database, clock, "alice@x.example", "Alice")
    acme = make_organization(database, clock, "Acme", alice).id
    signed_in_client(client, database, settings, clock, alice, acme)
    english, german = (
        {plugin["name"]: plugin for plugin in client.get(f"/api/v1/plugins?locale={locale}").json()}
        for locale in ("en", "de")
    )
    assert set(english) == {"ai", "csv", "email", "ics", "notices", "products"}
    for name, plugin in english.items():
        keys = [f"{name}.plugin.name", f"{name}.plugin.about"]
        for permission in plugin["permissions"]:
            key = f"{name}.permission.{permission.removeprefix(f'{name}.')}"
            keys += [key, f"{key}.hint"]
        for key in keys:
            text, translated = plugin["messages"].get(key), german[name]["messages"].get(key)
            assert text and translated, key
            sentence = key.endswith((".about", ".hint"))
            assert text.endswith(".") is translated.endswith(".") is sentence, key
            assert text != translated, key  # else German fell back to English


def test_the_librarys_reads_are_compressed_and_the_session_isnt(
    client: TestClient, database: Database, clock: FakeClock
) -> None:
    """The session's answer holds the token writes carry, so its length must say nothing about it."""
    settings = app_state(client.app).settings  # type: ignore[arg-type]
    alice = make_user(database, clock, "alice@x.example", "Alice")
    organizations = [make_organization(database, clock, f"Acme {n}", alice).id for n in range(12)]
    signed_in_client(client, database, settings, clock, alice, organizations[0])
    gzip = {"Accept-Encoding": "gzip"}
    assert client.get("/api/v1/openapi.json", headers=gzip).headers["content-encoding"] == "gzip"
    session = client.get("/api/app/v1/session", headers=gzip)
    assert session.status_code == 200 and session.json()["csrf_token"]
    assert len(session.content) > 1024 and "content-encoding" not in session.headers


def test_the_apps_api_is_its_own(client: TestClient) -> None:
    status = client.get("/api/app/v1/status")
    assert status.status_code == 200
    assert set(status.json()) == {"setup_required", "instance_name", "sign_up", "providers", "smtp", "locales"}
    assert status.headers["cache-control"] == "no-store"
    problem(client.get("/api/app/v1/nothing"), 404, "not_found")
    assert client.get("/api/app/v1/openapi.json").json()["info"]["title"] == "Open Scheduler app"
    assert "/v1/workspaces" in client.get("/api/v1/openapi.json").json()["paths"]


def test_bookings_land_in_the_callers_organization_and_follow_the_apps_clock(
    client: TestClient, database: Database, clock: FakeClock
) -> None:
    clock.advance(timedelta(days=180))  # the library's rules read the app's clock, not the system's
    state = app_state(client.app)  # type: ignore[arg-type]
    alice = make_user(database, clock, "alice@x.example", "Alice")
    bob = make_user(database, clock, "bob@x.example", "Bob")
    acme = make_organization(database, clock, "Acme", alice).id
    globex = make_organization(database, clock, "Globex", bob).id
    state.scheduler.bootstrap_owner(str(acme), str(alice.id))
    state.scheduler.bootstrap_owner(str(globex), str(bob.id))
    session = signed_in_client(client, database, state.settings, clock, alice, acme)

    def post(path: str, body: dict[str, Any]) -> Any:
        return client.post(f"/api/v1{path}", json=body, headers=writes(session, acme))

    def made(path: str, body: dict[str, Any]) -> str:
        response = post(path, body)
        assert response.status_code == 201, response.text
        return response.json()["id"]

    workspace = made("/workspaces", {"name": "Lab"})
    kind = made("/resource-types", {"name": "Device"})
    resource = made("/resources", {"resource_type_id": kind, "name": "Microscope", "capacity": 1})
    made(f"/workspaces/{workspace}/nodes", {"resource_id": resource})
    within_a_month = {"kind": "notice", "max": "P30D"}
    booking_type = made("/booking-types", {"workspace_id": workspace, "name": "Booking", "rules": [within_a_month]})

    def body(days: int) -> dict[str, Any]:
        start = clock.now() + timedelta(days=days)
        return {
            "booking_type_id": booking_type,
            "start": start.isoformat(),
            "end": (start + timedelta(hours=1)).isoformat(),
            "resources": [{"resource_id": resource}],
        }

    booking = made("/bookings", body(7))  # a week after the app's now, half a year after the system's
    assert post("/bookings", body(40)).status_code == 422
    assert client.get(f"/api/v1/bookings/{booking}", headers={ORG: str(acme)}).status_code == 200
    signed_in_client(client, database, state.settings, clock, bob, globex)
    assert client.get("/api/v1/workspaces").json()["items"] == []
    problem(client.get(f"/api/v1/bookings/{booking}"), 404, "not_found")


def test_the_lifespan_runs_the_worker_and_the_housekeeping(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = read_app_settings(app_environ(database, tmp_path / "data", RUN_JOBS="true"))[0]
    app = create_app(settings, clock=clock)
    calls: list[str] = []
    scheduler = app_state(app).scheduler

    def start_worker(**_: object) -> None:
        calls.append("start")

    def stop_worker(*_: object, **__: object) -> bool:
        calls.append("stop")
        return True

    monkeypatch.setattr(scheduler, "start_worker", start_worker)
    monkeypatch.setattr(scheduler, "stop_worker", stop_worker)

    def keepers() -> list[threading.Thread]:
        return [thread for thread in threading.enumerate() if thread.name == THREAD_NAME]

    with TestClient(app, base_url=LOCAL):
        assert calls == ["start"]
        assert len(keepers()) == 1
    assert calls == ["start", "stop"]
    assert keepers() == []


def test_the_worker_stops_though_requests_have_all_the_threads(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Requests that a stop cuts off may keep their threads, and what waited for one of those waited for good."""
    settings = read_app_settings(app_environ(database, tmp_path / "data", RUN_JOBS="true"))[0]
    app = create_app(settings, clock=clock)
    calls: list[str] = []
    scheduler = app_state(app).scheduler
    monkeypatch.setattr(scheduler, "start_worker", lambda: calls.append("start"))
    monkeypatch.setattr(scheduler, "stop_worker", lambda: calls.append("stop"))

    async def run() -> None:
        with anyio.fail_after(20):
            async with app.router.lifespan_context(app):
                threads = anyio.to_thread.current_default_thread_limiter()
                for _ in range(int(threads.total_tokens)):
                    threads.acquire_on_behalf_of_nowait(object())

    anyio.run(run)
    assert calls == ["start", "stop"]


def test_without_run_jobs_no_worker_runs(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    app = create_app(settings, clock=clock)
    calls: list[str] = []

    def start_worker(**_: object) -> None:
        calls.append("start")

    monkeypatch.setattr(app_state(app).scheduler, "start_worker", start_worker)
    with TestClient(app, base_url=LOCAL) as client:
        client.get("/api/app/v1/status")
    assert calls == []


def test_the_schedules_switch_and_the_locale_reach_the_library(database: Database, tmp_path: Path) -> None:
    """The app's own library call passes OPEN_SCHEDULER_SCHEDULES and _LOCALE."""
    default = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    scheduler = app_state(create_app(default)).scheduler
    assert (scheduler.schedules_on, scheduler.locale) == (True, "en")
    environ = app_environ(database, tmp_path / "data") | {
        "OPEN_SCHEDULER_SCHEDULES": "off",
        "OPEN_SCHEDULER_LOCALE": "de",
    }
    off = read_app_settings(environ)[0]
    scheduler = app_state(create_app(off)).scheduler
    assert (scheduler.schedules_on, scheduler.locale) == (False, "de")
