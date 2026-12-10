"""What a resource's page reads (M8 spec §10, amended by part E plan decision 24): `GET /v1/workspaces?resource_id=`
gives the workspaces whose tree has the resource, and `GET /v1/bookings?resource_id=` its bookings across them."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import create, problem
from .conftest import HeaderHooks

NOW = datetime(2026, 12, 14, 9, tzinfo=UTC)


def iso(t: datetime) -> str:
    return t.isoformat().replace("+00:00", "Z")


@pytest.fixture
def client(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False, clock=lambda: NOW)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


@pytest.fixture
def labs(client: TestClient) -> dict[str, str]:
    device = create(client, "/resource-types", {"name": "Device"})["id"]
    scope = create(client, "/resources", {"resource_type_id": device, "name": "Scope", "capacity": 3})["id"]
    other = create(client, "/resources", {"resource_type_id": device, "name": "Laser", "capacity": 3})["id"]
    found = {"scope": scope, "other": other}
    for name, members in (("north", [scope]), ("south", [scope, other]), ("east", [other])):
        workspace = create(client, "/workspaces", {"name": name})["id"]
        group = create(client, f"/workspaces/{workspace}/nodes", {"label": "Group"})["id"]
        for member in members:
            create(client, f"/workspaces/{workspace}/nodes", {"resource_id": member, "parent_id": group})
        found[name] = workspace
        found[f"{name}_loan"] = create(
            client, "/booking-types", {"workspace_id": workspace, "name": "Loan", "handover": "staff"}
        )["id"]
    return found


def names(page: dict[str, Any]) -> list[str]:
    return sorted(item["name"] for item in page["items"])


def test_the_workspaces_whose_tree_has_the_resource(client: TestClient, labs: dict[str, str]) -> None:
    found = client.get("/v1/workspaces", params={"resource_id": labs["scope"]})
    assert found.status_code == 200, found.text
    assert names(found.json()) == ["north", "south"]


def test_only_those_the_user_may_view(client: TestClient, labs: dict[str, str], hooks: HeaderHooks) -> None:
    south = uuid.UUID(labs["south"])
    hooks.refuse = lambda check: check.action == "workspace.view" and check.workspace_id == south
    assert names(client.get("/v1/workspaces", params={"resource_id": labs["scope"]}).json()) == ["north"]


def test_another_tenants_resource_gives_an_empty_page(client: TestClient, labs: dict[str, str]) -> None:
    page = client.get("/v1/workspaces", params={"resource_id": labs["scope"]}, headers={"X-Tenant": "globex"})
    assert page.json()["items"] == []
    random = client.get("/v1/workspaces", params={"resource_id": str(uuid.uuid4())})
    assert random.json()["items"] == []


def loan(client: TestClient, labs: dict[str, str], where: str, what: str, end: datetime) -> str:
    body = {
        "booking_type_id": labs[f"{where}_loan"],
        "start": iso(end - timedelta(days=2)),
        "end": iso(end),
        "resources": [{"resource_id": labs[what], "amount": 1}],
    }
    made = create(client, "/bookings", body)["id"]
    out = client.post(f"/v1/bookings/{made}/check-out")
    assert out.status_code == 200, out.text
    return made


def test_a_resources_late_loans_across_workspaces(client: TestClient, labs: dict[str, str]) -> None:
    late_north = loan(client, labs, "north", "scope", NOW - timedelta(days=1))
    late_south = loan(client, labs, "south", "scope", NOW - timedelta(days=20))
    loan(client, labs, "south", "other", NOW - timedelta(days=1))  # another resource
    loan(client, labs, "north", "scope", NOW + timedelta(days=1))  # out, not yet due
    page = client.get("/v1/bookings", params={"resource_id": labs["scope"], "overdue": "true"})
    assert page.status_code == 200, page.text
    assert sorted(item["id"] for item in page.json()["items"]) == sorted([late_north, late_south])


def test_a_resources_bookings_in_a_window(client: TestClient, labs: dict[str, str]) -> None:
    soon = loan(client, labs, "north", "scope", NOW + timedelta(days=1))
    loan(client, labs, "east", "other", NOW + timedelta(days=1))
    window = {"resource_id": labs["scope"], "from": iso(NOW), "to": iso(NOW + timedelta(days=14))}
    assert [item["id"] for item in client.get("/v1/bookings", params=window).json()["items"]] == [soon]


def test_a_resource_alone_needs_a_window_or_overdue(client: TestClient, labs: dict[str, str]) -> None:
    refused = client.get("/v1/bookings", params={"resource_id": labs["scope"]})
    problem(refused, 422, "validation_failed")


def test_another_tenant_sees_none_of_the_resources_bookings(client: TestClient, labs: dict[str, str]) -> None:
    loan(client, labs, "north", "scope", NOW - timedelta(days=1))
    page = client.get(
        "/v1/bookings", params={"resource_id": labs["scope"], "overdue": "true"}, headers={"X-Tenant": "globex"}
    )
    assert page.json()["items"] == []
