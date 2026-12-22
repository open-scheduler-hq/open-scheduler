"""The app offers Resource planning (M10 spec §7): an admin adds it with the wizard's answers; a planner runs
projects, clients and open roles and allocates, a team member sees the plan and writes nothing, by account; and the
sample organization has it with its projects, budgets, open roles and allocations."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest

from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn
from open_scheduler.storage import Database
from open_scheduler_app import products

from ..conftest import FakeClock, Secrets
from .conftest import World, make_world
from .test_people_links import Org
from .test_samples import Place as SamplePlace

PLANNING = "products.planning"
API = "/plugins/products/planning"
PAGES = ["home", "mine", "projects", "reports", "settings"]


@pytest.fixture
def world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[World]:
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets) as made:
        yield made


@dataclass
class Studio:
    """An organization with Resource planning, and an account in each of its roles."""

    org: Org
    workspace: str
    people: dict[str, Any]

    def lib(self, method: str, path: str, body: Any = None, *, expect: int, who: str) -> Any:
        return self.org.lib(method, path, body, expect=expect, user=self.people[who])


@pytest.fixture
def studio(world: World) -> Studio:
    org = Org(world, "Acme", "alice@x.example")
    answers = {"teams": ["Engineering"], "first_project": "Apollo"}
    workspace = org.app("POST", f"/products/{PLANNING}", {"answers": answers}, expect=201)["workspace_id"]
    people = {name: org.member(f"{name}@x.example") for name in ("member", "planner")}
    with world.state.scheduler.session(str(org.id), User(id=str(org.admin.id))) as ss:
        scope = {f"product:{PLANNING}:planner": uuid.UUID(workspace), f"product:{PLANNING}:planner:organization": None}
        for role in ss.roles.list().items:
            if (role.external_id or "") in scope:
                who = Principal(kind="user", id=str(people["planner"].id))
                ss.role_assignments.create(
                    RoleAssignmentIn(role_id=role.id, principal=who, workspace_id=scope[role.external_id or ""])
                )
    return Studio(org, workspace, people)


def test_planning_is_offered_and_not_left_out(world: World) -> None:
    assert PLANNING in products.offered(world.state)
    assert products.left_out(world.state.scheduler.plugins).get(PLANNING) is None
    org = Org(world, "Acme", "alice@x.example")
    listed = {p["id"]: p for p in org.app("GET", "/products", expect=200)}
    assert [page["id"] for page in listed[PLANNING]["pages"]] == PAGES


def test_a_planner_runs_projects_clients_and_open_roles(studio: Studio) -> None:
    state = studio.lib("GET", API, expect=200, who="planner")
    assert state["can"] == {"plan": True, "roles": True, "reports": True}
    (apollo,) = [p["booking_type_id"] for p in state["projects"]]
    client = studio.lib("POST", f"{API}/clients", {"name": "Globex", "color": "#0ea5e9"}, expect=201, who="planner")
    body = {"name": "Hermes", "client_id": client["id"], "status": "tentative", "budget_hours": 200}
    studio.lib("POST", f"{API}/projects", body, expect=201, who="planner")
    role = studio.lib("POST", f"{API}/roles", {"name": "Developer"}, expect=201, who="planner")["id"]
    allocation = {
        "booking_type_id": apollo,
        "resources": [{"resource_id": role, "amount": 4}],
        "start": "2027-04-04T22:00:00Z",
        "end": "2027-04-06T22:00:00Z",
    }
    studio.lib("POST", "/bookings", allocation, expect=201, who="planner")
    studio.lib("DELETE", f"/booking-types/{apollo}", expect=403, who="planner")
    studio.lib("POST", "/resource-types", {"name": "X"}, expect=403, who="planner")
    studio.lib("PATCH", f"/workspaces/{studio.workspace}", {"name": "X"}, expect=403, who="planner")


def test_a_team_member_sees_the_plan_and_writes_nothing(studio: Studio) -> None:
    state = studio.lib("GET", API, expect=200, who="member")
    assert state["can"] == {"plan": False, "roles": False, "reports": False}
    (apollo,) = [p["booking_type_id"] for p in state["projects"]]
    studio.lib("POST", f"{API}/projects", {"name": "Zeus", "status": "active"}, expect=403, who="member")
    studio.lib("POST", f"{API}/roles", {"name": "Designer"}, expect=403, who="member")
    studio.lib("PUT", f"{API}/settings", {"default_allocation": 4}, expect=403, who="member")
    role = studio.lib("POST", f"{API}/roles", {"name": "Developer"}, expect=201, who="planner")["id"]
    allocation = {
        "booking_type_id": apollo,
        "resources": [{"resource_id": role, "amount": 4}],
        "start": "2027-04-04T22:00:00Z",
        "end": "2027-04-06T22:00:00Z",
    }
    studio.lib("POST", "/bookings", allocation, expect=403, who="member")


@pytest.mark.parametrize(
    ("language", "group", "roles"),
    [("en", "Open roles", {"Developer", "Designer"}), ("de", "Offene Stellen", {"Entwickler/in", "Designer/in"})],
)
def test_the_sample_organization_has_planning_with_its_projects(
    world: World, language: str, group: str, roles: set[str]
) -> None:
    sample = SamplePlace(world)
    made = sample.make(language=language)
    assert sample.products(made)[PLANNING] is True
    with world.state.scheduler.session(str(made), User(id=str(sample.alice.id))) as ss:
        workspace = ss.products.workspace_ids()[PLANNING]
        projects = [t for t in ss.booking_types.list(workspace).items if t.kind == "project" and not t.prototype]
        labels = {n.label for n in ss.nodes.list(workspace) if n.resource_id is None}
        (kind,) = ss.resource_types.list(external_id="products.planning.role", limit=1).items
        names = {r.name for r in ss.resources.list(resource_type_id=kind.id).items}
    assert len(projects) == 3
    assert group in labels
    assert names == roles  # job titles, not the teams' names
