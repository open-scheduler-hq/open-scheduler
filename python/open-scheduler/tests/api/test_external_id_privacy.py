"""An `external_id` is unique per tenant and table (M1 spec §2.1), so a write that names one already held must be
refused. Follow-up of the 0.1.0 review: `external_id.taken` says that only of a record the caller may see; one held by
a record they may not see (another workspace's, a private booking's, a workspace they may not view) gets
`external_id.unavailable`, in a dry run as in the write, which doesn't say the id is in use.

Gina is a member of the clinic, Fay administers it; neither may view the secret workspace, and neither may see Bob's
private sick leave in the clinic."""

import json
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.files import LocalFiles
from open_scheduler.hooks import AuthCheck
from open_scheduler.permissions import decide
from open_scheduler.storage import Database

from .build import at, call, create, problem
from .conftest import HeaderHooks


class Decided(HeaderHooks):
    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return check.user.id == "alice" or decide(check)


@pytest.fixture
def hooks() -> HeaderHooks:
    return Decided()


@pytest.fixture
def client(db: Database, hooks: HeaderHooks, tmp_path: Path) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False, files=LocalFiles(tmp_path / "files"))
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


@dataclass(frozen=True)
class World:
    clinic: str
    secret: str
    gina_row: str
    work: str


def booking(kind: str, resource: str, start: str, end: str, **extra: Any) -> dict[str, Any]:
    return {"booking_type_id": kind, "start": start, "end": end, "resources": [{"resource_id": resource}], **extra}


def world(a: TestClient) -> World:
    clinic = create(a, "/workspaces", {"name": "Clinic"})["id"]
    secret = create(a, "/workspaces", {"name": "Secret"})["id"]
    person = create(a, "/resource-types", {"name": "Person"})["id"]
    bob = create(a, "/resources", {"resource_type_id": person, "name": "Bob", "user_id": "bob"})["id"]
    gina_row = create(a, "/resources", {"resource_type_id": person, "name": "Gina", "user_id": "gina"})["id"]
    for row in (bob, gina_row):
        create(a, f"/workspaces/{clinic}/nodes", {"resource_id": row})
    create(a, f"/workspaces/{secret}/nodes", {"resource_id": bob})
    warn = {"on_conflict": "warn"}
    work = create(a, "/booking-types", {"workspace_id": clinic, "name": "Work", **warn})["id"]
    private = {"privacy": "private", "private_label": "Absent", **warn}
    sick = create(a, "/booking-types", {"workspace_id": clinic, "name": "Sick leave", **private})["id"]
    hush = create(a, "/booking-types", {"workspace_id": secret, "name": "Hush", "external_id": "hush", **warn})["id"]
    presets = {r["preset"]: r["id"] for r in call(a, "POST", "/roles/presets", status=200)}
    for user, preset in (("gina", "member"), ("fay", "admin")):
        principal = {"kind": "user", "id": user}
        create(a, "/role-assignments", {"role_id": presets[preset], "principal": principal, "workspace_id": clinic})
    create(a, "/bookings", booking(hush, bob, at(8), at(9), external_id="hr-case-4711"))
    create(a, "/bookings", booking(sick, bob, at(10), at(11), external_id="hr-case-4800", booked_for="bob"))
    create(a, "/bookings", booking(work, bob, at(12), at(13), external_id="ward-7"))
    daily = {"rule": "FREQ=DAILY;COUNT=2"}
    create(a, "/series", booking(hush, bob, at(8, day=20), at(9, day=20), external_id="hr-series-1", **daily))
    return World(clinic, secret, gina_row, work)


def test_a_booking_held_where_the_caller_cant_see_is_unavailable_not_taken(client: TestClient) -> None:
    w = world(client)
    gina = TestClient(client.app, headers={"X-User": "gina"})
    mine = booking(w.work, w.gina_row, at(8, day=21), at(9, day=21))
    answers: list[dict[str, Any]] = []
    for held in ("hr-case-4711", "hr-case-4800"):  # the secret workspace's; Bob's private sick leave's
        for params in ({"dry_run": "true"}, {}):
            body = problem(
                gina.post("/v1/bookings", params=params, json={**mine, "external_id": held}),
                409,
                "external_id.unavailable",
            )
            assert held not in json.dumps(body)
            answers.append(body)
    assert all(answer == answers[0] for answer in answers)  # the same answer, whoever holds it
    # What Gina may see: the clinic's public booking, and her own.
    problem(gina.post("/v1/bookings", json={**mine, "external_id": "ward-7"}), 409, "external_id.taken")
    own = create(gina, "/bookings", {**mine, "external_id": "gina-1"})
    problem(gina.post("/v1/bookings", json={**mine, "external_id": "gina-1"}), 409, "external_id.taken")
    # Changing her own booking's external id meets the same answers.
    patch = gina.patch(f"/v1/bookings/{own['id']}", json={"external_id": "hr-case-4711"})
    problem(patch, 409, "external_id.unavailable")
    patch = gina.patch(f"/v1/bookings/{own['id']}", json={"external_id": "ward-7"})
    problem(patch, 409, "external_id.taken")


def test_a_series_held_where_the_caller_cant_see_is_unavailable(client: TestClient) -> None:
    w = world(client)
    gina = TestClient(client.app, headers={"X-User": "gina"})
    daily = {"rule": "FREQ=DAILY;COUNT=2"}
    template = booking(w.work, w.gina_row, at(8, day=22), at(9, day=22), external_id="hr-series-1", **daily)
    for params in ({"dry_run": "true"}, {}):
        problem(gina.post("/v1/series", params=params, json=template), 409, "external_id.unavailable")


def test_a_workspace_record_held_in_one_the_caller_cant_view_is_unavailable(client: TestClient) -> None:
    w = world(client)
    fay = TestClient(client.app, headers={"X-User": "fay"})
    kind = {"workspace_id": w.clinic, "name": "Quiet", "external_id": "hush"}
    problem(fay.post("/v1/booking-types", json=kind), 409, "external_id.unavailable")
    create(fay, "/booking-types", {**kind, "external_id": "quiet"})
    problem(
        fay.post("/v1/booking-types", json={**kind, "name": "Calm", "external_id": "quiet"}), 409, "external_id.taken"
    )
