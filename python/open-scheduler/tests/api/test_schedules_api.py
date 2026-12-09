"""`POST /v1/schedules/{name}/run` (M8 plan decision 6): a tenant admin queues a periodic schedule's job for their own
tenant now, for a host that runs schedules from its own cron; the worker runs it."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.plugins import JobKind, Running, Schedule, hookimpl
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job

from .build import problem
from .conftest import HeaderHooks


class Ticker:
    OPEN_SCHEDULER_NAME = "ticker"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.runs: list[str] = []

    def tick(self, running: Running) -> None:
        self.runs.append(running.job.tenant_id)

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind("ticker.tick", self.tick)]

    @hookimpl
    def schedules(self) -> list[Schedule]:
        return [Schedule("ticker.daily", "ticker.tick", "P1D")]


@pytest.fixture
def ticker() -> Ticker:
    return Ticker()


@pytest.fixture
def client(db: Database, hooks: HeaderHooks, ticker: Ticker) -> Iterator[TestClient]:
    app = create_app(db, hooks, plugins=[ticker], load_entry_points=False, run_jobs=False, schedules=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


def jobs(db: Database) -> list[Job]:
    with db.system_session() as s:
        return list(s.scalars(select(Job)))


def test_an_admin_runs_a_schedule_for_their_own_tenant(client: TestClient, db: Database, ticker: Ticker) -> None:
    response = client.post("/v1/schedules/ticker.daily/run")
    assert response.status_code == 202, response.text
    body = response.json()
    [job] = jobs(db)
    assert body == {"name": "ticker.daily", "job_id": str(job.id)}
    assert (job.tenant_id, job.kind) == ("acme", "ticker.tick")
    scheduler_of(client.app).run_due_jobs()  # pyright: ignore[reportArgumentType]
    assert ticker.runs == ["acme"]  # switched off, the slots queue nothing; only the route's job ran


def test_each_run_queues_a_job(client: TestClient, db: Database) -> None:
    client.post("/v1/schedules/ticker.daily/run")
    client.post("/v1/schedules/ticker.daily/run", headers={"X-Tenant": "globex"})
    assert sorted(job.tenant_id for job in jobs(db)) == ["acme", "globex"]


def test_only_tenant_admins_may_run_one(client: TestClient, hooks: HeaderHooks, db: Database) -> None:
    hooks.deny = {"tenant.admin"}
    problem(client.post("/v1/schedules/ticker.daily/run"), 403, "forbidden")
    problem(client.post("/v1/schedules/nothing.here/run"), 403, "forbidden")  # names aren't told to others
    assert jobs(db) == []


def test_an_unknown_schedule_is_not_found(client: TestClient, db: Database) -> None:
    body = problem(client.post("/v1/schedules/nothing.here/run"), 404, "schedule.not_found")
    assert body["params"] == {"name": "nothing.here"}
    assert jobs(db) == []
