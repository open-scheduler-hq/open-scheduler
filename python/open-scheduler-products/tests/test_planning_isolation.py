"""Tenant isolation of Planning's routes (CLAUDE.md §4.12, mandatory for every endpoint): acme's admin with globex's
client, project or open role gets 404, lists never cross, a name only globex has is free in acme, and globex's
records stay as they were."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.models import PlanningClientRow, PlanningPlanRow, PlanningProjectRow

from .helpers import OWNER
from .people_helpers import PEOPLE, Place, place_at
from .planning_helpers import ANSWERS, API, BASICS, PLANNING, activate_planning


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        activate_planning(made)
        yield made


def _theirs(place: Place) -> dict[str, str]:
    """Globex with Planning: a client, a project of it with a budget, an open role with an allocation, a person."""

    def call(method: str, path: str, body: Any = None, *, status: int) -> Any:
        return place.call(method, path, body, status=status, tenant="globex")

    with place.scheduler.session("globex", User(id=OWNER)) as session:
        session.products.activate(PLANNING, ANSWERS, parameters=BASICS)
    place.run_jobs()
    client = call("POST", f"{API}/clients", {"name": "Globex Inc", "color": "#111111"}, status=201)["id"]
    body = {"name": "Hermes", "client_id": client, "status": "active", "budget_hours": 50}
    project = call("POST", f"{API}/projects", body, status=201)["booking_type_id"]
    role = call("POST", f"{API}/roles", {"name": "Developer"}, status=201)["id"]
    body = {
        "booking_type_id": project,
        "resources": [{"resource_id": role, "amount": 4}],
        "start": "2027-04-04T22:00:00Z",
        "end": "2027-04-06T22:00:00Z",
    }
    booking = call("POST", "/bookings", body, status=201)["id"]
    person = call("POST", PEOPLE, {"name": "Gina"}, status=201)["id"]
    place.run_jobs()
    return {"client": client, "project": project, "role": role, "booking": booking, "person": person}


def _state(place: Place) -> list[Any]:
    plan = place.call("GET", API, status=200, tenant="globex")
    workspace = {"workspace_id": plan["workspace"]["id"]}
    window = {**workspace, "from": "2027-03-01T00:00:00Z", "to": "2027-06-01T00:00:00Z"}
    return [
        plan,
        place.call("GET", "/resources", status=200, tenant="globex"),
        place.call("GET", "/booking-types", status=200, tenant="globex", params=workspace),
        place.call("GET", "/quotas", status=200, tenant="globex", params=workspace),
        place.call("GET", "/bookings", status=200, tenant="globex", params=window),
    ]


ROUTES: list[tuple[str, str, Any]] = [
    ("PATCH", "/clients/{client}", {"name": "Taken over"}),
    ("DELETE", "/clients/{client}", None),
    ("PATCH", "/projects/{project}", {"name": "Taken over", "budget_hours": 1}),
    ("PATCH", "/projects/{project}", {"archived": True}),
    ("PATCH", "/roles/{role}", {"name": "Taken over"}),
    ("DELETE", "/roles/{role}", None),
    # Task 2's routes (swap, planned hours) go here.
    ("POST", "/roles/{role}/swap", {"person_id": "00000000-0000-7000-8000-000000000000"}),
    ("POST", "/roles/{role}/swap", {"person_id": "00000000-0000-7000-8000-000000000000", "dry_run": True}),
    ("GET", "/hours?from=2027-04-01&to=2027-05-01&project={project}", None),
]


def test_planning_isolation(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place)
    for method, path, body in ROUTES:
        place.call(method, API + path.format(**ids), body, status=404)
    # a project of their client isn't made
    body = {"name": "Mine", "client_id": ids["client"], "status": "active"}
    refused = place.call("POST", f"{API}/projects", body, status=404)
    assert refused["code"] == "products.not_a_client"
    workspace = place.call("GET", API, status=200)["workspace"]["id"]
    assert place.call("GET", API, status=200)["projects"] == []
    assert "Mine" not in {
        t["name"] for t in place.call("GET", "/booking-types", status=200, params={"workspace_id": workspace})["items"]
    }
    assert _state(place) == before


def test_lists_and_settings_never_cross(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place)
    mine = place.call("GET", API, status=200)
    assert (mine["clients"], mine["projects"], mine["roles"]) == ([], [], [])
    assert mine["workspace"]["id"] != place.call("GET", API, status=200, tenant="globex")["workspace"]["id"]
    assert ids["role"] not in {r["id"] for r in mine["roles"]}
    place.call("POST", f"{API}/clients", {"name": "Globex Inc", "color": "#222222"}, status=201)  # only theirs
    place.call("POST", f"{API}/projects", {"name": "Hermes", "status": "active"}, status=201)
    place.call("POST", f"{API}/roles", {"name": "Developer"}, status=201)
    place.call("PUT", f"{API}/settings", {"default_allocation": 2}, status=200)
    assert _state(place) == before


def test_swap_and_hours_never_cross(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place)
    role = place.call("POST", f"{API}/roles", {"name": "Developer"}, status=201)["id"]
    refused = place.call("POST", f"{API}/roles/{role}/swap", {"person_id": ids["person"]}, status=422)
    assert refused["errors"][0]["code"] == "products.not_a_person"  # their person isn't one of acme's
    project = place.call("POST", f"{API}/projects", {"name": "Mine", "status": "active"}, status=201)["booking_type_id"]
    hours = place.call("GET", f"{API}/hours", status=200, params={"from": "2027-04-01", "to": "2027-05-01"})
    assert [p["project_id"] for p in hours["projects"]] == [project]  # not their Hermes
    assert _state(place) == before


def test_a_tenant_without_planning_gets_planning_missing(place: Place) -> None:
    missing = place.call("GET", API, status=409, tenant="initech")
    assert missing["code"] == "products.planning_missing"
    body = {"name": "X", "color": "#111111"}
    assert (
        place.call("POST", f"{API}/clients", body, status=409, tenant="initech")["code"] == "products.planning_missing"
    )


def test_deleting_a_tenant_leaves_no_row(place: Place) -> None:
    _theirs(place)
    place.scheduler.delete_tenant("globex")
    with place.scheduler.db.engine.connect() as connection:
        for model in (PlanningPlanRow, PlanningClientRow, PlanningProjectRow):
            left = select(func.count()).select_from(model).where(model.tenant_id == "globex")
            assert connection.scalar(left) == 0
