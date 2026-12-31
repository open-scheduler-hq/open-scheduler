"""Deleting an organization (M10 spec §3.14): an instance admin or its owner names it to delete it; the app's rows go,
then the library's tenant. A pending list lets housekeeping finish a delete that stopped half way."""

import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn, WorkspaceIn
from open_scheduler.storage.models import RoleAssignment, Workspace
from open_scheduler_app.housekeeping import housekeeping
from open_scheduler_app.oidc.providers import ProviderIn
from open_scheduler_app.oidc.registry import create_provider
from open_scheduler_app.organizations import PENDING_DELETES
from open_scheduler_app.storage import (
    GroupRow,
    InvitationRow,
    MembershipRow,
    OidcProviderRow,
    OrganizationRow,
    SessionRow,
    SettingRow,
    UserRow,
    reading,
    writing,
)

from .conftest import World, problem

APP = "/api/app/v1"


@dataclass
class Two:
    world: World
    ivan: UserRow  # an instance admin
    alice: UserRow  # Acme's owner
    bob: UserRow  # Acme's admin, not its owner
    dave: UserRow  # Globex's owner
    acme: uuid.UUID
    globex: uuid.UUID

    def delete(self, user: UserRow, organization: uuid.UUID, name: str, *, current: uuid.UUID | None = None) -> Any:
        session = self.world.sign_in(user, current)
        return self.world.call("DELETE", f"{APP}/organizations/{organization}", {"name": name}, session=session)

    def library_rows(self, organization: uuid.UUID) -> int:
        with self.world.state.scheduler.db.session(str(organization)) as s:
            return len(s.scalars(select(RoleAssignment)).all()) + len(s.scalars(select(Workspace)).all())

    def pending(self) -> list[dict[str, Any]]:
        with reading(self.world.database) as s:
            row = s.get(SettingRow, PENDING_DELETES)
            return list(row.value) if row is not None and row.value else []


@pytest.fixture
def two(world: World) -> Two:
    ivan = world.user("ivan@x.example", "Ivan Admin", instance_admin=True)
    alice, bob, dave = (world.user(f"{n}@x.example") for n in ("alice", "bob", "dave"))
    acme = world.organization("Acme", alice)
    globex = world.organization("Globex", dave)
    scheduler = world.state.scheduler
    for organization, owner in ((acme, alice), (globex, dave)):
        scheduler.bootstrap_owner(str(organization), str(owner.id))
        with scheduler.session(str(organization), User(id=str(owner.id))) as ss:
            ss.workspaces.create(WorkspaceIn(name="Team"))
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=acme, user_id=bob.id, joined_at=world.clock.now()))
        s.add(GroupRow(id=uuid.uuid4(), organization_id=acme, name="Lab", created_at=world.clock.now()))
    with scheduler.session(str(acme), User(id=str(alice.id))) as ss:
        admin = ss.roles.create(RoleIn(name="Acme admins", permissions=["tenant.admin"]))  # type: ignore[arg-type]
        ss.role_assignments.create(RoleAssignmentIn(role_id=admin.id, principal=Principal(kind="user", id=str(bob.id))))
    return Two(world, ivan, alice, bob, dave, acme, globex)


def test_an_instance_admin_deletes_an_organization_and_its_tenant(two: Two) -> None:
    assert two.library_rows(two.acme) > 0
    before = two.library_rows(two.globex)
    answer = two.delete(two.ivan, two.acme, " Acme ")
    assert answer.status_code == 204, answer.text
    with reading(two.world.database) as s:
        assert s.get(OrganizationRow, two.acme) is None
        for model in (MembershipRow, GroupRow, InvitationRow):
            assert s.scalar(select(func.count()).select_from(model).where(model.organization_id == two.acme)) == 0
        assert s.get(OrganizationRow, two.globex) is not None
    assert two.library_rows(two.acme) == 0
    assert two.library_rows(two.globex) == before
    assert [entry["tenant_id"] for entry in two.pending()] == [str(two.acme)]
    assert two.pending()[0]["done_at"] is not None


def test_its_owner_may_delete_it(two: Two) -> None:
    assert two.delete(two.alice, two.acme, "Acme", current=two.acme).status_code == 204


@pytest.mark.parametrize("who", ["bob", "dave"])
def test_an_admin_who_isnt_its_owner_and_another_organizations_owner_may_not(two: Two, who: str) -> None:
    user = two.bob if who == "bob" else two.dave
    problem(two.delete(user, two.acme, "Acme"), 403, "organization.delete_refused")
    assert two.library_rows(two.acme) > 0


def test_a_wrong_name_an_unknown_id_and_the_only_organization_are_refused(two: Two) -> None:
    problem(two.delete(two.ivan, two.acme, "acme"), 422, "organization.name_mismatch")
    problem(two.delete(two.ivan, uuid.uuid4(), "Acme"), 404, "organization.not_found")
    assert two.delete(two.ivan, two.globex, "Globex").status_code == 204
    problem(two.delete(two.ivan, two.acme, "Acme"), 409, "organization.only")


def test_a_session_in_it_has_no_organization_afterwards_and_its_bound_provider_goes(two: Two) -> None:
    two.world.sign_in(two.bob, two.acme)
    body = ProviderIn(
        slug="corp", name="Corp", issuer="https://id.example.test", client_id="app", organization_id=two.acme
    )  # type: ignore[call-arg]
    with writing(two.world.database) as s:
        create_provider(s, two.world.state, body, clock=two.world.clock)
    assert two.delete(two.ivan, two.acme, "Acme").status_code == 204
    with reading(two.world.database) as s:
        row = s.scalars(select(SessionRow).where(SessionRow.id == session_row_id(two, two.bob))).one()
        assert row.organization_id is None
        assert s.scalar(select(func.count()).select_from(OidcProviderRow)) == 0


def session_row_id(two: Two, user: UserRow) -> uuid.UUID:
    with reading(two.world.database) as s:
        return s.scalars(select(SessionRow.id).where(SessionRow.user_id == user.id)).first()  # type: ignore[return-value]


def test_housekeeping_finishes_a_delete_that_stopped_and_forgets_it_a_day_after(
    two: Two, monkeypatch: pytest.MonkeyPatch
) -> None:
    scheduler = two.world.state.scheduler
    real = scheduler.delete_tenant

    def broken(tenant_id: str) -> Any:
        raise RuntimeError("the database went away")

    monkeypatch.setattr(scheduler, "delete_tenant", broken)
    assert two.delete(two.ivan, two.acme, "Acme").status_code == 204  # the organization is gone for the app
    assert two.library_rows(two.acme) > 0
    assert two.pending()[0]["done_at"] is None
    monkeypatch.setattr(scheduler, "delete_tenant", real)
    two.world.clock.advance(timedelta(hours=2))
    assert housekeeping(two.world.state)
    assert two.library_rows(two.acme) == 0
    assert two.pending()[0]["done_at"] is not None
    two.world.clock.advance(timedelta(hours=25))
    assert housekeeping(two.world.state)
    assert two.pending() == []


def test_what_a_write_adds_once_the_tenant_is_deleted_goes_with_the_next_housekeeping(two: Two) -> None:
    """A job or an import that was running commits when it's done: the deletion can't see rows that aren't there yet."""
    assert two.delete(two.ivan, two.acme, "Acme").status_code == 204
    assert two.pending()[0]["done_at"] is not None
    with two.world.state.scheduler.session(str(two.acme), User(id=str(two.alice.id))) as ss, ss.write() as s:
        s.add(Workspace(name="Late", time_zone="UTC"))
    assert two.library_rows(two.acme) == 1
    two.world.clock.advance(timedelta(hours=2))
    assert housekeeping(two.world.state)
    assert two.library_rows(two.acme) == 0


def test_housekeeping_drops_an_entry_it_cant_read(two: Two) -> None:
    two.world.settings(PENDING_DELETES, [{"tenant_id": str(two.acme), "done_at": "not a time"}, "junk"])
    assert housekeeping(two.world.state)
    assert two.pending() == []
    assert two.library_rows(two.acme) == 0  # it ran the delete once more first
