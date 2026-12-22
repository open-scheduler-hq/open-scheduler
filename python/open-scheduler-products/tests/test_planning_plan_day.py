"""The plan's working day follows the first location's (M10 spec §7.1, §7.2): an open role works the first location's
week and has no hours of its own, so when that week changes (People's Locations, or a week dated later whose first
day arrives, which the daily check catches), the plan's hours a day, the Person and Role types' default capacity and
every open role's capacity become its new working day, and the budgets counting an open role's allocations are
counted again from today, so a project's figures still add up to its budget's `used` while the days already counted
keep their hours. Another location's week touches no open role; without Planning nothing changes."""

from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.engine.localtime import at, zone
from open_scheduler.storage import Database
from open_scheduler_products.models import PlanningPlanRow
from open_scheduler_products.planning.capacity import follow_plan_day

from .leave_helpers import activate_leave
from .people_helpers import LOCATIONS, PEOPLE, Place, place_at
from .planning_helpers import API, Plan, activate_planning, run_check

NOW = datetime(2027, 3, 10, 8, tzinfo=UTC)  # a Wednesday; Bavaria's next public holiday is Good Friday, March 26
BERLIN = zone("Europe/Berlin")
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri")


def week(start: str, end: str, days: tuple[str, ...] = WEEKDAYS, *, valid_from: str | None = None) -> dict[str, Any]:
    return {"from": valid_from, "days": {day: [{"start": start, "end": end}] for day in days}}


def short_fridays(*, valid_from: str | None = None) -> dict[str, Any]:
    """Six-hour days Monday to Thursday and a four-hour Friday: a six-hour working day."""
    made = week("09:00", "15:00", WEEKDAYS[:4], valid_from=valid_from)
    made["days"]["fri"] = [{"start": "09:00", "end": "13:00"}]
    return made


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db, NOW) as made:
        yield made


def day(text: str) -> str:
    """A day of the plan (Berlin) as the UTC time its midnight is."""
    return at(date.fromisoformat(text), 0, BERLIN).isoformat().replace("+00:00", "Z")


def capacity(place: Place, resource: str) -> Decimal:
    return Decimal(str(place.call("GET", f"/resources/{resource}", status=200)["capacity"]))


def default_capacity(place: Place, kind: str) -> Decimal:
    return Decimal(str(place.call("GET", f"/resource-types/{kind}", status=200)["default_capacity"]))


def first_location(place: Place) -> str:
    return str(place.call("GET", LOCATIONS, status=200)["items"][0]["id"])


def allocate(plan: Plan, project: str, resource: str, first: str, last: str, amount: float) -> None:
    body = {
        "booking_type_id": project,
        "resources": [{"resource_id": resource, "amount": amount}],
        "start": day(first),
        "end": day(last),
    }
    plan.call("POST", "/bookings", body, status=201, user="pia")


def used(plan: Plan, project: str) -> Decimal:
    (budget,) = [p["budget"] for p in plan.state()["projects"] if p["booking_type_id"] == project]
    balance = plan.call("GET", f"/quotas/{budget['quota_id']}/balances", status=200)["items"][0]
    return Decimal(str(balance["used"]))


def planned(plan: Plan, project: str, first: str, last: str) -> tuple[Decimal, Decimal]:
    """The project's planned hours in `[first, last)` (its budget's stored usage) and the sum of its rows per person
    or open role (counted with today's calendars and capacities)."""
    found = plan.call("GET", f"{API}/hours", status=200, params={"from": first, "to": last, "project": project})
    (mine,) = [p for p in found["projects"] if p["project_id"] == project]
    rows = sum((Decimal(str(h)) for p in found["people"] for h in p["hours"]), Decimal(0))
    return sum((Decimal(str(h)) for h in mine["hours"]), Decimal(0)), rows


def plans_day(plan: Plan) -> Decimal:
    return Decimal(str(plan.state()["hours_per_day"]))


def test_the_first_locations_week_moves_the_plans_day_and_its_open_roles(place: Place) -> None:
    """Apollo is staffed by an open Developer alone, 3 h a day from March 1 to 19. On March 10 the first location goes
    from eight-hour days to six (and a four-hour Friday): the plan's day, both types' default and the role's hours
    become 6, and Apollo's budget counts today and later again (3 of 6 is half a day: 3 h, 2 h on a Friday), as the
    project's rows do, while the seven days before today keep the 3 h they were counted at."""
    plan = activate_planning(place)
    apollo = plan.project("Apollo", budget_hours=500)
    developer = plan.role("Developer")
    allocate(plan, apollo, developer, "2027-03-01", "2027-03-20", 3)
    assert used(plan, apollo) == 45  # fifteen days of 3 h
    assert planned(plan, apollo, "2027-03-10", "2027-03-22") == (24, 24)
    place.call("PATCH", f"{LOCATIONS}/{first_location(place)}", {"weeks": [short_fridays()]}, status=200)
    assert plans_day(plan) == 6
    assert capacity(place, developer) == 6
    assert [Decimal(str(r["capacity"])) for r in plan.state()["roles"]] == [6]
    assert default_capacity(place, plan.role_type) == 6
    assert default_capacity(place, plan.person_type) == 6
    assert planned(plan, apollo, "2027-03-10", "2027-03-22") == (22, 22)  # Wed 3, Thu 3, Fri 2, 4 × 3, Fri 2
    assert used(plan, apollo) == 21 + 22  # March 1 to 9 as counted: seven days of 3 h
    assert plan.role("Designer") and {Decimal(str(r["capacity"])) for r in plan.state()["roles"]} == {6}


def test_people_who_follow_follow_and_hours_an_admin_set_stay(place: Place) -> None:
    """With the first location's new day, Anna (who follows it) works 6; Ben, whose 5 h an admin set, keeps them;
    Cara, in Hamburg, keeps Hamburg's 7; a person added afterwards works 6. The daily check changes none of it."""
    plan = activate_planning(place)
    hamburg = place.call(
        "POST",
        LOCATIONS,
        {"name": "Hamburg", "time_zone": "Europe/Berlin", "weeks": [week("08:00", "15:00")]},
        status=201,
    )["id"]
    anna, ben = plan.person("Anna"), plan.person("Ben")
    cara = plan.person("Cara", location=hamburg)
    place.call("PATCH", f"/resources/{ben}", {"capacity": 5}, status=200)
    place.call("PATCH", f"{LOCATIONS}/{first_location(place)}", {"weeks": [week("09:00", "15:00")]}, status=200)
    hours = {name: capacity(place, id) for name, id in (("Anna", anna), ("Ben", ben), ("Cara", cara))}
    assert hours == {"Anna": 6, "Ben": 5, "Cara": 7}
    run_check(place)
    hours = {name: capacity(place, id) for name, id in (("Anna", anna), ("Ben", ben), ("Cara", cara))}
    assert hours == {"Anna": 6, "Ben": 5, "Cara": 7}
    assert plan.call("GET", f"{PEOPLE}/{plan.person('Dora')}", status=200)["hours_per_day"] == 6


def test_a_week_dated_later_moves_the_plan_on_its_first_day(db: Database) -> None:
    """The first location works eight-hour days, and from April 1 six (with a four-hour Friday). The daily check on
    April 1 moves the plan's day and the open role's hours to 6 and counts Apollo's budget again from that day: April's
    days are the role's planned hours, March's keep the 3 h a day they were counted at."""
    now = [NOW]
    clock: Callable[[], datetime] = lambda: now[0]  # noqa: E731
    with place_at(db, clock=clock) as place:
        plan = activate_planning(place)
        later = [week("09:00", "17:00"), short_fridays(valid_from="2027-04-01")]
        place.call("PATCH", f"{LOCATIONS}/{first_location(place)}", {"weeks": later}, status=200)
        assert plans_day(plan) == 8  # the week in force today
        apollo = plan.project("Apollo", budget_hours=500)
        developer = plan.role("Developer")
        allocate(plan, apollo, developer, "2027-03-15", "2027-03-20", 3)  # five eight-hour days in March
        allocate(plan, apollo, developer, "2027-04-05", "2027-04-10", 3)  # Monday to Friday in April
        assert used(plan, apollo) == 15 + Decimal("10.5")  # 3 of 8 of April's days: 4 × 2.25 and 1.5 on Friday
        now[0] = datetime(2027, 4, 1, 8, tzinfo=UTC)
        run_check(place)
        assert plans_day(plan) == 6
        assert capacity(place, developer) == 6
        assert (default_capacity(place, plan.role_type), default_capacity(place, plan.person_type)) == (6, 6)
        assert planned(plan, apollo, "2027-04-05", "2027-04-12") == (14, 14)  # 4 × 3 and 2 on Friday
        assert used(plan, apollo) == 15 + 14
        run_check(place)  # nothing more to do
        assert (plans_day(plan), used(plan, apollo)) == (6, 29)


def test_a_new_week_with_the_same_day_counts_the_open_roles_budgets_again(place: Place) -> None:
    """The first location stops working Fridays: its working day stays 8 h, and Apollo's open Developer, 4 h a day,
    has four days a week from today on, which its budget counts."""
    plan = activate_planning(place)
    apollo = plan.project("Apollo", budget_hours=500)
    developer = plan.role("Developer")
    allocate(plan, apollo, developer, "2027-03-15", "2027-03-20", 4)
    assert used(plan, apollo) == 20
    body = {"weeks": [week("09:00", "17:00", WEEKDAYS[:4])]}
    place.call("PATCH", f"{LOCATIONS}/{first_location(place)}", body, status=200)
    assert (plans_day(plan), capacity(place, developer)) == (8, 8)
    assert planned(plan, apollo, "2027-03-15", "2027-03-22") == (16, 16)
    assert used(plan, apollo) == 16


def test_deleting_the_first_location_moves_the_plan_to_the_next(place: Place) -> None:
    """The first location can go while nobody works there: Hamburg, next in the list, becomes the first, and the Role
    type and the open roles work its week; the plan's day becomes Hamburg's 6 h, and Apollo's budget counts the
    Developer's days from today at it."""
    plan = activate_planning(place)
    body = {"name": "Hamburg", "time_zone": "Europe/Berlin", "weeks": [short_fridays()]}
    hamburg = place.call("POST", LOCATIONS, body, status=201)["id"]
    apollo = plan.project("Apollo", budget_hours=500)
    developer = plan.role("Developer")
    allocate(plan, apollo, developer, "2027-03-15", "2027-03-20", 3)
    place.call("DELETE", f"{LOCATIONS}/{first_location(place)}", status=204)
    assert first_location(place) == hamburg
    assert place.call("GET", f"/resource-types/{plan.role_type}", status=200)["calendar_id"] == hamburg
    assert place.call("GET", f"/resources/{developer}", status=200)["calendar_id"] == hamburg
    assert (plans_day(plan), capacity(place, developer)) == (6, 6)
    assert planned(plan, apollo, "2027-03-15", "2027-03-22") == (14, 14)  # 4 × 3 and 2 on Friday
    assert used(plan, apollo) == 14
    added = plan.role("Designer")
    assert place.call("GET", f"/resources/{added}", status=200)["calendar_id"] == hamburg


def hamburg(place: Place, **more: Any) -> str:
    """A location working 09:00 to 17:00 Monday to Friday, without public holidays unless `more` names a country."""
    body = {"name": "Hamburg", "time_zone": "Europe/Berlin", "weeks": [week("09:00", "17:00")], **more}
    return str(place.call("POST", LOCATIONS, body, status=201)["id"])


def off(*days: str) -> dict[str, Any]:
    return {"days_off": [{"start_date": d, "end_date": d, "name": "Closed"} for d in days]}


def test_a_day_off_at_a_persons_location_takes_its_hours_off_the_budget_from_today(place: Place) -> None:
    """Anna works in Hamburg, 4 h a day on Apollo from March 8 to 19. Hamburg closes on March 8 (past) and March 17:
    the budget counts March 17 no more, while March 8 keeps the 4 h it was counted at."""
    plan = activate_planning(place)
    where = hamburg(place)
    anna = plan.person("Anna", location=where)
    apollo = plan.project("Apollo", budget_hours=500)
    allocate(plan, apollo, anna, "2027-03-08", "2027-03-20", 4)
    assert used(plan, apollo) == 40
    place.call("PATCH", f"{LOCATIONS}/{where}", off("2027-03-08", "2027-03-17"), status=200)
    assert planned(plan, apollo, "2027-03-10", "2027-03-22") == (28, 28)  # eight days to come, one of them closed
    assert used(plan, apollo) == 8 + 28
    assert capacity(place, anna) == 8


def test_a_country_given_to_a_persons_location_takes_its_holidays_off_the_budget(place: Place) -> None:
    """Hamburg gets Germany's public holidays: Good Friday, March 26, is no working day any more."""
    plan = activate_planning(place)
    where = hamburg(place)
    anna = plan.person("Anna", location=where)
    apollo = plan.project("Apollo", budget_hours=500)
    allocate(plan, apollo, anna, "2027-03-22", "2027-03-27", 4)
    assert used(plan, apollo) == 20
    place.call("PATCH", f"{LOCATIONS}/{where}", {"country": "DE", "region": "HH"}, status=200)
    assert planned(plan, apollo, "2027-03-22", "2027-03-29") == (16, 16)
    assert used(plan, apollo) == 16


def test_a_day_off_at_the_first_location_takes_its_hours_off_an_open_roles_budget(place: Place) -> None:
    plan = activate_planning(place)
    apollo = plan.project("Apollo", budget_hours=500)
    developer = plan.role("Developer")
    allocate(plan, apollo, developer, "2027-03-15", "2027-03-20", 3)
    assert used(plan, apollo) == 15
    place.call("PATCH", f"{LOCATIONS}/{first_location(place)}", off("2027-03-17"), status=200)
    assert planned(plan, apollo, "2027-03-15", "2027-03-22") == (12, 12)
    assert used(plan, apollo) == 12
    assert (plans_day(plan), capacity(place, developer)) == (8, 8)


def test_a_day_off_at_another_location_leaves_the_open_roles_budget(place: Place) -> None:
    plan = activate_planning(place)
    where = hamburg(place)
    apollo = plan.project("Apollo", budget_hours=500)
    developer = plan.role("Developer")
    allocate(plan, apollo, developer, "2027-03-15", "2027-03-20", 3)
    place.call("PATCH", f"{LOCATIONS}/{where}", off("2027-03-17"), status=200)
    assert planned(plan, apollo, "2027-03-15", "2027-03-22") == (15, 15)
    assert used(plan, apollo) == 15
    assert (plans_day(plan), capacity(place, developer)) == (8, 8)


def test_another_locations_week_leaves_the_plan_and_its_open_roles(place: Place) -> None:
    plan = activate_planning(place)
    developer = plan.role("Developer")
    body = {"name": "Hamburg", "time_zone": "Europe/Berlin", "weeks": [week("09:00", "17:00")]}
    hamburg = place.call("POST", LOCATIONS, body, status=201)["id"]
    place.call("PATCH", f"{LOCATIONS}/{hamburg}", {"weeks": [week("09:00", "15:00")]}, status=200)
    assert plans_day(plan) == 8
    assert capacity(place, developer) == 8
    assert (default_capacity(place, plan.role_type), default_capacity(place, plan.person_type)) == (8, 8)
    run_check(place)
    assert (plans_day(plan), capacity(place, developer)) == (8, 8)


def test_without_planning_nothing_changes(place: Place) -> None:
    """Leave alone: the first location's new week changes no type's default capacity, and the plan's day isn't
    followed (there is none)."""
    activate_leave(place)
    anna = place.person("Anna")["id"]
    kind = place.call("GET", f"/resources/{anna}", status=200)["resource_type_id"]
    before = (capacity(place, anna), default_capacity(place, kind))
    place.call("PATCH", f"{LOCATIONS}/{first_location(place)}", {"weeks": [week("09:00", "15:00")]}, status=200)
    run_check(place)
    assert (capacity(place, anna), default_capacity(place, kind)) == before
    with place.session() as session:
        assert follow_plan_day(session) is False
        with session.read() as s:
            assert list(s.scalars(select(PlanningPlanRow))) == []
