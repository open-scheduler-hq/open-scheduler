"""`create_app(run_jobs=True)`, the default, starts the scheduler's worker at the first request, since a mounted app
gets no startup event (M3 spec §7.2); `run_jobs=False` leaves the jobs to the host. `scheduler_of(app)` gives the
host the app's scheduler, to start the worker at startup, stop it, or run due jobs."""

import time
from collections.abc import Callable
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.hooks import User
from open_scheduler.service import Scheduler, jobs
from open_scheduler.service.context import Context
from open_scheduler.storage import Database

from .conftest import HeaderHooks


def eventually(check: Callable[[], bool], timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


def queue(scheduler: Scheduler, payload: dict[str, Any]) -> None:
    ctx = Context(scheduler.db, "acme", User(id="alice"), None, scheduler.plugins)
    with ctx.write() as s:
        jobs.queue(s, "test.app", payload, now=ctx.now())


@pytest.fixture
def ran(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    ran: list[dict[str, Any]] = []
    monkeypatch.setitem(jobs.KINDS, "test.app", jobs.Kind(lambda running: ran.append(running.job.payload)))
    return ran


def test_the_first_request_starts_the_worker_also_when_mounted(
    db: Database, hooks: HeaderHooks, ran: list[dict[str, Any]]
) -> None:
    app = create_app(db, hooks, load_entry_points=False)
    scheduler = scheduler_of(app)
    host = FastAPI()
    host.mount("/scheduler", app)
    try:
        with TestClient(host, headers={"X-User": "alice"}) as client:
            assert not scheduler.worker_running  # the host's startup reaches no mounted app
            assert client.get("/scheduler/v1/workspaces").status_code == 200
            assert scheduler.worker_running
            queue(scheduler, {"n": 1})
            eventually(lambda: ran == [{"n": 1}])
            assert client.get("/scheduler/v1/workspaces").status_code == 200  # later requests start nothing more
    finally:
        scheduler.stop_worker(timeout=5)
    assert not scheduler.worker_running


def test_run_jobs_false_leaves_the_jobs_to_the_host(
    db: Database, hooks: HeaderHooks, ran: list[dict[str, Any]]
) -> None:
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False)
    scheduler = scheduler_of(app)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        assert client.get("/v1/workspaces").status_code == 200
        assert not scheduler.worker_running
        queue(scheduler, {"n": 1})
        assert scheduler.run_due_jobs().done == 1
    assert ran == [{"n": 1}]


def test_scheduler_of_needs_an_app_create_app_built() -> None:
    with pytest.raises(ValueError, match="create_app"):
        scheduler_of(FastAPI())
