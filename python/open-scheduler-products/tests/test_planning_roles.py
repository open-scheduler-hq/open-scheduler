"""Planning's open roles (M10 spec §7.1, §3.15): added under "Open roles" by planners and by those who arrange
People's teams, renamed, removed (refused while allocations are to come, closed with only past ones); they work the
first location's week, so a budget counts their working hours; People's sync leaves them where they are."""

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import delete, event, select

from open_scheduler.storage import Database
from open_scheduler_products.models import PlanningPlanRow
from open_scheduler_products.sync import sync_trees

from .people_helpers import Place, place_at
from .planning_helpers import API, Plan, activate_planning

NOW = datetime(2027, 3, 10, 8, tzinfo=UTC)  # a Wednesday


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db, NOW) as made:
        yield made


@pytest.fixture
def plan(place: Place) -> Plan:
    return activate_planning(place)


def nodes(plan: Plan) -> list[Any]:
    return plan.call("GET", f"/workspaces/{plan.workspace}/nodes", status=200)


def allocate(plan: Plan, project: str, resource: str, start: str, end: str, amount: float = 4) -> Any:
    body = {
        "booking_type_id": project,
        "resources": [{"resource_id": resource, "amount": amount}],
        "start": start,
        "end": end,
    }
    return plan.call("POST", "/bookings", body, status=201, user="pia")


def test_a_planner_adds_renames_and_removes_an_open_role(plan: Plan, place: Place) -> None:
    made = plan.call("POST", f"{API}/roles", {"name": "Developer"}, status=201, user="pia")
    assert float(made["capacity"]) == 8 and made["active_until"] is None
    group = plan.state()["open_roles_node_id"]
    assert {n["resource_id"]: n["parent_id"] for n in nodes(plan)}[made["id"]] == group
    resource = place.call("GET", f"/resources/{made['id']}", status=200)
    location = place.call("GET", "/plugins/products/locations", status=200)["items"][0]
    assert resource["calendar_id"] == location["id"]  # the first location's week (M10 spec §7.1)
    changed = plan.call("PATCH", f"{API}/roles/{made['id']}", {"name": "Senior developer"}, status=200, user="pia")
    assert (changed["name"], float(changed["capacity"])) == ("Senior developer", 8)
    assert [r["name"] for r in plan.state("max")["roles"]] == ["Senior developer"]
    plan.call("DELETE", f"{API}/roles/{made['id']}", status=204, user="pia")
    place.call("GET", f"/resources/{made['id']}", status=404)
    assert made["id"] not in {n["resource_id"] for n in nodes(plan)}
    assert plan.state()["roles"] == []


def test_a_role_has_no_hours_of_its_own(plan: Plan) -> None:
    """A role works the plan's day, the Role type's default capacity: neither a new role nor a change takes hours."""
    refused = plan.call("POST", f"{API}/roles", {"name": "Developer", "capacity": 6}, status=422, user="pia")
    assert [e["path"] for e in refused["errors"]] == [["capacity"]]
    role = plan.role("Developer")
    plan.call("PATCH", f"{API}/roles/{role}", {"capacity": 6}, status=422, user="pia")


def test_a_role_with_allocations_to_come_stays(plan: Plan) -> None:
    apollo = plan.project("Apollo")
    role = plan.role("Developer")
    allocate(plan, apollo, role, "2027-04-04T22:00:00Z", "2027-04-06T22:00:00Z")
    allocate(plan, apollo, role, "2027-05-02T22:00:00Z", "2027-05-04T22:00:00Z")
    refused = plan.call("DELETE", f"{API}/roles/{role}", status=409, user="pia")
    assert refused["code"] == "products.role_in_use" and refused["params"] == {"allocations": 2}


def test_a_role_with_only_past_allocations_is_closed(plan: Plan, place: Place) -> None:
    apollo = plan.project("Apollo")
    role = plan.role("Developer")
    allocate(plan, apollo, role, "2027-03-01T23:00:00Z", "2027-03-03T23:00:00Z")
    plan.call("DELETE", f"{API}/roles/{role}", status=204, user="pia")
    kept = place.call("GET", f"/resources/{role}", status=200)
    assert kept["active_until"] == "2027-03-10"
    (seen,) = plan.state()["roles"]
    assert (seen["id"], seen["active_until"]) == (role, "2027-03-10")
    assert role in {n["resource_id"] for n in nodes(plan)}


def test_the_group_is_made_again_when_an_admin_removed_it(plan: Plan, place: Place) -> None:
    group = plan.state()["open_roles_node_id"]
    place.call("DELETE", f"/nodes/{group}", status=204)
    assert plan.state()["open_roles_node_id"] is None
    role = plan.role("Developer")
    again = plan.state()["open_roles_node_id"]
    assert again is not None and again != group
    assert {n["resource_id"]: n["parent_id"] for n in nodes(plan)}[role] == again


def test_the_group_made_again_is_never_a_teams_group(place: Place) -> None:
    """After an admin removes the "Open roles" group, a new role gets a new group, never a team's group that has the
    label (a team called "Open roles")."""
    plan = activate_planning(place, {"teams": ["Open roles"]})
    olga = plan.person("Olga", team="Open roles")
    group = plan.state()["open_roles_node_id"]
    teams = {n["resource_id"]: n["parent_id"] for n in nodes(plan)}[olga]
    assert teams != group
    place.call("DELETE", f"/nodes/{group}", status=204)
    role = plan.role("Developer")
    again = plan.state()["open_roles_node_id"]
    assert again not in (None, group, teams)
    parents = {n["resource_id"]: n["parent_id"] for n in nodes(plan)}
    assert (parents[role], parents[olga]) == (again, teams)


def test_reading_the_plan_writes_nothing(plan: Plan, place: Place, db: Database) -> None:
    """The plan read without its row (gone with a database edit): no group, and no row made by a read (a read that
    writes takes SQLite's write lock)."""
    with place.session() as session, session.write() as s:
        s.execute(delete(PlanningPlanRow))
    said: list[str] = []

    def heard(*args: Any) -> None:
        statement = " ".join(str(args[2]).split()[:3]).upper()
        if statement.startswith(("INSERT", "UPDATE", "DELETE")):
            said.append(statement)

    event.listen(db.engine, "before_cursor_execute", heard)
    try:
        state = plan.state("max")
    finally:
        event.remove(db.engine, "before_cursor_execute", heard)
    assert state["open_roles_node_id"] is None and state["hours_per_day"] == 8
    assert said == []
    with place.session() as session, session.read() as s:
        assert s.scalars(select(PlanningPlanRow)).all() == []


def test_who_arranges_peoples_teams_arranges_open_roles_but_does_not_plan(plan: Plan, place: Place) -> None:
    place.grant("teams", "products.people_manage_planning")
    plan.place.hooks.known.add("teams")
    role = plan.role("Developer", user="teams")
    plan.call("PATCH", f"{API}/roles/{role}", {"name": "Designer"}, status=200, user="teams")
    plan.call("POST", f"{API}/projects", {"name": "Apollo", "status": "active"}, status=403, user="teams")
    assert plan.state("teams")["can"] == {"plan": False, "roles": True, "reports": False}


def test_a_budget_counts_a_roles_working_hours(plan: Plan) -> None:
    """A role works the first location's week: 8 hours a day, Monday to Friday, is 40 hours a week against the budget,
    not 120."""
    apollo = plan.project("Apollo", budget_hours=200)
    role = plan.role("Developer")
    allocate(plan, apollo, role, "2027-04-04T22:00:00Z", "2027-04-11T22:00:00Z", amount=8)  # Mon 5 – Sun 11 April
    budget = plan.state()["projects"][0]["budget"]["quota_id"]
    (balance,) = plan.call("GET", f"/quotas/{budget}/balances", status=200)["items"]
    assert float(balance["used"]) == 40


def test_unknown_roles_are_404(plan: Plan) -> None:
    anna = plan.person("Anna")
    for target in (anna, plan.prototype):
        missing = plan.call("PATCH", f"{API}/roles/{target}", {"name": "X"}, status=404, user="pia")
        assert missing["code"] == "products.not_a_role"
    plan.call("DELETE", f"{API}/roles/{anna}", status=404, user="pia")


def test_sync_leaves_open_roles_under_their_group_even_with_a_team_of_its_name(place: Place) -> None:
    """People's sync never adopts the "Open roles" group as a team's, even when a team has its label."""
    plan = activate_planning(place, {"teams": ["Engineering", "Open roles"]})
    role = plan.role("Developer")
    group = plan.state()["open_roles_node_id"]
    anna = plan.person("Anna", team="Open roles")
    with place.session() as session:
        sync_trees(session, None)
    place.run_jobs()
    parents = {n["resource_id"]: n["parent_id"] for n in nodes(plan)}
    assert parents[role] == group
    assert parents[anna] is not None and parents[anna] != group
    assert [r["name"] for r in plan.state()["roles"]] == ["Developer"]
