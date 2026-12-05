"""`include` on `GET /v1/bookings` (M5 spec §12.4): what the user may do with each listed booking, as the timeline
says it, and the names of their people (§12.5). Each value adds a map and leaves the items as they are."""

from fastapi.testclient import TestClient

from .build import at, book, call, error_items, lab
from .conftest import HeaderHooks

WINDOW = {"from": at(0), "to": at(23)}


def test_the_list_says_what_the_user_may_do_and_names_people_when_asked(client: TestClient, hooks: HeaderHooks) -> None:
    room = lab(client, approval="required")
    mine = book(client, room, at(9), at(10))
    bobs = book(client, room, at(11), at(12), booked_for="bob")
    params = {"workspace_id": room.workspace, "status": "requested"}
    plain = call(client, "GET", "/bookings", status=200, params=params)
    assert (plain["allowed"], plain["users"]) == (None, None)
    page = call(client, "GET", "/bookings", status=200, params={**params, "include": "allowed,users"})
    assert [item["id"] for item in page["items"]] == [item["id"] for item in plain["items"]]
    assert page["items"] == plain["items"]
    timeline = call(client, "GET", f"/workspaces/{room.workspace}/timeline", status=200, params=WINDOW)
    assert page["allowed"] == {mine["id"]: timeline["allowed"][mine["id"]], bobs["id"]: timeline["allowed"][bobs["id"]]}
    assert page["users"] == [{"id": "alice", "display_name": "Alice"}, {"id": "bob", "display_name": "Bob"}]
    hooks.deny = {"booking.approve"}
    page = call(client, "GET", "/bookings", status=200, params={**params, "include": "allowed"})
    assert all("approve" not in actions for actions in page["allowed"].values())
    assert page["users"] is None


def test_the_maps_cover_only_the_page(client: TestClient) -> None:
    room = lab(client)
    book(client, room, at(9), at(10))
    book(client, room, at(11), at(12), booked_for="bob")
    book(client, room, at(13), at(14), booked_for="carol")
    params = {"workspace_id": room.workspace, **WINDOW, "include": "allowed,users", "limit": 2}
    first = call(client, "GET", "/bookings", status=200, params=params)
    assert list(first["allowed"]) == [item["id"] for item in first["items"]]
    rest = call(client, "GET", "/bookings", status=200, params={**params, "cursor": first["next_cursor"]})
    assert list(rest["allowed"]) == [item["id"] for item in rest["items"]]
    named = {u["id"] for u in first["users"]} | {u["id"] for u in rest["users"]}
    assert named == {"alice", "bob", "carol"}
    assert {u["id"] for u in rest["users"]} == {"alice", rest["items"][0]["booked_for"]}


def test_an_unknown_include_is_422(client: TestClient) -> None:
    room = lab(client)
    response = client.get("/v1/bookings", params={"workspace_id": room.workspace, **WINDOW, "include": "users,salary"})
    assert error_items(response) == [("value.invalid", ["include"])]
