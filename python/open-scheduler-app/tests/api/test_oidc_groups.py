"""Groups from the provider (M7 spec §7.4; part E plan, decision 24; Task 14): a sign-in of a member of the provider's
organization sets their membership of its groups whose source is `oidc:<slug>`, from the groups claim. An absent claim
changes nothing; a cut one adds but removes nothing; manual groups, the hundredth group and the last admin are left
alone; nothing happens before a pending link is proven."""

import logging
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_app.oidc import groups as oidc_groups
from open_scheduler_app.oidc.registry import delete_provider
from open_scheduler_app.storage import (
    GroupMemberRow,
    GroupRow,
    MembershipRow,
    OidcProviderRow,
    UserRow,
    reading,
    writing,
)

from ..conftest import FakeClock, Secrets
from ..helpers import LOCAL, PASSWORD
from .conftest import problem
from .test_oidc_flow import NEXT, Flow, flow_world, known, save
from .test_organization_admin import Acme, make_acme

APP = "/api/app/v1"
SOURCE = "oidc:corp"


@dataclass
class Groups:
    oidc: Flow
    acme: Acme
    dave: UserRow  # a member of Acme whose identity at the provider is known

    @property
    def world(self) -> Any:
        return self.oidc.world

    def claim(self, *names: str) -> None:
        self.oidc.idp.claims["groups"] = list(names)

    def sign_in(self) -> None:
        self.world.client.cookies.clear()
        response = self.oidc.sign_in()
        assert response.headers["location"] == f"{LOCAL}{NEXT}", response.headers["location"]

    def synced(self) -> dict[str, set[uuid.UUID]]:
        """Acme's groups of the provider, by name, with their members."""
        with reading(self.world.database) as s:
            rows = s.scalars(
                select(GroupRow).where(GroupRow.organization_id == self.acme.id, GroupRow.source == SOURCE)
            )
            return {
                row.name: set(s.scalars(select(GroupMemberRow.user_id).where(GroupMemberRow.group_id == row.id)))
                for row in rows
            }


@pytest.fixture
def groups(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[Groups]:
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, providers=[])
    with made as world:
        acme = make_acme(world)
        save(world, sync_groups=True, groups_claim="groups", organization_id=str(acme.id), link_by_email=True)
        dave = known(world)
        with writing(world.database) as s:
            s.add(MembershipRow(organization_id=acme.id, user_id=dave.id, joined_at=world.clock.now()))
        yield Groups(Flow(world, idp, fetches), acme, dave)


def test_a_sign_in_makes_the_groups_and_sets_the_membership(groups: Groups) -> None:
    dave = groups.dave.id
    groups.claim("Lab", "Admins")
    groups.sign_in()
    assert groups.synced() == {"Lab": {dave}, "Admins": {dave}}
    groups.claim("Admins")
    groups.sign_in()
    assert groups.synced() == {"Lab": set(), "Admins": {dave}}


def test_an_absent_claim_changes_nothing(groups: Groups, caplog: pytest.LogCaptureFixture) -> None:
    groups.claim("Lab")
    groups.sign_in()
    del groups.oidc.idp.claims["groups"]
    caplog.set_level(logging.INFO)
    groups.sign_in()
    assert groups.synced() == {"Lab": {groups.dave.id}}
    assert any("groups" in record.getMessage() and "absent" in record.getMessage() for record in caplog.records)


def test_a_cut_list_adds_but_removes_nothing(groups: Groups) -> None:
    groups.claim("Old")
    groups.sign_in()
    groups.claim("Lab", *(f"Team {n}" for n in range(1000)))  # 1,001: cut at 1,000
    groups.sign_in()
    synced = groups.synced()
    assert synced["Old"] == {groups.dave.id} and synced["Lab"] == {groups.dave.id}


def test_a_manual_group_of_a_claimed_name_is_left_alone(groups: Groups, caplog: pytest.LogCaptureFixture) -> None:
    lab = groups.acme.group("lab")
    groups.claim("Lab")
    caplog.set_level(logging.INFO)
    groups.sign_in()
    assert groups.synced() == {} and groups.acme.members_of(lab) == set()
    assert any("manual" in record.getMessage() for record in caplog.records)


def test_the_hundred_and_first_group_isnt_made(groups: Groups, caplog: pytest.LogCaptureFixture) -> None:
    groups.claim(*(f"Team {n:03d}" for n in range(101)))
    caplog.set_level(logging.INFO)
    groups.sign_in()
    synced = groups.synced()
    assert len(synced) == 100 and "Team 100" not in synced
    assert any("100" in record.getMessage() for record in caplog.records)


def test_the_last_admins_synced_group_isnt_left(groups: Groups, caplog: pytest.LogCaptureFixture) -> None:
    acme = groups.acme
    groups.claim("Admins")
    groups.sign_in()
    with reading(groups.world.database) as s:
        admins = s.scalars(select(GroupRow.id).where(GroupRow.name == "Admins")).one()
    acme.assign(acme.owner_role, "group", str(admins))
    for assignment in acme.assignments():  # Alice's and Bob's go: Dave is the last admin, through the group
        if assignment.principal_id in (str(acme.alice.id), str(acme.bob.id)):
            with groups.world.state.scheduler.db.session(str(acme.id)) as s:
                s.delete(s.merge(assignment))
                s.commit()
    groups.claim()
    caplog.set_level(logging.INFO)
    groups.sign_in()
    assert groups.synced() == {"Admins": {groups.dave.id}}
    assert any("admin" in record.getMessage() for record in caplog.records)


def test_a_non_member_isnt_synced(groups: Groups) -> None:
    with writing(groups.world.database) as s:
        found = s.get(MembershipRow, (groups.acme.id, groups.dave.id))
        assert found is not None
        s.delete(found)
    groups.claim("Lab")
    groups.sign_in()
    assert groups.synced() == {}


def test_nothing_is_synced_before_a_pending_link_is_proven(groups: Groups) -> None:
    world = groups.world
    alice = groups.acme.alice
    groups.oidc.idp.subject = "alice-sub"
    groups.oidc.idp.claims["email"] = "alice@x.example"
    groups.claim("Lab")
    world.client.cookies.clear()
    response = groups.oidc.sign_in()
    assert response.headers["location"].startswith(f"{LOCAL}/sign-in/link?")
    assert groups.synced() == {}
    linked = world.client.post(f"{APP}/auth/oidc/link", json={"password": PASSWORD}, headers={"Origin": LOCAL})
    assert linked.status_code == 200, linked.text
    assert groups.synced() == {"Lab": {alice.id}}


def test_a_synced_groups_members_are_its_providers_until_it_goes(groups: Groups) -> None:
    acme = groups.acme
    groups.claim("Lab")
    groups.sign_in()
    with reading(groups.world.database) as s:
        lab = s.scalars(select(GroupRow.id).where(GroupRow.name == "Lab")).one()
    body = {"user_ids": [str(acme.carol.id)]}
    problem(acme.call(acme.alice, "PUT", f"/organization/groups/{lab}/members", body), 409, "group.synced")
    gone = acme.group("Gone", source="oidc:gone")  # a provider no longer configured: its group isn't rewritten
    put = acme.call(acme.alice, "PUT", f"/organization/groups/{gone}/members", body)
    assert put.status_code == 200, put.text
    with reading(groups.world.database) as s:
        group = s.get(GroupRow, gone)
        assert group is not None and group.source == "oidc:gone"
    with writing(groups.world.database) as s:
        provider_id = s.scalars(select(OidcProviderRow.id)).one()
        delete_provider(s, groups.world.state, str(provider_id))
    put = acme.call(acme.alice, "PUT", f"/organization/groups/{lab}/members", body)
    assert put.status_code == 200, put.text


def test_a_synced_group_keeps_its_name(groups: Groups) -> None:
    """Review I3: the sync matches by name, so a rename would hand the group (and its roles) to whoever the provider
    gives the new name: a synced group's name is its provider's; its description stays the admins'."""
    acme = groups.acme
    groups.claim("Lab")
    groups.sign_in()
    with reading(groups.world.database) as s:
        lab = s.scalars(select(GroupRow.id).where(GroupRow.name == "Lab")).one()
    problem(acme.call(acme.alice, "PATCH", f"/organization/groups/{lab}", {"name": "HR"}), 409, "group.synced")
    described = acme.call(acme.alice, "PATCH", f"/organization/groups/{lab}", {"name": "Lab", "description": "Ours"})
    assert described.status_code == 200, described.text
    assert described.json()["name"] == "Lab" and described.json()["description"] == "Ours"
    gone = acme.group("Gone", source="oidc:gone")  # a provider no longer configured: its group is manual
    renamed = acme.call(acme.alice, "PATCH", f"/organization/groups/{gone}", {"name": "Kept"})
    assert renamed.status_code == 200, renamed.text


def test_a_claim_of_junk_counts_as_absent(groups: Groups) -> None:
    """Review I4: a mapper that changes shape (objects for names) leaves every group as it is."""
    dave = groups.dave.id
    groups.claim("Lab", "Admins")
    groups.sign_in()
    groups.oidc.idp.claims["groups"] = [{"name": "Lab"}, {"name": "Admins"}]
    groups.sign_in()
    assert groups.synced() == {"Lab": {dave}, "Admins": {dave}}


def test_a_claim_with_some_junk_adds_but_removes_nothing(groups: Groups) -> None:
    """Review I4: a list partly unreadable may lack a group the member is in, so it only adds."""
    dave = groups.dave.id
    groups.claim("Lab")
    groups.sign_in()
    groups.oidc.idp.claims["groups"] = ["Admins", 7, None, "L" * 101, "Team \ud800"]
    groups.sign_in()
    assert groups.synced() == {"Lab": {dave}, "Admins": {dave}}


def test_the_groups_claim_may_be_a_path(groups: Groups) -> None:
    """Review I5: `groups_claim` reads a path, as `realm_access.roles` (Keycloak's realm roles)."""
    with writing(groups.world.database) as s:
        s.scalars(select(OidcProviderRow)).one().groups_claim = "realm_access.roles"
    groups.oidc.idp.claims["realm_access"] = {"roles": ["Lab", "Admins"]}
    groups.sign_in()
    assert groups.synced() == {"Lab": {groups.dave.id}, "Admins": {groups.dave.id}}


def test_a_failing_sync_still_signs_in(
    groups: Groups, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Review M2: the groups are a side effect of the sign-in: when setting them fails, it's logged, and the person
    is signed in with the session the sign-in began."""
    world = groups.world

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("the library couldn't be read")

    monkeypatch.setattr(oidc_groups, "admin_principals", broken)
    groups.claim("Lab")
    caplog.set_level(logging.INFO)
    groups.sign_in()  # lands on NEXT, not on oidc.failed
    assert world.client.get(f"{APP}/session").status_code == 200
    assert groups.synced() == {}
    assert any("couldn't be set" in record.getMessage() for record in caplog.records)
