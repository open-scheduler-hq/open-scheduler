"""The app offers Leave (M10 spec §5): its pages ship with the app, an admin adds it with the wizard's answers, HR
invites people without being an organization admin, an invited employee gets the employee role, and the sample
organization has Leave with its sample people, in the organization's language."""

import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_app import products

from ..conftest import FakeClock, Secrets
from .conftest import World, make_world
from .test_people_invitations import accept
from .test_people_links import Org
from .test_samples import Place as SamplePlace

LEAVE = "products.leave"
EMPLOYEE = f"product:{LEAVE}:employee"
HR_ORGANIZATION = f"product:{LEAVE}:hr:organization"


@pytest.fixture
def world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[World]:
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets) as made:
        yield made


class Acme(Org):
    def add_leave(self, answers: dict[str, Any] | None = None) -> Any:
        return self.app("POST", f"/products/{LEAVE}", {"answers": answers or {}}, expect=201)

    def library(self) -> Any:
        return self.world.state.scheduler.session(str(self.id), User(id=str(self.admin.id)))

    def roles_of(self, user: Any) -> set[str]:
        with self.library() as ss:
            external = {role.id: role.external_id for role in ss.roles.list().items}
            held = [a for a in ss.role_assignments.list().items if a.principal.id == str(user.id)]
            return {str(external[a.role_id]) for a in held}

    def give(self, user: Any, external_id: str) -> None:
        with self.library() as ss:
            (role,) = ss.roles.list(external_id=external_id).items
            from open_scheduler.schemas import Principal, RoleAssignmentIn

            ss.role_assignments.create(
                RoleAssignmentIn(role_id=role.id, principal=Principal(kind="user", id=str(user.id)))
            )


@pytest.fixture
def acme(world: World) -> Acme:
    return Acme(world, "Acme", "alice@x.example")


def test_leave_is_offered_and_not_left_out(world: World, acme: Acme) -> None:
    assert LEAVE in products.offered(world.state)
    assert products.left_out(world.state.scheduler.plugins).get(LEAVE) is None
    listed = {p["id"]: p for p in acme.app("GET", "/products", expect=200)}
    assert [page["id"] for page in listed[LEAVE]["pages"]] == ["home", "calendar", "approvals", "reports", "settings"]


def test_adding_leave_with_the_wizards_answers(acme: Acme) -> None:
    made = acme.add_leave({"days": 28, "leave_types": ["Vacation", "Sick leave"]})
    assert made["added"] is True and made["workspace_id"]
    with acme.library() as ss:
        workspace = ss.workspaces.get(uuid.UUID(made["workspace_id"]))
        (quota,) = ss.quotas.list(workspace.id).items
        kept = {t.name for t in ss.booking_types.list(workspace.id).items if not t.archived}
    assert workspace.product == LEAVE and quota.allowance == 28
    assert kept == {"Vacation", "Sick leave"}


def test_hr_role_holder_may_invite_people_without_tenant_admin(acme: Acme) -> None:
    acme.add_leave()
    hana = acme.member("hana@x.example")
    acme.give(hana, HR_ORGANIZATION)
    person = acme.person("Pia", "pia@x.example")
    answer = acme.app("POST", "/organization/people-invitations", {"person_ids": [person["id"]]}, expect=200, user=hana)
    assert [i["person_id"] for i in answer["invited"]] == [person["id"]]


def test_an_invitation_from_people_gives_the_employee_role(acme: Acme) -> None:
    acme.add_leave()
    person = acme.person("Pia", "pia@x.example")
    acme.app("POST", "/organization/people-invitations", {"person_ids": [person["id"]]}, expect=200)
    pia, accepted = accept(acme.world, "pia@x.example")
    assert accepted.status_code == 200, accepted.text
    assert EMPLOYEE in acme.roles_of(pia)


@pytest.fixture
def sample(world: World) -> SamplePlace:
    return SamplePlace(world)


def _leave_workspace(world: World, organization: uuid.UUID, user: Any) -> Any:
    with world.state.scheduler.session(str(organization), User(id=str(user.id))) as ss:
        return ss.products.workspace_of(LEAVE)


def test_the_sample_organization_has_leave_with_sample_people(world: World, sample: SamplePlace) -> None:
    made = sample.make()
    assert sample.products(made)[LEAVE] is True
    workspace = _leave_workspace(world, made, sample.alice)
    with world.state.scheduler.session(str(made), User(id=str(sample.alice.id))) as ss:
        placed = [n for n in ss.nodes.list(workspace.id) if n.resource_id is not None]
    assert len(placed) == 8


def test_a_german_sample_organization_has_a_german_directory(world: World, sample: SamplePlace) -> None:
    made = sample.make(language="de")
    workspace = _leave_workspace(world, made, sample.alice)
    assert workspace.name == "Urlaub"
    with world.state.scheduler.session(str(made), User(id=str(sample.alice.id))) as ss:
        names = {t.name for t in ss.booking_types.list(workspace.id).items if not t.archived}
    assert names == {"Urlaub", "Krankheit", "Unbezahlter Urlaub", "Weiterbildung"}
