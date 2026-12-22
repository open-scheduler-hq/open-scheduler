"""A person's hours a day follow their own working day where Planning is active (M10 spec §7.2): their capacity is
their calendar's working day, the most common day length of the week in force today, whenever People saves their
week, moves them, adds or imports them, a location's week changes, Planning is added, and in the daily check. Only a
capacity the plugin set (or, never set, the Person type's default) follows: one an admin set under Advanced stays.
The budgets of their projects are counted again, so a project's planned hours still add up to its budget's `used`.
Without Planning nothing changes."""

from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.engine.localtime import at, zone
from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.models import PersonCapacityRow

from .helpers import OWNER
from .leave_helpers import activate_leave
from .people_helpers import LOCATIONS, PEOPLE, Place, place_at
from .planning_helpers import ANSWERS, API, BASICS, PLANNING, Plan, activate_planning, run_check

NOW = datetime(2027, 3, 10, 8, tzinfo=UTC)  # a Wednesday
BERLIN = zone("Europe/Berlin")
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri")


def week(start: str, end: str, days: tuple[str, ...] = WEEKDAYS, *, valid_from: str | None = None) -> dict[str, Any]:
    return {"from": valid_from, "days": {day: [{"start": start, "end": end}] for day in days}}


PART_TIME = [week("09:00", "15:00", WEEKDAYS[:4])]  # Monday to Thursday, six hours a day


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db, NOW) as made:
        yield made


def day(text: str) -> str:
    """A day of the plan (Berlin) as the UTC time its midnight is."""
    return at(date.fromisoformat(text), 0, BERLIN).isoformat().replace("+00:00", "Z")


def capacity(place: Place, person: str) -> Decimal:
    return Decimal(str(place.call("GET", f"/resources/{person}", status=200)["capacity"]))


def hours_per_day(place: Place, person: str) -> Any:
    return place.call("GET", f"{PEOPLE}/{person}", status=200)["hours_per_day"]


def location(place: Place, name: str, start: str, end: str) -> str:
    """A location working Monday to Friday from `start` to `end`; its id."""
    body = {"name": name, "time_zone": "Europe/Berlin", "weeks": [week(start, end)]}
    return str(place.call("POST", LOCATIONS, body, status=201)["id"])


def set_weeks(place: Place, person: str, weeks: list[Any]) -> Any:
    answer = place.call("PUT", f"{PEOPLE}/{person}/weeks", {"weeks": weeks}, status=200)
    place.run_jobs()
    return answer


def allocate(plan: Plan, project: str, resource: str, first: str, last: str, amount: float) -> None:
    body = {
        "booking_type_id": project,
        "resources": [{"resource_id": resource, "amount": amount}],
        "start": day(first),
        "end": day(last),
    }
    plan.call("POST", "/bookings", body, status=201, user="pia")


def planned(plan: Plan, project: str, first: str, last: str) -> tuple[Decimal, Decimal, Decimal]:
    """The project's planned hours in `[first, last)`, the sum of its people's rows, and its budget's `used`."""
    found = plan.call("GET", f"{API}/hours", status=200, params={"from": first, "to": last, "project": project})
    (mine,) = [p for p in found["projects"] if p["project_id"] == project]
    rows = sum((Decimal(str(h)) for p in found["people"] for h in p["hours"]), Decimal(0))
    (budget,) = [p["budget"] for p in plan.state()["projects"] if p["booking_type_id"] == project]
    balance = plan.call("GET", f"/quotas/{budget['quota_id']}/balances", status=200)["items"][0]
    return sum((Decimal(str(h)) for h in mine["hours"]), Decimal(0)), rows, Decimal(str(balance["used"]))


def test_a_part_timer_follows_their_own_week_and_the_budget_is_counted_again(place: Place) -> None:
    """Anna, 3 h a day on Apollo for two weeks, gets a week of four six-hour days: her hours a day become 6, and the
    budget counts her eight days at 3 h, as the project's rows do (it counted ten before)."""
    plan = activate_planning(place)
    apollo = plan.project("Apollo", budget_hours=500)
    anna = plan.person("Anna")
    assert hours_per_day(place, anna) == 8
    allocate(plan, apollo, anna, "2027-04-12", "2027-04-24", 3)
    assert planned(plan, apollo, "2027-04-12", "2027-04-26") == (30, 30, 30)
    answer = set_weeks(place, anna, PART_TIME)
    assert answer["hours_per_day"] == 6
    assert capacity(place, anna) == 6
    assert planned(plan, apollo, "2027-04-12", "2027-04-26") == (24, 24, 24)
    assert set_weeks(place, anna, [])["hours_per_day"] == 8  # her location's again
    assert planned(plan, apollo, "2027-04-12", "2027-04-26") == (30, 30, 30)


def test_hours_an_admin_set_under_advanced_stay(place: Place) -> None:
    plan = activate_planning(place)
    ben = plan.person("Ben")
    place.call("PATCH", f"/resources/{ben}", {"capacity": 5}, status=200)
    assert set_weeks(place, ben, PART_TIME)["hours_per_day"] == 5
    run_check(place)
    assert capacity(place, ben) == 5
    assert set_weeks(place, ben, [])["hours_per_day"] == 5


def test_hours_the_plugin_set_follow_again_once_an_admin_sets_them_back(place: Place) -> None:
    plan = activate_planning(place)
    anna = plan.person("Anna")
    set_weeks(place, anna, PART_TIME)
    place.call("PATCH", f"/resources/{anna}", {"capacity": 5}, status=200)
    assert set_weeks(place, anna, [])["hours_per_day"] == 5  # 5 is the admin's
    place.call("PATCH", f"/resources/{anna}", {"capacity": 6}, status=200)  # what the plugin last set
    assert set_weeks(place, anna, [])["hours_per_day"] == 8


def test_a_move_and_a_locations_week_move_its_people(place: Place) -> None:
    plan = activate_planning(place)
    hamburg = location(place, "Hamburg", "08:00", "15:00")
    anna, ben = plan.person("Anna"), plan.person("Ben")
    moved = place.call("PATCH", f"{PEOPLE}/{anna}", {"fields": {"location": hamburg}}, status=200)
    assert moved["hours_per_day"] == 7
    assert capacity(place, ben) == 8  # still at the first location
    place.call("PATCH", f"{LOCATIONS}/{hamburg}", {"weeks": [week("09:00", "15:00")]}, status=200)
    assert capacity(place, anna) == 6
    assert capacity(place, ben) == 8
    place.call("PATCH", f"{LOCATIONS}/{hamburg}", {"name": "HH"}, status=200)  # its week stays: nothing to follow
    assert capacity(place, anna) == 6


def test_a_new_and_an_imported_person_at_a_seven_hour_location_work_seven(place: Place) -> None:
    activate_planning(place)
    hamburg = location(place, "Hamburg", "08:00", "15:00")
    made = place.call("POST", PEOPLE, {"name": "Cara", "fields": {"location": hamburg}}, status=201)
    assert made["hours_per_day"] == 7
    assert capacity(place, made["id"]) == 7
    csv = "name,field.email,field.location\nDora,dora@x.example,Hamburg\nEli,eli@x.example,\n"
    answer = place.call("POST", f"{PEOPLE}/import", {"csv": csv}, status=200)
    assert answer["applied"]
    ids = {row["resource_id"] for row in answer["rows"]}
    found = {p["name"]: p for p in place.call("GET", PEOPLE, status=200)["items"] if p["id"] in ids}
    assert {name: p["hours_per_day"] for name, p in found.items()} == {"Dora": 7, "Eli": 8}
    assert capacity(place, found["Dora"]["id"]) == 7


def test_the_daily_check_catches_a_calendar_edited_under_advanced(place: Place) -> None:
    plan = activate_planning(place)
    anna = plan.person("Anna")
    calendar = place.call("GET", f"{PEOPLE}/{anna}", status=200)["calendar_id"]
    place.call("PATCH", f"/calendars/{calendar}", {"weeks": PART_TIME}, status=200)
    run_check(place)
    assert capacity(place, anna) == 6


def test_the_daily_check_follows_a_week_whose_first_day_arrived(db: Database) -> None:
    now = [NOW]
    clock: Callable[[], datetime] = lambda: now[0]  # noqa: E731
    with place_at(db, clock=clock) as place:
        plan = activate_planning(place)
        anna = plan.person("Anna")
        later = [week("09:00", "17:00"), week("09:00", "15:00", valid_from="2027-04-01")]
        assert set_weeks(place, anna, later)["hours_per_day"] == 8  # the week in force today
        now[0] = datetime(2027, 4, 1, 8, tzinfo=UTC)
        run_check(place)
        assert capacity(place, anna) == 6


def test_the_past_stays_as_it_was_counted_when_the_hours_change(db: Database) -> None:
    """Anna works full days in March, 8 h a day on Apollo, and from April six-hour days: on April 1 her hours a day
    become 6, and the budget counts April's days at them, while March's days keep the 8 h a day they were counted at
    (her capacity has no history: counting March again would make each of its days 8 ÷ 6 of a day)."""
    now = [NOW]
    clock: Callable[[], datetime] = lambda: now[0]  # noqa: E731
    with place_at(db, clock=clock) as place:
        plan = activate_planning(place)
        apollo = plan.project("Apollo", budget_hours=500)
        anna = plan.person("Anna")
        later = [week("09:00", "17:00"), week("09:00", "15:00", valid_from="2027-04-01")]
        set_weeks(place, anna, later)
        allocate(plan, apollo, anna, "2027-03-15", "2027-03-20", 8)  # five full days in March
        allocate(plan, apollo, anna, "2027-04-05", "2027-04-10", 3)  # five days in April
        march = planned(plan, apollo, "2027-03-15", "2027-03-22")
        assert march[0] == 40
        now[0] = datetime(2027, 4, 1, 8, tzinfo=UTC)
        run_check(place)
        assert capacity(place, anna) == 6
        found = plan.call("GET", f"{API}/hours", status=200, params={"from": "2027-04-05", "to": "2027-04-12"})
        (april,) = [p for p in found["projects"] if p["project_id"] == apollo]
        assert sum((Decimal(str(h)) for h in april["hours"]), Decimal(0)) == 15  # 3 of 6, five six-hour days
        (budget,) = [p["budget"] for p in plan.state()["projects"] if p["booking_type_id"] == apollo]
        balance = plan.call("GET", f"/quotas/{budget['quota_id']}/balances", status=200)["items"][0]
        assert Decimal(str(balance["used"])) == 40 + 15


def test_adding_planning_follows_people_with_weeks_of_their_own(place: Place) -> None:
    place.directory()
    anna = place.person("Anna")["id"]
    ben = place.person("Ben")["id"]
    place.call("PATCH", f"/resources/{ben}", {"capacity": 4}, status=200)
    for person in (anna, ben):
        set_weeks(place, person, PART_TIME)
    assert capacity(place, anna) == 8  # no Planning yet
    activate_planning(place, {"teams": []})
    assert (capacity(place, anna), capacity(place, ben)) == (6, 4)


def test_without_planning_nothing_changes(place: Place) -> None:
    """An organization with Leave alone: a week of one's own changes nobody's capacity, and People shows no hours."""
    activate_leave(place)
    anna = place.person("Anna")["id"]
    before = capacity(place, anna)
    assert set_weeks(place, anna, PART_TIME)["hours_per_day"] is None
    run_check(place)
    assert capacity(place, anna) == before
    assert [p["hours_per_day"] for p in place.call("GET", PEOPLE, status=200)["items"]] == [None]
    with place.session() as session, session.read() as s:
        assert list(s.scalars(select(PersonCapacityRow))) == []


def test_removing_a_person_drops_what_the_plugin_kept(place: Place) -> None:
    plan = activate_planning(place)
    anna = plan.person("Anna")
    with place.session() as session, session.read() as s:
        assert [str(r.person_id) for r in s.scalars(select(PersonCapacityRow))] == [anna]
    place.call("POST", f"{PEOPLE}/{anna}/remove", status=200)
    place.run_jobs()
    with place.session() as session, session.read() as s:
        assert list(s.scalars(select(PersonCapacityRow))) == []


def test_tenants_never_cross(place: Place) -> None:
    """Acme's follow, check and removal never touch globex's people or what the plugin keeps for them."""
    plan = activate_planning(place)
    anna = plan.person("Anna")
    with place.scheduler.session("globex", User(id=OWNER)) as session:
        session.products.activate(PLANNING, ANSWERS, parameters=BASICS)
    place.run_jobs()
    gina = place.call("POST", PEOPLE, {"name": "Gina"}, status=201, tenant="globex")["id"]
    place.call("PATCH", f"/resources/{gina}", {"capacity": 6}, status=200, tenant="globex")
    set_weeks(place, anna, PART_TIME)
    run_check(place)
    assert capacity(place, anna) == 6
    assert Decimal(str(place.call("GET", f"/resources/{gina}", status=200, tenant="globex")["capacity"])) == 6

    def kept(tenant: str) -> dict[str, Decimal]:
        with place.scheduler.session(tenant, User(id=OWNER)) as session, session.read() as s:
            return {str(r.person_id): r.hours for r in s.scalars(select(PersonCapacityRow))}

    assert kept("acme") == {anna: 6}
    assert kept("globex") == {gina: 8}
    place.scheduler.delete_tenant("acme")
    assert kept("acme") == {}
    assert kept("globex") == {gina: 8}
