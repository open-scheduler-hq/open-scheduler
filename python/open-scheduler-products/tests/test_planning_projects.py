"""Planning's projects, clients and settings (M10 spec §7.1, §7.3; §1.4 items 5 and 8; Review Focus 4): a planner
without admin rights runs projects, clients, budgets and the default allocation, and nothing else; a team member
writes nothing and books nothing."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import delete, select, update

from open_scheduler.storage import Database
from open_scheduler.storage.models import BookingType
from open_scheduler_products.models import PlanningProjectRow

from .people_helpers import PEOPLE, Place, place_at
from .planning_helpers import API, Plan, activate_planning, run_check

NOW = datetime(2027, 3, 10, 8, tzinfo=UTC)


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db, NOW) as made:
        yield made


@pytest.fixture
def plan(place: Place) -> Plan:
    return activate_planning(place)


def project_of(plan: Plan, booking_type_id: str, user: str = "pia") -> Any:
    (found,) = [p for p in plan.state(user)["projects"] if p["booking_type_id"] == booking_type_id]
    return found


def quota(plan: Plan, quota_id: str) -> Any:
    return plan.call("GET", f"/quotas/{quota_id}", status=200)


def test_a_planner_makes_a_project_with_a_client_and_a_budget(plan: Plan) -> None:
    """§1.4 item 5."""
    acme = plan.client("Acme")
    body = {
        "name": "Website relaunch",
        "client_id": acme,
        "status": "tentative",
        "budget_hours": 200,
        "start": "2027-04-01",
        "end": "2027-09-30",
    }
    made = plan.call("POST", f"{API}/projects", body, status=201, user="pia")
    assert (made["name"], made["client_id"], made["status"]) == ("Website relaunch", acme, "tentative")
    assert (made["start"], made["end"]) == ("2027-04-01", "2027-09-30")
    assert made["color"] == "#0ea5e9"  # the client's
    assert made["budget"] is not None and float(made["budget"]["hours"]) == 200
    kind = plan.call("GET", f"/booking-types/{made['booking_type_id']}", status=200)
    assert (kind["kind"], kind["prototype"], kind["category"]) == ("project", False, "Acme")
    budget = quota(plan, made["budget"]["quota_id"])
    assert budget["booking_type_ids"] == [made["booking_type_id"]] and not budget["prototype"]
    assert budget["name"] == "Website relaunch"


def test_renaming_a_client_renames_its_projects_category(plan: Plan) -> None:
    acme = plan.client("Acme")
    apollo = plan.project("Apollo", client_id=acme)
    plan.call("PATCH", f"{API}/clients/{acme}", {"name": "Acme Corp"}, status=200, user="pia")
    assert plan.call("GET", f"/booking-types/{apollo}", status=200)["category"] == "Acme Corp"
    plan.call("DELETE", f"{API}/clients/{acme}", status=204, user="pia")
    assert plan.call("GET", f"/booking-types/{apollo}", status=200)["category"] is None
    assert project_of(plan, apollo)["client_id"] is None


def test_names_are_unique_ignoring_case(plan: Plan) -> None:
    plan.client("Acme")
    taken = plan.call("POST", f"{API}/clients", {"name": " acme ", "color": "#111111"}, status=409, user="pia")
    assert taken["code"] == "products.client_name_taken"
    plan.project("Apollo")
    again = plan.call("POST", f"{API}/projects", {"name": "APOLLO", "status": "active"}, status=409, user="pia")
    assert again["code"] == "products.project_name_taken"
    zeus = plan.project("Zeus")
    renamed = plan.call("PATCH", f"{API}/projects/{zeus}", {"name": "apollo"}, status=409, user="pia")
    assert renamed["code"] == "products.project_name_taken"


def test_projects_clients_and_open_roles_come_by_name_whatever_its_case_and_accents(plan: Plan) -> None:
    for name in ("Zebra", "Ökobau", "optik", "Office"):
        plan.client(name)
        plan.project(name)
        plan.role(name)
    state = plan.state()
    for part in ("clients", "projects", "roles"):
        assert [item["name"] for item in state[part]] == ["Office", "Ökobau", "optik", "Zebra"], part


def test_a_planner_changes_and_archives_a_project_and_its_budget(plan: Plan) -> None:
    apollo = plan.project("Apollo", budget_hours=100)
    changed = plan.call(
        "PATCH",
        f"{API}/projects/{apollo}",
        {"name": "Apollo 2", "budget_hours": 150, "status": "done"},
        status=200,
        user="pia",
    )
    assert (changed["name"], changed["status"], float(changed["budget"]["hours"])) == ("Apollo 2", "done", 150)
    assert quota(plan, changed["budget"]["quota_id"])["name"] == "Apollo 2"  # the budget follows the name
    archived = plan.call("PATCH", f"{API}/projects/{apollo}", {"archived": True}, status=200, user="pia")
    assert archived["archived"] is True
    gone = plan.call("PATCH", f"{API}/projects/{apollo}", {"budget_hours": None}, status=200, user="pia")
    assert gone["budget"] is None
    late = plan.call(
        "PATCH", f"{API}/projects/{apollo}", {"start": "2027-05-01", "end": "2027-04-01"}, status=422, user="pia"
    )
    assert late["errors"][0]["path"] == ["end"]


def test_an_admins_quota_on_a_project_is_not_its_budget(plan: Plan, place: Place) -> None:
    """A quota an admin adds under Advanced that counts the project alone ("20 hours a week each") isn't its budget:
    the plan doesn't show it, removing the budget leaves it, and a rename doesn't rename it."""
    apollo = plan.project("Apollo")
    weekly = {
        "workspace_id": plan.workspace,
        "name": "20 h a week each",
        "booking_type_ids": [apollo],
        "unit": "working_hours",
        "per": "resource",
        "period": "week",
        "allowance": 20,
        "weight": "share",
        "on_exceed": "warn",
    }
    theirs = place.call("POST", "/quotas", weekly, status=201)["id"]
    place.run_jobs()
    assert project_of(plan, apollo)["budget"] is None
    gone = plan.call("PATCH", f"{API}/projects/{apollo}", {"budget_hours": None}, status=200, user="pia")
    assert gone["budget"] is None
    assert quota(plan, theirs)["name"] == "20 h a week each"
    made = plan.call("PATCH", f"{API}/projects/{apollo}", {"budget_hours": 100}, status=200, user="pia")
    assert made["budget"]["quota_id"] != theirs
    plan.call("PATCH", f"{API}/projects/{apollo}", {"name": "Apollo 2"}, status=200, user="pia")
    assert quota(plan, theirs)["name"] == "20 h a week each"
    assert quota(plan, made["budget"]["quota_id"])["name"] == "Apollo 2"
    plan.call("PATCH", f"{API}/projects/{apollo}", {"budget_hours": None}, status=200, user="pia")
    plan.call("GET", f"/quotas/{made['budget']['quota_id']}", status=404)
    assert quota(plan, theirs)["allowance"] is not None  # still there


def test_a_project_tells_its_default_allocation(plan: Plan) -> None:
    """The allocation dialog starts from the chosen project's hours a day."""
    apollo = plan.project("Apollo")
    assert project_of(plan, apollo)["default_amount"] == 4  # the template's
    plan.call("PUT", f"{API}/settings", {"default_allocation": 6}, status=200, user="pia")
    zeus = plan.project("Zeus")
    assert (project_of(plan, apollo)["default_amount"], project_of(plan, zeus)["default_amount"]) == (4, 6)
    renamed = plan.call("PATCH", f"{API}/projects/{zeus}", {"name": "Zeus 2"}, status=200, user="pia")
    assert renamed["default_amount"] == 6


def test_the_prototype_and_other_ids_are_no_project(plan: Plan) -> None:
    missing = plan.call("PATCH", f"{API}/projects/{plan.prototype}", {"name": "X"}, status=404, user="pia")
    assert missing["code"] == "products.not_a_project"


def test_the_default_allocation_sets_only_the_prototype(plan: Plan) -> None:
    apollo = plan.project("Apollo")
    before = plan.call("GET", f"/booking-types/{apollo}", status=200)["default_amount"]
    state = plan.call("PUT", f"{API}/settings", {"default_allocation": 6}, status=200, user="pia")
    assert float(state["default_allocation"]) == 6
    assert plan.call("GET", f"/booking-types/{apollo}", status=200)["default_amount"] == before
    zeus = plan.project("Zeus")
    assert float(plan.call("GET", f"/booking-types/{zeus}", status=200)["default_amount"]) == 6
    plan.call("PUT", f"{API}/settings", {"default_allocation": 30}, status=422, user="pia")


def test_a_project_made_under_advanced_gets_a_row_and_its_category_a_client(plan: Plan, place: Place) -> None:
    body = {"name": "Hermes", "category": "Globex"}
    made = place.call("POST", f"/booking-types/{plan.prototype}/copy", body, status=201)
    place.run_jobs()
    found = project_of(plan, made["id"])
    assert found["status"] == "active"
    clients = {c["name"]: c["id"] for c in plan.state()["clients"]}
    assert found["client_id"] == clients["Globex"]


def test_an_adopted_project_takes_its_clients_name(plan: Plan, place: Place) -> None:
    """The client is authoritative: a project made under Advanced with the category "ACME" joins the client "Acme"
    and its category becomes "Acme"."""
    acme = plan.client("Acme")
    body = {"name": "Hermes", "category": "ACME"}
    made = place.call("POST", f"/booking-types/{plan.prototype}/copy", body, status=201)
    place.run_jobs()
    assert project_of(plan, made["id"])["client_id"] == acme
    assert place.call("GET", f"/booking-types/{made['id']}", status=200)["category"] == "Acme"
    assert [c["name"] for c in plan.state()["clients"]] == ["Acme"]


def test_a_retyped_booking_type_is_adopted(plan: Plan, place: Place) -> None:
    body = {"workspace_id": plan.workspace, "name": "Hermes", "category": "Globex"}
    made = place.call("POST", "/booking-types", body, status=201)
    place.run_jobs()
    assert plan.state()["clients"] == []  # not a project yet
    place.call("PATCH", f"/booking-types/{made['id']}", {"kind": "project"}, status=200)
    place.run_jobs()
    clients = {c["name"]: c["id"] for c in plan.state()["clients"]}
    assert project_of(plan, made["id"])["client_id"] == clients["Globex"]
    with place.session() as session, session.read() as s:
        assert s.scalars(select(PlanningProjectRow.booking_type_id)).all() == [uuid.UUID(made["id"])]


def test_the_nightly_check_adopts_what_an_event_missed(plan: Plan, place: Place) -> None:
    """A project whose row is missing gets it, with its budget (a quota of the budget's shape, counting it alone);
    a project whose category drifted from its client's name gets the name back."""
    acme = plan.client("Acme")
    apollo = plan.project("Apollo", client_id=acme)
    hermes = plan.project("Hermes", budget_hours=50)
    budget = project_of(plan, hermes)["budget"]["quota_id"]
    with place.session() as session, session.write() as s:  # as a database edit or an older version may leave it
        s.execute(delete(PlanningProjectRow).where(PlanningProjectRow.booking_type_id == uuid.UUID(hermes)))
        s.execute(update(BookingType).where(BookingType.id == uuid.UUID(apollo)).values(category="ACME corp"))
    assert project_of(plan, hermes)["budget"] is None
    run_check(place)
    assert project_of(plan, hermes)["budget"] == {"quota_id": budget, "hours": 50}
    assert place.call("GET", f"/booking-types/{apollo}", status=200)["category"] == "Acme"
    assert project_of(plan, apollo)["client_id"] == acme


def test_a_projects_row_goes_with_its_booking_type(plan: Plan, place: Place) -> None:
    apollo = plan.project("Apollo")
    place.call("DELETE", f"/booking-types/{apollo}", status=204)  # the tenant admin, under Advanced
    place.run_jobs()
    with place.session() as session, session.read() as s:
        assert s.scalars(select(PlanningProjectRow)).all() == []
    assert plan.state()["projects"] == []


def _allocate(plan: Plan, project: str, resource: str, user: str, status: int) -> Any:
    body = {
        "booking_type_id": project,
        "resources": [{"resource_id": resource, "amount": 4}],
        "start": "2027-04-04T22:00:00Z",
        "end": "2027-04-06T22:00:00Z",
    }
    return plan.call("POST", "/bookings", body, status=status, user=user)


def test_a_planner_does_every_planner_thing_and_nothing_else(plan: Plan, place: Place) -> None:
    """Review Focus 4: allocate, open roles, clients, projects, settings; no Advanced, no deleting a project, no
    people's working hours."""
    anna = plan.person("Anna")
    apollo = plan.project("Apollo", budget_hours=40)
    role = plan.role("Developer")
    _allocate(plan, apollo, anna, "pia", 201)
    _allocate(plan, apollo, role, "pia", 201)
    plan.call("PUT", f"{API}/settings", {"default_allocation": 4}, status=200, user="pia")
    plan.call("DELETE", f"/booking-types/{apollo}", status=403, user="pia")
    plan.call("POST", "/resource-types", {"name": "Thing"}, status=403, user="pia")
    plan.call("PATCH", f"/booking-types/{plan.prototype}", {"name": "Mine"}, status=403, user="pia")
    plan.call("PATCH", f"/workspaces/{plan.workspace}", {"name": "Mine"}, status=403, user="pia")
    plan.call("PUT", f"{PEOPLE}/{anna}/weeks", {"weeks": []}, status=403, user="pia")


def test_a_planner_of_the_plan_alone_plans_but_does_not_arrange_teams(plan: Plan, place: Place) -> None:
    """The Planner role's workspace part alone: projects, clients, budgets (removing one too) and open roles; People's
    Team field is the organization part's (`products.people_manage_planning`)."""
    plan.enlist("pat", "planner", organization=False)
    anna = plan.person("Anna")
    acme = plan.client("Acme", user="pat")
    apollo = plan.project("Apollo", user="pat", client_id=acme, budget_hours=40)
    plan.call("PATCH", f"{API}/clients/{acme}", {"name": "Acme Corp"}, status=200, user="pat")
    gone = plan.call("PATCH", f"{API}/projects/{apollo}", {"budget_hours": None}, status=200, user="pat")
    assert gone["budget"] is None
    role = plan.role("Developer", user="pat")
    plan.call("PATCH", f"{API}/roles/{role}", {"name": "Designer"}, status=200, user="pat")
    plan.call("DELETE", f"{API}/roles/{role}", status=204, user="pat")
    assert plan.state("pat")["can"] == {"plan": True, "roles": True, "reports": True}
    team = {"fields": {"team": "Sales"}}
    plan.call("PATCH", f"{PEOPLE}/{anna}", team, status=403, user="pat")
    plan.call("PATCH", f"{PEOPLE}/{anna}", team, status=200, user="pia")  # who holds both parts


def test_a_team_member_cannot_change_their_own_allocations(plan: Plan) -> None:
    """A team member linked to their own row still can't allocate themselves, shorten or remove what a planner
    allocated them (§1.4 item 8)."""
    me = plan.person("Max", account="max")
    assert plan.state("max")["own_person_id"] == me
    apollo = plan.project("Apollo")
    mine = _allocate(plan, apollo, me, "pia", 201)
    _allocate(plan, apollo, me, "max", 403)
    shorter = {"end": "2027-04-05T22:00:00Z"}
    plan.call("PATCH", f"/bookings/{mine['id']}", shorter, status=403, user="max")
    plan.call("DELETE", f"/bookings/{mine['id']}", status=403, user="max")


def test_a_team_member_writes_nothing_and_books_nothing(plan: Plan) -> None:
    """§1.4 item 8: refusals from the API, not only hidden buttons."""
    anna = plan.person("Anna")
    apollo = plan.project("Apollo")
    acme = plan.client("Acme")
    role = plan.role("Developer")
    seen = plan.state("max")
    assert [p["name"] for p in seen["projects"]] == ["Apollo"]
    for method, path, body in (
        ("POST", f"{API}/clients", {"name": "Globex", "color": "#111111"}),
        ("PATCH", f"{API}/clients/{acme}", {"name": "Globex"}),
        ("DELETE", f"{API}/clients/{acme}", None),
        ("POST", f"{API}/projects", {"name": "Zeus", "status": "active"}),
        ("PATCH", f"{API}/projects/{apollo}", {"archived": True}),
        ("POST", f"{API}/roles", {"name": "Designer"}),
        ("PATCH", f"{API}/roles/{role}", {"name": "Designer"}),
        ("DELETE", f"{API}/roles/{role}", None),
        ("PUT", f"{API}/settings", {"default_allocation": 4}),
    ):
        refused = plan.call(method, path, body, status=403, user="max")
        assert refused["code"] == "forbidden", (method, path, refused)
    _allocate(plan, apollo, anna, "max", 403)
