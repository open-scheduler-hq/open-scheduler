"""Kind-scoped managers over HTTP (M10 spec §3.6): a holder of `booking_type.manage:<kind>` copies the kind's
prototype booking type and quota, and tunes the copies, and nothing more."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient

from open_scheduler.hooks import AuthCheck
from open_scheduler.permissions import decide

from .build import call, create, problem
from .conftest import HeaderHooks

MIA = {"X-User": "mia"}
QUOTA = {"unit": "days", "per": "user", "period": "year", "allowance": 20, "carry_over": {"max": 5}}


class DecideHooks(HeaderHooks):
    """Alice sets the tenant up and may do anything; everyone else gets what `decide()` answers from their roles."""

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return (check.user.id == "alice" or decide(check)) and not self.refuse(check)


@pytest.fixture
def hooks() -> HeaderHooks:
    return DecideHooks()


@dataclass
class Studio:
    ws: str
    course: str  # the course prototype type
    course_quota: str  # its prototype quota
    trip: str
    trip_quota: str


@pytest.fixture
def studio(client: TestClient) -> Studio:
    ws = create(client, "/workspaces", {"name": "Studio"})["id"]

    def pattern(kind: str, **fields: Any) -> tuple[str, str]:
        body = {"workspace_id": ws, "name": f"{kind} pattern", "kind": kind, "prototype": True, **fields}
        type_id = create(client, "/booking-types", body)["id"]
        quota = {**QUOTA, "workspace_id": ws, "name": kind, "booking_type_ids": [type_id], "prototype": True}
        return type_id, create(client, "/quotas", quota)["id"]

    course, course_quota = pattern("course", blocks="workspace")
    trip, trip_quota = pattern("trip")
    role = create(
        client, "/roles", {"name": "Course managers", "permissions": ["workspace.view", "booking_type.manage:course"]}
    )
    create(
        client,
        "/role-assignments",
        {"role_id": role["id"], "principal": {"kind": "user", "id": "mia"}, "workspace_id": ws},
    )
    return Studio(ws, course, course_quota, trip, trip_quota)


def as_mia(client: TestClient, method: str, path: str, body: dict[str, Any] | None = None) -> httpx.Response:
    return client.request(method, f"/v1{path}", json=body, headers=MIA)


def forbidden(response: httpx.Response) -> None:
    problem(response, 403, "forbidden")


def copied(client: TestClient, studio: Studio) -> tuple[str, str]:
    """Mia's copy of the course prototype, and of its quota onto it."""
    spanish = as_mia(client, "POST", f"/booking-types/{studio.course}/copy", {"name": "Spanish"})
    assert spanish.status_code == 201, spanish.text
    quota = as_mia(client, "POST", f"/quotas/{studio.course_quota}/copy", {"booking_type_id": spanish.json()["id"]})
    assert quota.status_code == 201, quota.text
    return spanish.json()["id"], quota.json()["id"]


def test_a_manager_copies_only_their_kinds_prototype(client: TestClient, studio: Studio) -> None:
    made = as_mia(client, "POST", f"/booking-types/{studio.course}/copy", {"name": "Spanish", "color": "#112233"})
    assert made.status_code == 201, made.text
    assert (made.json()["kind"], made.json()["prototype"], made.json()["blocks"]) == ("course", False, "workspace")
    forbidden(as_mia(client, "POST", f"/booking-types/{studio.trip}/copy", {"name": "Walk"}))
    forbidden(as_mia(client, "POST", f"/booking-types/{made.json()['id']}/copy", {"name": "Copy of a copy"}))
    forbidden(as_mia(client, "POST", f"/booking-types/{studio.course}/copy", {"name": "French", "external_id": "x"}))


def test_a_manager_tunes_a_copy_and_nothing_else(client: TestClient, studio: Studio) -> None:
    spanish, _ = copied(client, studio)
    for allowed in ({"name": "Español", "color": "#112233"}, {"blocks": "workspace"}, {"archived": True}):
        assert as_mia(client, "PATCH", f"/booking-types/{spanish}", allowed).status_code == 200
    forbidden(as_mia(client, "PATCH", f"/booking-types/{spanish}", {"blocks": "everywhere"}))
    forbidden(as_mia(client, "PATCH", f"/booking-types/{studio.course}", {"name": "Mine"}))
    forbidden(as_mia(client, "DELETE", f"/booking-types/{spanish}"))
    forbidden(as_mia(client, "POST", "/booking-types", {"workspace_id": studio.ws, "name": "New", "kind": "course"}))


def test_a_manager_cannot_change_which_resource_types_a_copy_books(client: TestClient, studio: Studio) -> None:
    """What a type may book is the admin's (M10 spec §3.6): not among the keys a kind's manager tunes."""
    spanish, _ = copied(client, studio)
    rooms = create(client, "/resource-types", {"name": "Room"})["id"]
    forbidden(as_mia(client, "PATCH", f"/booking-types/{spanish}", {"resource_type_ids": [rooms]}))
    call(client, "PATCH", f"/booking-types/{spanish}", {"resource_type_ids": [rooms]}, status=200)  # Alice may


def test_a_manager_sets_a_quota_copys_allowance(client: TestClient, studio: Studio) -> None:
    _, quota = copied(client, studio)
    response = as_mia(client, "PATCH", f"/quotas/{quota}", {"allowance": 30})
    assert response.status_code == 200, response.text
    assert response.json()["allowance"] == 30


REFUSED: dict[str, Callable[[str], tuple[str, str, dict[str, Any] | None]]] = {
    "per": lambda q: ("PATCH", f"/quotas/{q}", {"per": "resource"}),
    "recompute": lambda q: ("POST", f"/quotas/{q}/recompute", {}),
    "delete": lambda q: ("DELETE", f"/quotas/{q}", None),
    "grant": lambda q: ("POST", f"/quotas/{q}/grants", {"subject": "ann", "amount": 1, "valid_from": "2026-01-01"}),
    "allowance": lambda q: (
        "POST",
        f"/quotas/{q}/allowances",
        {"subject": "ann", "amount": 1, "valid_from": "2026-01-01"},
    ),
    "carry-over": lambda q: ("POST", f"/quotas/{q}/carry-over", {}),
}


@pytest.mark.parametrize("name", list(REFUSED))
def test_a_manager_cannot_change_more_of_a_quota(client: TestClient, studio: Studio, name: str) -> None:
    _, quota = copied(client, studio)
    forbidden(as_mia(client, *REFUSED[name](quota)))


def test_a_manager_cannot_change_or_delete_a_grant_or_allowance_row(client: TestClient, studio: Studio) -> None:
    _, quota = copied(client, studio)
    row = {"subject": "ann", "amount": 2, "valid_from": "2026-01-01"}
    grant = create(client, f"/quotas/{quota}/grants", row)["id"]
    allowance = create(client, f"/quotas/{quota}/allowances", row)["id"]
    forbidden(as_mia(client, "PATCH", f"/quota-grants/{grant}", {"amount": 3}))
    forbidden(as_mia(client, "DELETE", f"/quota-grants/{grant}"))
    forbidden(as_mia(client, "PATCH", f"/quota-allowances/{allowance}", {"amount": 3}))
    forbidden(as_mia(client, "DELETE", f"/quota-allowances/{allowance}"))


def test_another_kinds_prototype_quota_is_not_copied_onto_a_managers_type(client: TestClient, studio: Studio) -> None:
    spanish, _ = copied(client, studio)
    forbidden(as_mia(client, "POST", f"/quotas/{studio.trip_quota}/copy", {"booking_type_id": spanish}))


def test_kind_scoped_manager_over_http(client: TestClient, studio: Studio) -> None:
    """The whole flow: Mia adds a course and its quota, tunes them, and reads them back."""
    spanish = as_mia(client, "POST", f"/booking-types/{studio.course}/copy", {"name": "Spanish"}).json()
    quota = as_mia(
        client, "POST", f"/quotas/{studio.course_quota}/copy", {"booking_type_id": spanish["id"], "allowance": 40}
    )
    assert quota.status_code == 201, quota.text
    assert (quota.json()["name"], quota.json()["allowance"]) == ("Spanish", 40)
    as_mia(client, "PATCH", f"/booking-types/{spanish['id']}", {"color": "#aa0000"})
    as_mia(client, "PATCH", f"/quotas/{quota.json()['id']}", {"allowance": 35})
    types = call(client, "GET", "/booking-types", params={"workspace_id": studio.ws}, status=200)["items"]
    mine = next(t for t in types if t["id"] == spanish["id"])
    assert (mine["color"], mine["prototype"]) == ("#aa0000", False)
    assert call(client, "GET", f"/quotas/{quota.json()['id']}", status=200)["allowance"] == 35
