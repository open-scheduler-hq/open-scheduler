"""The ASGI site (M6 spec §5, M6 part C plan decision 2): `/scheduler` and below go to Open Scheduler's API, mounted
the way Starlette mounts an app; `/elements/` to the elements' bundle; everything else to Django."""

import threading
import time
from pathlib import Path

import pytest
from django.contrib.auth.models import User as DjangoUser
from starlette.testclient import TestClient

from scheduler_site.site import SchedulerSite, build_site
from tests.support import ORIGIN, body, sign_in


def problem(answer: object) -> bool:
    return getattr(answer, "headers", {}).get("content-type", "").startswith("application/problem+json")


@pytest.mark.parametrize("path", ["/scheduler", "/scheduler/", "/scheduler/nothing"])
def test_paths_under_the_mount_are_the_api_s(client: TestClient, path: str) -> None:
    answer = client.get(path)
    assert answer.status_code == 404
    assert problem(answer), answer.headers


@pytest.mark.parametrize("path", ["/schedulerx", "/scheduler.html", "/elements", "/nothing"])
def test_other_paths_are_django_s(client: TestClient, path: str) -> None:
    answer = client.get(path)
    assert answer.status_code == 404
    assert answer.headers["content-type"].startswith("text/html")


def test_the_api_reads_queries_and_percent_encoded_paths(client: TestClient, bob: DjangoUser) -> None:
    sign_in(client, "bob", "bob-password")
    assert client.get("/scheduler/v1/me?x=1").status_code == 200
    assert client.get("/scheduler/v1/%6De").status_code == 200


def test_a_feed_url_holds_the_mount(client: TestClient, bob: DjangoUser) -> None:
    sign_in(client, "bob", "bob-password")
    answer = client.post("/scheduler/v1/plugins/ics/feeds", json={"name": "Mine"})
    assert answer.status_code == 201, answer.text
    assert body(answer)["url"].startswith(f"{ORIGIN}/scheduler/v1/plugins/ics/")


def test_under_an_outer_root_path_the_mount_follows_it(site: SchedulerSite, bob: DjangoUser) -> None:
    """A proxy that serves the whole site under `/outer` and says so with uvicorn's `--root-path`."""
    with TestClient(site, base_url=ORIGIN, root_path="/outer") as client:
        page = client.get("/outer/accounts/login/")
        assert page.status_code == 200
        assert 'action="/outer/accounts/login/"' in page.text
        client.cookies.clear()
        assert client.get("/outer/scheduler/v1/me").status_code == 401
        assert client.get("/outer/schedulerx").headers["content-type"].startswith("text/html")


def test_the_bundle_is_served_and_a_missing_file_is_404(client: TestClient) -> None:
    answer = client.get("/elements/os-elements.js")
    assert answer.status_code == 200
    assert answer.text == "// the elements' bundle\n"
    assert client.get("/elements/missing.js").status_code == 404


def test_django_s_admin_and_its_css_work(client: TestClient) -> None:
    assert client.get("/admin", follow_redirects=False).status_code == 301  # APPEND_SLASH
    answer = client.get("/admin/", follow_redirects=False)
    assert answer.status_code == 302
    assert answer.headers["location"].startswith("/admin/login/")
    css = client.get("/static/admin/css/base.css")
    assert css.status_code == 200
    assert css.headers["content-type"].startswith("text/css")


def test_the_lifespan_starts_the_worker_and_closes_the_hub(
    scheduler_url: str, elements_dir: Path, transactional_db: None
) -> None:
    site = build_site(scheduler_url, elements_dir=elements_dir)
    with TestClient(site):
        assert site.scheduler.worker_running
        assert not site.scheduler.hub.closed
    assert not site.scheduler.worker_running
    assert site.scheduler.hub.closed
    site.scheduler.db.engine.dispose()


def test_without_run_jobs_the_worker_waits(site: SchedulerSite) -> None:
    with TestClient(site):
        assert not site.scheduler.worker_running


def test_a_live_stream_reaches_the_browser_and_leaves_the_hub_when_closed(
    client: TestClient, site: SchedulerSite, alice: DjangoUser
) -> None:
    sign_in(client, "alice", "alice-password")
    workspace = body(client.post("/scheduler/v1/workspaces", json={"name": "Rooms"}))["id"]
    site.scheduler.hub.ping_every = 0.2
    lines: list[str] = []
    with client.stream("GET", f"/scheduler/v1/workspaces/{workspace}/stream") as stream:
        assert stream.status_code == 200
        assert stream.headers["content-type"].startswith("text/event-stream")
        for line in stream.iter_lines():
            lines.append(line)
            if line.startswith("event: ping"):
                break
    assert "event: ping" in lines
    deadline = time.monotonic() + 2
    while site.scheduler.hub.tenants and time.monotonic() < deadline:
        time.sleep(0.05)
    assert site.scheduler.hub.tenants == frozenset()
    assert threading.active_count() < 50
