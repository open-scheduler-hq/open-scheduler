"""A list's `next_cursor` comes only when a further item the user may see follows (spec §5.4): the rows the list leaves
out for the user (M3 spec §4.4) don't make one, or a page of one item would tell whether a booking the user may not
view, of a given status, lies in the window."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.hooks import AuthCheck
from open_scheduler.permissions import decide

from .build import at, call, create
from .conftest import HeaderHooks

SECRET = "s3cr3t"


class Decided(HeaderHooks):
    def authorize(self, check: AuthCheck) -> bool:
        return check.user.id == "alice" or decide(check)


@pytest.fixture
def hooks() -> HeaderHooks:
    return Decided()


def booking(kind: str, resource: str, start: str, end: str, **extra: Any) -> dict[str, Any]:
    return {"booking_type_id": kind, "start": start, "end": end, "resources": [{"resource_id": resource}], **extra}


def test_a_hidden_booking_makes_no_next_cursor(client: TestClient) -> None:
    a = client
    ws = create(a, "/workspaces", {"name": "Clinic"})["id"]
    person = create(a, "/resource-types", {"name": "Person"})["id"]
    bob = create(a, "/resources", {"resource_type_id": person, "name": "Bob", "user_id": "bob"})["id"]
    gina_row = create(a, "/resources", {"resource_type_id": person, "name": "Gina", "user_id": "gina"})["id"]
    for row in (bob, gina_row):
        create(a, f"/workspaces/{ws}/nodes", {"resource_id": row})
    work = create(a, "/booking-types", {"workspace_id": ws, "name": "Work", "on_conflict": "warn"})["id"]
    private = {"privacy": "private", "private_label": "Absent", "approval": "required", "on_conflict": "warn"}
    sick = create(a, "/booking-types", {"workspace_id": ws, "name": "Sick leave", **private})["id"]
    member = next(r for r in call(a, "POST", "/roles/presets", status=200) if r["preset"] == "member")
    create(
        a,
        "/role-assignments",
        {"role_id": member["id"], "principal": {"kind": "user", "id": "gina"}, "workspace_id": ws},
    )
    gina = TestClient(a.app, headers={"X-User": "gina"})
    create(gina, "/bookings", booking(work, gina_row, at(8), at(9)))  # hers, older than Bob's sick leave
    window = {"workspace_id": ws, "limit": 1, "from": at(0, day=14), "to": at(0, day=17)}
    for outcome in ("requested", "confirmed"):
        hidden = create(
            a, "/bookings", booking(sick, bob, at(8, day=16), at(12, day=16), description=SECRET, booked_for="bob")
        )
        if outcome == "confirmed":
            call(a, "POST", f"/bookings/{hidden['id']}/approve", {}, status=200)
        for status in ("confirmed", "requested", None):
            params = window if status is None else {**window, "status": status}
            page = call(gina, "GET", "/bookings", status=200, params=params)
            assert hidden["id"] not in str(page) and SECRET not in str(page)
            assert page["next_cursor"] is None, (outcome, status)
        call(a, "DELETE", f"/bookings/{hidden['id']}", status=204)
    second = create(gina, "/bookings", booking(work, gina_row, at(10), at(11)))
    page = call(gina, "GET", "/bookings", status=200, params=window)
    assert page["next_cursor"] is not None  # a further booking she may view
    rest = call(gina, "GET", "/bookings", status=200, params={**window, "cursor": page["next_cursor"]})
    assert ([b["id"] for b in rest["items"]], rest["next_cursor"]) == ([second["id"]], None)
