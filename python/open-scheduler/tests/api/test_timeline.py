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


def test_other_workspaces_bookings_show_in_detail_or_as_load(client: TestClient, hooks: HeaderHooks) -> None:
    """In detail when the user may view them, with only their types' and workspaces' names and colours; else as load
    (M3 spec §4.7)."""
    room = lab(client, capacity=100, on_conflict="warn")
    office = create(client, "/workspaces", {"name": "Office"})
    create(client, f"/workspaces/{office['id']}/nodes", {"resource_id": room.resource})
    away = create(client, "/booking-types", {"workspace_id": office["id"], "name": "Vacation", "blocks": "everywhere"})
    vacation = create(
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
    path, window = f"/workspaces/{room.workspace}/timeline", {"from": at(10), "to": at(23)}
    view = call(client, "GET", path, status=200, params=window)
    assert ([b["id"] for b in view["others"]], view["busy"]) == ([vacation["id"]], [])
    assert view["others"][0]["description"] == "Private reason"  # the user may view it
    named = {"id": away["id"], "workspace_id": office["id"], "name": "Vacation", "color": away["color"]}
    assert view["other_booking_types"] == [named]
    assert view["other_workspaces"] == [{"id": office["id"], "name": "Office"}]
    hooks.refuse = lambda check: check.action == "booking.view" and str(check.workspace_id) == office["id"]
    view = call(client, "GET", path, status=200, params=window)
    assert [view[key] for key in ("bookings", "others", "other_booking_types", "other_workspaces")] == [[]] * 4
    assert view["busy"] == [{"resource_id": room.resource, "start": at(10), "end": at(12), "load": 50}]


def test_a_booking_the_user_may_not_view_is_a_private_block(client: TestClient, hooks: HeaderHooks) -> None:
    room = lab(client)
    booking = book(client, room, at(9), at(10))
    hooks.refuse = lambda check: check.action == "booking.view"
    view = call(
        client, "GET", f"/workspaces/{room.workspace}/timeline", status=200, params={"from": at(0), "to": at(23)}
    )
    assert (view["bookings"], view["allowed"]) == ([], {})
    [block] = view["private_bookings"]
    assert set(block) == {"id", "resources", "start", "end", "label"}
    assert (block["start"], block["end"], block["label"]) == (at(9), at(10), "")
    assert block["resources"] == [{"resource_id": room.resource, "amount": None}]
    assert block["id"] != booking["id"]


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
    hints = ["book", "book_others", "approve", "override", "admin"]
    assert (view["actions"], view["allowed"]) == (hints, {booking["id"]: everything})
    assert view["user"] == {"id": "alice", "display_name": "Alice"}
    hooks.deny = {"workspace.admin", "booking.delete", "workspace.override"}
    view = call(client, "GET", path, status=200, params=window)
    assert (view["actions"], view["allowed"]) == (
        ["book", "book_others", "approve"],
        {booking["id"]: ["update", "cancel", "approve"]},
    )


def test_the_timeline_says_what_the_user_may_do_with_each_series(client: TestClient, hooks: HeaderHooks) -> None:
    """M5 spec §7.1: `series_allowed`, for each series with an occurrence in `bookings`, asked on its template."""
    room = lab(client)
    weekly = {"booking_type_id": room.booking_type, "resources": [{"resource_id": room.resource}], "time_zone": "UTC"}
    shown = create(client, "/series", {**weekly, "start": at(9), "end": at(10), "rule": "FREQ=DAILY;COUNT=2"})
    later = create(
        client, "/series", {**weekly, "start": at(9, day=20), "end": at(10, day=20), "rule": "FREQ=DAILY;COUNT=2"}
    )
    single = book(client, room, at(12), at(13))
    path, window = f"/workspaces/{room.workspace}/timeline", {"from": at(0), "to": at(23)}
    view = call(client, "GET", path, status=200, params=window)
    assert view["series_allowed"] == {shown["id"]: ["update", "delete", "cancel", "approve"]}
    assert later["id"] not in view["series_allowed"] and single["id"] not in view["series_allowed"]
    hooks.deny = {"booking.update", "booking.approve"}
    view = call(client, "GET", path, status=200, params=window)
    assert view["series_allowed"] == {shown["id"]: ["delete", "cancel"]}


def test_a_series_read_says_what_the_user_may_do_with_it(client: TestClient, hooks: HeaderHooks) -> None:
    """M5 part B review I1, I2: `GET /v1/series/{id}?include=allowed` answers `allowed`, asked on the template as
    `series_allowed` is, with `view_private` when its type has private fields and the user may see them; a form opens
    a series the timeline read doesn't list with it."""
    agenda = {"key": "agenda", "label": "Agenda", "type": "text", "private": True}
    room = lab(client, field_defs=[agenda])
    body = {
        "booking_type_id": room.booking_type,
        "resources": [{"resource_id": room.resource}],
        "time_zone": "UTC",
        "start": at(9),
        "end": at(10),
        "rule": "FREQ=DAILY;COUNT=2",
        "fields": {"agenda": "Budget"},
    }
    series = create(client, "/series", body)
    path = f"/series/{series['id']}"
    assert call(client, "GET", path, status=200).get("allowed") is None
    answer = call(client, "GET", path, status=200, params={"include": "allowed"})
    assert answer["allowed"] == ["update", "delete", "cancel", "approve", "view_private"]
    assert answer["fields"] == {"agenda": "Budget"}
    hooks.deny = {"booking.update", "booking.approve", "booking.view_private"}
    answer = call(client, "GET", path, status=200, params={"include": "allowed"})
    assert answer["allowed"] == ["delete", "cancel"]
    assert answer["fields"] == {}
    hooks.deny = set()
    assert sorted(error_items(client.get(f"/v1{path}", params={"include": "actions"}))) == [
        ("value.invalid", ["include"])
    ]
