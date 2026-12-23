"""Signing up through a provider (M7 spec §7.3, done-when 11): a verified email
with an invitation, a provider open to sign-ups or an auto-joining domain makes an account without a password, which
joins where it was invited and signs in; anything else is refused, and an unverified email always the same way."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.storage import Database
from open_scheduler_app.oidc import flow
from open_scheduler_app.oidc import identities as identities_module
from open_scheduler_app.oidc.registry import delete_provider
from open_scheduler_app.org_settings import OrganizationSettings, organization_settings, store_settings
from open_scheduler_app.storage import (
    IdentityRow,
    InvitationRow,
    MembershipRow,
    OidcProviderRow,
    OrganizationRow,
    UserRow,
    reading,
    writing,
)

from ..conftest import FakeClock, Secrets
from ..helpers import LOCAL
from .conftest import fragment_code
from .test_invitations_admin import emailed, inspect, made, role
from .test_oidc_flow import NEXT, Flow, flow_world, landed, save
from .test_organization_admin import Acme, make_acme

APP = "/api/app/v1"
DAVE = "dave@x.example"  # the test provider's person
NEW_PASSWORD = "a brand new passphrase"


@dataclass
class SignUp:
    oidc: Flow
    acme: Acme
    ivan: UserRow  # the instance admin

    @property
    def world(self) -> Any:
        return self.oidc.world

    def provider(self, **changes: Any) -> None:
        save(self.world, **changes)

    def dave(self) -> UserRow | None:
        with reading(self.world.database) as s:
            return s.scalar(select(UserRow).where(UserRow.email_key == DAVE))

    def signed_up(self, next_path: str = NEXT) -> UserRow:
        self.world.client.cookies.clear()
        response = self.oidc.sign_in(next_path=next_path)
        assert response.headers["location"] == f"{LOCAL}{next_path}", response.headers["location"]
        dave = self.dave()
        assert dave is not None
        assert self.oidc.session_user() == str(dave.id)
        return dave


@pytest.fixture
def up(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[SignUp]:
    made_world, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, providers=[])
    with made_world as world:
        ivan = world.user("ivan@x.example", "Ivan Admin", instance_admin=True)
        yield SignUp(Flow(world, idp, fetches), make_acme(world), ivan)


def identities(up: SignUp) -> list[tuple[uuid.UUID, str, str]]:
    with reading(up.world.database) as s:
        return [(row.user_id, row.provider, row.subject) for row in s.scalars(select(IdentityRow))]


# --- done-when 11 -----------------------------------------------------------------------------------------------------


def test_an_invited_email_signs_up_through_the_provider(up: SignUp) -> None:
    acme = up.acme
    up.provider()  # closed to sign-ups: the invitation lets Dave in
    team = acme.group("Team")
    made(acme, acme.alice, DAVE, groups=[team], roles=[role(acme.viewer_role)])
    code = emailed(up.world, DAVE)
    dave = up.signed_up()
    assert dave.password_hash is None and dave.email_verified_at is not None
    assert dave.display_name == "Dave Example"
    assert dave.id in acme.member_ids() and acme.members_of(team) == {dave.id}
    assert [a.role_id for a in acme.assignments() if a.principal_id == str(dave.id)] == [acme.viewer_role]
    assert identities(up) == [(dave.id, "corp", "subject-1")]
    assert inspect(up.world, code).json()["code"] == "invitation.invalid"  # its emailed code no longer works


def test_an_owner_invitation_accepted_through_the_provider_makes_the_owner(up: SignUp) -> None:
    session = up.world.sign_in(up.ivan)
    given = up.world.call("POST", f"{APP}/instance/organizations/{up.acme.id}/owner", {"email": DAVE}, session=session)
    assert given.status_code == 200, given.text
    up.provider()
    dave = up.signed_up()
    owners = [a.principal_id for a in up.acme.assignments() if a.role_id == up.acme.owner_role]
    assert str(dave.id) in owners and dave.id in up.acme.member_ids()


def test_a_stranger_is_not_allowed(up: SignUp) -> None:
    up.provider()
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert up.dave() is None and identities(up) == []


@pytest.mark.parametrize("groups_from", ["provider", "organization"])
def test_a_provider_open_to_sign_ups_makes_an_account_in_its_organization(up: SignUp, groups_from: str) -> None:
    acme = up.acme
    team, others = acme.group("Team"), acme.group("Others")
    with writing(up.world.database) as s:
        organization = s.get(OrganizationRow, acme.id)
        assert organization is not None
        store_settings(organization, OrganizationSettings(default_groups=(others,)))
    given = [str(team)] if groups_from == "provider" else []
    up.provider(allow_sign_up=True, organization_id=str(acme.id), default_groups=given)
    up.oidc.idp.claims["locale"] = "de-DE"
    dave = up.signed_up()
    assert dave.id in acme.member_ids() and dave.locale == "de"
    joined = team if groups_from == "provider" else others
    assert acme.members_of(joined) == {dave.id} and acme.members_of(team if joined == others else others) == set()


def test_an_invitation_elsewhere_isnt_the_providers_to_accept(up: SignUp) -> None:
    """A provider bound to an organization acts only within it: another organization's invitation isn't one it may
    accept (its admin could make it assert any address), so Dave isn't let in through it, nor into Acme's groups."""
    acme, world = up.acme, up.world
    team = acme.group("Everyone at Acme")
    up.provider(organization_id=str(acme.id), default_groups=[str(team)])  # closed to sign-ups
    mallory = world.user("mallory@other.example", "Mallory")
    other = world.organization("Other", mallory)
    world.state.scheduler.bootstrap_owner(str(other), str(mallory.id))
    body = {"email": DAVE, "groups": [], "roles": []}
    invited = world.call(
        "POST", f"{APP}/organization/invitations", body, session=world.sign_in(mallory, other), organization=other
    )
    assert invited.status_code == 201, invited.text
    world.client.cookies.clear()
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert up.dave() is None and identities(up) == []
    assert acme.members_of(team) == set()


def lose_the_right_to_invite(up: SignUp) -> None:
    """Alice, who sent Acme's invitations, leaves it."""
    with writing(up.world.database) as s:
        membership = s.get(MembershipRow, (up.acme.id, up.acme.alice.id))
        assert membership is not None
        s.delete(membership)


def test_an_invitation_that_cant_be_accepted_makes_no_account(up: SignUp) -> None:
    made(up.acme, up.acme.alice, DAVE)
    lose_the_right_to_invite(up)
    up.provider()
    up.world.client.cookies.clear()
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert up.dave() is None and identities(up) == []


def test_a_domain_that_joins_lets_in_whose_invitation_cant_be_accepted(up: SignUp) -> None:
    made(up.acme, up.acme.alice, DAVE)
    lose_the_right_to_invite(up)
    with writing(up.world.database) as s:
        organization = s.get(OrganizationRow, up.acme.id)
        assert organization is not None
        organization.auto_join_domains = ["x.example"]
    up.provider()
    assert up.signed_up().id in up.acme.member_ids()


def test_one_invitation_that_stands_is_enough(up: SignUp) -> None:
    acme, world = up.acme, up.world
    mallory = world.user("mallory@other.example", "Mallory")
    other = world.organization("Other", mallory)
    world.state.scheduler.bootstrap_owner(str(other), str(mallory.id))
    body = {"email": DAVE, "groups": [], "roles": []}
    invited = world.call(
        "POST", f"{APP}/organization/invitations", body, session=world.sign_in(mallory, other), organization=other
    )
    assert invited.status_code == 201, invited.text
    made(acme, acme.alice, DAVE)
    lose_the_right_to_invite(up)
    up.provider()
    dave = up.signed_up()
    with reading(world.database) as s:
        joined = set(s.scalars(select(MembershipRow.organization_id).where(MembershipRow.user_id == dave.id)))
    assert joined == {other}


@pytest.mark.parametrize("owner", [False, True], ids=["member", "owner"])
def test_an_invitation_withdrawn_at_the_last_moment_makes_no_account(
    up: SignUp, monkeypatch: pytest.MonkeyPatch, owner: bool
) -> None:
    if owner:
        path = f"{APP}/instance/organizations/{up.acme.id}/owner"
        given = up.world.call("POST", path, {"email": DAVE}, session=up.world.sign_in(up.ivan))
        assert given.status_code == 200, given.text
    else:
        made(up.acme, up.acme.alice, DAVE)
    before = sorted(a.principal_id for a in up.acme.assignments())
    accepted = identities_module._accepted  # pyright: ignore[reportPrivateUsage]

    def withdrawn(*args: Any) -> Any:
        found = accepted(*args)
        assert found
        with writing(up.world.database) as s:
            for invitation in s.scalars(select(InvitationRow)):
                s.delete(invitation)
        return found

    monkeypatch.setattr(identities_module, "_accepted", withdrawn)
    up.provider()
    up.world.client.cookies.clear()
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert up.dave() is None and identities(up) == []
    assert up.oidc.session_user() is None
    assert sorted(a.principal_id for a in up.acme.assignments()) == before


def test_a_provider_open_to_sign_ups_without_an_organization(up: SignUp) -> None:
    up.provider(allow_sign_up=True)
    dave = up.signed_up()
    assert dave.id not in up.acme.member_ids()


def test_an_unverified_email_never_makes_an_account_and_answers_alike(up: SignUp) -> None:
    up.provider(allow_sign_up=True, link_by_email=True)
    up.oidc.idp.claims["email_verified"] = False
    stranger = landed(up.oidc.sign_in(), "oidc.email_unverified", next=NEXT)
    up.oidc.idp.claims["email"] = "alice@x.example"  # Alice's: the answer must not tell
    up.oidc.idp.subject = "subject-2"
    alices = landed(up.oidc.sign_in(), "oidc.email_unverified", next=NEXT)
    assert stranger == alices
    assert up.dave() is None and identities(up) == []


def test_an_auto_joining_domain_joins_its_organization(up: SignUp) -> None:
    with writing(up.world.database) as s:
        organization = s.get(OrganizationRow, up.acme.id)
        assert organization is not None
        organization.auto_join_domains = ["x.example"]
    up.provider()  # closed to sign-ups: the domain lets Dave in
    dave = up.signed_up()
    assert dave.id in up.acme.member_ids()
    with reading(up.world.database) as s:
        organization = s.get(OrganizationRow, up.acme.id)
        assert organization is not None and organization_settings(organization).default_groups == ()


def test_a_passwordless_account_whose_provider_went_resets_its_password(up: SignUp) -> None:
    up.provider(allow_sign_up=True)
    up.signed_up()
    with writing(up.world.database) as s:
        provider_id = s.scalars(select(OidcProviderRow.id)).one()
        delete_provider(s, up.world.state, str(provider_id))
    up.world.client.cookies.clear()
    up.world.call("POST", f"{APP}/auth/forgot-password", {"email": DAVE})
    code = fragment_code(up.world.outbox.last("reset_password").values["link"])
    up.world.secrets.secret(code)
    reset = up.world.call("POST", f"{APP}/auth/reset-password", {"code": code, "password": NEW_PASSWORD})
    assert reset.status_code == 200, reset.text
    assert up.world.login(DAVE, NEW_PASSWORD).status_code == 200


def test_a_callback_racing_another_for_the_same_new_email(up: SignUp, monkeypatch: pytest.MonkeyPatch) -> None:
    up.provider(allow_sign_up=True)
    resolve = flow.resolve

    def racing(*args: Any, **kwargs: Any) -> Any:
        found = resolve(*args, **kwargs)
        up.world.user(DAVE, "Dave Elsewhere")  # the other callback made the account meanwhile
        return found

    monkeypatch.setattr(flow, "resolve", racing)
    landed(up.oidc.sign_in(), "oidc.failed", next=NEXT)
    with reading(up.world.database) as s:
        assert s.scalar(select(func.count()).select_from(UserRow).where(UserRow.email_key == DAVE)) == 1
    assert identities(up) == []
    assert up.oidc.session_user() is None


def test_an_oidc_sign_in_with_a_verified_email_links(up: SignUp) -> None:
    """The provider's verified email links Dave to his person in People (M10 spec §4.2)."""
    acme, world = up.acme, up.world
    up.provider()
    basics = {"country": "DE", "region": "BY", "time_zone": "Europe/Berlin"}
    assert acme.call(acme.alice, "PATCH", "/organization", basics).status_code == 200
    people = "/api/v1/plugins/products/people"
    made_person = world.call(
        "POST",
        people,
        {"name": "Dave", "fields": {"email": DAVE}},
        session=acme.session(acme.alice),
        organization=acme.id,
    )
    assert made_person.status_code == 201, made_person.text
    world.state.scheduler.run_due_jobs()  # the nightly check too: a link seen later is the sign-in's
    made(acme, acme.alice, DAVE)
    up.signed_up()
    dave = up.dave()
    assert dave is not None
    world.state.scheduler.run_due_jobs()
    person = world.call(
        "GET", f"/api/v1/resources/{made_person.json()['id']}", session=acme.session(acme.alice), organization=acme.id
    )
    assert person.json()["user_id"] == str(dave.id)
