"""Calendars over HTTP (M2 spec §3.6): reading and writing, the working-time read, its window and its language."""

from typing import Any

from fastapi.testclient import TestClient

from .build import call, create, error_items, lab, problem
from .conftest import HeaderHooks

MISSING = "00000000-0000-7000-8000-000000000000"
OFFICE_HOURS = [{"start": "09:00", "end": "17:00"}]
WEEKDAYS = dict.fromkeys(("mon", "tue", "wed", "thu", "fri"), OFFICE_HOURS)
CHRISTMAS_DAY = {"from": "2026-12-24T23:00:00Z", "to": "2026-12-25T23:00:00Z"}  # December 25 in Berlin


def office(client: TestClient, **extra: Any) -> dict[str, Any]:
    return create(
        client,
        "/calendars",
        {
            "name": "Office",
            "time_zone": "Europe/Berlin",
            "weeks": [{"days": WEEKDAYS}, {"from": "2027-01-04", "days": {"mon": OFFICE_HOURS}}],
            "holidays": [{"country": "DE", "subdivision": "BY"}],
            **extra,
        },
    )


def test_create_read_update_delete_and_list(client: TestClient) -> None:
    saved = office(client, external_id="cal-1")
    assert [week["from"] for week in saved["weeks"]] == [None, "2027-01-04"]  # `from` in JSON, as written
    assert saved["holidays"] == [{"country": "DE", "subdivision": "BY", "categories": ["public"], "observed": True}]
    assert call(client, "GET", f"/calendars/{saved['id']}", status=200) == saved
    listed = call(client, "GET", "/calendars", status=200, params={"external_id": "cal-1"})
    assert [item["id"] for item in listed["items"]] == [saved["id"]]
    child = create(client, "/calendars", {"name": "Night shift", "parent_id": saved["id"]})
    renamed = call(client, "PATCH", f"/calendars/{child['id']}", {"name": "Late shift"}, status=200)
    assert (renamed["name"], renamed["parent_id"], renamed["time_zone"]) == ("Late shift", saved["id"], None)
    in_use = problem(client.delete(f"/v1/calendars/{saved['id']}"), 409, "calendar.in_use")
    assert in_use["params"] == {"used_by": "calendar"}
    call(client, "DELETE", f"/calendars/{child['id']}", status=204)
    call(client, "DELETE", f"/calendars/{saved['id']}", status=204)
    problem(client.get(f"/v1/calendars/{saved['id']}"), 404, "not_found")


def test_resources_and_their_types_name_a_calendar(client: TestClient) -> None:
    saved = office(client)
    room = lab(client)
    typed = call(client, "PATCH", f"/resource-types/{room.resource_type}", {"calendar_id": saved["id"]}, status=200)
    assert typed["calendar_id"] == saved["id"]
    in_use = problem(client.delete(f"/v1/calendars/{saved['id']}"), 409, "calendar.in_use")
    assert in_use["params"] == {"used_by": "resource_type"}
    own = call(client, "PATCH", f"/resources/{room.resource}", {"calendar_id": saved["id"]}, status=200)
    assert own["calendar_id"] == saved["id"]
    in_use = problem(client.delete(f"/v1/calendars/{saved['id']}"), 409, "calendar.in_use")
    assert in_use["params"] == {"used_by": "resource"}
    missing = client.patch(f"/v1/resources/{room.resource}", json={"calendar_id": MISSING})
    assert error_items(missing) == [("reference.not_found", ["calendar_id"])]


def test_an_unknown_time_zone_has_its_own_code(client: TestClient) -> None:
    response = client.post("/v1/calendars", json={"name": "Mars", "time_zone": "Mars/Olympus_Mons"})
    body = problem(response, 422, "validation_failed")
    assert body["errors"] == [
        {
            "code": "time.unknown_zone",
            "path": ["time_zone"],
            "params": {"zone": "Mars/Olympus_Mons"},
            "overridable": False,
        }
    ]
    response = client.post("/v1/workspaces", json={"name": "Lab", "time_zone": "europe/berlin"})
    assert response.json()["errors"][0]["code"] == "time.unknown_zone"


def test_calendar_problems_are_items_with_params(client: TestClient) -> None:
    response = client.post(
        "/v1/calendars", json={"name": "Nowhere", "time_zone": "UTC", "holidays": [{"country": "XX"}]}
    )
    body = problem(response, 422, "validation_failed")
    assert body["errors"] == [
        {
            "code": "calendar.unknown_region",
            "path": ["holidays", 0, "country"],
            "params": {"part": "country", "value": "XX"},
            "overridable": False,
        }
    ]


def test_working_time_in_the_readers_language(client: TestClient) -> None:
    saved = office(client)
    path = f"/calendars/{saved['id']}/working-time"
    english = call(client, "GET", path, status=200, params=CHRISTMAS_DAY)  # the API's default language is English
    holiday = {
        "calendar_id": saved["id"],
        "start": CHRISTMAS_DAY["from"],
        "end": CHRISTMAS_DAY["to"],
        "kind": "holiday",
        "name": "Christmas Day",
    }
    assert english == {
        "calendar_id": saved["id"],
        "time_zone": "Europe/Berlin",
        "working": [],
        "non_working": [holiday],
    }
    german = call(client, "GET", path, status=200, params={**CHRISTMAS_DAY, "locale": "de-DE"})
    assert [part["name"] for part in german["non_working"]] == ["Erster Weihnachtstag"]
    monday = call(
        client, "GET", path, status=200, params={"from": "2026-12-14T00:00:00Z", "to": "2026-12-15T00:00:00Z"}
    )
    assert monday["working"] == [{"start": "2026-12-14T08:00:00Z", "end": "2026-12-14T16:00:00Z"}]


def test_working_time_windows(client: TestClient) -> None:
    saved = office(client)
    path = f"/v1/calendars/{saved['id']}/working-time"
    assert sorted(error_items(client.get(path))) == [("value.invalid", ["from"]), ("value.invalid", ["to"])]
    naive = client.get(path, params={"from": "2026-12-14T00:00:00", "to": "2026-12-15T00:00:00Z"})
    assert error_items(naive) == [("time.missing_offset", ["from"])]
    too_long = client.get(path, params={"from": "2026-12-14T00:00:00Z", "to": "2028-02-01T00:00:00Z"})
    assert error_items(too_long) == [("time.window_too_large", ["to"])]
    first_year = client.get(path, params={"from": "0001-01-01T00:00:00Z", "to": "0001-01-02T00:00:00Z"})
    assert problem(first_year, 422, "validation_failed")["errors"] == [
        {"code": "value.invalid", "path": ["from"], "params": {"reason": "out_of_range"}, "overridable": False}
    ]
    for locale in ("", "x", "de DE", "a" * 40):
        response = client.get(path, params={**CHRISTMAS_DAY, "locale": locale})
        assert error_items(response) == [("value.invalid", ["locale"])], locale
    problem(client.get(f"/v1/calendars/{MISSING}/working-time", params=CHRISTMAS_DAY), 404, "not_found")


def test_writing_calendars_takes_a_tenant_admin(client: TestClient, hooks: HeaderHooks) -> None:
    saved = office(client)
    hooks.deny.add("calendar.write")
    problem(client.post("/v1/calendars", json={"name": "Mine"}), 403, "forbidden")
    problem(client.patch(f"/v1/calendars/{saved['id']}", json={"name": "Mine"}), 403, "forbidden")
    problem(client.delete(f"/v1/calendars/{saved['id']}"), 403, "forbidden")
    assert call(client, "GET", f"/calendars/{saved['id']}", status=200)["name"] == "Office"  # reading takes a user
    call(client, "GET", f"/calendars/{saved['id']}/working-time", status=200, params=CHRISTMAS_DAY)
