"""A sample booking refused by permission is left out (M8 part G plan, decision 8): samples are best effort (M4 spec
§13.3), so a `status: confirmed` sample that the applier may not confirm for themselves leaves the rest applied."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import call
from .conftest import HeaderHooks

LEAVE: dict[str, Any] = {
    "format": 1,
    "name": "Leave",
    "workspace": {"name": "Leave", "time_zone": "Europe/Berlin"},
    "resource_types": [{"ref": "person", "name": "Person"}],
    "resources": [{"ref": "ann", "type": {"$ref": "person"}, "name": "Ann"}],
    "tree": [{"resource": {"$ref": "ann"}}],
    "booking_types": [{"ref": "vacation", "name": "Vacation", "approval": "required", "granularity": "day"}],
    "bookings": [
        {
            "type": {"$ref": "vacation"},
            "resources": [{"$ref": "ann"}],
            "start": {"$relative": {"days": 10}},
            "end": {"$relative": {"days": 11}},
            "status": "confirmed",
        },
        {
            "type": {"$ref": "vacation"},
            "resources": [{"$ref": "ann"}],
            "start": {"$relative": {"days": 20}},
            "end": {"$relative": {"days": 21}},
        },
    ],
}


def window(made: dict[str, Any]) -> str:
    today = datetime.now(UTC).date()
    workspace, end = made["workspace"]["id"], today + timedelta(days=40)
    return f"/bookings?workspace_id={workspace}&from={today}T00:00:00Z&to={end}T00:00:00Z"


@pytest.fixture
def alice(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        yield client


def test_a_sample_the_applier_may_not_confirm_is_left_out(alice: TestClient, hooks: HeaderHooks) -> None:
    hooks.deny.add("booking.approve")  # the ready-made model asks booking.self_approve of an involved creator
    made = call(alice, "POST", "/templates/apply", {"template": LEAVE}, status=201)
    assert [(w["path"], w["left_out"]) for w in made["warnings"]] == [(["template", "bookings", 0], True)]
    assert made["warnings"][0]["code"] == "forbidden"
    bookings = call(alice, "GET", window(made), status=200)["items"]
    assert [b["status"] for b in bookings] == ["requested"]


def test_with_the_permission_both_samples_are_made(alice: TestClient) -> None:
    made = call(alice, "POST", "/templates/apply", {"template": LEAVE}, status=201)
    assert made["warnings"] == []
    bookings = call(alice, "GET", window(made), status=200)["items"]
    assert sorted(b["status"] for b in bookings) == ["confirmed", "requested"]
