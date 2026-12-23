"""`GET /v1/workspaces/{id}/utilization` (M5 spec §13): what each resource's shared bookings use of what it has, per
day, week or month, from bookings in any of the tenant's workspaces."""

import json
from dataclasses import dataclass
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from open_scheduler.api import render_openapi
from open_scheduler.storage import Database

from .build import call, create, error_items, problem
from .conftest import HeaderHooks

# The week of Monday 2027-01-11, in Berlin (UTC+1).
WEEK = {"from": "2027-01-11T00:00:00+01:00", "to": "2027-01-18T00:00:00+01:00"}


def berlin(day: int, hour: int = 0) -> str:
    """`hour` o'clock on 2027-01-`day` in Berlin."""
    return f"2027-01-{day:02d}T{hour:02d}:00:00+01:00"


@dataclass(frozen=True)
class Team:
    workspace: str
    other: str
    alice: str
    bob: str
    allocation: str
    vacation: str
    leave: str
    on_call: str
    elsewhere: str


def team(client: TestClient) -> Team:
    """A Berlin team: Alice and Bob (Person, %, 100) work Monday to Friday, 09:00–17:00, under Engineering, Bob
    first. Allocations are shared and Vacation blocks everywhere, both warn on conflicts; Leave needs approval; On
    call blocks its workspace. Another workspace holds Alice too, with shared allocations of its own."""
    workspace = create(client, "/workspaces", {"name": "Projects", "time_zone": "Europe/Berlin"})["id"]
    other = create(client, "/workspaces", {"name": "Support", "time_zone": "Europe/Berlin"})["id"]
    days = {day: [{"start": "09:00", "end": "17:00"}] for day in ("mon", "tue", "wed", "thu", "fri")}
    office = create(client, "/calendars", {"name": "Office", "time_zone": "Europe/Berlin", "weeks": [{"days": days}]})
    person = create(
        client,
        "/resource-types",
        {"name": "Person", "capacity_unit": "%", "default_capacity": 100, "calendar_id": office["id"]},
    )["id"]
    alice = create(client, "/resources", {"resource_type_id": person, "name": "Alice"})["id"]
    bob = create(client, "/resources", {"resource_type_id": person, "name": "Bob"})["id"]
    group = create(client, f"/workspaces/{workspace}/nodes", {"label": "Engineering"})["id"]
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": bob, "parent_id": group})
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": alice, "parent_id": group})
    create(client, f"/workspaces/{other}/nodes", {"resource_id": alice})

    def kind(where: str, name: str, **fields: Any) -> str:
        return create(client, "/booking-types", {"workspace_id": where, "name": name, "on_conflict": "warn", **fields})[
            "id"
        ]

    return Team(
        workspace=workspace,
        other=other,
        alice=alice,
        bob=bob,
        allocation=kind(workspace, "Allocation", blocks="shared"),
        vacation=kind(workspace, "Vacation", blocks="everywhere"),
        leave=kind(workspace, "Leave", blocks="everywhere", approval="required"),
        on_call=kind(workspace, "On call", blocks="workspace"),
        elsewhere=kind(other, "Support", blocks="shared"),
    )


def book(client: TestClient, kind: str, resource: str, start: str, end: str, amount: float | None = None) -> str:
    allocation: dict[str, Any] = {"resource_id": resource}
    if amount is not None:
        allocation["amount"] = amount
    body = {"booking_type_id": kind, "start": start, "end": end, "resources": [allocation]}
    return create(client, "/bookings", body)["id"]


def read(client: TestClient, workspace: str, **params: Any) -> dict[str, Any]:
    return call(client, "GET", f"/workspaces/{workspace}/utilization", status=200, params={**WEEK, **params})


def values(answer: dict[str, Any], resource: str) -> list[dict[str, Any]]:
    [entry] = [entry for entry in answer["resources"] if entry["resource_id"] == resource]
    return entry["values"]


def ratios(answer: dict[str, Any], resource: str) -> list[float | None]:
    return [value["ratio"] for value in values(answer, resource)]


def test_alice_on_two_projects_is_at_120_percent_and_bob_away_two_days(client: TestClient) -> None:
    t = team(client)
    book(client, t.allocation, t.alice, berlin(11), berlin(16), 60)  # Monday to Friday
    book(client, t.allocation, t.alice, berlin(13), berlin(16), 60)  # Wednesday to Friday
    book(client, t.allocation, t.bob, berlin(11), berlin(16), 50)
    book(client, t.vacation, t.bob, berlin(14), berlin(16))  # Thursday and Friday

    by_day = read(client, t.workspace)
    assert by_day["step"] == "day"
    assert by_day["time_zone"] == "Europe/Berlin"
    assert [bucket["start"] for bucket in by_day["buckets"]][:2] == [berlin(11), berlin(12)]
    assert by_day["buckets"][-1]["end"] == berlin(18)
    assert ratios(by_day, t.alice) == [0.6, 0.6, 1.2, 1.2, 1.2, None, None]
    assert [value["state"] for value in values(by_day, t.bob)] == ["working"] * 3 + ["away"] * 2 + ["off"] * 2
    assert values(by_day, t.alice)[2] == {
        "state": "working",
        "present": 8,
        "available": 8,
        "booked": 9.6,
        "ratio": 1.2,
        "peak": 120,
        "tentative": 0,
    }
    assert values(by_day, t.bob)[3] == {
        "state": "away",
        "present": 0,
        "available": 0,
        "booked": 0,
        "ratio": None,
        "peak": 150,
        "tentative": 0,
    }

    [week] = values(read(client, t.workspace, step="week"), t.bob)
    assert week == {
        "state": "working",
        "present": 24,
        "available": 24,
        "booked": 12,
        "ratio": 0.5,
        "peak": 150,
        "tentative": 0,
    }
    entry = next(e for e in by_day["resources"] if e["resource_id"] == t.bob)
    assert (entry["capacity"], entry["capacity_unit"], entry["capacity_unit_texts"]) == (100, "%", {})


def test_working_time_is_worked_out_once_per_calendar(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """Alice and Bob share their type's calendar, so its working time over the window is resolved once."""
    from open_scheduler.engine.calendars import working_time

    t = team(client)
    calls: list[object] = []

    def counted(*args: Any, **kwargs: Any) -> Any:
        calls.append(args[0])
        return working_time(*args, **kwargs)

    monkeypatch.setattr("open_scheduler.service.utilization.working_time", counted)
    assert [entry["resource_id"] for entry in read(client, t.workspace)["resources"]] == [t.bob, t.alice]
    assert len(calls) == 1


def test_resources_come_in_tree_order_each_once(client: TestClient) -> None:
    t = team(client)
    assert [entry["resource_id"] for entry in read(client, t.workspace)["resources"]] == [t.bob, t.alice]
    assert [entry["resource_id"] for entry in read(client, t.other)["resources"]] == [t.alice]


def test_loads_from_other_workspaces_count_and_workspace_only_ones_do_not(client: TestClient) -> None:
    """Support's allocation is time away in Projects (as a busy block), booked in Support."""
    t = team(client)
    book(client, t.elsewhere, t.alice, berlin(11), berlin(12), 25)  # Support's allocation, Monday
    book(client, t.on_call, t.alice, berlin(11), berlin(16))  # blocks only Projects: no shared capacity
    projects = values(read(client, t.workspace), t.alice)
    assert [(value["available"], value["booked"]) for value in projects[:2]] == [(6, 0), (8, 0)]
    assert ratios(read(client, t.other), t.alice)[:2] == [0.25, 0]


def test_another_workspaces_absence_and_allocation_read_the_same(client: TestClient) -> None:
    """Follow-up of the 0.1.0 review: Projects mustn't learn from Alice's numbers whether Support's load on her is an
    absence (sick leave is health data) or an allocation. Like the timeline's busy blocks, other workspaces' load is
    one kind, time away; Support's own read keeps the two apart."""
    t = team(client)
    sick = create(
        client,
        "/booking-types",
        {"workspace_id": t.other, "name": "Sick", "blocks": "everywhere", "on_conflict": "warn", "privacy": "private"},
    )["id"]
    book(client, t.elsewhere, t.alice, berlin(11), berlin(12), 50)  # Monday: Support's allocation
    book(client, sick, t.alice, berlin(12), berlin(13), 50)  # Tuesday: half a day sick, booked in Support
    monday, tuesday, *_ = values(read(client, t.workspace), t.alice)
    assert monday == tuesday
    assert monday == {
        "state": "working",
        "present": 8,
        "available": 4,
        "booked": 0,
        "ratio": 0,
        "peak": 50,
        "tentative": 0,
    }
    support_monday, support_tuesday, *_ = values(read(client, t.other), t.alice)
    assert (support_monday["available"], support_monday["booked"]) == (8, 4)
    assert (support_tuesday["available"], support_tuesday["booked"]) == (4, 0)


def test_own_and_other_workspaces_load_together(client: TestClient) -> None:
    """Pins the rule: Alice at 60 % in Projects and 60 % in Support is, in each workspace's read, 60 % away (the other's
    load) and 60 % booked (its own): booked 4.8 h of the 3.2 h left, a ratio of 1.5, and 120 % at the peak."""
    t = team(client)
    book(client, t.allocation, t.alice, berlin(11), berlin(12), 60)  # Monday, Projects
    book(client, t.elsewhere, t.alice, berlin(11), berlin(12), 60)  # Monday, Support
    expected = {
        "state": "working",
        "present": 8,
        "available": 3.2,
        "booked": 4.8,
        "ratio": 1.5,
        "peak": 120,
        "tentative": 0,
    }
    assert values(read(client, t.workspace), t.alice)[0] == expected
    assert values(read(client, t.other), t.alice)[0] == expected


def test_cancelled_and_declined_bookings_count_nothing_and_a_request_counts_as_away(
    client: TestClient,
) -> None:
    t = team(client)
    cancelled = book(client, t.allocation, t.alice, berlin(11), berlin(12), 50)
    call(client, "POST", f"/bookings/{cancelled}/cancel", {}, status=200)
    declined = book(client, t.leave, t.alice, berlin(12), berlin(13))
    call(client, "POST", f"/bookings/{declined}/decline", {}, status=200)
    requested = book(client, t.leave, t.bob, berlin(12), berlin(13))
    assert call(client, "GET", f"/bookings/{requested}", status=200)["status"] == "requested"
    answer = read(client, t.workspace)
    assert [value["state"] for value in values(answer, t.alice)[:2]] == ["working", "working"]
    assert ratios(answer, t.alice)[:2] == [0, 0]
    assert values(answer, t.bob)[1]["state"] == "away"


def test_away_at_partial_load_halves_what_is_available(client: TestClient) -> None:
    t = team(client)
    book(client, t.vacation, t.bob, berlin(11), berlin(12), 50)
    book(client, t.allocation, t.bob, berlin(11), berlin(12), 25)
    [monday, *_] = values(read(client, t.workspace), t.bob)
    assert monday == {
        "state": "working",
        "present": 8,
        "available": 4,
        "booked": 2,
        "ratio": 0.5,
        "peak": 75,
        "tentative": 0,
    }


def test_a_booking_across_the_window_counts_its_part_inside(client: TestClient) -> None:
    t = team(client)
    book(client, t.allocation, t.bob, berlin(4), berlin(26))  # no amount: Bob's whole capacity
    by_week = read(client, t.workspace, step="week", **{"from": berlin(13, 12), "to": berlin(20, 12)})
    assert [bucket["start"] for bucket in by_week["buckets"]] == [berlin(13, 12), berlin(18)]
    assert [(value["present"], value["booked"]) for value in values(by_week, t.bob)] == [(21, 21), (19, 19)]


def test_weeks_from_sunday_and_months(client: TestClient) -> None:
    t = team(client)
    sundays = read(client, t.workspace, step="week", week_start=7)
    assert [bucket["start"] for bucket in sundays["buckets"]] == [berlin(11), berlin(17)]
    months = read(client, t.workspace, step="month", **{"from": berlin(20), "to": "2027-03-10T00:00:00+01:00"})
    assert [bucket["start"] for bucket in months["buckets"]] == [
        berlin(20),
        "2027-02-01T00:00:00+01:00",
        "2027-03-01T00:00:00+01:00",
    ]


def test_a_workspace_without_resources_has_buckets_and_no_entries(client: TestClient) -> None:
    empty = create(client, "/workspaces", {"name": "Empty"})["id"]
    answer = read(client, empty)
    assert (answer["time_zone"], len(answer["buckets"]), answer["resources"]) == ("UTC", 8, [])


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({"to": "2028-02-20T00:00:00+01:00"}, [("time.window_too_large", ["to"])]),
        ({"to": WEEK["from"]}, [("value.invalid", ["to"])]),
        ({"step": "year"}, [("value.invalid", ["step"])]),
        ({"week_start": 0}, [("value.invalid", ["week_start"])]),
        ({"week_start": 8}, [("value.invalid", ["week_start"])]),
        ({"from": "2027-01-11T00:00:00"}, [("time.missing_offset", ["from"])]),
    ],
)
def test_invalid_windows_and_steps_are_422(
    client: TestClient, params: dict[str, Any], expected: list[tuple[str, list[str]]]
) -> None:
    t = team(client)
    response = client.get(f"/v1/workspaces/{t.workspace}/utilization", params={**WEEK, **params})
    assert error_items(response) == expected


def test_it_needs_workspace_view_and_a_workspace(client: TestClient, hooks: HeaderHooks) -> None:
    t = team(client)
    problem(
        client.get("/v1/workspaces/00000000-0000-7000-8000-000000000000/utilization", params=WEEK), 404, "not_found"
    )
    hooks.deny.add("workspace.view")
    problem(client.get(f"/v1/workspaces/{t.workspace}/utilization", params=WEEK), 403, "forbidden")


def test_peak_is_the_most_units_out_at_once(client: TestClient) -> None:
    """Part D done-when 6: five laptops (units), two loans of one overlapping on Friday → peak 2; a day without any →
    0; the weekend, not working → null."""
    workspace = create(client, "/workspaces", {"name": "Lab", "time_zone": "Europe/Berlin"})["id"]
    days = {day: [{"start": "09:00", "end": "17:00"}] for day in ("mon", "tue", "wed", "thu", "fri")}
    office = create(client, "/calendars", {"name": "Lab", "time_zone": "Europe/Berlin", "weeks": [{"days": days}]})
    device = create(
        client, "/resource-types", {"name": "Laptop pool", "capacity_unit": "units", "calendar_id": office["id"]}
    )["id"]
    laptops = create(client, "/resources", {"resource_type_id": device, "name": "Laptops", "capacity": 5})["id"]
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": laptops})
    loan = create(client, "/booking-types", {"workspace_id": workspace, "name": "Loan", "blocks": "shared"})["id"]
    book(client, loan, laptops, berlin(15, 9), berlin(15, 17), 1)
    book(client, loan, laptops, berlin(15, 13), berlin(15, 15), 1)
    answer = read(client, workspace, **{"from": berlin(14), "to": berlin(21), "step": "day"})
    peaks = [value["peak"] for value in values(answer, laptops)]
    assert peaks == [0, 2, None, None, 0, 0, 0]  # Thursday 14 January 2027 to Wednesday 20


def test_tentative_load_is_its_own_share_only_in_the_workspace_read(client: TestClient) -> None:
    """Alice's tentative allocation here is a lighter share of `booked`; her tentative one in Support is time away,
    as all of Support's load, and a tentative one of a private type counts as firm load, so the share tells nothing
    of them."""
    t = team(client)
    maybe = create(
        client,
        "/booking-types",
        {"workspace_id": t.workspace, "name": "Maybe", "on_conflict": "warn", "tentative": True},
    )["id"]
    hidden = create(
        client,
        "/booking-types",
        {"workspace_id": t.workspace, "name": "Hidden", "on_conflict": "warn", "tentative": True, "privacy": "private"},
    )["id"]
    there = create(
        client,
        "/booking-types",
        {"workspace_id": t.other, "name": "Pitch", "on_conflict": "warn", "tentative": True},
    )["id"]

    def tentative(kind: str, start: str, end: str, amount: float) -> None:
        body = {
            "booking_type_id": kind,
            "start": start,
            "end": end,
            "resources": [{"resource_id": t.alice, "amount": amount}],
            "tentative": True,
        }
        create(client, "/bookings", body)

    book(client, t.allocation, t.alice, berlin(11), berlin(12), 50)  # Monday, firm
    tentative(maybe, berlin(11), berlin(12), 25)  # Monday
    tentative(there, berlin(12), berlin(13), 50)  # Tuesday, in Support
    tentative(hidden, berlin(13), berlin(14), 50)  # Wednesday, private
    monday, tuesday, wednesday, *_ = values(read(client, t.workspace), t.alice)
    assert (monday["booked"], monday["tentative"]) == (6, 2)
    assert (tuesday["available"], tuesday["booked"], tuesday["tentative"]) == (4, 0, 0)
    assert (wednesday["booked"], wednesday["tentative"]) == (4, 0)
    _, support_tuesday, *_ = values(read(client, t.other), t.alice)
    assert (support_tuesday["booked"], support_tuesday["tentative"]) == (4, 4)


def test_the_step_has_a_name_of_its_own_in_the_openapi_document() -> None:
    """Deferred finding 160: service-mode hosts generate clients from the document, and a bare `Step` class is likely
    to collide later; renaming it after the first release would break their code."""
    schemas = json.loads(render_openapi())["components"]["schemas"]
    assert "UtilizationStep" in schemas
    assert "Step" not in schemas


def test_sqlite_doesnt_look_up_every_resource_for_every_booking(client: TestClient, db: Database) -> None:
    """Without statistics SQLite took the index on (booking, resource) and tried each of the tree's resources for each
    booking of the window: seconds for a year of hundreds of people."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite's planner")
    t = team(client)
    book(client, t.allocation, t.alice, berlin(11), berlin(16), 60)
    asked: list[tuple[str, Any]] = []

    def keep(*args: Any) -> None:  # (connection, cursor, statement, parameters, ...)
        asked.append((args[2], args[3]))

    event.listen(db.engine, "before_cursor_execute", keep)
    try:
        read(client, t.workspace)
    finally:
        event.remove(db.engine, "before_cursor_execute", keep)
    [(statement, parameters)] = [(s, p) for s, p in asked if "FROM os_booking_resource JOIN os_booking" in s]
    with db.engine.connect() as connection:
        plan = [row[3] for row in connection.exec_driver_sql(f"EXPLAIN QUERY PLAN {statement}", parameters)]
    assert any("os_booking_resource" in step for step in plan)
    assert not any("booking_id=? AND resource_id=?" in step for step in plan), plan
