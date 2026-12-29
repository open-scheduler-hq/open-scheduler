"""Planned hours (M10 spec §7.2): per project and week or month of the plan, counted as a budget counts them, so a
project's weeks add up to its budget's `used`; public holidays count nothing, leave isn't taken off; tentative apart;
per person and open role for one project; at most 400 days."""

import uuid
from collections.abc import Iterator
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest

from open_scheduler.engine.localtime import at, zone
from open_scheduler.storage import Database

from .leave_helpers import activate_leave, types_of
from .people_helpers import Place, place_at
from .planning_helpers import API, Plan, activate_planning, working_week

NOW = datetime(2027, 3, 10, 8, tzinfo=UTC)  # a Wednesday
BERLIN = zone("Europe/Berlin")
HOURS = f"{API}/hours"


def day(text: str) -> str:
    """A day of the plan (Berlin) as the UTC time its midnight is."""
    return at(date.fromisoformat(text), 0, BERLIN).isoformat().replace("+00:00", "Z")


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db, NOW) as made:
        yield made


@pytest.fixture
def plan(place: Place) -> Plan:
    return activate_planning(place)


def _allocate(plan: Plan, project: str, resource: str, first: str, last: str, amount: float, **more: Any) -> str:
    body = {
        "booking_type_id": project,
        "resources": [{"resource_id": resource, "amount": amount}],
        "start": day(first),
        "end": day(last),
        **more,
    }
    return str(plan.call("POST", "/bookings", body, status=201, user="pia")["id"])


def _hours(plan: Plan, first: str, last: str, *, status: int = 200, user: str = "pia", **more: Any) -> Any:
    return plan.call("GET", HOURS, status=status, user=user, params={"from": first, "to": last, **more})


def _of(found: Any, project: str) -> Any:
    (entry,) = [p for p in found["projects"] if p["project_id"] == project]
    return entry


def test_a_holiday_counts_nothing_leave_isnt_taken_off_and_tentative_is_apart(plan: Plan, place: Place) -> None:
    apollo = plan.project("Apollo")
    anna, role = plan.person("Anna"), plan.role("Developer")
    leave = str(activate_leave(place).workspace.id)
    vacation = {
        "booking_type_id": types_of(place, leave)["Vacation"]["id"],
        "resources": [{"resource_id": anna}],
        "start": day("2027-05-04"),
        "end": day("2027-05-05"),
        "status": "confirmed",
    }
    place.call("POST", "/bookings", vacation, status=201)  # approved leave on Tuesday: the budget counts the day
    _allocate(plan, apollo, anna, "2027-05-03", "2027-05-08", 4)  # Ascension Day is Thursday May 6th
    _allocate(plan, apollo, role, "2027-05-03", "2027-05-08", 8, tentative=True)
    found = _hours(plan, "2027-05-03", "2027-05-10", project=apollo)
    assert (found["step"], found["time_zone"], found["week_start"]) == ("week", "Europe/Berlin", 1)
    assert found["buckets"] == [{"start": "2027-05-03", "end": "2027-05-10"}]
    assert (_of(found, apollo)["hours"], _of(found, apollo)["tentative"]) == ([48], [32])  # 4 days × (4 h + 8 h)
    people = {p["resource_id"]: (p["hours"], p["tentative"]) for p in found["people"]}
    assert people == {anna: ([16], [0]), role: ([32], [32])}
    assert [p["resource_id"] for p in found["people"]] == [anna, role]  # by name


def test_an_open_role_at_8_hours_a_day_counts_40_hours_a_week(plan: Plan) -> None:
    apollo, role = plan.project("Apollo"), plan.role("Designer")
    _allocate(plan, apollo, role, "2027-04-12", "2027-04-17", 8)  # its location's week: Monday to Friday
    assert _of(_hours(plan, "2027-04-12", "2027-04-19"), apollo)["hours"] == [40]


def test_a_six_hour_day_is_all_of_a_six_hour_location(place: Place) -> None:
    """The plan's day is the first location's (09:00 to 15:00 here): a person who had the old default capacity works
    6 hours a day, so 6 hours a day Monday to Friday counts 30 hours, planned and against the budget; an open role at
    3 hours a day in a week of four working days counts 12."""
    place.directory()
    working_week(place, "09:00", "15:00")
    anna = place.person("Anna")["id"]
    plan = activate_planning(place)
    apollo = plan.project("Apollo", budget_hours=200)
    _allocate(plan, apollo, anna, "2027-04-12", "2027-04-17", 6)  # Monday to Friday
    assert _of(_hours(plan, "2027-04-12", "2027-04-19"), apollo)["hours"] == [30]
    (budget,) = [p["budget"] for p in plan.state()["projects"] if p["booking_type_id"] == apollo]
    balance = plan.call("GET", f"/quotas/{budget['quota_id']}/balances", status=200)["items"][0]
    assert float(balance["used"]) == 30
    zeus, role = plan.project("Zeus"), plan.role("Developer")
    _allocate(plan, zeus, role, "2027-05-03", "2027-05-08", 3)  # Ascension Day is Thursday May 6th
    assert _of(_hours(plan, "2027-05-03", "2027-05-10"), zeus)["hours"] == [12]


def test_a_projects_weeks_add_up_to_its_budgets_used(plan: Plan) -> None:
    apollo = plan.project("Apollo", budget_hours=200)
    twin = plan.project("Twin")  # no budget: counted by the core's function, the same way
    anna, role = plan.person("Anna"), plan.role("Developer")
    for project in (apollo, twin):
        _allocate(plan, project, anna, "2027-05-03", "2027-05-29", 4)  # three holidays in May in Bavaria
        _allocate(plan, project, role, "2027-06-07", "2027-06-12", 8, tentative=True)
        _allocate(plan, project, anna, "2027-06-21", "2027-07-03", 2)  # crosses the end of the month
    found = _hours(plan, "2027-05-01", "2027-07-31")  # holds every allocation
    (budget,) = [p["budget"] for p in plan.call("GET", API, status=200)["projects"] if p["booking_type_id"] == apollo]
    balance = plan.call("GET", f"/quotas/{budget['quota_id']}/balances", status=200)["items"][0]
    assert Decimal(str(sum(_of(found, apollo)["hours"]))) == Decimal(str(balance["used"]))
    assert _of(found, twin)["hours"] == _of(found, apollo)["hours"]
    assert _of(found, twin)["tentative"] == _of(found, apollo)["tentative"] != [0] * len(found["buckets"])
    monthly = _hours(plan, "2027-05-01", "2027-07-31", step="month")
    assert monthly["buckets"] == [
        {"start": "2027-05-01", "end": "2027-06-01"},
        {"start": "2027-06-01", "end": "2027-07-01"},
        {"start": "2027-07-01", "end": "2027-07-31"},
    ]
    assert sum(_of(monthly, apollo)["hours"]) == sum(_of(found, apollo)["hours"])


def test_buckets_are_the_plans_weeks_clipped_to_the_window(plan: Plan) -> None:
    plan.project("Apollo")
    found = _hours(plan, "2027-05-05", "2027-05-19")  # Wednesday to Wednesday
    assert found["buckets"] == [
        {"start": "2027-05-05", "end": "2027-05-10"},
        {"start": "2027-05-10", "end": "2027-05-17"},
        {"start": "2027-05-17", "end": "2027-05-19"},
    ]
    assert found["projects"][0]["hours"] == [0, 0, 0] and found["people"] == []


def test_every_project_by_name_archived_ones_too(plan: Plan) -> None:
    zeus, apollo, ares = plan.project("Zeus"), plan.project("apollo"), plan.project("Äres")
    plan.call("PATCH", f"{API}/projects/{zeus}", {"archived": True}, status=200, user="pia")
    found = _hours(plan, "2027-05-03", "2027-05-10", user="max")  # a team member reads them too
    assert [p["project_id"] for p in found["projects"]] == [apollo, ares, zeus]


def test_the_window_is_at_most_400_days_and_ends_after_it_starts(plan: Plan) -> None:
    plan.project("Apollo")
    _hours(plan, "2027-01-01", "2028-02-05")  # 400 days
    refused = _hours(plan, "2027-01-01", "2028-02-06", status=422)
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("time.window_too_large", ["to"])]
    refused = _hours(plan, "2027-05-03", "2027-05-03", status=422)
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("value.invalid", ["to"])]


def test_anything_but_a_project_of_the_plan_is_404(plan: Plan, place: Place) -> None:
    leave = str(activate_leave(place).workspace.id)
    others = [str(uuid.uuid4()), plan.prototype, types_of(place, leave)["Vacation"]["id"]]
    for other in others:
        assert _hours(plan, "2027-05-03", "2027-05-10", project=other, status=404)["code"] == "products.not_a_project"
