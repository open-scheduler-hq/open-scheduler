"""A stream that catches up on the log (M3 spec §6.2) shows each booking only as the user would see it now: the events
it reads were filtered with what was true when they happened (the type's privacy, the booking itself), so a booking op
goes out only when it's the one the booking gives now; otherwise the client loads the timeline again (`reload`).
Without that, anyone who may view a workspace could replay its last 1000 events from `after=0` and read bookings that
were public then, and bookings deleted before they joined."""

import json
from datetime import timedelta
from typing import Any

import httpx2 as httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_scheduler.api.routing import STATE_KEY
from open_scheduler.hooks import AuthCheck
from open_scheduler.permissions import decide
from open_scheduler.service import Scheduler

from .build import at, call, create
from .conftest import HeaderHooks

SECRET = "s3cr3t"


class Decided(HeaderHooks):
    def authorize(self, check: AuthCheck) -> bool:
        return check.user.id == "alice" or decide(check)


@pytest.fixture
def hooks() -> HeaderHooks:
    return Decided()


@pytest.fixture(autouse=True)
def _short_streams(client: TestClient) -> None:
    """Each stream ends after a moment, so that the test client, which reads an answer whole, can read it."""
    assert isinstance(client.app, FastAPI)
    scheduler: Scheduler = getattr(client.app.state, STATE_KEY)
    scheduler.hub.max_age = timedelta(milliseconds=300)
    scheduler.hub.ping_every = scheduler.hub.check_every = 60.0


def clinic(a: TestClient) -> dict[str, str]:
    """A workspace with Bob's row and a Leave type, and the ready-made roles."""
    ws = create(a, "/workspaces", {"name": "Clinic"})["id"]
    person = create(a, "/resource-types", {"name": "Person"})["id"]
    bob = create(a, "/resources", {"resource_type_id": person, "name": "Bob", "user_id": "bob"})["id"]
    create(a, f"/workspaces/{ws}/nodes", {"resource_id": bob})
    leave = create(a, "/booking-types", {"workspace_id": ws, "name": "Leave", "on_conflict": "warn"})["id"]
    roles = {r["preset"]: r["id"] for r in call(a, "POST", "/roles/presets", status=200)}
    return {"ws": ws, "bob": bob, "leave": leave, "viewer": roles["viewer"]}


def booking(w: dict[str, str], start: str, end: str, **extra: Any) -> dict[str, Any]:
    body = {"booking_type_id": w["leave"], "start": start, "end": end, "resources": [{"resource_id": w["bob"]}]}
    return {**body, "booked_for": "bob", **extra}


def join(a: TestClient, w: dict[str, str], user: str) -> TestClient:
    assignment = {"role_id": w["viewer"], "principal": {"kind": "user", "id": user}, "workspace_id": w["ws"]}
    create(a, "/role-assignments", assignment)
    return TestClient(a.app, headers={"X-User": user})


def ops(response: httpx.Response) -> list[tuple[str, str | None]]:
    """Each op the stream sent: its kind and the booking (or the reload's reason) it names."""
    assert response.status_code == 200, response.text
    found: list[tuple[str, str | None]] = []
    for frame in response.text[:-2].split("\n\n"):
        fields = dict(line.split(": ", 1) for line in frame.split("\n"))
        if "event" in fields:
            continue
        for op in json.loads(fields["data"])["ops"]:
            named = op.get("booking", {}).get("id") or op.get("id") or op.get("reason")
            found.append((op["op"], named))
    return found


def test_a_booking_public_then_and_one_deleted_before_the_viewer_joined_dont_come_back(client: TestClient) -> None:
    a = client
    w = clinic(a)
    made = create(a, "/bookings", booking(w, at(8), at(12), description=f"{SECRET}: chemo"))
    gone = create(a, "/bookings", booking(w, at(8, day=15), at(12, day=15), description=f"{SECRET}: gone"))
    call(a, "DELETE", f"/bookings/{gone['id']}", status=204)
    call(a, "PATCH", f"/booking-types/{w['leave']}", {"privacy": "private", "private_label": "Absent"}, status=200)
    hal = join(a, w, "hal")
    timeline = call(
        hal, "GET", f"/workspaces/{w['ws']}/timeline", status=200, params={"from": at(0), "to": at(0, day=17)}
    )
    assert SECRET not in json.dumps(timeline)
    for response in (
        hal.get(f"/v1/workspaces/{w['ws']}/stream", params={"after": 0}),
        hal.get(f"/v1/workspaces/{w['ws']}/stream", headers={"Last-Event-ID": "0"}),
    ):
        assert SECRET not in response.text
        sent = ops(response)
        assert ("booking", made["id"]) not in sent and ("booking", gone["id"]) not in sent
        assert ("reload", "booking") in sent


def test_a_booking_as_it_is_now_comes_as_before(client: TestClient) -> None:
    a = client
    w = clinic(a)
    hal = join(a, w, "hal")
    start = call(a, "GET", "/events", status=200)["last_seq"]
    made = create(a, "/bookings", booking(w, at(8), at(12), description="Dentist"))
    assert ops(hal.get(f"/v1/workspaces/{w['ws']}/stream", params={"after": start})) == [("booking", made["id"])]
    moved = call(a, "PATCH", f"/bookings/{made['id']}", {"end": at(13)}, status=200)
    sent = ops(hal.get(f"/v1/workspaces/{w['ws']}/stream", params={"after": start}))
    assert sent == [("reload", "booking"), ("booking", made["id"])]  # the first version isn't the booking now
    response = hal.get(f"/v1/workspaces/{w['ws']}/stream", params={"after": start + 1})
    shown = json.loads(response.text.split("\n\n")[0].split("data: ", 1)[1])["ops"][0]["booking"]
    assert (shown["end"], shown["version"]) == (moved["end"], moved["version"])


def test_a_field_made_private_since_doesnt_come_back(client: TestClient) -> None:
    """The booking is unchanged (the same version), but its type's field is private now: the old op showed it."""
    a = client
    w = clinic(a)
    notes = {"key": "notes", "label": "Notes", "type": "text"}
    call(a, "PATCH", f"/booking-types/{w['leave']}", {"field_defs": [notes]}, status=200)
    start = call(a, "GET", "/events", status=200)["last_seq"]
    made = create(a, "/bookings", booking(w, at(8), at(12), fields={"notes": SECRET}))
    call(a, "PATCH", f"/booking-types/{w['leave']}", {"field_defs": [{**notes, "private": True}]}, status=200)
    hal = join(a, w, "hal")
    response = hal.get(f"/v1/workspaces/{w['ws']}/stream", params={"after": start})
    assert SECRET not in response.text
    sent = ops(response)
    assert ("booking", made["id"]) not in sent and ("reload", "booking") in sent


def test_a_private_block_of_a_deleted_booking_doesnt_come_back(client: TestClient) -> None:
    a = client
    w = clinic(a)
    call(a, "PATCH", f"/booking-types/{w['leave']}", {"privacy": "private", "private_label": "Absent"}, status=200)
    start = call(a, "GET", "/events", status=200)["last_seq"]
    gone = create(a, "/bookings", booking(w, at(8), at(12)))
    call(a, "DELETE", f"/bookings/{gone['id']}", status=204)
    hal = join(a, w, "hal")
    sent = ops(hal.get(f"/v1/workspaces/{w['ws']}/stream", params={"after": start}))
    assert [op for op, _ in sent if op == "private"] == []
    assert ("reload", "booking") in sent


def test_another_workspaces_booking_named_as_it_was_then_doesnt_come_back(client: TestClient) -> None:
    """The booking is unchanged, but its type or its workspace was renamed since: the old op named them as they were."""
    a = client
    w = clinic(a)
    ward = create(a, "/workspaces", {"name": "Hospice"})["id"]
    kind = {"workspace_id": ward, "name": "Oncology", "blocks": "everywhere", "on_conflict": "warn"}
    oncology = create(a, "/booking-types", kind)["id"]
    create(a, f"/workspaces/{ward}/nodes", {"resource_id": w["bob"]})
    hal = join(a, w, "hal")
    viewer = {"role_id": w["viewer"], "principal": {"kind": "user", "id": "hal"}, "workspace_id": ward}
    create(a, "/role-assignments", viewer)
    start = call(a, "GET", "/events", status=200)["last_seq"]
    body = {"booking_type_id": oncology, "start": at(8), "end": at(12), "resources": [{"resource_id": w["bob"]}]}
    made = create(a, "/bookings", body)
    stream = f"/v1/workspaces/{w['ws']}/stream"
    assert ops(hal.get(stream, params={"after": start})) == [("other", made["id"])]  # as it is now: as before
    for path, renamed, old in (
        (f"/booking-types/{oncology}", "Appointment", "Oncology"),
        (f"/workspaces/{ward}", "Ward", "Hospice"),
    ):
        call(a, "PATCH", path, {"name": renamed}, status=200)
        response = hal.get(stream, params={"after": start})
        assert old not in response.text, path
        sent = ops(response)
        assert ("other", made["id"]) not in sent and ("reload", "booking") in sent, path
