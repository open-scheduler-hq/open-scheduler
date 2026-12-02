"""HTTP helpers for the API tests. Each call checks the status code and returns the JSON body."""

from dataclasses import dataclass
from typing import Any

import httpx2 as httpx
from fastapi.testclient import TestClient

PROBLEM_JSON = "application/problem+json"


def at(hour: int, minute: int = 0, day: int = 14) -> str:
    return f"2026-12-{day:02d}T{hour:02d}:{minute:02d}:00Z"


def call(
    client: TestClient,
    method: str,
    path: str,
    body: Any = None,
    *,
    status: int,
    headers: dict[str, str] | None = None,
    params: dict[str, Any] | None = None,
) -> Any:
    response = client.request(method, f"/v1{path}", json=body, params=params, headers=headers)
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def create(client: TestClient, path: str, body: dict[str, Any]) -> dict[str, Any]:
    return call(client, "POST", path, body, status=201)


def problem(response: httpx.Response, status: int, code: str) -> dict[str, Any]:
    """Check a problem response (RFC 9457) and return its body."""
    assert response.status_code == status, response.text
    assert response.headers["content-type"].startswith(PROBLEM_JSON)
    body = response.json()
    assert body["status"] == status
    assert body["code"] == code, body
    assert "type" not in body
    return body


def error_items(response: httpx.Response) -> list[tuple[str, list[str | int]]]:
    """The (code, path) pairs of a 422 `validation_failed` problem."""
    body = problem(response, 422, "validation_failed")
    return [(item["code"], item["path"]) for item in body["errors"]]


@dataclass(frozen=True)
class Lab:
    workspace: str
    resource_type: str
    resource: str
    booking_type: str


def lab(
    client: TestClient, name: str = "Lab", *, resource: str = "Microscope", capacity: float = 1, **type_fields: Any
) -> Lab:
    """A workspace with one resource in its tree and one booking type."""
    workspace = create(client, "/workspaces", {"name": name})["id"]
    resource_type = create(client, "/resource-types", {"name": f"{name} device"})["id"]
    resource_id = create(
        client, "/resources", {"resource_type_id": resource_type, "name": resource, "capacity": capacity}
    )["id"]
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": resource_id})
    booking_type = create(client, "/booking-types", {"workspace_id": workspace, "name": "Booking", **type_fields})["id"]
    return Lab(workspace, resource_type, resource_id, booking_type)


def booking_body(lab: Lab, start: str, end: str, **extra: Any) -> dict[str, Any]:
    return {
        "booking_type_id": lab.booking_type,
        "start": start,
        "end": end,
        "resources": [{"resource_id": lab.resource}],
        **extra,
    }


def book(client: TestClient, lab: Lab, start: str, end: str, **extra: Any) -> dict[str, Any]:
    return create(client, "/bookings", booking_body(lab, start, end, **extra))
