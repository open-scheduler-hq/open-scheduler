"""Booking-type rules, blocked periods and the timeline's additions over HTTP (M2 spec §4, §9, §10.1).

The app runs with a fixed clock (`create_app(clock=...)`): Friday, December 11, 2026, 13:00 in Berlin. The lab's
microscope works 08:00-18:00 on weekdays in Berlin (its type's calendar, with German holidays) and sits in the group
"Imaging". December 14, 2026 is a Monday; Berlin is UTC+1 then.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import call, create, error_items, problem
from .conftest import HeaderHooks

NOW = datetime(2026, 12, 11, 12, tzinfo=UTC)
LAB_HOURS = {day: [{"start": "08:00", "end": "18:00"}] for day in ("mon", "tue", "wed", "thu", "fri")}


@pytest.fixture
def client(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, clock=lambda: NOW, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


@dataclass(frozen=True)
class Lab:
    workspace: str
    hours: str
    imaging: str
    scope: str


def make_lab(client: TestClient) -> Lab:
    workspace = create(client, "/workspaces", {"name": "Lab", "time_zone": "Europe/Berlin"})["id"]
    hours = create(
        client,
        "/calendars",
        {
            "name": "Lab hours",
            "time_zone": "Europe/Berlin",
            "weeks": [{"days": LAB_HOURS}],
            "holidays": [{"country": "DE"}],
        },
    )["id"]
    devices = create(client, "/resource-types", {"name": "Device", "calendar_id": hours})["id"]
    scope = create(client, "/resources", {"resource_type_id": devices, "name": "Microscope"})["id"]
    imaging = create(client, f"/workspaces/{workspace}/nodes", {"label": "Imaging"})["id"]
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": scope, "parent_id": imaging})
    return Lab(workspace, hours, imaging, scope)


def booking_type(client: TestClient, lab: Lab, name: str, **fields: Any) -> str:
    return create(client, "/booking-types", {"workspace_id": lab.workspace, "name": name, **fields})["id"]


def booking(type_id: str, resource: str, start: str, end: str) -> dict[str, Any]:
    return {"booking_type_id": type_id, "start": start, "end": end, "resources": [{"resource_id": resource}]}


def test_rules_come_back_with_their_defaults(client: TestClient) -> None:
    lab = make_lab(client)
    vacation = booking_type(client, lab, "Vacation")
    saved = create(
        client,
        "/booking-types",
        {
            "workspace_id": lab.workspace,
            "name": "Instrument time",
            "granularity": "minute",
            "minute_step": 30,
            "rules": [
                {"kind": "duration", "min": "PT30M", "max": "PT8H"},
                {"kind": "notice", "min": "PT1H", "on_violation": "warn"},
                {"kind": "working_time"},
                {"kind": "overlap", "booking_type_ids": [vacation]},
            ],
        },
    )
    assert (saved["granularity"], saved["minute_step"]) == ("minute", 30)
    assert saved["rules"] == [
        {"kind": "duration", "min": "PT30M", "max": "PT8H", "on_violation": "reject", "resource_ids": []},
        {"kind": "notice", "min": "PT1H", "max": None, "on_violation": "warn", "resource_ids": []},
        {"kind": "working_time", "scope": "entire", "on_violation": "reject", "resource_ids": []},
        {"kind": "overlap", "booking_type_ids": [vacation], "on_violation": "reject", "resource_ids": []},
    ]
    assert call(client, "GET", f"/booking-types/{saved['id']}", status=200) == saved
    plain = call(client, "GET", f"/booking-types/{vacation}", status=200)
    assert (plain["granularity"], plain["minute_step"], plain["rules"]) == ("any", 1, [])


def test_a_bad_rule_points_at_the_property_that_was_sent(client: TestClient) -> None:
    lab = make_lab(client)
    response = client.post(
        "/v1/booking-types",
        json={
            "workspace_id": lab.workspace,
            "name": "Broken",
            "rules": [{"kind": "duration", "min": "an hour"}, {"min": "PT1H"}, {"kind": "someday"}],
        },
    )
    assert error_items(response) == [
        ("value.invalid", ["rules", 0, "min"]),  # not rules/0/duration/min: the union's tag isn't in the body
        ("value.invalid", ["rules", 1]),
        ("value.invalid", ["rules", 2]),
    ]


def test_a_rule_failure_is_a_422_with_every_broken_rule(client: TestClient) -> None:
    lab = make_lab(client)
    device = booking_type(
        client,
        lab,
        "Instrument time",
        granularity="minute",
        minute_step=30,
        rules=[{"kind": "duration", "max": "PT8H"}, {"kind": "working_time"}],
    )
    response = client.post(
        "/v1/bookings", json=booking(device, lab.scope, "2026-12-14T09:00:00Z", "2026-12-14T19:00:00Z")
    )
    body = problem(response, 422, "validation_failed")
    assert body["errors"] == [
        {"code": "booking.too_long", "path": ["end"], "params": {"max": "PT8H"}, "overridable": True},
        {
            "code": "booking.outside_working_time",
            "path": ["resources", 0],
            "params": {
                "resource_id": lab.scope,
                "resource_name": "Microscope",
                "scope": "entire",
                "start": "2026-12-14T17:00:00Z",
                "end": "2026-12-14T19:00:00Z",
            },
            "overridable": True,
        },
    ]
    misaligned = client.post(
        "/v1/bookings", json=booking(device, lab.scope, "2026-12-14T09:10:00Z", "2026-12-14T10:00:00Z")
    )
    assert problem(misaligned, 422, "validation_failed")["errors"] == [
        {
            "code": "booking.misaligned",
            "path": ["start"],
            "params": {"granularity": "minute", "minute_step": 30, "time_zone": "Europe/Berlin"},
            "overridable": False,
        }
    ]


def test_a_rule_that_warns_saves_the_booking_and_says_why(client: TestClient) -> None:
    lab = make_lab(client)
    loose = booking_type(client, lab, "Loose", rules=[{"kind": "duration", "max": "PT1H", "on_violation": "warn"}])
    saved = create(client, "/bookings", booking(loose, lab.scope, "2026-12-14T09:00:00Z", "2026-12-14T11:00:00Z"))
    assert saved["warnings"] == [{"code": "booking.too_long", "params": {"max": "PT1H"}, "overridden": False}]
    assert "warnings" not in call(client, "GET", f"/bookings/{saved['id']}", status=200)


def test_notice_counts_from_the_apps_clock(client: TestClient) -> None:
    lab = make_lab(client)
    ahead = booking_type(client, lab, "Ahead", rules=[{"kind": "notice", "min": "PT1H", "max": "P30D"}])
    soon = client.post("/v1/bookings", json=booking(ahead, lab.scope, "2026-12-11T12:30:00Z", "2026-12-11T13:00:00Z"))
    assert problem(soon, 422, "validation_failed")["errors"] == [
        {"code": "booking.too_soon", "path": ["start"], "params": {"min": "PT1H"}, "overridable": True}
    ]
    far = client.post("/v1/bookings", json=booking(ahead, lab.scope, "2027-01-11T13:00:00Z", "2027-01-11T14:00:00Z"))
    assert error_items(far) == [("booking.too_far_ahead", ["start"])]
    create(client, "/bookings", booking(ahead, lab.scope, "2026-12-11T13:00:00Z", "2026-12-11T13:30:00Z"))


def test_blocked_periods_over_http(client: TestClient) -> None:
    lab = make_lab(client)
    device = booking_type(client, lab, "Instrument time")
    closing = create(
        client,
        "/blocked-periods",
        {
            "workspace_id": lab.workspace,
            "name": "Year-end closing",
            "start": "2026-12-20T23:00:00Z",
            "end": "2026-12-22T23:00:00Z",
            "node_ids": [lab.imaging],
            "external_id": "bp-1",
        },
    )
    assert (closing["booking_type_ids"], closing["node_ids"], closing["on_violation"]) == ([], [lab.imaging], "reject")
    assert call(client, "GET", f"/blocked-periods/{closing['id']}", status=200) == closing

    def listed(**params: str) -> list[str]:
        page = call(client, "GET", "/blocked-periods", status=200, params={"workspace_id": lab.workspace, **params})
        return [item["id"] for item in page["items"]]

    assert listed() == [closing["id"]]
    assert listed(**{"from": "2026-12-21T00:00:00Z", "to": "2026-12-22T00:00:00Z"}) == [closing["id"]]
    assert listed(**{"from": "2026-12-22T23:00:00Z", "to": "2026-12-24T00:00:00Z"}) == []
    assert listed(external_id="bp-1") == [closing["id"]]
    one_end = client.get("/v1/blocked-periods", params={"workspace_id": lab.workspace, "from": "2026-12-21T00:00:00Z"})
    assert error_items(one_end) == [("value.invalid", ["to"])]

    monday = booking(device, lab.scope, "2026-12-21T08:00:00Z", "2026-12-21T09:00:00Z")
    blocked = {
        "code": "booking.blocked",
        "path": ["resources", 0],
        "params": {
            "blocked_period_id": closing["id"],
            "name": "Year-end closing",
            "start": "2026-12-20T23:00:00Z",
            "end": "2026-12-22T23:00:00Z",
            "resource_id": lab.scope,
            "resource_name": "Microscope",
        },
        "overridable": True,
    }
    assert problem(client.post("/v1/bookings", json=monday), 422, "validation_failed")["errors"] == [blocked]
    warn = call(client, "PATCH", f"/blocked-periods/{closing['id']}", {"on_violation": "warn"}, status=200)
    assert (warn["on_violation"], warn["name"]) == ("warn", "Year-end closing")
    warned = create(client, "/bookings", monday)["warnings"]
    assert warned == [{"code": blocked["code"], "params": blocked["params"], "overridden": False}]
    call(client, "DELETE", f"/blocked-periods/{closing['id']}", status=204)
    problem(client.get(f"/v1/blocked-periods/{closing['id']}"), 404, "not_found")


def test_the_timeline_shades_non_working_time_and_blocked_periods(client: TestClient) -> None:
    lab = make_lab(client)
    closing = create(
        client,
        "/blocked-periods",
        {
            "workspace_id": lab.workspace,
            "name": "Inventory",
            "start": "2026-12-25T08:00:00Z",
            "end": "2027-01-04T08:00:00Z",
        },
    )
    path = f"/workspaces/{lab.workspace}/timeline"
    christmas = {"from": "2026-12-24T23:00:00Z", "to": "2026-12-25T23:00:00Z"}  # December 25 in Berlin
    view = call(client, "GET", path, status=200, params=christmas)
    assert view["non_working"] == [
        {
            "calendar_id": lab.hours,
            "start": "2026-12-24T23:00:00Z",
            "end": "2026-12-25T23:00:00Z",
            "kind": "holiday",
            "name": "Christmas Day",  # the API's default language is English
        }
    ]
    assert view["blocked_periods"] == [closing]
    german = call(client, "GET", path, status=200, params={**christmas, "locale": "de"})
    assert [part["name"] for part in german["non_working"]] == ["Erster Weihnachtstag"]
    bad = client.get(f"/v1{path}", params={**christmas, "locale": "de DE"})
    assert error_items(bad) == [("value.invalid", ["locale"])]


def test_override_rules_saves_through_a_rule_and_says_so(client: TestClient) -> None:
    lab = make_lab(client)
    device = booking_type(client, lab, "Instrument time", rules=[{"kind": "duration", "max": "PT8H"}])
    long_day = booking(device, lab.scope, "2026-12-14T07:00:00Z", "2026-12-14T16:00:00Z")  # 08:00-17:00 in Berlin
    assert error_items(client.post("/v1/bookings", json=long_day)) == [("booking.too_long", ["end"])]
    saved = create(client, "/bookings", {**long_day, "override_rules": True})
    assert saved["warnings"] == [{"code": "booking.too_long", "params": {"max": "PT8H"}, "overridden": True}]
    assert "override_rules" not in saved  # how to save, not a property of the booking
    moved = call(client, "PATCH", f"/bookings/{saved['id']}", {"end": "2026-12-14T16:30:00Z"}, status=422)
    assert moved["errors"][0]["code"] == "booking.too_long"
    patch = {"end": "2026-12-14T16:30:00Z", "override_rules": True}
    assert call(client, "PATCH", f"/bookings/{saved['id']}", patch, status=200)["warnings"][0]["overridden"] is True
