"""Series over HTTP (M2 spec §7, §7.5): create, read, list, change, delete and the three actions. Every series
response carries `ETag: "<version>"`; writes honour `If-Match`. 409 `series.rejected` lists each rejected occurrence
with its own problem."""

import json
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from .build import PROBLEM_JSON, Lab, booking_body, call, create, error_items, lab, problem
from .conftest import HeaderHooks

MISSING = "00000000-0000-7000-8000-000000000000"


def when(day: int, hour: int = 9) -> str:
    """A time in January 2030, ahead of any clock the tests run on (January 7, 2030 is a Monday)."""
    return f"2030-01-{day:02d}T{hour:02d}:00:00Z"


def series_body(place: Lab, start: str, end: str, rule: str = "FREQ=WEEKLY;COUNT=3", **extra: Any) -> dict[str, Any]:
    return {**booking_body(place, start, end), "rule": rule, "time_zone": "UTC", **extra}


def occurrences_of(client: TestClient, place: Lab, series_id: str) -> list[dict[str, Any]]:
    params = {"workspace_id": place.workspace, "series_id": series_id}
    return call(client, "GET", "/bookings", status=200, params=params)["items"]


def test_create_read_and_list_a_series(client: TestClient) -> None:
    place = lab(client)
    response = client.post("/v1/series", json=series_body(place, when(7), when(7, 11), external_id="course-7"))
    assert (response.status_code, response.headers["etag"]) == (201, '"1"'), response.text
    made = response.json()
    assert (made["rule"], made["time_zone"], made["version"], made["skipped"]) == ("FREQ=WEEKLY;COUNT=3", "UTC", 1, [])
    assert [(b["start"], b["recurrence_id"]) for b in made["bookings"]] == [(when(d), when(d)) for d in (7, 14, 21)]
    assert {b["series_id"] for b in made["bookings"]} == {made["id"]}
    read = client.get(f"/v1/series/{made['id']}")
    assert (read.status_code, read.headers["etag"]) == (200, '"1"')
    assert read.json() == {name: value for name, value in made.items() if name not in ("bookings", "skipped")}
    listed = call(client, "GET", "/series", status=200, params={"workspace_id": place.workspace})
    by_external_id = call(
        client, "GET", "/series", status=200, params={"workspace_id": place.workspace, "external_id": "course-7"}
    )
    assert [x["id"] for x in listed["items"]] == [x["id"] for x in by_external_id["items"]] == [made["id"]]
    assert [b["id"] for b in occurrences_of(client, place, made["id"])] == [b["id"] for b in made["bookings"]]


def test_a_series_the_user_may_not_view_is_403_and_left_out_of_lists(client: TestClient, hooks: HeaderHooks) -> None:
    """M3 spec §4.4: for a series, the template is the target of `booking.view`."""
    place = lab(client)
    made = create(client, "/series", series_body(place, when(7), when(7, 11)))
    hooks.deny = {"booking.view"}
    problem(client.get(f"/v1/series/{made['id']}"), 403, "forbidden")
    assert call(client, "GET", "/series", status=200, params={"workspace_id": place.workspace})["items"] == []
    assert occurrences_of(client, place, made["id"]) == []
    hooks.deny = set()
    assert call(client, "GET", f"/series/{made['id']}", status=200)["id"] == made["id"]


def test_the_series_starts_at_its_first_occurrence(client: TestClient) -> None:
    place = lab(client)
    made = create(client, "/series", series_body(place, when(7), when(7, 11), rule="FREQ=WEEKLY;BYDAY=WE;COUNT=2"))
    assert (made["start"], made["end"]) == (when(9), when(9, 11))


def test_a_rejected_occurrence_is_409_with_its_own_problem(client: TestClient) -> None:
    place = lab(client)
    taken = create(client, "/bookings", booking_body(place, when(14, 10), when(14, 12)))
    body = problem(client.post("/v1/series", json=series_body(place, when(7), when(7, 11))), 409, "series.rejected")
    assert body["params"] == {"count": 1}
    [occurrence] = body["occurrences"]
    assert (occurrence["recurrence_id"], occurrence["start"], occurrence["end"]) == (when(14), when(14), when(14, 11))
    assert (occurrence["problem"]["status"], occurrence["problem"]["code"]) == (409, "booking.conflict")
    assert occurrence["problem"]["conflicts"][0]["booking_ids"] == [taken["id"]]
    assert call(client, "GET", "/series", status=200, params={"workspace_id": place.workspace})["items"] == []

    skipped = create(client, "/series", series_body(place, when(7), when(7, 11), on_conflict="skip"))
    assert ([o["recurrence_id"] for o in skipped["skipped"]], skipped["excluded"]) == ([when(14)], [when(14)])
    assert [b["start"] for b in skipped["bookings"]] == [when(7), when(21)]


def test_rule_problems_are_422_at_rule(client: TestClient) -> None:
    place = lab(client)
    invalid = problem(
        client.post("/v1/series", json=series_body(place, when(7), when(7, 11), rule="FREQ=WEEKLY")),
        422,
        "validation_failed",
    )
    assert [(i["code"], i["path"], i["params"]) for i in invalid["errors"]] == [
        ("series.invalid_rule", ["rule"], {"reason": "missing_part", "part": "COUNT"})
    ]
    too_long = client.post("/v1/series", json=series_body(place, when(7), when(7, 11), rule="FREQ=DAILY;COUNT=501"))
    assert error_items(too_long) == [("series.too_long", ["rule"])]
    unknown = {**series_body(place, when(7), when(7, 11)), "booking_type_id": MISSING}
    assert error_items(client.post("/v1/series", json=unknown)) == [("reference.not_found", ["booking_type_id"])]


def test_change_the_template_then_the_schedule(client: TestClient) -> None:
    place = lab(client)
    made = create(client, "/series", series_body(place, when(7), when(7, 11)))
    stale = client.patch(f"/v1/series/{made['id']}", json={"description": "x"}, headers={"If-Match": '"7"'})
    problem(stale, 412, "series.stale")
    changed = client.patch(f"/v1/series/{made['id']}", json={"description": "Course 7"}, headers={"If-Match": '"1"'})
    assert (changed.status_code, changed.headers["etag"]) == (200, '"2"'), changed.text
    assert [b["description"] for b in changed.json()["bookings"]] == ["Course 7"] * 3

    rule = {"rule": "FREQ=WEEKLY;BYDAY=TU;COUNT=2"}
    renewed = client.patch(f"/v1/series/{made['id']}", json=rule, headers={"If-Match": '"2"'})
    assert (renewed.status_code, renewed.headers["etag"]) == (200, '"1"'), renewed.text
    new = renewed.json()
    assert new["id"] != made["id"]
    assert [(b["start"], b["description"]) for b in new["bookings"]] == [(when(8), "Course 7"), (when(15), "Course 7")]
    problem(client.get(f"/v1/series/{made['id']}"), 404, "not_found")  # nothing had started: the old series went


def test_a_change_with_a_rejected_occurrence_is_409(client: TestClient) -> None:
    place = lab(client)
    made = create(client, "/series", series_body(place, when(7), when(7, 11)))
    create(client, "/bookings", booking_body(place, when(15, 10), when(15, 12)))
    response = client.patch(f"/v1/series/{made['id']}", json={"rule": "FREQ=WEEKLY;BYDAY=TU;COUNT=3"})
    body = problem(response, 409, "series.rejected")
    assert [o["start"] for o in body["occurrences"]] == [when(15)]
    assert call(client, "GET", f"/series/{made['id']}", status=200)["version"] == 1


def test_delete_a_series(client: TestClient) -> None:
    place = lab(client)
    made = create(client, "/series", series_body(place, when(7), when(7, 11)))
    problem(client.delete(f"/v1/series/{made['id']}", headers={"If-Match": '"2"'}), 412, "series.stale")
    response = client.delete(f"/v1/series/{made['id']}", headers={"If-Match": '"1"'})
    assert (response.status_code, response.content) == (204, b"")
    problem(client.get(f"/v1/series/{made['id']}"), 404, "not_found")
    assert occurrences_of(client, place, made["id"]) == []


def test_approve_decline_and_cancel_a_series(client: TestClient) -> None:
    place = lab(client, approval="required")
    first = create(client, "/series", series_body(place, when(7), when(7, 11), rule="FREQ=WEEKLY;COUNT=2"))
    assert [b["status"] for b in first["bookings"]] == ["requested"] * 2
    approved = client.post(f"/v1/series/{first['id']}/approve", json={"comment": "Fine"}, headers={"If-Match": '"1"'})
    assert (approved.status_code, approved.headers["etag"]) == (200, '"2"'), approved.text
    assert [b["status"] for b in approved.json()["bookings"]] == ["confirmed"] * 2
    cancelled = client.post(f"/v1/series/{first['id']}/cancel")  # no body at all
    assert [b["status"] for b in cancelled.json()["bookings"]] == ["cancelled"] * 2
    assert (cancelled.json()["excluded"], cancelled.headers["etag"]) == ([when(7), when(14)], '"3"')

    second = create(client, "/series", series_body(place, when(8), when(8, 11), rule="FREQ=WEEKLY;COUNT=2"))
    problem(client.post(f"/v1/series/{second['id']}/decline", headers={"If-Match": '"2"'}), 412, "series.stale")
    declined = client.post(f"/v1/series/{second['id']}/decline", json={})
    assert [b["status"] for b in declined.json()["bookings"]] == ["declined"] * 2
    nothing = client.post(f"/v1/series/{second['id']}/approve")
    assert (nothing.status_code, nothing.json()["bookings"], nothing.headers["etag"]) == (200, [], '"2"')


def test_each_occurrence_needs_the_booking_permissions(client: TestClient, hooks: HeaderHooks) -> None:
    place = lab(client)
    made = create(client, "/series", series_body(place, when(7), when(7, 11)))
    hooks.deny = {"booking.create"}
    problem(client.post("/v1/series", json=series_body(place, when(8), when(8, 11))), 403, "forbidden")
    hooks.deny = {"booking.update"}
    problem(client.patch(f"/v1/series/{made['id']}", json={"description": "x"}), 403, "forbidden")
    hooks.deny = {"booking.cancel"}
    problem(client.post(f"/v1/series/{made['id']}/cancel"), 403, "forbidden")
    hooks.deny = {"booking.delete"}
    problem(client.delete(f"/v1/series/{made['id']}"), 403, "forbidden")
    hooks.deny = {"workspace.view"}
    problem(client.get(f"/v1/series/{made['id']}"), 403, "forbidden")
    hooks.deny = set()
    assert call(client, "GET", f"/series/{made['id']}", status=200)["version"] == 1


def test_an_unknown_series_is_404(client: TestClient) -> None:
    problem(client.get(f"/v1/series/{MISSING}"), 404, "not_found")
    problem(client.patch(f"/v1/series/{MISSING}", json={"description": "x"}), 404, "not_found")
    problem(client.delete(f"/v1/series/{MISSING}"), 404, "not_found")
    for action in ("approve", "decline", "cancel"):
        problem(client.post(f"/v1/series/{MISSING}/{action}"), 404, "not_found")
    problem(client.get("/v1/series", params={"workspace_id": MISSING}), 404, "not_found")


def test_openapi_documents_the_rejected_occurrences(client: TestClient) -> None:
    app = client.app
    assert isinstance(app, FastAPI)
    spec = app.openapi()
    create_route = spec["paths"]["/v1/series"]["post"]
    assert create_route["operationId"] == "create_series"
    assert create_route["responses"]["409"]["content"][PROBLEM_JSON]["schema"] == {
        "$ref": "#/components/schemas/Problem"
    }
    occurrences = spec["components"]["schemas"]["Problem"]["properties"]["occurrences"]
    assert "#/components/schemas/RejectedOccurrence" in json.dumps(occurrences)
    assert "series_id" in [p["name"] for p in spec["paths"]["/v1/bookings"]["get"]["parameters"]]
