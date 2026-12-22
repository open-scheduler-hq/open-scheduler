"""Resource planning's declaration and activation (M10 spec §7, §1.4 items 2 and 5): its pages, roles and wizard; the
answers become teams, capacities and a first project; the sample organization's clients, projects with budgets, open
roles and allocations; adding it to an organization with Leave and people (Review Focus 5, the server half)."""

from collections.abc import Iterator
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from sqlalchemy import select

from open_scheduler.errors import ValidationFailed
from open_scheduler.storage import Database
from open_scheduler_products.directory import Basics, ensure_directory
from open_scheduler_products.models import PlanningClientRow, PlanningPlanRow, PlanningProjectRow
from open_scheduler_products.planning import planning_product

from .leave_helpers import activate_leave, linked, types_of
from .people_helpers import LOCATIONS, PEOPLE, Place, place_at
from .planning_helpers import API, PLANNING, Plan, activate_planning, run_check, working_week

NOW = datetime(2027, 3, 10, 8, tzinfo=UTC)


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db, NOW) as made:
        yield made


def test_declaration_names_its_pages_roles_and_wizard() -> None:
    product = planning_product()
    assert product.id == PLANNING
    assert [p.id for p in product.pages] == ["home", "mine", "projects", "reports", "settings"]
    assert {p.delivery["page"] for p in product.pages} == {
        "planning.home",
        "planning.mine",
        "planning.projects",
        "planning.reports",
        "planning.settings",
    }
    admin = ("booking_type.manage:project", "workspace.admin")
    assert {p.id: tuple(p.permissions) for p in product.pages}["reports"] == admin
    assert {p.id: tuple(p.permissions) for p in product.pages}["settings"] == admin
    assert [r.id for r in product.roles] == ["member", "planner"]
    planner = product.roles[1]
    assert tuple(planner.permissions) == ("booking_type.manage:project",)
    assert tuple(planner.organization_permissions) == ("products.people_manage_planning",)
    assert product.default_roles is not None and product.default_roles.invited == "member"
    assert product.default_roles.external is None
    assert [q.key for q in product.wizard] == ["teams", "first_project"]  # the hours are the location's
    assert product.uses_people


def test_answers_become_teams_and_a_first_project(place: Place) -> None:
    plan = activate_planning(place, {"teams": ["Platform", "Sales"], "first_project": "Apollo"})
    state = plan.state()
    assert state["hours_per_day"] == 8  # the first location's day: 09:00 to 17:00
    assert [p["name"] for p in state["projects"]] == ["Apollo"]
    assert state["projects"][0]["status"] == "active"
    person_type = place.call("GET", f"/resource-types/{plan.person_type}", status=200)
    assert float(person_type["default_capacity"]) == 8
    (team,) = [f for f in person_type["field_defs"] if f["key"] == "team"]
    assert {"Platform", "Sales"} <= {o["value"] for o in team["options"]}
    role_type = place.call("GET", f"/resource-types/{plan.role_type}", status=200)
    assert float(role_type["default_capacity"]) == 8
    assert role_type["calendar_id"] is not None  # the first location's week (M10 spec §7.1)
    assert state["open_roles_node_id"] is not None
    assert state["roles"] == [] and state["clients"] == []
    names = {n["label"] for n in place.call("GET", f"/workspaces/{plan.workspace}/nodes", status=200)}
    assert "Open roles" in names


def test_the_plans_day_is_the_first_locations_working_day(place: Place) -> None:
    """A person's working hours are their calendar's week (spec §4.3), which Planning never writes: a first location
    working 09:00 to 15:00 makes a six-hour day, the Person and Role types' default capacity, and the capacity of each
    person who had the old default; a person with hours of their own keeps them."""
    place.directory()
    working_week(place, "09:00", "15:00")
    anna = place.person("Anna")["id"]
    ben = place.person("Ben")["id"]
    place.call("PATCH", f"/resources/{ben}", {"capacity": 4}, status=200)
    plan = activate_planning(place, {"teams": []})
    assert plan.state()["hours_per_day"] == 6
    for kind in (plan.person_type, plan.role_type):
        assert float(place.call("GET", f"/resource-types/{kind}", status=200)["default_capacity"]) == 6
    capacity = {id: float(place.call("GET", f"/resources/{id}", status=200)["capacity"]) for id in (anna, ben)}
    assert capacity == {anna: 6, ben: 4}
    plan.role("Developer")
    assert [float(r["capacity"]) for r in plan.state()["roles"]] == [6]  # a role has no hours of its own


def test_an_hours_answer_is_no_question_any_more(place: Place) -> None:
    place.directory()
    with place.session() as session, pytest.raises(ValidationFailed) as caught:
        session.products.activate(PLANNING, {"hours_per_day": 6}, parameters={"time_zone": "Europe/Berlin"})
    assert [(i.code, i.path) for i in caught.value.issues] == [("value.unknown", ("answers", "hours_per_day"))]


def test_everyone_is_a_team_member_and_sees_the_plan(place: Place) -> None:
    plan = activate_planning(place)
    seen = plan.state(user="max")
    assert seen["can"] == {"plan": False, "roles": False, "reports": False}
    assert plan.state()["can"] == {"plan": True, "roles": True, "reports": True}
    assert plan.state()["workspace"]["week_start"] == 1  # Germany: Monday


def test_without_a_country_weeks_start_on_monday(place: Place) -> None:
    """An English organization whose first location has no public holidays: no country, so ISO weeks, as the core's
    utilization counts them, not the United States' Sunday weeks."""
    plan = activate_planning(place, time_zone="America/New_York")
    assert plan.state()["workspace"]["week_start"] == 1


def test_weeks_start_as_the_first_locations_country_starts_them(place: Place) -> None:
    with place.session() as session:
        ensure_directory(session, Basics(country="US", region=None, time_zone="America/New_York", language="de"))
    plan = activate_planning(place, time_zone="America/New_York")
    assert plan.state()["workspace"]["week_start"] == 7  # Sunday, in German too


def test_samples_make_clients_projects_budgets_open_roles_and_allocations(place: Place) -> None:
    plan = activate_planning(place, samples=True)
    state = plan.state()
    assert len(state["projects"]) == 3
    assert all(p["status"] == "active" for p in state["projects"])
    assert all(p["budget"] is not None for p in state["projects"])  # the samples' quotas, a budget's shape
    assert {c["name"] for c in state["clients"]}  # from the projects' categories
    assert {r["name"] for r in state["roles"]} == {"Developer", "Designer"}
    assert all(r["node_id"] is not None for r in state["roles"])
    window = {"workspace_id": plan.workspace, "from": "2026-12-01T00:00:00Z", "to": "2027-12-01T00:00:00Z"}
    assert place.call("GET", "/bookings", status=200, params={**window, "limit": 200})["items"]
    people = place.call("GET", PEOPLE, status=200)["items"]
    assert not {"Developer", "Designer"} & {p["name"] for p in people}  # roles aren't people


def _sample_budgets(plan: Plan) -> dict[str, tuple[Decimal, Decimal, dict[str, Decimal]]]:
    """Each sample project's budget `used`, its planned hours, and those per person or open role, by its name."""
    found: dict[str, tuple[Decimal, Decimal, dict[str, Decimal]]] = {}
    for project in plan.state()["projects"]:
        window = {"from": "2027-02-01", "to": "2027-06-01", "step": "month", "project": project["booking_type_id"]}
        hours = plan.call("GET", f"{API}/hours", status=200, params=window)
        quota = project["budget"]["quota_id"]
        (balance,) = plan.call("GET", f"/quotas/{quota}/balances", status=200)["items"]
        (own,) = hours["projects"]
        rows = {r["resource_id"]: sum((Decimal(str(h)) for h in r["hours"]), Decimal(0)) for r in hours["people"]}
        total = sum((Decimal(str(h)) for h in own["hours"]), Decimal(0))
        found[project["name"]] = (Decimal(str(balance["used"])), total, rows)
    return found


@pytest.mark.parametrize("people_first", [True, False], ids=["people_set_up_first", "people_set_up_by_planning"])
def test_the_samples_budgets_count_the_working_hours_of_people_and_open_roles(place: Place, people_first: bool) -> None:
    """The samples' allocations are counted against their budgets while the template is applied, before setup gives
    the Role type the first location's week (and, when Planning sets People up, the Person type too): each budget's
    `used` is still its people's and open roles' planned hours, and the open Developer works its location's days, not
    round the clock (April 1 to 28 2027: 20 weekdays, Easter falls in March, so 20 days of 8 hours)."""
    if people_first:
        plan = activate_planning(place, samples=True)
    else:  # given basics, Planning's setup sets People up itself, after the template made the Person type
        plan = activate_planning(place, samples=True, time_zone="Europe/Berlin")
    (first, *_) = place.call("GET", LOCATIONS, status=200)["items"]
    assert place.call("GET", f"/resource-types/{plan.role_type}", status=200)["calendar_id"] == first["id"]
    assert place.call("GET", f"/resource-types/{plan.person_type}", status=200)["calendar_id"] == first["id"]
    budgets = _sample_budgets(plan)
    assert set(budgets) == {"Website relaunch", "Mobile app", "Data migration"}
    for name, (used, total, rows) in budgets.items():
        assert used == total == sum(rows.values(), Decimal(0)), name
    developer = next(r["id"] for r in plan.state()["roles"] if r["name"] == "Developer")
    assert budgets["Data migration"][2][developer] == 160


def test_the_daily_check_gives_the_role_type_its_week_again_and_counts_its_budgets_again(place: Place) -> None:
    """A Role type without a calendar (cleared under Advanced) counts an open role's allocations round the clock: the
    daily check gives it the first location's week again and counts the budgets that count an open role's allocations
    again, from their first day, so they're their people's and open roles' planned hours once more."""
    plan = activate_planning(place, samples=True)
    right = _sample_budgets(plan)
    place.call("PATCH", f"/resource-types/{plan.role_type}", {"calendar_id": None}, status=200)
    for project in plan.state()["projects"]:
        place.call("POST", f"/quotas/{project['budget']['quota_id']}/recompute", status=200)
    assert _sample_budgets(plan)["Data migration"][0] > right["Data migration"][0]  # the Developer round the clock
    run_check(place)
    (first, *_) = place.call("GET", LOCATIONS, status=200)["items"]
    assert place.call("GET", f"/resource-types/{plan.role_type}", status=200)["calendar_id"] == first["id"]
    assert _sample_budgets(plan) == right
    for name, (used, total, rows) in right.items():
        assert used == total == sum(rows.values(), Decimal(0)), name
    run_check(place)  # nothing more to do: the calendar stays
    assert place.call("GET", f"/resource-types/{plan.role_type}", status=200)["calendar_id"] == first["id"]


def test_the_product_alone_has_no_samples(place: Place) -> None:
    plan = activate_planning(place)
    window = {"workspace_id": plan.workspace, "from": "2026-12-01T00:00:00Z", "to": "2027-12-01T00:00:00Z"}
    assert place.call("GET", "/bookings", status=200, params=window)["items"] == []
    with place.session() as session, session.read() as s:
        assert s.scalars(select(PlanningProjectRow)).all() == []
        assert s.scalars(select(PlanningClientRow)).all() == []
        assert len(s.scalars(select(PlanningPlanRow)).all()) == 1


def _available(plan: Plan, resource: str) -> float:
    """What the resource has available in the week of 5 April 2027, as the plan's utilization shows it."""
    params = {"from": "2027-04-04T22:00:00Z", "to": "2027-04-11T22:00:00Z", "step": "week"}
    found = plan.call("GET", f"/workspaces/{plan.workspace}/utilization", status=200, params=params)
    (row,) = [r for r in found["resources"] if r["resource_id"] == resource]
    return sum(float(v["available"]) for v in row["values"])


def test_planning_with_leave_and_people_places_them_and_leave_lowers_available(place: Place) -> None:
    """Review Focus 5, the server half: Planning added to an organization with Leave and people shows them by team,
    keeps open roles under their group, and an approved vacation lowers what a person has available on the plan."""
    leave = activate_leave(place)
    kind = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]
    teams = [{"value": "engineering", "label": "Engineering"}, {"value": "sales", "label": "Sales"}]
    defs = [{**d, "options": teams} if d["key"] == "team" else d for d in kind["field_defs"]]
    place.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": defs}, status=200)
    anna = linked(place, "Anna", "u-anna", team="engineering")["id"]
    people = [anna, *(place.person(f"Person {i}", team=("engineering", "sales")[i % 2])["id"] for i in range(29))]
    place.run_jobs()
    plan = activate_planning(place, {"teams": ["Engineering", "Sales", "Open roles"]})
    role = plan.role("Developer")
    olga = place.person("Olga", team="Open roles")["id"]  # a team of the group's name, with someone in it
    place.run_jobs()
    nodes = place.call("GET", f"/workspaces/{plan.workspace}/nodes", status=200)
    by_id = {n["id"]: n for n in nodes}
    placed = {n["resource_id"]: by_id[n["parent_id"]]["label"] for n in nodes if n["resource_id"] and n["parent_id"]}
    assert {placed[p] for p in people} == {"Engineering", "Sales"}
    group = plan.state()["open_roles_node_id"]
    assert by_id[group]["label"] == "Open roles"
    parents = {n["resource_id"]: n["parent_id"] for n in nodes if n["resource_id"]}
    assert parents[role] == group
    assert placed[olga] == "Open roles" and parents[olga] != group  # the team's own group
    before = _available(plan, anna)
    assert before > 0
    vacation = types_of(place, str(leave.workspace.id))["Vacation"]["id"]
    body = {
        "booking_type_id": vacation,
        "resources": [{"resource_id": anna}],
        "start": "2027-04-06T22:00:00Z",
        "end": "2027-04-08T22:00:00Z",
    }
    asked = place.call("POST", "/bookings", body, status=201, user="u-anna")
    if asked["status"] != "confirmed":
        while asked["status"] == "requested":
            asked = place.call("POST", f"/bookings/{asked['id']}/approve", {}, status=200)
    assert _available(plan, anna) < before
    place.run_jobs()
    after = place.call("GET", f"/workspaces/{plan.workspace}/nodes", status=200)
    moved = {n["resource_id"]: n["parent_id"] for n in after if n["resource_id"]}
    assert moved[role] == group  # People's sync never moves an open role, even with a team called "Open roles"
    assert moved[olga] == parents[olga]
