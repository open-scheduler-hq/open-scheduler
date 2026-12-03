"""The timeline over HTTP (spec §5.3)."""

from fastapi.testclient import TestClient

from .build import at, book, call, create, error_items, lab, problem
from .conftest import HeaderHooks

MISSING = "00000000-0000-7000-8000-000000000000"


def test_timeline_returns_everything_one_view_needs(client: TestClient) -> None:
    room = lab(client)
    booking = book(client, room, at(9), at(10))
    view = call(
        client, "GET", f"/workspaces/{room.workspace}/timeline", status=200, params={"from": at(0), "to": at(23)}
    )
    assert view["workspace"]["id"] == room.workspace
    assert [n["resource_id"] for n in view["nodes"]] == [room.resource]
    assert [r["id"] for r in view["resources"]] == [room.resource]
    assert [t["id"] for t in view["resource_types"]] == [room.resource_type]
    assert [t["id"] for t in view["booking_types"]] == [room.booking_type]
    assert [b["id"] for b in view["bookings"]] == [booking["id"]]
    assert view["busy"] == []


def test_busy_shows_only_the_load_from_other_workspaces(client: TestClient) -> None:
    room = lab(client, capacity=100, on_conflict="warn")
    office = create(client, "/workspaces", {"name": "Office"})
    create(client, f"/workspaces/{office['id']}/nodes", {"resource_id": room.resource})
    away = create(client, "/booking-types", {"workspace_id": office["id"], "name": "Vacation", "blocks": "everywhere"})
    create(
        client,
        "/bookings",
        {
            "booking_type_id": away["id"],
            "start": at(8),
            "end": at(12),
            "resources": [{"resource_id": room.resource, "amount": 50}],
            "description": "Private reason",
        },
    )
    view = call(
        client, "GET", f"/workspaces/{room.workspace}/timeline", status=200, params={"from": at(10), "to": at(23)}
    )
    assert view["bookings"] == []
    assert view["busy"] == [{"resource_id": room.resource, "start": at(10), "end": at(12), "load": 50}]


def test_timeline_errors(client: TestClient) -> None:
    room = lab(client)
    path = f"/v1/workspaces/{room.workspace}/timeline"
    assert sorted(error_items(client.get(path))) == [("value.invalid", ["from"]), ("value.invalid", ["to"])]
    naive = client.get(path, params={"from": "2026-12-14T00:00:00", "to": at(23)})
    assert error_items(naive) == [("time.missing_offset", ["from"])]
    backwards = client.get(path, params={"from": at(23), "to": at(0)})
    assert error_items(backwards) == [("value.invalid", ["to"])]
    too_long = client.get(path, params={"from": at(0), "to": "2028-02-01T00:00:00Z"})
    assert error_items(too_long) == [("time.window_too_large", ["to"])]
    problem(client.get(f"/v1/workspaces/{MISSING}/timeline", params={"from": at(0), "to": at(1)}), 404, "not_found")


def test_the_timeline_says_what_the_user_may_do(client: TestClient, hooks: HeaderHooks) -> None:
    room = lab(client)
    booking = book(client, room, at(9), at(10))
    path, window = f"/workspaces/{room.workspace}/timeline", {"from": at(0), "to": at(23)}
    view = call(client, "GET", path, status=200, params=window)
    everything = ["update", "delete", "cancel", "approve"]
    assert (view["actions"], view["allowed"]) == (["book", "admin"], {booking["id"]: everything})
    hooks.deny = {"workspace.admin", "booking.delete"}
    view = call(client, "GET", path, status=200, params=window)
    assert (view["actions"], view["allowed"]) == (["book"], {booking["id"]: ["update", "cancel", "approve"]})
