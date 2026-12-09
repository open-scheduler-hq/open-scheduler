import uuid
from collections.abc import Iterator
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from open_scheduler.hooks import AuthCheck, BookingFacts, User
from open_scheduler.service import Scheduler
from starlette.requests import Request

import demo_host
from demo_host import app as demo_app
from demo_host.app import SESSION_COOKIE, create_host, main
from demo_host.hooks import DemoHooks

from .conftest import READER, scheduler_of

USERS = [
    {"id": "alice", "display_name": "Alice", "groups": []},
    {"id": "bob", "display_name": "Bob", "groups": ["staff"]},
    {"id": "chris", "display_name": "Chris", "groups": ["staff"]},
    {"id": "dana", "display_name": "Dana", "groups": []},
]


@pytest.fixture
def client(database_url: str, elements_dir: Path) -> Iterator[TestClient]:
    with TestClient(create_host(database_url, elements_dir=elements_dir, run_jobs=False)) as c:
        yield c


def sign_in(client: TestClient, user: str = "alice") -> httpx2.Response:
    return client.post("/demo/login", json={"user": user})


def test_the_page_loads_the_element(client: TestClient) -> None:
    response = client.get("/")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert "document.createElement('os-timeline')" in response.text
    assert 'src="/elements/os-elements.js"' in response.text


def test_the_page_loads_the_ui_plugins_unless_told_not_to(client: TestClient) -> None:
    page = client.get("/").text
    assert "loadPluginUi(" in page
    assert "params.get('ui-plugins') !== 'off'" in page


def ui_module(client: TestClient) -> str:
    """The demo plugin's UI module, at the address `GET /v1/plugins` gives (M7 spec §3.1)."""
    assert sign_in(client).status_code == 204
    listed = client.get("/scheduler/v1/plugins")
    ui = next(p["ui"] for p in listed.json() if p["name"] == "demo")
    assert ui.startswith("/v1/plugins/demo/ui.js?v=")
    response = client.get(f"/scheduler{ui}")
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/javascript; charset=utf-8"
    return response.text


def test_the_ui_plugin_is_the_demo_plugins_module(client: TestClient) -> None:
    script = ui_module(client)
    assert script == (Path(demo_host.__file__).parent / "ui.js").read_text()
    assert "export default {" in script
    assert "import " not in script  # one self-contained file
    assert client.get("/demo/plugin-ui.js").status_code == 404


def test_the_ui_plugin_edits_tickets_and_has_a_settings_panel(client: TestClient) -> None:
    script = ui_module(client)
    assert "registry.add('fieldEditors'" in script
    assert "type: TICKET" in script
    assert "registry.add('settingsPanels'" in script
    assert "scope: 'tenant'" in script


def test_the_settings_page_mounts_the_panels_by_scope(client: TestClient) -> None:
    response = client.get("/demo/settings")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    page = response.text
    assert "mountSettingsPanel(" in page
    assert "loadPluginUi(" in page
    assert "list('settingsPanels'" in page


def test_the_form_page_shows_the_form_on_its_own(client: TestClient) -> None:
    response = client.get("/demo/form")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-store"
    page = response.text
    assert 'src="/elements/os-elements.js"' in page
    assert "document.createElement('os-booking-form')" in page
    assert "/scheduler/v1/workspaces?include=actions" in page
    assert "loadPluginUi(" in page
    assert "not secure" in page


@pytest.mark.parametrize(
    ("path", "element"),
    [("/demo/list", "os-list"), ("/demo/approvals", "os-list"), ("/demo/calendar", "os-calendar")],
)
def test_the_view_pages_show_their_element(client: TestClient, path: str, element: str) -> None:
    response = client.get(path)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-store"
    page = response.text
    assert 'src="/elements/os-elements.js"' in page
    assert f"document.createElement('{element}')" in page
    assert "loadPluginUi(" in page
    assert "not secure" in page


def test_the_balances_page_shows_os_balances_on_vacation(client: TestClient) -> None:
    """M8 plan decision 33: the page takes `?date=`, so the end-to-end test needn't depend on today."""
    response = client.get("/demo/balances")
    assert (response.status_code, response.headers["cache-control"]) == (200, "no-store")
    page = response.text
    assert 'src="/elements/os-elements.js"' in page
    assert "document.createElement('os-balances')" in page
    assert "params.get('date')" in page
    assert "Vacation" in page
    assert "not secure" in page
    assert 'href="/demo/balances"' in client.get("/").text  # the timeline's page links to it


def test_the_approvals_page_is_the_vacation_inbox(client: TestClient) -> None:
    page = client.get("/demo/approvals").text
    assert "setAttribute('status', 'requested')" in page
    assert "Vacation" in page


def test_the_calendar_page_starts_on_lab_equipment_with_microscope_1(client: TestClient) -> None:
    page = client.get("/demo/calendar").text
    assert "Lab equipment" in page
    assert "Microscope 1" in page
    assert "os-resources-change" in page


@pytest.mark.parametrize("path", ["/", "/demo/form", "/demo/list", "/demo/approvals", "/demo/calendar"])
def test_every_page_links_to_the_others(client: TestClient, path: str) -> None:
    page = client.get(path).text
    links = {'href="/"', 'href="/demo/form"', 'href="/demo/list"', 'href="/demo/approvals"', 'href="/demo/calendar"'}
    own = 'href="/"' if path == "/" else f'href="{path}"'
    for link in links - {own}:
        assert link in page, link


def test_the_page_says_the_login_is_not_secure(client: TestClient) -> None:
    assert "not secure" in client.get("/").text


def test_the_element_bundle_is_served(client: TestClient) -> None:
    response = client.get("/elements/os-elements.js")
    assert response.status_code == 200
    assert "javascript" in response.headers["content-type"]


def test_signed_out_the_api_answers_401(client: TestClient) -> None:
    assert client.get("/scheduler/v1/workspaces").status_code == 401


def test_the_session_lists_the_demo_users(client: TestClient) -> None:
    assert client.get("/demo/session").json() == {"user": None, "users": USERS}


def test_signing_in_sets_a_lax_http_only_session_cookie(client: TestClient) -> None:
    response = sign_in(client)
    assert response.status_code == 204
    cookie = response.headers["set-cookie"].lower()
    assert cookie.startswith(f"{SESSION_COOKIE}=")
    assert "httponly" in cookie
    assert "samesite=lax" in cookie
    assert "max-age" not in cookie  # gone when the browser closes
    assert client.get("/demo/session").json() == {"user": USERS[0], "users": USERS}


def test_signed_in_the_api_works_in_the_default_tenant(client: TestClient, scheduler: Scheduler) -> None:
    scheduler.bootstrap_owner("default", "alice")
    sign_in(client)
    assert client.post("/scheduler/v1/workspaces", json={"name": "Team"}).status_code == 201
    with scheduler.session(tenant_id="default", user=READER) as s:
        assert [w.name for w in s.workspaces.list().items] == ["Team"]


def test_an_unknown_user_cannot_sign_in(client: TestClient) -> None:
    response = sign_in(client, "mallory")
    assert response.status_code == 422
    assert "set-cookie" not in response.headers
    assert client.get("/scheduler/v1/workspaces").status_code == 401


def test_a_form_post_cannot_sign_in(client: TestClient) -> None:
    """Another site can post a form here, but not JSON without asking first (CORS), so it can't sign anyone in."""
    response = client.post(
        "/demo/login", content="user=alice", headers={"content-type": "application/x-www-form-urlencoded"}
    )
    assert response.status_code == 422
    assert client.get("/scheduler/v1/workspaces").status_code == 401


def test_signing_out_closes_the_api(client: TestClient) -> None:
    sign_in(client)
    assert client.post("/demo/logout").status_code == 204
    assert client.get("/scheduler/v1/workspaces").status_code == 401


def test_every_start_has_its_own_secret(database_url: str, elements_dir: Path) -> None:
    with TestClient(create_host(database_url, elements_dir=elements_dir, run_jobs=False)) as first:
        sign_in(first)
        cookie = first.cookies.get(SESSION_COOKIE)
    assert cookie
    with TestClient(create_host(database_url, elements_dir=elements_dir, run_jobs=False)) as second:
        second.cookies.set(SESSION_COOKIE, cookie)
        assert second.get("/scheduler/v1/workspaces").status_code == 401


def request_with(session: dict[str, Any]) -> Request:
    return Request({"type": "http", "method": "GET", "path": "/", "headers": [], "session": session})


def test_the_hooks_use_one_tenant_the_demo_users_and_the_ready_made_model() -> None:
    hooks = DemoHooks()
    assert hooks.get_tenant_id(request_with({})) == "default"
    assert hooks.get_current_user(request_with({})) is None
    assert hooks.get_current_user(request_with({"user": "nobody"})) is None
    assert hooks.get_current_user(request_with({"user": "bob"})) == User(
        id="bob", display_name="Bob", groups=("staff",)
    )
    assert hooks.get_current_user(request_with({"user": "dana"})) == User(id="dana", display_name="Dana")
    approving = AuthCheck(
        "default",
        User(id="alice"),
        "booking.approve",
        None,
        workspace_id=uuid.uuid4(),
        booking=BookingFacts(own=False, involved=False),
        permissions=frozenset({"workspace.view", "booking.approve"}),
    )
    assert hooks.authorize(approving) is True
    assert hooks.authorize(replace(approving, permissions=frozenset({"workspace.view", "booking.book_any"}))) is False
    assert hooks.authorize(replace(approving, booking=BookingFacts(own=True, involved=True))) is False  # her own


def test_bob_books_his_own_but_cannot_approve_it_and_alice_can(client: TestClient, scheduler: Scheduler) -> None:
    scheduler.bootstrap_owner("default", "alice")
    sign_in(client, "alice")
    workspace = client.post("/scheduler/v1/workspaces", json={"name": "Team"}).json()["id"]
    person = client.post("/scheduler/v1/resource-types", json={"name": "Person"}).json()["id"]
    row = {"resource_type_id": person, "name": "Bob", "user_id": "bob"}
    bob = client.post("/scheduler/v1/resources", json=row).json()["id"]
    client.post(f"/scheduler/v1/workspaces/{workspace}/nodes", json={"resource_id": bob})
    vacation = client.post(
        "/scheduler/v1/booking-types", json={"workspace_id": workspace, "name": "Vacation", "approval": "required"}
    ).json()["id"]
    member = client.get("/scheduler/v1/roles", params={"preset": "member"}).json()["items"][0]["id"]
    given = {"role_id": member, "principal": {"kind": "group", "id": "staff"}, "workspace_id": workspace}
    assert client.post("/scheduler/v1/role-assignments", json=given).status_code == 201

    sign_in(client, "bob")
    body: dict[str, Any] = {
        "booking_type_id": vacation,
        "start": "2027-01-04T00:00:00Z",
        "end": "2027-01-05T00:00:00Z",
        "resources": [{"resource_id": bob}],
    }
    request = client.post("/scheduler/v1/bookings", json=body).json()
    assert request["status"] == "requested"
    refused = client.post(f"/scheduler/v1/bookings/{request['id']}/approve")
    assert (refused.status_code, refused.json()["code"]) == (403, "forbidden")
    confirmed = {**body, "start": "2027-01-11T00:00:00Z", "end": "2027-01-12T00:00:00Z", "status": "confirmed"}
    assert client.post("/scheduler/v1/bookings", json=confirmed).status_code == 403  # booking it confirmed is approving

    sign_in(client, "alice")
    approved = client.post(f"/scheduler/v1/bookings/{request['id']}/approve", json={"comment": "Enjoy!"})
    assert (approved.status_code, approved.json()["status"]) == (200, "confirmed")


def test_main_listens_on_127_0_0_1_only(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, elements_dir: Path) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(demo_app, "ELEMENTS_DIR", elements_dir)

    def run(app: object, **options: Any) -> None:
        calls.append(options)

    monkeypatch.setattr(demo_app.uvicorn, "run", run)
    db = tmp_path / "new.db"
    assert main(["--db", str(db), "--port", "8123"]) == 0
    assert [(c["host"], c["port"]) for c in calls] == [("127.0.0.1", 8123)]
    assert db.exists()  # created and migrated


def test_main_stops_in_seconds_with_streams_open(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, elements_dir: Path
) -> None:
    """An open timeline's stream lasts up to 15 minutes; uvicorn waits for open connections when it stops, so without
    a limit Ctrl+C would wait that long (review I2). The demo gives them a few seconds."""
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(demo_app, "ELEMENTS_DIR", elements_dir)

    def run(app: object, **options: Any) -> None:
        calls.append(options)

    monkeypatch.setattr(demo_app.uvicorn, "run", run)
    assert main(["--db", str(tmp_path / "new.db")]) == 0
    assert [c.get("timeout_graceful_shutdown") for c in calls] == [5]


def test_main_takes_a_shorter_stream_age(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, elements_dir: Path) -> None:
    """`--stream-max-age` (seconds) shortens how long a stream runs before the page loads the timeline again: to see a
    restart, and for the end-to-end tests."""
    apps: list[FastAPI] = []
    monkeypatch.setattr(demo_app, "ELEMENTS_DIR", elements_dir)

    def run(app: FastAPI, **options: Any) -> None:
        apps.append(app)

    monkeypatch.setattr(demo_app.uvicorn, "run", run)
    assert main(["--db", str(tmp_path / "new.db"), "--stream-max-age", "2.5"]) == 0
    assert main(["--db", str(tmp_path / "new.db")]) == 0
    assert [scheduler_of(app).stream_max_age for app in apps] == [timedelta(seconds=2.5), timedelta(minutes=15)]
    with pytest.raises(SystemExit):
        main(["--db", str(tmp_path / "new.db"), "--stream-max-age", "0"])


def test_main_points_the_inbox_at_its_own_port(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, elements_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    options: list[dict[str, Any]] = []
    real = demo_app.create_host

    def create(database_url: str, **given: Any) -> FastAPI:
        options.append(given)
        return real(database_url, **given)

    def run(app: FastAPI, **given: Any) -> None:
        pass

    monkeypatch.setattr(demo_app, "ELEMENTS_DIR", elements_dir)
    monkeypatch.setattr(demo_app, "create_host", create)
    monkeypatch.setattr(demo_app.uvicorn, "run", run)
    assert main(["--db", str(tmp_path / "new.db"), "--port", "8123"]) == 0
    assert [given["inbox_url"] for given in options] == ["http://127.0.0.1:8123/demo/inbox"]
    assert "Webhook inbox: http://127.0.0.1:8123/demo/inbox" in capsys.readouterr().out


def test_main_needs_the_element_bundle(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    def never(*args: object, **kwargs: object) -> None:
        pytest.fail("the server must not start")

    monkeypatch.setattr(demo_app, "ELEMENTS_DIR", tmp_path / "missing")
    monkeypatch.setattr(demo_app.uvicorn, "run", never)
    assert main(["--db", str(tmp_path / "new.db")]) == 1
    assert "just build" in capsys.readouterr().err
