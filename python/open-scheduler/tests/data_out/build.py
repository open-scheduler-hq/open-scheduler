"""A week of bookings to export, and helpers to read a CSV answer."""

import csv
import io
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

import httpx2 as httpx
from fastapi.testclient import TestClient

from ..api.build import Lab, at, call, create, lab

WEEK = {"from": at(0, day=14), "to": at(0, day=21)}


def text(key: str, label: str, **extra: Any) -> dict[str, Any]:
    return {"key": key, "label": label, "type": "text", **extra}


@dataclass(frozen=True)
class Week:
    """Lab (zone UTC unless asked): Microscope (capacity 1) and Camera (capacity 2) in its tree; the types Booking
    (field `project`, "Project code") and Allocation (`project`, "Project"; `hours`, a number; `phase`, a select;
    `note`, private). Alice Liddell is the person row of the user alice, outside the tree. `early`: a Booking on the
    Microscope from 09:00 to 11:30 on Dec 14, for alice; `allocation`: an Allocation from 13:00 to 15:00 on the
    Microscope and one unit of the Camera."""

    lab: Lab
    camera: str
    allocation_type: str
    early: dict[str, Any]
    allocation: dict[str, Any]


def week(client: TestClient, *, zone: str | None = None) -> Week:
    lab_ = lab(client, "Lab", field_defs=[text("project", "Project code")])
    if zone is not None:
        call(client, "PATCH", f"/workspaces/{lab_.workspace}", {"time_zone": zone}, status=200)
    camera = create(client, "/resources", {"resource_type_id": lab_.resource_type, "name": "Camera", "capacity": 2})
    create(client, f"/workspaces/{lab_.workspace}/nodes", {"resource_id": camera["id"]})
    person = create(client, "/resource-types", {"name": "Person"})["id"]
    create(client, "/resources", {"resource_type_id": person, "name": "Alice Liddell", "user_id": "alice"})
    allocation_type = create(
        client,
        "/booking-types",
        {
            "workspace_id": lab_.workspace,
            "name": "Allocation",
            "tentative": True,
            "field_defs": [
                text("project", "Project"),
                {"key": "hours", "label": "Planned hours", "type": "number"},
                {"key": "phase", "label": "Phase", "type": "select", "options": [{"value": "a", "label": "Analysis"}]},
                text("note", "Note", private=True),
            ],
        },
    )["id"]
    early = create(
        client,
        "/bookings",
        {
            "booking_type_id": lab_.booking_type,
            "start": at(9),
            "end": at(11, 30),
            "resources": [{"resource_id": lab_.resource}],
            "fields": {"project": "=cmd"},
            "description": 'Cells, "fixed"',
            "booked_for": "alice",
        },
    )
    allocation = create(
        client,
        "/bookings",
        {
            "booking_type_id": allocation_type,
            "start": at(13),
            "end": at(15),
            "resources": [{"resource_id": lab_.resource}, {"resource_id": camera["id"], "amount": 1}],
            "fields": {"project": "P-1", "hours": 7.5, "phase": "a", "note": "secret"},
            "tentative": True,
        },
    )
    return Week(lab_, camera["id"], allocation_type, early, allocation)


def export(client: TestClient, week: Week, **params: Any) -> httpx.Response:
    return client.get("/v1/plugins/csv/bookings", params={"workspace_id": week.lab.workspace, **WEEK, **params})


def table(response: httpx.Response, delimiter: str = ",") -> list[list[str]]:
    """The answer's rows, header first, after checking it's a CSV file with a byte-order mark."""
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert response.content.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"), newline=""), delimiter=delimiter))


def records(response: httpx.Response) -> list[dict[str, str]]:
    header, *rows = table(response)
    return [dict(zip(header, row, strict=True)) for row in rows]


def minute(iso: str, zone: str = "UTC") -> str:
    """An API time as the CSV writes it: `YYYY-MM-DD HH:MM` in `zone`."""
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(ZoneInfo(zone)).strftime("%Y-%m-%d %H:%M")
