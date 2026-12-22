"""A provider bound to an organization (`organization_id`) acts only within it (docs/self-hosting.md, "Who gets in"):
whoever runs that provider can make it assert any address, so it accepts only its organization's invitations and
auto-join, a new account through it joins that organization alone, and it links by email only to an account of that
organization and of no other (any other account proves itself first, and one that can't is refused). A provider's
`email_domains`, when set, are the only addresses it's trusted for. An instance-wide provider is trusted for every
address, as before. An account a bound provider makes is verified only at its own `email_domains` or its organization's
auto-join domains (the instance admin's say): at any other address it may not be the address's owner's, so it gets no
second factor, and the owner's reset takes it whole, its identities too."""

import uuid
from collections.abc import Iterator
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_app.storage import InvitationRow, MembershipRow, OrganizationRow, UserRow, reading, writing

from ..conftest import FakeClock, Secrets
from ..helpers import LOCAL
from .conftest import fragment_code, problem
from .test_oidc_flow import NEXT, Flow, flow_world, landed
from .test_oidc_sign_up import APP, DAVE, SignUp, identities
from .test_organization_admin import make_acme
from .test_unverified_accounts import OWNER_PASSWORD, signed

BOSS = "boss@other.example"


@pytest.fixture
def up(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[SignUp]:
    made_world, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, providers=[])
    with made_world as world:
        ivan = world.user("ivan@x.example", "Ivan Admin", instance_admin=True)
        yield SignUp(Flow(world, idp, fetches), make_acme(world), ivan)


def other_organization(up: SignUp) -> uuid.UUID:
    """Other: Olga's organization, apart from Acme."""
    olga = up.world.user("olga@other.example", "Olga")
    other = up.world.organization("Other", olga)
    up.world.state.scheduler.bootstrap_owner(str(other), str(olga.id))
    return other


def as_person(up: SignUp, email: str) -> None:
    """What the provider's admin makes it say: any address, verified."""
    up.oidc.idp.claims.update(email=email, email_verified=True)
    up.world.client.cookies.clear()


def account(up: SignUp, email: str) -> UserRow | None:
    with reading(up.world.database) as s:
        return s.scalar(select(UserRow).where(UserRow.email_key == email))


def joined(up: SignUp, user_id: uuid.UUID) -> set[uuid.UUID]:
    with reading(up.world.database) as s:
        return set(s.scalars(select(MembershipRow.organization_id).where(MembershipRow.user_id == user_id)))


def member(up: SignUp, organization: uuid.UUID, user: UserRow) -> None:
    with writing(up.world.database) as s:
        s.add(MembershipRow(organization_id=organization, user_id=user.id, joined_at=up.world.clock.now()))


def claim(up: SignUp, organization: uuid.UUID, *domains: str) -> None:
    with writing(up.world.database) as s:
        row = s.get(OrganizationRow, organization)
        assert row is not None
        row.auto_join_domains = list(domains)


# --- auto-join --------------------------------------------------------------------------------------------------------


def test_an_organizations_provider_doesnt_auto_join_another_organization(up: SignUp) -> None:
    other = other_organization(up)
    claim(up, other, "other.example")  # the instance admin's, for Other's own people
    up.provider(organization_id=str(up.acme.id))  # Acme's provider, closed to sign-ups
    as_person(up, BOSS)
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert account(up, BOSS) is None and identities(up) == []


def test_an_organizations_provider_open_to_sign_ups_joins_its_organization_alone(up: SignUp) -> None:
    other = other_organization(up)
    claim(up, other, "other.example")
    up.provider(organization_id=str(up.acme.id), allow_sign_up=True)
    as_person(up, BOSS)
    response = up.oidc.sign_in()
    assert response.headers["location"] == f"{LOCAL}{NEXT}", response.headers["location"]
    made = account(up, BOSS)
    assert made is not None and joined(up, made.id) == {up.acme.id}


def test_an_organizations_provider_auto_joins_its_own_organization(up: SignUp) -> None:
    other = other_organization(up)
    claim(up, up.acme.id, "x.example")
    claim(up, other, "x.example")  # both claim it: the provider is Acme's
    up.provider(organization_id=str(up.acme.id))
    dave = up.signed_up()
    assert joined(up, dave.id) == {up.acme.id}


# --- invitations ------------------------------------------------------------------------------------------------------


def test_an_organizations_provider_doesnt_take_another_organizations_owner_invitation(up: SignUp) -> None:
    other = other_organization(up)
    session = up.world.sign_in(up.ivan)
    given = up.world.call("POST", f"{APP}/instance/organizations/{other}/owner", {"email": BOSS}, session=session)
    assert given.status_code == 200, given.text
    up.provider(organization_id=str(up.acme.id))
    as_person(up, BOSS)
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert account(up, BOSS) is None
    assert len(up.world.state.scheduler.owner_ids(str(other))) == 1  # Olga alone
    with reading(up.world.database) as s:  # still waiting for its own person
        assert s.scalar(select(InvitationRow.accepted_at).where(InvitationRow.email_key == BOSS)) is None


def test_an_instance_wide_provider_takes_any_organizations_invitation(up: SignUp) -> None:
    other = other_organization(up)
    session = up.world.sign_in(up.ivan)
    given = up.world.call("POST", f"{APP}/instance/organizations/{other}/owner", {"email": BOSS}, session=session)
    assert given.status_code == 200, given.text
    up.provider()  # trusted for every address
    as_person(up, BOSS)
    response = up.oidc.sign_in()
    assert response.headers["location"] == f"{LOCAL}{NEXT}", response.headers["location"]
    made = account(up, BOSS)
    assert made is not None and joined(up, made.id) == {other}
    assert str(made.id) in up.world.state.scheduler.owner_ids(str(other))


# --- linking by email -------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("where", ["other", "acme and other", "nowhere"])
def test_an_organizations_provider_doesnt_link_an_account_it_cant_vouch_for(up: SignUp, where: str) -> None:
    """Pat signs in only through a provider (no password, no second factor): nothing to prove the link with."""
    other = other_organization(up)
    pat = up.world.user("pat@other.example", "Pat", password=None)
    if "acme" in where:
        member(up, up.acme.id, pat)
    if "other" in where:
        member(up, other, pat)
    up.provider(organization_id=str(up.acme.id), link_by_email=True)
    as_person(up, "pat@other.example")
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert up.oidc.session_user() is None and identities(up) == []


def test_an_organizations_provider_asks_another_organizations_account_for_its_proof(up: SignUp) -> None:
    other = other_organization(up)
    pat = up.world.user("pat@other.example", "Pat")  # with a password: Pat can prove the link
    member(up, other, pat)
    up.provider(organization_id=str(up.acme.id), link_by_email=True)
    as_person(up, "pat@other.example")
    location = urlsplit(up.oidc.sign_in().headers["location"])
    assert location.path == "/sign-in/link" and parse_qs(location.query)["next"] == [NEXT], location
    assert up.oidc.session_user() is None and identities(up) == []


def test_an_organizations_provider_links_its_own_organizations_account(up: SignUp) -> None:
    pat = up.world.user("pat@x.example", "Pat", password=None)
    member(up, up.acme.id, pat)
    up.provider(organization_id=str(up.acme.id), link_by_email=True)
    as_person(up, "pat@x.example")
    response = up.oidc.sign_in()
    assert response.headers["location"] == f"{LOCAL}{NEXT}", response.headers["location"]
    assert up.oidc.session_user() == str(pat.id)


# --- email domains ----------------------------------------------------------------------------------------------------


def test_a_providers_email_domains_are_the_only_addresses_it_vouches_for(up: SignUp) -> None:
    up.provider(allow_sign_up=True, link_by_email=True, email_domains=["x.example"])
    as_person(up, "dave@y.example")
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert account(up, "dave@y.example") is None
    as_person(up, DAVE)
    dave = up.signed_up()  # at x.example: in
    assert identities(up) == [(dave.id, "corp", "subject-1")]
    up.oidc.idp.claims["email"] = "dave@y.example"  # the provider's address for him moved: his identity still signs in
    up.world.client.cookies.clear()
    assert up.signed_up().id == dave.id


def test_an_address_whose_domain_only_folds_to_another_isnt_the_same(up: SignUp) -> None:
    """`straße.example` and `strasse.example` are two domains (IDNA 2008), though their addresses share a key."""
    pat = up.world.user("pat@straße.example", "Pat", password=None)
    up.provider(link_by_email=True, email_domains=["strasse.example"])
    as_person(up, "pat@strasse.example")
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert up.oidc.session_user() is None and identities(up) == []
    up.provider(slug="wide", link_by_email=True)  # instance-wide, any address: still not Pat's domain
    up.world.client.cookies.clear()
    landed(up.oidc.sign_in("wide"), "oidc.not_allowed", next=NEXT)
    assert up.oidc.session_user() != str(pat.id)


# --- whom it verifies -------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("bound", "domains", "claimed", "verified"),
    [
        (False, [], False, True),  # instance-wide: trusted for every address
        (True, ["x.example"], False, True),  # at one of its own email domains
        (True, [], True, True),  # at a domain its organization auto-joins
        (True, [], False, False),  # anywhere else: its admin could make it assert any address
    ],
)
def test_an_account_a_provider_makes_is_verified_only_where_the_provider_is_trusted(
    up: SignUp, bound: bool, domains: list[str], claimed: bool, verified: bool
) -> None:
    if claimed:
        claim(up, up.acme.id, "x.example")
    home = {"organization_id": str(up.acme.id)} if bound else {}
    up.provider(allow_sign_up=True, email_domains=domains, **home)
    dave = up.signed_up()
    assert (dave.email_verified_at is not None) is verified
    assert joined(up, dave.id) == ({up.acme.id} if bound else set())


def test_an_organizations_own_invitation_through_its_provider_verifies_no_other_domains_address(up: SignUp) -> None:
    """Acme's provider, closed to sign-ups: Acme invites the boss of Other, its provider asserts that address."""
    other_organization(up)
    up.provider(organization_id=str(up.acme.id))
    session = up.world.sign_in(up.acme.alice, up.acme.id)
    invited = up.world.call(
        "POST", f"{APP}/organization/invitations", {"email": BOSS}, session=session, organization=up.acme.id
    )
    assert invited.status_code == 201, invited.text
    as_person(up, BOSS)
    assert up.oidc.sign_in().headers["location"] == f"{LOCAL}{NEXT}"
    made = account(up, BOSS)
    assert made is not None and joined(up, made.id) == {up.acme.id}
    assert made.email_verified_at is None


def test_an_organizations_provider_cant_keep_another_domains_address_from_its_owner(up: SignUp) -> None:
    """Acme's provider makes an account for the boss of Other: it can't set up a second factor, even freshly signed in
    at the provider, the boss's reset takes it with its identity, and Acme's provider doesn't sign in as it after,
    not once it's Other's owner either."""
    other = other_organization(up)
    up.provider(organization_id=str(up.acme.id), allow_sign_up=True)
    as_person(up, BOSS)
    up.oidc.idp.token_changes["auth_time"] = int(up.world.clock.now().timestamp())  # a fresh sign-in there
    assert up.oidc.sign_in().headers["location"] == f"{LOCAL}{NEXT}"
    made = account(up, BOSS)
    assert made is not None and made.email_verified_at is None
    client = up.world.client
    csrf = {"X-CSRF-Token": client.get(f"{APP}/session").json()["csrf_token"], "Origin": LOCAL}
    problem(client.post(f"{APP}/me/totp", headers=csrf), 409, "email.unverified")
    problem(client.post(f"{APP}/me/totp/confirm", json={"code": "123456"}, headers=csrf), 409, "email.unverified")
    # The boss takes the account with a reset: it keeps nothing of what Acme's provider made.
    client.cookies.clear()
    assert up.world.call("POST", f"{APP}/auth/forgot-password", {"email": BOSS}).status_code == 202
    code = fragment_code(up.world.outbox.last("reset_password").values["link"])
    up.world.secrets.secret(code)
    boss = signed(
        up.world, up.world.call("POST", f"{APP}/auth/reset-password", {"code": code, "password": OWNER_PASSWORD})
    )
    assert [row for row in identities(up) if row[0] == made.id] == []
    # The instance admin makes the boss Other's owner; the boss accepts.
    given = up.world.call(
        "POST", f"{APP}/instance/organizations/{other}/owner", {"email": BOSS}, session=up.world.sign_in(up.ivan)
    )
    assert given.status_code == 200, given.text
    link = given.json().get("link") or up.world.outbox.last("invitation").values["link"]
    invitation = fragment_code(link)
    up.world.secrets.secret(invitation)
    accepted = up.world.call("POST", f"{APP}/invitations/accept", {"code": invitation}, session=boss)
    assert accepted.status_code == 200, accepted.text
    assert str(made.id) in up.world.state.scheduler.owner_ids(str(other))
    as_person(up, BOSS)
    landed(up.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert up.oidc.session_user() is None and [row for row in identities(up) if row[0] == made.id] == []
