"""The handover routes (M8 spec §5.1; part D plan decisions 3, 4, 17a, 32): `POST /v1/bookings/{id}/check-out` and
`/return` over HTTP: bodies optional, `ETag` and `If-Match`, the problem codes, `?overdue=true` and the handlers'
names."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from open_scheduler.api import create_app
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import call, create, problem
from .conftest import HeaderHooks

NOW = datetime(2026, 12, 14, 9, tzinfo=UTC)


class Clock:
    def __init__(self) -> None:
        self.now = NOW

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def client(db: Database, hooks: HeaderHooks, clock: Clock) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, clock=clock, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


def iso(t: datetime) -> str:
    return t.isoformat().replace("+00:00", "Z")


@pytest.fixture
def lab(client: TestClient) -> dict[str, str]:
    workspace = create(client, "/workspaces", {"name": "Lab"})["id"]
    device = create(client, "/resource-types", {"name": "Device"})["id"]
    laptops = create(client, "/resources", {"resource_type_id": device, "name": "Laptops", "capacity": 5})["id"]
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": laptops})
    loan = create(client, "/booking-types", {"workspace_id": workspace, "name": "Loan", "handover": "staff"})["id"]
    plain = create(client, "/booking-types", {"workspace_id": workspace, "name": "Meeting"})["id"]
    return {"workspace": workspace, "laptops": laptops, "loan": loan, "plain": plain}


def booking(client: TestClient, lab: dict[str, str], type_: str, start: datetime, end: datetime) -> dict[str, Any]:
    body = {"booking_type_id": type_, "start": iso(start), "end": iso(end)}
    return create(client, "/bookings", {**body, "resources": [{"resource_id": lab["laptops"], "amount": 1}]})


def test_check_out_and_return_without_bodies(client: TestClient, lab: dict[str, str]) -> None:
    made = booking(client, lab, lab["loan"], NOW, NOW + timedelta(hours=8))
    out = client.post(f"/v1/bookings/{made['id']}/check-out")
    assert out.status_code == 200, out.text
    assert out.headers["etag"] == f'"{made["version"] + 1}"'
    assert (out.json()["checked_out_by"], out.json()["handover"]) == ("alice", "staff")
    back = client.post(f"/v1/bookings/{made['id']}/return", headers={"If-Match": out.headers["etag"]})
    assert back.status_code == 200, back.text
    assert back.json()["returned_by"] == "alice"


def test_a_stale_if_match_is_412(client: TestClient, lab: dict[str, str]) -> None:
    made = booking(client, lab, lab["loan"], NOW, NOW + timedelta(hours=8))
    stale = client.post(f"/v1/bookings/{made['id']}/check-out", headers={"If-Match": f'"{made["version"] + 5}"'})
    assert stale.status_code == 412, stale.text


def test_the_problem_codes(client: TestClient, lab: dict[str, str]) -> None:
    plain = booking(client, lab, lab["plain"], NOW, NOW + timedelta(hours=1))
    problem(client.post(f"/v1/bookings/{plain['id']}/check-out"), 409, "handover.off")
    later = booking(client, lab, lab["loan"], NOW + timedelta(days=3), NOW + timedelta(days=4))
    problem(client.post(f"/v1/bookings/{later['id']}/check-out"), 409, "handover.too_early")
    made = booking(client, lab, lab["loan"], NOW, NOW + timedelta(hours=8))
    body = problem(client.post(f"/v1/bookings/{made['id']}/return"), 409, "handover.state")
    assert body["params"] == {"state": "not_checked_out"}
    ahead = client.post(f"/v1/bookings/{made['id']}/check-out", json={"at": iso(NOW + timedelta(hours=1))})
    body = problem(ahead, 422, "validation_failed")
    assert [(e["code"], e["path"], e["params"]) for e in body["errors"]] == [
        ("value.invalid", ["at"], {"reason": "future"})
    ]
    call(client, "POST", f"/bookings/{made['id']}/check-out", status=200)
    problem(client.post(f"/v1/bookings/{made['id']}/cancel"), 409, "booking.checked_out")
    problem(client.delete(f"/v1/bookings/{made['id']}"), 409, "booking.checked_out")
    moved = client.patch(f"/v1/bookings/{made['id']}", json={"start": iso(NOW - timedelta(hours=1))})
    problem(moved, 409, "booking.checked_out")


def test_release_and_the_overdue_list(client: TestClient, lab: dict[str, str], clock: Clock) -> None:
    early = booking(client, lab, lab["loan"], NOW, NOW + timedelta(hours=8))
    late = booking(client, lab, lab["loan"], NOW, NOW + timedelta(hours=1))
    for made in (early, late):
        call(client, "POST", f"/bookings/{made['id']}/check-out", status=200)
    clock.now = NOW + timedelta(hours=2)
    back = call(client, "POST", f"/bookings/{early['id']}/return", {"release": True, "comment": "Done"}, status=200)
    assert back["end"] == iso(NOW + timedelta(hours=2))
    page = call(
        client,
        "GET",
        "/bookings",
        status=200,
        params={"workspace_id": lab["workspace"], "overdue": True, "include": "users"},
    )
    assert [(b["id"], b["overdue"]) for b in page["items"]] == [(late["id"], True)]
    assert "alice" in {u["id"] for u in page["users"]}
    history = call(client, "GET", f"/bookings/{early['id']}/history", status=200)
    assert [(h["handover"], h["comment"]) for h in history["items"][-2:]] == [("check_out", None), ("return", "Done")]


def test_a_hosts_cron_runs_the_overdue_schedule(
    db: Database, hooks: HeaderHooks, clock: Clock, client: TestClient, lab: dict[str, str]
) -> None:
    from open_scheduler.service import Scheduler

    made = booking(client, lab, lab["loan"], NOW, NOW + timedelta(hours=1))
    call(client, "POST", f"/bookings/{made['id']}/check-out", status=200)
    clock.now = NOW + timedelta(hours=2)
    response = client.post("/v1/schedules/bookings.overdue/run")
    assert response.status_code == 202, response.text
    ran = Scheduler(db, hooks, clock=clock, load_entry_points=False, schedules=False).run_due_jobs()
    with db.session("acme") as session:
        types = list(session.scalars(select(Event.type).where(Event.subject_id == uuid.UUID(made["id"]))))
    assert types[-1] == "booking.overdue", ran
