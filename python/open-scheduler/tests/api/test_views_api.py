"""A workspace's `views` and a booking type's `handover` as settings (M8 spec §5.1, §5.2; part D plan decisions 20,
24; Review Focus 5's API half)."""

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.storage import Database
from open_scheduler.storage.models import Workspace

from .build import call, create, error_items

VIEWS = {"default": "timeline", "range": "month", "group_by": "tree", "utilization": "left", "host": {"today": True}}
UNSET = dict.fromkeys(VIEWS)  # reads give every key, null when unset (part D plan decision 20, ruled in Task 2)


def full(**views: Any) -> dict[str, Any]:
    return UNSET | views


def workspace(client: TestClient, **extra: Any) -> dict[str, Any]:
    return create(client, "/workspaces", {"name": "Lab"} | extra)


def test_a_new_workspace_has_no_views(client: TestClient) -> None:
    created = workspace(client)
    assert created["views"] == UNSET
    assert call(client, "GET", f"/workspaces/{created['id']}", status=200)["views"] == UNSET


def test_views_round_trip_and_reach_the_timeline_read(client: TestClient) -> None:
    created = workspace(client, views=VIEWS)
    assert created["views"] == VIEWS
    timeline = call(
        client,
        "GET",
        f"/workspaces/{created['id']}/timeline",
        params={"from": "2027-01-01T00:00:00Z", "to": "2027-02-01T00:00:00Z"},
        status=200,
    )
    assert timeline["workspace"]["views"] == VIEWS


def test_absent_keys_read_as_null(client: TestClient) -> None:
    created = workspace(client, views={"range": "week"})
    assert created["views"] == full(range="week")


def test_a_key_a_newer_engine_stored_is_left_out_of_reads(client: TestClient, db: Database) -> None:
    """During a rolling upgrade or a rollback, an older engine reads views a newer one stored with a new key: it
    leaves the key out rather than failing every read of the workspace. Writes still refuse unknown keys."""
    created = workspace(client, views={"range": "week"})
    with db.session("acme") as s:
        row = s.get(Workspace, uuid.UUID(created["id"]))
        assert row is not None
        row.views = {"range": "week", "future_key": 1}
        s.commit()
    assert call(client, "GET", f"/workspaces/{created['id']}", status=200)["views"] == full(range="week")
    assert call(client, "GET", "/workspaces", status=200)["items"][0]["views"] == full(range="week")


def test_a_patch_replaces_the_whole_object(client: TestClient) -> None:
    created = workspace(client, views=VIEWS)
    patched = call(client, "PATCH", f"/workspaces/{created['id']}", {"views": {"range": "year"}}, status=200)
    assert patched["views"] == full(range="year")
    cleared = call(client, "PATCH", f"/workspaces/{created['id']}", {"views": {}}, status=200)
    assert cleared["views"] == UNSET


def test_host_is_kept_as_it_is(client: TestClient) -> None:
    host = {"today": {"columns": [1, [2, {"x": None}]], "label": "Heute"}}
    assert workspace(client, views={"host": host})["views"] == full(host=host)


@pytest.mark.parametrize(
    ("views", "path"),
    [
        ({"colour": "red"}, ["views", "colour"]),
        ({"default": "gantt"}, ["views", "default"]),
        ({"range": "quarter"}, ["views", "range"]),
        ({"utilization": "on"}, ["views", "utilization"]),
        ({"group_by": "x" * 201}, ["views", "group_by"]),
        ({"host": ["not", "an", "object"]}, ["views", "host"]),
    ],
)
def test_odd_views_are_refused(client: TestClient, views: dict[str, Any], path: list[str]) -> None:
    response = client.post("/v1/workspaces", json={"name": "Lab", "views": views})
    assert [p for _, p in error_items(response)] == [path]


def test_views_over_4_kib_are_refused(client: TestClient) -> None:
    response = client.post("/v1/workspaces", json={"name": "Lab", "views": {"host": {"note": "x" * 4096}}})
    assert error_items(response) == [("value.invalid", ["views"])]


def test_null_views_are_refused_on_a_patch(client: TestClient) -> None:
    created = workspace(client)
    response = client.patch(f"/v1/workspaces/{created['id']}", json={"views": None})
    assert [p for _, p in error_items(response)] == [["views"]]


def test_a_booking_type_has_no_handover_by_default_and_takes_one(client: TestClient) -> None:
    lab = workspace(client)["id"]
    loan = create(client, "/booking-types", {"workspace_id": lab, "name": "Loan"})
    assert loan["handover"] == "none"
    staffed = create(client, "/booking-types", {"workspace_id": lab, "name": "Laptop", "handover": "staff"})
    assert staffed["handover"] == "staff"
    patched = call(client, "PATCH", f"/booking-types/{loan['id']}", {"handover": "self"}, status=200)
    assert patched["handover"] == "self"
    assert call(client, "GET", f"/booking-types/{loan['id']}", status=200)["handover"] == "self"


@pytest.mark.parametrize("value", ["desk", None])
def test_an_unknown_or_null_handover_is_refused(client: TestClient, value: str | None) -> None:
    lab = workspace(client)["id"]
    loan = create(client, "/booking-types", {"workspace_id": lab, "name": "Loan"})
    response = client.patch(f"/v1/booking-types/{loan['id']}", json={"handover": value})
    assert [p for _, p in error_items(response)] == [["handover"]]
