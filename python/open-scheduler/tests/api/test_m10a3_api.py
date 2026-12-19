"""M10's reads and data over HTTP (M10 spec §3.9–§3.11): a dry run's working time, the fuller balance, and
anonymizing a resource."""

import uuid

from fastapi.testclient import TestClient

from .build import at, booking_body, call, create, lab, problem
from .conftest import HeaderHooks
from .test_quotas_api import annual_leave, days, office


def test_a_dry_run_answers_the_working_time_of_each_resource(client: TestClient) -> None:
    room = lab(client)  # no quota counts its bookings, and its resource has no calendar
    answer = call(client, "POST", "/bookings?dry_run=true", booking_body(room, at(0), at(12)), status=200)
    assert answer["working_time"] == [{"resource_id": room.resource, "days": 0.5, "hours": 12}]


def test_a_saved_booking_answers_no_working_time(client: TestClient) -> None:
    room = lab(client)
    answer = call(client, "POST", "/bookings", booking_body(room, at(9), at(13)), status=201)
    assert answer["working_time"] is None


def test_an_update_dry_run_measures_the_new_resources(client: TestClient) -> None:
    room = lab(client)
    other = create(client, "/resources", {"resource_type_id": room.resource_type, "name": "Other"})["id"]
    create(client, f"/workspaces/{room.workspace}/nodes", {"resource_id": other})
    booking = call(client, "POST", "/bookings", booking_body(room, at(9), at(13)), status=201)
    patch = {"resources": [{"resource_id": other}]}
    answer = call(client, "PATCH", f"/bookings/{booking['id']}?dry_run=true", patch, status=200)
    assert answer["working_time"] == [{"resource_id": other, "days": 0.1667, "hours": 4}]


def test_a_balance_splits_confirmed_use_into_past_and_future(client: TestClient) -> None:
    team = office(client)
    quota = annual_leave(client, team)
    ended = booking_body(team, *days("2026-11-30", "2026-12-01"))  # a Monday, before the clock's Dec 1
    later = booking_body(team, *days("2026-12-14", "2026-12-16"))
    waiting = booking_body(team, *days("2026-12-21", "2026-12-22"), status="requested")
    for body in (ended, later, waiting):
        call(client, "POST", "/bookings", body, status=201)
    balance = call(client, "GET", f"/quotas/{quota['id']}/balances?date=2026-12-14", status=200)["items"][0]
    parts = ("used", "requested", "used_past", "used_future", "carried_over")
    assert tuple(balance[key] for key in parts) == (4, 1, 1, 2, 0)


def test_anonymizing_keeps_the_row_and_clears_its_name(client: TestClient) -> None:
    room = lab(client)
    call(client, "POST", "/bookings", booking_body(room, at(9), at(10)), status=201)
    problem(client.delete(f"/v1/resources/{room.resource}"), 409, "resource.in_use")
    out = call(client, "POST", f"/resources/{room.resource}/anonymize", status=200)
    assert out["name"].startswith("Former member ") and out["id"] == room.resource
    assert call(client, "GET", f"/resources/{room.resource}", status=200)["name"] == out["name"]


def test_anonymizing_an_unknown_resource_is_not_found(client: TestClient) -> None:
    problem(client.post(f"/v1/resources/{uuid.uuid4()}/anonymize"), 404, "not_found")


def test_anonymizing_needs_resource_write(client: TestClient, hooks: HeaderHooks) -> None:
    room = lab(client)
    hooks.deny = {"resource.write"}
    problem(client.post(f"/v1/resources/{room.resource}/anonymize"), 403, "forbidden")
