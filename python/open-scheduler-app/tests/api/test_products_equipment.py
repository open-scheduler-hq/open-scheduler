"""The app offers Equipment & rooms (M10 spec §6): an admin adds it with the wizard's answers; each of its roles may do
what §6.1 says and no more, by account; and the sample organization has it with its items and bookings."""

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

EQUIPMENT = "products.equipment"
API = "/plugins/products/equipment"
PAGES = ["home", "calendar", "bookings", "desk", "all", "catalogue", "qualifications", "reports", "settings"]


@pytest.fixture
def world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[World]:
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets) as made:
        yield made


@dataclass
class Lab:
    """An organization with Equipment, a meeting room, and an account in each of its roles."""

    org: Org
    workspace: str
    overview: Any
    room: str
    people: dict[str, Any]

    def lib(self, method: str, path: str, body: Any = None, *, expect: int, who: str) -> Any:
        return self.org.lib(method, path, body, expect=expect, user=self.people[who])

    def booking_type(self, preset: str) -> str:
        return next(c["booking_type_id"] for c in self.overview["categories"] if c["preset"] == preset)

    def book(self, who: str, day: int, *, expect: int = 201, **more: Any) -> Any:
        body = {
            "booking_type_id": self.booking_type("room"),
            "resources": [{"resource_id": self.room}],
            "start": f"2027-03-{day}T09:00:00Z",
            "end": f"2027-03-{day}T10:00:00Z",
            **more,
        }
        return self.lib("POST", "/bookings", body, expect=expect, who=who)


@pytest.fixture
def lab(world: World) -> Lab:
    org = Org(world, "Acme", "alice@x.example")
    made = org.app("POST", f"/products/{EQUIPMENT}", {"answers": {"sites": ["Berlin"]}}, expect=201)
    workspace = made["workspace_id"]
    people = {name: org.member(f"{name}@x.example") for name in ("borrower", "desk", "admin")}
    with world.state.scheduler.session(str(org.id), User(id=str(org.admin.id))) as ss:
        for name in ("desk", "admin"):
            for role in ss.roles.list().items:
                external = role.external_id or ""
                scope = {
                    f"product:{EQUIPMENT}:{name}": uuid.UUID(workspace),
                    f"product:{EQUIPMENT}:{name}:organization": None,
                }
                if external in scope:
                    who = Principal(kind="user", id=str(people[name].id))
                    ss.role_assignments.create(
                        RoleAssignmentIn(role_id=role.id, principal=who, workspace_id=scope[external])
                    )
    overview = org.lib("GET", API, expect=200)
    kind = next(c["resource_type_id"] for c in overview["categories"] if c["preset"] == "room")
    room = org.lib("POST", "/resources", {"resource_type_id": kind, "name": "Room 1"}, expect=201)["id"]
    org.lib("POST", f"/workspaces/{workspace}/nodes", {"resource_id": room}, expect=201)
    return Lab(org, workspace, overview, room, people)


def test_equipment_is_offered_and_not_left_out(world: World) -> None:
    assert EQUIPMENT in products.offered(world.state)
    assert products.left_out(world.state.scheduler.plugins).get(EQUIPMENT) is None
    org = Org(world, "Acme", "alice@x.example")
    listed = {p["id"]: p for p in org.app("GET", "/products", expect=200)}
    assert [page["id"] for page in listed[EQUIPMENT]["pages"]] == PAGES


def test_a_borrower_books_for_themselves_and_nothing_more(lab: Lab) -> None:
    desk = str(lab.people["desk"].id)
    lab.book("borrower", 15)
    lab.book("borrower", 16, expect=403, booked_for=desk)
    lab.lib("POST", f"{API}/items/{lab.room}/out-of-service", {}, expect=403, who="borrower")
    lab.lib("PATCH", f"/resources/{lab.room}", {"name": "X"}, expect=403, who="borrower")
    lab.lib("GET", f"{API}/qualifications", expect=403, who="borrower")
    lab.lib("GET", "/principals?query=desk", expect=403, who="borrower")
    assert lab.lib("GET", API, expect=200, who="borrower")["can"] == []


def test_desk_staff_book_for_others_hand_over_and_take_items_out(lab: Lab) -> None:
    borrower = str(lab.people["borrower"].id)
    assert lab.book("desk", 15, booked_for=borrower)["booked_for"] == borrower
    lab.lib("GET", "/principals?query=borrower", expect=200, who="desk")
    outage = lab.lib("POST", f"{API}/items/{lab.room}/out-of-service", {}, expect=201, who="desk")
    lab.lib("POST", f"{API}/outages/{outage['id']}/reopen", expect=204, who="desk")
    lab.lib("PATCH", f"/resources/{lab.room}", {"name": "X"}, expect=403, who="desk")
    lab.lib("PUT", f"{API}/hours", {"weeks": [{"days": {}}]}, expect=403, who="desk")
    lab.lib("GET", f"{API}/qualifications", expect=403, who="desk")
    lab.lib("PATCH", f"/workspaces/{lab.workspace}", {"name": "X"}, expect=403, who="desk")


def test_an_equipment_admin_runs_the_catalogue_but_not_the_organization(lab: Lab) -> None:
    lab.lib("PATCH", f"/resources/{lab.room}", {"name": "Room A"}, expect=200, who="admin")
    lab.lib("POST", f"{API}/categories", {"name": "Cameras"}, expect=201, who="admin")
    body = {"user_id": str(lab.people["borrower"].id), "target_kind": "item", "target_id": lab.room}
    lab.lib("POST", f"{API}/qualifications", body, expect=201, who="admin")
    lab.lib("GET", "/principals?query=borrower", expect=200, who="admin")
    lab.lib("POST", "/resource-types", {"name": "X"}, expect=403, who="admin")
    lab.lib("POST", "/workspaces", {"name": "X", "time_zone": "UTC"}, expect=403, who="admin")
    lab.org.app("PATCH", "/organization", {"name": "X"}, expect=403, user=lab.people["admin"])


def test_an_account_of_another_organization_isnt_qualified(world: World, lab: Lab) -> None:
    other = Org(world, "Globex", "gina@y.example")
    body = {"user_id": str(other.admin.id), "target_kind": "item", "target_id": lab.room}
    refused = lab.lib("POST", f"{API}/qualifications", body, expect=422, who="admin")
    assert refused["errors"][0]["code"] == "reference.not_found"


@pytest.mark.parametrize(("language", "maintenance"), [("en", "Maintenance"), ("de", "Wartung")])
def test_the_sample_organization_has_equipment_with_its_bookings(world: World, language: str, maintenance: str) -> None:
    sample = SamplePlace(world)
    made = sample.make(language=language)
    assert sample.products(made)[EQUIPMENT] is True
    with world.state.scheduler.session(str(made), User(id=str(sample.alice.id))) as ss:
        workspace = ss.products.workspace_ids()[EQUIPMENT]
        types = {t.id: t.name for t in ss.booking_types.list(workspace).items}
        booked = [types[b.booking_type_id] for b in ss.bookings.list(workspace, statuses=["confirmed"]).items]
    assert booked.count(maintenance) == 3 and len(set(booked)) >= 3
