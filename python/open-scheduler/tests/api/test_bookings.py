"""Bookings over HTTP (spec §5.4–§5.6): ETag/If-Match, conflicts, warnings, times, lists."""

from typing import Any

from fastapi.testclient import TestClient

from .build import at, book, booking_body, call, create, error_items, lab, problem
from .conftest import HeaderHooks

MISSING = "00000000-0000-7000-8000-000000000000"


def test_create_returns_201_with_etag_warnings_and_utc_times(client: TestClient) -> None:
    room = lab(client)
    body = booking_body(room, "2026-12-14T10:00:00+01:00", "2026-12-14T11:30:00+01:00", fields={})
    response = client.post("/v1/bookings", json=body)
    assert response.status_code == 201, response.text
    created = response.json()
    assert response.headers["etag"] == '"1"'
    assert (created["start"], created["end"]) == (at(9), at(10, 30))
    assert created["warnings"] == []
    assert (created["created_by"], created["version"], created["workspace_id"]) == ("alice", 1, room.workspace)
    assert created["resources"] == [{"resource_id": room.resource, "amount": None}]
    fetched = client.get(f"/v1/bookings/{created['id']}")
    assert fetched.headers["etag"] == '"1"'
    assert "warnings" not in fetched.json()


def test_booked_for_in_and_out(client: TestClient) -> None:
    """Who a booking is for (M3 spec §2.2): the default, a user sent, null, and following the row."""
    room = lab(client)
    person = create(client, "/resource-types", {"name": "Person"})["id"]
    bob = create(client, "/resources", {"resource_type_id": person, "name": "Bob", "user_id": "bob"})["id"]
    chris = create(client, "/resources", {"resource_type_id": person, "name": "Chris", "user_id": "chris"})["id"]
    for row in (bob, chris):
        create(client, f"/workspaces/{room.workspace}/nodes", {"resource_id": row})
    assert book(client, room, at(9), at(10))["booked_for"] == "alice"  # the microscope isn't a user: its creator
    bobs = create(client, "/bookings", booking_body(room, at(11), at(12), resources=[{"resource_id": bob}]))
    assert (bobs["booked_for"], bobs["created_by"]) == ("bob", "alice")
    moved = call(client, "PATCH", f"/bookings/{bobs['id']}", {"resources": [{"resource_id": chris}]}, status=200)
    assert moved["booked_for"] == "chris"
    cleared = call(client, "PATCH", f"/bookings/{bobs['id']}", {"booked_for": None}, status=200)
    assert cleared["booked_for"] is None
    assert call(client, "GET", f"/bookings/{bobs['id']}", status=200)["booked_for"] is None
    dana = book(client, room, at(13), at(14), booked_for="dana")
    assert dana["booked_for"] == "dana"
    assert error_items(client.post("/v1/bookings", json=booking_body(room, at(15), at(16), booked_for=""))) == [
        ("value.invalid", ["booked_for"])
    ]


def test_naive_and_numeric_timestamps_are_refused(client: TestClient) -> None:
    room = lab(client)
    naive = client.post("/v1/bookings", json=booking_body(room, "2026-12-14T09:00:00", at(10)))
    assert error_items(naive) == [("time.missing_offset", ["start"])]
    numeric = client.post("/v1/bookings", json=booking_body(room, 1797238800, at(10)))  # pyright: ignore[reportArgumentType]
    assert error_items(numeric) == [("value.invalid", ["start"])]
    date_only = client.post("/v1/bookings", json=booking_body(room, "2026-12-14", at(10)))
    assert [code for code, _ in error_items(date_only)] in (["value.invalid"], ["time.missing_offset"])


def test_amount_left_out_means_the_type_default_and_null_means_full(client: TestClient) -> None:
    room = lab(client, capacity=100, on_conflict="warn", default_amount=40)
    body = booking_body(room, at(9), at(10))
    assert create(client, "/bookings", body)["resources"][0]["amount"] == 40
    body["resources"] = [{"resource_id": room.resource, "amount": None}]
    assert create(client, "/bookings", {**body, "start": at(11), "end": at(12)})["resources"][0]["amount"] is None
    body["resources"] = [{"resource_id": room.resource, "amount": 12.5}]
    assert create(client, "/bookings", {**body, "start": at(13), "end": at(14)})["resources"][0]["amount"] == 12.5


def test_if_match_and_etag(client: TestClient) -> None:
    room = lab(client)
    booking = book(client, room, at(9), at(10))
    path = f"/v1/bookings/{booking['id']}"
    moved = client.patch(path, json={"end": at(11)}, headers={"If-Match": '"1"'})
    assert moved.status_code == 200, moved.text
    assert moved.headers["etag"] == '"2"'
    assert moved.json()["version"] == 2
    problem(client.patch(path, json={"end": at(12)}, headers={"If-Match": '"1"'}), 412, "booking.stale")
    assert client.patch(path, json={"end": at(12)}, headers={"If-Match": 'W/"2"'}).status_code == 200
    assert client.patch(path, json={"end": at(13)}, headers={"If-Match": "*"}).status_code == 200
    assert client.patch(path, json={"end": at(14)}).status_code == 200
    assert error_items(client.patch(path, json={"end": at(15)}, headers={"If-Match": "5"})) == [
        ("value.invalid", ["If-Match"])
    ]
    problem(client.delete(path, headers={"If-Match": '"1"'}), 412, "booking.stale")
    assert client.delete(path, headers={"If-Match": '"5"'}).status_code == 204
    problem(client.get(path), 404, "not_found")
    problem(client.patch(path, json={"end": at(15)}, headers={"If-Match": '"5"'}), 404, "not_found")


def test_a_patch_that_changes_nothing_keeps_the_version(client: TestClient) -> None:
    room = lab(client)
    booking = book(client, room, at(9), at(10))
    same = client.patch(f"/v1/bookings/{booking['id']}", json={"start": "2026-12-14T10:00:00+01:00"})
    assert (same.json()["version"], same.headers["etag"]) == (1, '"1"')


def test_overlap_is_a_conflict_problem(client: TestClient) -> None:
    room = lab(client)
    first = book(client, room, at(9), at(11))
    response = client.post("/v1/bookings", json=booking_body(room, at(10), at(12)))
    body = problem(response, 409, "booking.conflict")
    assert body["title"] == "Conflict"
    assert body["params"] == {
        "resource_id": room.resource,
        "resource_name": "Microscope",
        "start": at(10),
        "end": at(11),
        "load": 2,
        "capacity": 1,
    }
    assert body["conflicts"] == [
        {
            "resource_id": room.resource,
            "start": at(10),
            "end": at(11),
            "load": 2,
            "capacity": 1,
            "reject": True,
            "booking_ids": [first["id"]],
            "private": 0,
            "other_workspaces": 0,
        }
    ]
    assert "Microscope" in body["detail"]


def test_conflict_ids_follow_viewing(client: TestClient, hooks: HeaderHooks) -> None:
    """M3 spec §4.4: a booking the user may not view is counted in `private`, not listed."""
    room = lab(client)
    first = book(client, room, at(9), at(11))
    hooks.refuse = lambda check: check.action == "booking.view" and str(getattr(check.target, "id", "")) == first["id"]
    body = problem(client.post("/v1/bookings", json=booking_body(room, at(10), at(12))), 409, "booking.conflict")
    assert [(c["booking_ids"], c["private"], c["other_workspaces"]) for c in body["conflicts"]] == [([], 1, 0)]


def test_touching_bookings_are_fine(client: TestClient) -> None:
    room = lab(client)
    book(client, room, at(9), at(10))
    book(client, room, at(10), at(11))
    book(client, room, "2026-12-14T13:00:00+02:00", at(12))  # 11:00Z: touches the 10:00–11:00 booking


def test_over_capacity_on_a_warn_type_is_saved_with_a_warning(client: TestClient) -> None:
    room = lab(client, capacity=100, on_conflict="warn")
    book(client, room, at(9), at(17), resources=[{"resource_id": room.resource, "amount": 80}])
    second = book(client, room, at(12), at(13), resources=[{"resource_id": room.resource, "amount": 40}])
    assert second["warnings"] == [
        {
            "code": "booking.over_capacity",
            "params": {
                "resource_id": room.resource,
                "resource_name": client.get(f"/v1/resources/{room.resource}").json()["name"],
                "start": at(12),
                "end": at(13),
                "load": 120,
                "capacity": 100,
            },
            "overridden": False,
        }
    ]


def test_booking_rules_are_422(client: TestClient) -> None:
    room = lab(client)
    twice = booking_body(room, at(9), at(10))
    twice["resources"] *= 2
    assert error_items(client.post("/v1/bookings", json=twice)) == [
        ("booking.duplicate_resource", ["resources", 1, "resource_id"])
    ]
    backwards = client.post("/v1/bookings", json=booking_body(room, at(10), at(9)))
    assert error_items(backwards) == [("booking.end_before_start", ["end"])]
    none = client.post("/v1/bookings", json=booking_body(room, at(9), at(10), resources=[]))
    assert error_items(none) == [("booking.no_resources", ["resources"])]
    missing_type = client.post("/v1/bookings", json={**booking_body(room, at(9), at(10)), "booking_type_id": MISSING})
    assert error_items(missing_type) == [("reference.not_found", ["booking_type_id"])]
    too_much = client.post(
        "/v1/bookings", json=booking_body(room, at(9), at(10), resources=[{"resource_id": room.resource, "amount": 2}])
    )
    assert error_items(too_much) == [("booking.amount_exceeds_capacity", ["resources", 0, "amount"])]
    assert too_much.json()["errors"][0]["params"] == {"resource_id": room.resource, "amount": 2, "capacity": 1}


def test_booking_permissions(client: TestClient, hooks: HeaderHooks) -> None:
    room = lab(client)
    booking = book(client, room, at(9), at(10))
    hooks.deny.update({"booking.create", "booking.update", "booking.delete"})
    problem(client.post("/v1/bookings", json=booking_body(room, at(11), at(12))), 403, "forbidden")
    problem(client.patch(f"/v1/bookings/{booking['id']}", json={"end": at(11)}), 403, "forbidden")
    problem(client.delete(f"/v1/bookings/{booking['id']}"), 403, "forbidden")
    hooks.deny = {"workspace.view"}
    problem(client.get(f"/v1/bookings/{booking['id']}"), 403, "forbidden")


def test_a_booking_the_user_may_not_view_is_403_and_left_out_of_lists(client: TestClient, hooks: HeaderHooks) -> None:
    """M3 spec §4.2, §4.4: reading one needs `booking.view`, and lists leave out what the user may not view."""
    room = lab(client)
    booking = book(client, room, at(9), at(10))
    hooks.deny = {"booking.view"}
    problem(client.get(f"/v1/bookings/{booking['id']}"), 403, "forbidden")
    problem(client.get(f"/v1/bookings/{booking['id']}/history"), 403, "forbidden")
    listed = call(
        client, "GET", "/bookings", status=200, params={"workspace_id": room.workspace, "from": at(0), "to": at(23)}
    )
    assert listed == {"items": [], "next_cursor": None, "allowed": None, "users": None}  # no `include`: no maps
    hooks.deny = set()
    assert call(client, "GET", f"/bookings/{booking['id']}", status=200)["id"] == booking["id"]


def test_writes_need_booking_view_and_keep_private_fields_the_user_may_not_see(
    client: TestClient, hooks: HeaderHooks
) -> None:
    """M3 spec §4.2, §4.3: a write needs `booking.view`; without `booking.view_private`, private keys keep their
    stored values, sending one is 422 `field.private` at `fields/<key>`, and the answer leaves them out."""
    agenda = {"key": "agenda", "label": "Agenda", "type": "text", "private": True}
    room = lab(client, field_defs=[agenda, {"key": "room", "label": "Room", "type": "text"}])
    booking = book(client, room, at(9), at(10), fields={"agenda": "Raise", "room": "4"})
    path = f"/bookings/{booking['id']}"
    hooks.deny = {"booking.view_private"}
    sent = client.patch(f"/v1{path}", json={"fields": {"agenda": "Raise", "room": "4"}})
    assert error_items(sent) == [("field.private", ["fields", "agenda"])]
    assert call(client, "PATCH", path, {"fields": {"room": "5"}}, status=200)["fields"] == {"room": "5"}
    hooks.deny = {"booking.view"}
    problem(client.patch(f"/v1{path}", json={"description": "Raise"}), 403, "forbidden")
    problem(client.post(f"/v1{path}/cancel", json={}), 403, "forbidden")
    problem(client.delete(f"/v1{path}"), 403, "forbidden")
    hooks.deny = set()
    assert call(client, "GET", path, status=200)["fields"] == {"agenda": "Raise", "room": "5"}


def test_list_by_window_by_external_id_and_by_page(client: TestClient) -> None:
    room = lab(client)
    ids = [book(client, room, at(h), at(h + 1), external_id=f"b{h}")["id"] for h in (8, 10, 12)]

    def listed(**params: Any) -> dict[str, Any]:
        return call(client, "GET", "/bookings", status=200, params={"workspace_id": room.workspace, **params})

    window = listed(**{"from": at(9), "to": at(12)})
    assert [b["id"] for b in window["items"]] == [ids[1]]  # 08–09 and 12–13 only touch the window's edges
    assert [b["id"] for b in listed(external_id="b12")["items"]] == [ids[2]]
    page = listed(**{"from": at(0), "to": at(23), "limit": 2})
    rest = listed(**{"from": at(0), "to": at(23), "limit": 2, "cursor": page["next_cursor"]})
    assert [b["id"] for b in page["items"] + rest["items"]] == ids


def test_list_checks_its_window(client: TestClient) -> None:
    room = lab(client)
    ws = room.workspace
    assert error_items(client.get("/v1/bookings", params={"workspace_id": ws})) == [("value.invalid", ["from"])]
    assert error_items(client.get("/v1/bookings", params={"from": at(9), "to": at(10)})) == [
        ("value.invalid", ["workspace_id"])
    ]
    too_long = client.get("/v1/bookings", params={"workspace_id": ws, "from": at(0), "to": "2028-02-01T00:00:00Z"})
    assert error_items(too_long) == [("time.window_too_large", ["to"])]
    naive = client.get("/v1/bookings", params={"workspace_id": ws, "from": "2026-12-14T09:00:00", "to": at(10)})
    assert error_items(naive) == [("time.missing_offset", ["from"])]
    problem(client.get("/v1/bookings", params={"workspace_id": MISSING, "from": at(9), "to": at(10)}), 404, "not_found")
