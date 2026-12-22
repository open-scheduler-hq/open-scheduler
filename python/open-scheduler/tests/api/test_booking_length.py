"""A booking lasts at most ten years, and lists at most 100 resources: the checks, quotas and a dry run's working time
walk a booking day by day, once for each resource, so a longer one would hold the write lock for minutes. Its length
times its resources comes to ten years at most too. The limits are checked before any calendar is read, on a create, a
change and a dry run, and for a series' occurrences together, also when one of them changes on its own. A booking
type's own maximum length applies below them."""

import time
import uuid
from collections.abc import Callable
from typing import Any

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from open_scheduler.hooks import AuthCheck
from open_scheduler.permissions import decide
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking

from .build import call, create, error_items, problem
from .conftest import HeaderHooks

M = {"X-User": "mallory"}
FAST = 2.0  # seconds: a refusal comes before any walk over the booking's days


class Decided(HeaderHooks):
    """Alice may do anything; everyone else gets what the ready-made model answers from their roles."""

    def authorize(self, check: AuthCheck) -> bool:
        return check.user.id == "alice" or decide(check)


@pytest.fixture
def hooks() -> HeaderHooks:
    return Decided()


def team(client: TestClient, *, quota: bool = False, **type_fields: Any) -> tuple[str, str, str]:
    """A workspace where Mallory holds only the `member` preset, her row on an office calendar with Bavaria's
    holidays, and a Vacation type (with `type_fields`); with `quota`, a days quota that warns counts it. Returns
    (workspace, row, type)."""
    ws = create(client, "/workspaces", {"name": "Team", "time_zone": "Europe/Berlin"})["id"]
    days = {d: [{"start": "09:00", "end": "17:00"}] for d in ("mon", "tue", "wed", "thu", "fri")}
    office = {"name": "Office", "time_zone": "Europe/Berlin", "weeks": [{"days": days}]}
    calendar = create(client, "/calendars", {**office, "holidays": [{"country": "DE", "subdivision": "BY"}]})["id"]
    person = create(client, "/resource-types", {"name": "Person", "calendar_id": calendar})["id"]
    row = create(client, "/resources", {"resource_type_id": person, "name": "Mallory", "user_id": "mallory"})["id"]
    create(client, f"/workspaces/{ws}/nodes", {"resource_id": row})
    vacation = {"workspace_id": ws, "name": "Vacation", "blocks": "everywhere", **type_fields}
    kind = create(client, "/booking-types", vacation)["id"]
    if quota:
        annual = {"workspace_id": ws, "name": "Annual leave", "booking_type_ids": [kind], "unit": "days"}
        create(client, "/quotas", {**annual, "per": "resource", "period": "year", "allowance": 25, "on_exceed": "warn"})
    member = next(r for r in call(client, "POST", "/roles/presets", status=200) if r["preset"] == "member")
    assignment = {"role_id": member["id"], "principal": {"kind": "user", "id": "mallory"}, "workspace_id": ws}
    create(client, "/role-assignments", assignment)
    return ws, row, kind


def body(row: str, kind: str, start: str, end: str, **extra: Any) -> dict[str, Any]:
    return {"booking_type_id": kind, "start": start, "end": end, "resources": [{"resource_id": row}], **extra}


def timed(send: Callable[[], httpx.Response]) -> tuple[httpx.Response, float]:
    began = time.perf_counter()
    response = send()
    return response, time.perf_counter() - began


def too_long(response: httpx.Response) -> None:
    """422 `booking.too_long` at `end`, at most ten years, which `override_rules` can't lift."""
    items = problem(response, 422, "validation_failed")["errors"]
    assert items == [{"code": "booking.too_long", "path": ["end"], "params": {"max": "P10Y"}, "overridable": False}]


@pytest.mark.parametrize(
    ("start", "end"),
    [
        ("2027-01-04T00:00:00Z", "2038-01-04T00:00:00Z"),  # eleven years
        ("0002-01-04T00:00:00Z", "9998-01-04T00:00:00Z"),  # took minutes, holding the write lock
    ],
)
def test_a_members_dry_run_longer_than_ten_years_is_refused_at_once(client: TestClient, start: str, end: str) -> None:
    _, row, kind = team(client, quota=True)
    response, took = timed(
        lambda: client.post("/v1/bookings?dry_run=true", json=body(row, kind, start, end), headers=M)
    )
    too_long(response)
    assert took < FAST


def test_a_booking_longer_than_ten_years_is_refused_before_its_quota_is_counted(client: TestClient) -> None:
    ws, row, kind = team(client, quota=True)
    twenty = body(row, kind, "2027-01-04T00:00:00Z", "2047-01-04T00:00:00Z")
    response, took = timed(lambda: client.post("/v1/bookings", json=twenty, headers=M))
    too_long(response)
    assert took < FAST
    window = {"workspace_id": ws, "from": "2027-01-01T00:00:00Z", "to": "2027-12-01T00:00:00Z"}
    assert call(client, "GET", "/bookings", status=200, params=window)["items"] == []


def test_ten_years_still_go(client: TestClient) -> None:
    """An item out of service until it's reopened is a booking of ten years (3653 days, M10 spec §6.2)."""
    _, row, kind = team(client, quota=True)
    ten_years = body(row, kind, "2027-01-04T00:00:00Z", "2037-01-04T00:00:00Z")
    dry = call(client, "POST", "/bookings?dry_run=true", ten_years, status=200, headers=M)
    assert dry["working_time"][0]["days"] > 2400
    create(client, "/bookings", ten_years)


def test_override_rules_doesnt_lift_the_limit(client: TestClient) -> None:
    _, row, kind = team(client)
    eleven = body(row, kind, "2027-01-04T00:00:00Z", "2038-01-04T00:00:00Z", override_rules=True)
    too_long(client.post("/v1/bookings", json=eleven))


def test_a_change_to_more_than_ten_years_is_refused_and_so_is_its_dry_run(client: TestClient) -> None:
    _, row, kind = team(client, quota=True)
    made = create(client, "/bookings", body(row, kind, "2027-01-04T08:00:00Z", "2027-01-08T16:00:00Z"))
    longer = {"end": "9998-01-04T00:00:00Z"}
    for path in (f"/v1/bookings/{made['id']}?dry_run=true", f"/v1/bookings/{made['id']}"):
        response, took = timed(lambda path=path: client.patch(path, json=longer, headers=M))
        too_long(response)
        assert took < FAST
    earlier = {"start": "2016-01-01T00:00:00Z"}  # the other end moves too far
    too_long(client.patch(f"/v1/bookings/{made['id']}", json=earlier, headers=M))
    assert call(client, "GET", f"/bookings/{made['id']}", status=200)["version"] == made["version"]


def series(row: str, kind: str, start: str, end: str, rule: str) -> dict[str, Any]:
    return {**body(row, kind, start, end), "rule": rule, "time_zone": "Europe/Berlin"}


def test_a_series_whose_occurrence_lasts_more_than_ten_years_is_refused(client: TestClient) -> None:
    _, row, kind = team(client, quota=True)
    template = series(row, kind, "2027-01-04T00:00:00Z", "2038-01-04T00:00:00Z", "FREQ=YEARLY;COUNT=2")
    for path in ("/v1/series?dry_run=true", "/v1/series"):
        response, took = timed(lambda path=path: client.post(path, json=template, headers=M))
        too_long(response)
        assert took < FAST


def test_a_series_whose_occurrences_last_more_than_ten_years_together_is_refused(client: TestClient) -> None:
    """Each occurrence is checked and counted against the quota: 500 of nine years each would walk 4500 years."""
    _, row, kind = team(client, quota=True)
    for count in (2, 500):
        template = series(row, kind, "2027-01-04T00:00:00Z", "2036-01-04T00:00:00Z", f"FREQ=DAILY;COUNT={count}")
        response, took = timed(
            lambda template=template: client.post("/v1/series?dry_run=true", json=template, headers=M)
        )
        assert error_items(response) == [("series.too_long_together", ["rule"])]
        assert response.json()["errors"][0]["params"] == {"max_years": 10}
        assert took < FAST
    weekly = series(row, kind, "2027-01-04T00:00:00Z", "2027-01-09T00:00:00Z", "FREQ=WEEKLY;COUNT=150")  # 750 days
    assert call(client, "POST", "/series?dry_run=true", weekly, status=200, headers=M)["skipped"] == []


def test_a_change_of_a_series_to_more_than_ten_years_together_is_refused(client: TestClient) -> None:
    _, row, kind = team(client)
    made = create(
        client, "/series", series(row, kind, "2027-01-04T08:00:00Z", "2027-01-04T16:00:00Z", "FREQ=WEEKLY;COUNT=4")
    )
    response = client.patch(f"/v1/series/{made['id']}", json={"end": "2030-01-04T16:00:00Z"})
    assert error_items(response) == [("series.too_long_together", ["rule"])]
    too_long(client.patch(f"/v1/series/{made['id']}", json={"end": "2040-01-04T16:00:00Z"}))


def test_a_booking_lists_at_most_100_resources(client: TestClient) -> None:
    _, row, kind = team(client)
    many = {
        **body(row, kind, "2027-01-04T08:00:00Z", "2027-01-04T16:00:00Z"),
        "resources": [{"resource_id": row}] * 101,
    }
    for method, path in (("POST", "/v1/bookings"), ("POST", "/v1/series")):
        sent = {**many, "rule": "FREQ=DAILY;COUNT=2"} if path == "/v1/series" else many
        response = client.request(method, path, json=sent)
        items = problem(response, 422, "validation_failed")["errors"]
        assert [(i["code"], i["path"], i["params"]["reason"], i["params"]["max_length"]) for i in items] == [
            ("value.invalid", ["resources"], "too_long", 100)
        ]
    made = create(client, "/bookings", body(row, kind, "2027-01-04T08:00:00Z", "2027-01-04T16:00:00Z"))
    response = client.patch(f"/v1/bookings/{made['id']}", json={"resources": many["resources"]})
    assert error_items(response) == [("value.invalid", ["resources"])]


# --- the rows a booking holds: its length counts once per row --------------------------------------------------------


def devices(client: TestClient, workspace: str, count: int) -> list[str]:
    """`count` rows of a Device type, without a calendar, in the workspace's tree."""
    kind = create(client, "/resource-types", {"name": "Device"})["id"]
    rows: list[str] = []
    for index in range(count):
        row = create(client, "/resources", {"resource_type_id": kind, "name": f"Device {index}"})["id"]
        create(client, f"/workspaces/{workspace}/nodes", {"resource_id": row})
        rows.append(row)
    return rows


def on(rows: list[str]) -> list[dict[str, str]]:
    return [{"resource_id": row} for row in rows]


def too_large(response: httpx.Response) -> None:
    """422 `booking.too_large` at `resources`: its length times its rows comes to more than ten years."""
    items = problem(response, 422, "validation_failed")["errors"]
    assert items == [
        {"code": "booking.too_large", "path": ["resources"], "params": {"max": "P10Y"}, "overridable": False}
    ]


def test_a_booking_counts_its_length_once_for_each_of_its_rows(client: TestClient) -> None:
    """Ten years and a week on 100 rows, with a days quota: a member's dry run walked each row's days, 25 s, while
    another tenant's write waited. Its length times its rows comes to ten years at most, checked before any calendar
    is read; `override_rules` doesn't lift it."""
    ws, row, kind = team(client, quota=True)
    wide = {
        **body(row, kind, "2027-01-04T00:00:00Z", "2037-01-11T00:00:00Z"),
        "resources": on([row, *devices(client, ws, 99)]),
    }
    for path in ("/v1/bookings?dry_run=true", "/v1/bookings"):
        response, took = timed(lambda path=path: client.post(path, json=wide, headers=M))
        too_large(response)
        assert took < FAST
    too_large(client.post("/v1/bookings", json={**wide, "override_rules": True}))


def test_a_year_on_ten_rows_still_goes_and_on_eleven_doesnt(client: TestClient) -> None:
    ws, row, kind = team(client)
    rows = [row, *devices(client, ws, 10)]
    year = body(row, kind, "2027-01-04T00:00:00Z", "2028-01-04T00:00:00Z")  # 365 days: 3650 on ten rows
    dry = call(client, "POST", "/bookings?dry_run=true", {**year, "resources": on(rows[:10])}, status=200, headers=M)
    assert len(dry["working_time"]) == 10
    too_large(client.post("/v1/bookings?dry_run=true", json={**year, "resources": on(rows)}, headers=M))


def test_a_change_that_covers_too_much_is_refused_and_so_is_its_dry_run(client: TestClient) -> None:
    ws, row, kind = team(client, quota=True)
    rows = [row, *devices(client, ws, 10)]
    made = create(
        client,
        "/bookings",
        {**body(row, kind, "2027-01-04T00:00:00Z", "2028-01-04T00:00:00Z"), "resources": on(rows[:10])},
    )
    for path in (f"/v1/bookings/{made['id']}?dry_run=true", f"/v1/bookings/{made['id']}"):
        response, took = timed(lambda path=path: client.patch(path, json={"resources": on(rows)}))
        too_large(response)
        assert took < FAST
    too_large(client.patch(f"/v1/bookings/{made['id']}", json={"end": "2028-02-04T00:00:00Z"}))  # longer on ten
    assert call(client, "GET", f"/bookings/{made['id']}", status=200)["version"] == made["version"]


def test_a_series_counts_each_occurrence_once_for_each_of_its_rows(client: TestClient) -> None:
    """500 occurrences of a week on 100 rows: a member's dry run took 144 s and another tenant's write got `database
    is locked`. A series' occurrences, each counted at least a day, times their rows come to ten years at most."""
    ws, row, kind = team(client, quota=True)
    weeks = {
        **series(row, kind, "2027-01-04T00:00:00Z", "2027-01-11T00:00:00Z", "FREQ=DAILY;COUNT=500"),
        "resources": on([row, *devices(client, ws, 99)]),
    }
    for path in ("/v1/series?dry_run=true", "/v1/series"):
        response, took = timed(lambda path=path: client.post(path, json=weeks, headers=M))
        assert error_items(response) == [("series.too_large", ["rule"])]
        assert response.json()["errors"][0]["params"] == {"max_years": 10}
        assert took < FAST


def test_a_series_of_short_occurrences_counts_each_as_a_day(client: TestClient) -> None:
    """Each occurrence is checked on its own, however short: 366 of an hour on ten rows come to ten years."""
    ws, row, kind = team(client)
    rows = [row, *devices(client, ws, 9)]
    hours = {
        **series(row, kind, "2027-01-04T08:00:00Z", "2027-01-04T09:00:00Z", "FREQ=DAILY;COUNT=366"),
        "resources": on(rows),
    }
    assert call(client, "POST", "/series?dry_run=true", hours, status=200, headers=M)["skipped"] == []
    more = {**hours, "rule": "FREQ=DAILY;COUNT=367"}
    assert error_items(client.post("/v1/series?dry_run=true", json=more, headers=M)) == [("series.too_large", ["rule"])]


# --- a series' occurrences changed one by one: the series counts them together ---------------------------------------


def test_lengthening_an_occurrence_counts_the_series_other_occurrences(client: TestClient) -> None:
    """Each of 20 occurrences lengthened on its own to ten years was accepted; one change of the series then checked
    them all again: 6 s, 155 s for 500. An occurrence's change counts the series' other occurrences."""
    _, row, kind = team(client, quota=True, on_conflict="warn")
    template = series(row, kind, "2030-01-07T08:00:00Z", "2030-01-07T09:00:00Z", "FREQ=DAILY;COUNT=20")
    made = call(client, "POST", "/series", template, status=201, headers=M)
    first, second = (occurrence["id"] for occurrence in made["bookings"][:2])
    call(client, "PATCH", f"/bookings/{first}", {"end": "2039-01-07T09:00:00Z"}, status=200, headers=M)  # nine years
    for path in (f"/v1/bookings/{second}?dry_run=true", f"/v1/bookings/{second}"):
        response, took = timed(lambda path=path: client.patch(path, json={"end": "2039-01-08T09:00:00Z"}, headers=M))
        assert error_items(response) == [("series.too_long_together", ["end"])]
        assert response.json()["errors"][0]["params"] == {"max_years": 10}
        assert took < FAST
    half = {"resources": [{"resource_id": row, "amount": 0.5}]}
    assert len(call(client, "PATCH", f"/series/{made['id']}", half, status=200, headers=M)["bookings"]) == 20


def test_adding_a_row_to_an_occurrence_counts_the_series_other_occurrences(client: TestClient) -> None:
    ws, row, kind = team(client, on_conflict="warn")
    other = devices(client, ws, 1)[0]
    template = series(row, kind, "2030-01-07T08:00:00Z", "2030-01-07T09:00:00Z", "FREQ=DAILY;COUNT=20")
    made = create(client, "/series", template)
    first = made["bookings"][0]["id"]
    call(client, "PATCH", f"/bookings/{first}", {"end": "2035-01-07T09:00:00Z"}, status=200)  # five years: 1826 days
    both = {"resources": on([row, other])}  # 3652 days on its own; with the other 19 occurrences, 3671
    assert error_items(client.patch(f"/v1/bookings/{first}", json=both)) == [("series.too_large", ["resources"])]
    assert error_items(client.patch(f"/v1/series/{made['id']}", json=both)) == [("series.too_large", ["rule"])]
    call(client, "PATCH", f"/bookings/{made['bookings'][1]['id']}", both, status=200)  # an hour on two rows goes


def test_a_change_of_a_series_whose_occurrences_last_too_long_together_is_refused_at_once(
    client: TestClient, db: Database
) -> None:
    """Occurrences lengthened past the limit before it counted the series, or by a host's own writes: a change of the
    series counts them all before it checks any."""
    _, row, kind = team(client, quota=True, on_conflict="warn")
    made = create(
        client, "/series", series(row, kind, "2030-01-07T08:00:00Z", "2030-01-07T09:00:00Z", "FREQ=DAILY;COUNT=20")
    )
    with db.session("acme") as s, s.begin():
        for booking in s.scalars(select(Booking).where(Booking.series_id == uuid.UUID(made["id"]))):
            booking.end_at = booking.start_at.replace(year=2040)
    half = {"resources": [{"resource_id": row, "amount": 0.5}]}
    for path in (f"/v1/series/{made['id']}?dry_run=true", f"/v1/series/{made['id']}"):
        response, took = timed(lambda path=path: client.patch(path, json=half))
        assert error_items(response) == [("series.too_long_together", ["rule"])]
        assert took < FAST
