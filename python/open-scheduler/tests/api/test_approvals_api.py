"""Statuses over HTTP (M2 spec §5, §8.5): approve, decline and cancel, the history, the status filter and dry runs."""

from fastapi.testclient import TestClient

from .build import Lab, at, booking_body, call, create, error_items, lab, problem


def approval_lab(client: TestClient) -> Lab:
    return lab(client, approval="required")


def test_a_dry_run_create_answers_200_and_saves_nothing(client: TestClient) -> None:
    place = lab(client)
    response = client.post("/v1/bookings", params={"dry_run": "true"}, json=booking_body(place, at(9), at(10)))
    assert response.status_code == 200, response.text
    assert "etag" not in response.headers
    body = response.json()
    assert (body["status"], body["version"], body["usage"], body["warnings"]) == ("confirmed", 1, [], [])
    listed = call(
        client, "GET", "/bookings", status=200, params={"workspace_id": place.workspace, "from": at(0), "to": at(23)}
    )
    assert listed["items"] == []
    saved = create(client, "/bookings", booking_body(place, at(9), at(10)))
    assert "usage" not in saved or saved["usage"] is None


def test_a_dry_run_update_changes_nothing(client: TestClient) -> None:
    place = lab(client)
    booking = create(client, "/bookings", booking_body(place, at(9), at(10)))
    response = client.patch(
        f"/v1/bookings/{booking['id']}", params={"dry_run": "true"}, json={"end": at(11)}, headers={"If-Match": '"1"'}
    )
    assert response.status_code == 200, response.text
    assert (response.json()["end"], response.json()["version"], response.json()["usage"]) == (at(11), 2, [])
    assert call(client, "GET", f"/bookings/{booking['id']}", status=200)["end"] == at(10)
    stale = client.patch(
        f"/v1/bookings/{booking['id']}", params={"dry_run": "true"}, json={"end": at(11)}, headers={"If-Match": '"7"'}
    )
    problem(stale, 412, "booking.stale")


def test_approve_decline_and_cancel(client: TestClient) -> None:
    place = approval_lab(client)
    first = create(client, "/bookings", booking_body(place, at(9), at(10)))
    second = create(client, "/bookings", booking_body(place, at(11), at(12)))
    assert (first["status"], second["status"]) == ("requested", "requested")

    approved = client.post(f"/v1/bookings/{first['id']}/approve")  # no body at all
    assert approved.status_code == 200, approved.text
    assert (approved.json()["status"], approved.headers["etag"]) == ("confirmed", '"2"')
    cancelled = client.post(
        f"/v1/bookings/{first['id']}/cancel", json={"comment": "Plans changed"}, headers={"If-Match": '"2"'}
    )
    assert (cancelled.status_code, cancelled.json()["status"], cancelled.headers["etag"]) == (200, "cancelled", '"3"')
    declined = client.post(f"/v1/bookings/{second['id']}/decline", json={})
    assert (declined.status_code, declined.json()["status"]) == (200, "declined")

    again = problem(client.post(f"/v1/bookings/{first['id']}/approve"), 409, "booking.invalid_transition")
    assert again["params"] == {"from": "cancelled", "to": "confirmed"}
    third = create(client, "/bookings", booking_body(place, at(13), at(14)))
    problem(client.post(f"/v1/bookings/{third['id']}/decline", headers={"If-Match": '"5"'}), 412, "booking.stale")


def test_a_closed_booking_can_only_be_deleted(client: TestClient) -> None:
    place = approval_lab(client)
    booking = create(client, "/bookings", booking_body(place, at(9), at(10)))
    call(client, "POST", f"/bookings/{booking['id']}/cancel", status=200)
    closed = problem(client.patch(f"/v1/bookings/{booking['id']}", json={"end": at(11)}), 409, "booking.inactive")
    assert closed["params"] == {"status": "cancelled"}
    call(client, "DELETE", f"/bookings/{booking['id']}", status=204)


def test_the_history_lists_every_status_with_its_comment(client: TestClient) -> None:
    place = approval_lab(client)
    booking = create(client, "/bookings", booking_body(place, at(9), at(10)))
    call(client, "POST", f"/bookings/{booking['id']}/decline", {"comment": "Not this week"}, status=200)
    history = call(client, "GET", f"/bookings/{booking['id']}/history", status=200)
    assert [(e["status"], e["comment"], e["user_id"]) for e in history["items"]] == [
        ("requested", None, "alice"),
        ("declined", "Not this week", "alice"),
    ]
    first = call(client, "GET", f"/bookings/{booking['id']}/history", status=200, params={"limit": 1})
    assert len(first["items"]) == 1 and first["next_cursor"]


def test_the_history_names_its_people_with_include_users(client: TestClient) -> None:
    """The app's booking page says who acted, and for whom a substitute did (M8 part B plan, decision 28)."""
    place = approval_lab(client)
    booking = create(client, "/bookings", booking_body(place, at(9), at(10)))
    call(client, "POST", f"/bookings/{booking['id']}/approve", {}, status=200, headers={"X-User": "bob"})
    path = f"/bookings/{booking['id']}/history"
    assert (
        "users" not in call(client, "GET", path, status=200) or call(client, "GET", path, status=200)["users"] is None
    )
    named = call(client, "GET", path, status=200, params={"include": "users"})
    assert named["users"] == [{"id": "alice", "display_name": "Alice"}, {"id": "bob", "display_name": "Bob"}]


def test_status_filters_the_list(client: TestClient) -> None:
    place = approval_lab(client)
    waiting = create(client, "/bookings", booking_body(place, at(9), at(10)))
    done = create(client, "/bookings", booking_body(place, at(11), at(12), status="confirmed"))
    workspace = place.workspace
    listed = call(client, "GET", "/bookings", status=200, params={"workspace_id": workspace, "status": "requested"})
    assert [b["id"] for b in listed["items"]] == [waiting["id"]]
    both = call(
        client, "GET", "/bookings", status=200, params={"workspace_id": workspace, "status": ["requested", "confirmed"]}
    )
    assert [b["id"] for b in both["items"]] == [waiting["id"], done["id"]]
    response = client.get("/v1/bookings", params={"workspace_id": workspace, "status": "maybe"})
    assert error_items(response) == [("value.invalid", ["status", 0])]


def test_an_action_body_must_be_json(client: TestClient) -> None:
    place = approval_lab(client)
    booking = create(client, "/bookings", booking_body(place, at(9), at(10)))
    response = client.post(
        f"/v1/bookings/{booking['id']}/approve", content=b"ok", headers={"Content-Type": "text/plain"}
    )
    problem(response, 415, "unsupported_media_type")
    too_long = client.post(f"/v1/bookings/{booking['id']}/approve", json={"comment": "x" * 2001})
    assert error_items(too_long) == [("value.invalid", ["comment"])]
