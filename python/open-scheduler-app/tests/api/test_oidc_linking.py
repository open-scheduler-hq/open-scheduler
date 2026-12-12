"""Linking an account to a provider, unlinking, and re-authenticating through one (M7 spec §7.3, done-when 11's last
sentence; part E plan, decisions 20 to 22; Task 13). An email links only after its account's owner proves it, and
never an account whose own email is unverified (the squatter test)."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_app.sessions import SessionStarted
from open_scheduler_app.storage import IdentityRow, SessionRow, UserRow, reading

from ..conftest import FakeClock, Secrets
from ..helpers import LOCAL, PASSWORD
from .conftest import World, fragment_code, problem
from .test_oidc_flow import ISSUER, NEXT, Flow, env_provider, flow_world, known, landed

APP = "/api/app/v1"
NEW_PASSWORD = "a brand new passphrase"
SETTINGS = "/settings/sign-in"


@dataclass
class Linking:
    oidc: Flow

    @property
    def world(self) -> World:
        return self.oidc.world

    def identities(self) -> list[tuple[uuid.UUID, str]]:
        with reading(self.world.database) as s:
            return [
                (row.user_id, row.subject) for row in s.scalars(select(IdentityRow).order_by(IdentityRow.created_at))
            ]

    def as_alice(self, subject: str = "alice-sub") -> None:
        """The provider's person is Alice, with her verified email."""
        self.oidc.idp.subject = subject
        self.oidc.idp.claims["email"] = "alice@x.example"

    def to_link(self) -> Any:
        """A provider sign-in that leads to the link screen; the link cookie in the client."""
        self.world.client.cookies.clear()
        response = self.oidc.sign_in()
        location = urlsplit(response.headers["location"])
        assert location.path == "/sign-in/link" and parse_qs(location.query)["next"] == [NEXT], location
        return response

    def link(self, body: dict[str, Any]) -> Any:
        return self.world.client.post(f"{APP}/auth/oidc/link", json=body, headers={"Origin": LOCAL})

    def from_settings(self, session: SessionStarted, slug: str = "corp", next_path: str = SETTINGS) -> Any:
        started = self.world.call("POST", f"{APP}/me/identities/{slug}", {"next": next_path}, session=session)
        assert started.status_code == 200, started.text
        return started.json()["redirect"]

    def back(self, redirect: str) -> Any:
        """The provider's approval of `redirect`, and its callback with the client's cookies."""
        query = self.oidc.idp.approve(redirect)
        response = self.world.client.get(f"{APP}/auth/oidc/corp/callback", params=query, follow_redirects=False)
        assert response.status_code == 302, response.text
        return response


@pytest.fixture
def linking(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[Linking]:
    given = [env_provider() | {"link_by_email": True}]
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, providers=given)
    with made as world:
        yield Linking(Flow(world, idp, fetches))


def stale(world: World) -> None:
    """Past the ten minutes a sign-in counts as proof of who's there."""
    world.clock.advance(timedelta(minutes=11))


# --- linking by email -------------------------------------------------------------------------------------------------


def test_an_email_with_a_password_links_only_with_the_password(linking: Linking) -> None:
    world = linking.world
    alice = world.user("alice@x.example", "Alice")
    linking.as_alice()
    response = linking.to_link()
    assert not any(h.startswith("os_session=") for h in response.headers.get_list("set-cookie"))
    link_cookie = world.client.cookies["os_link"]
    assert linking.oidc.session_user() is None
    problem(linking.link({"password": "not her password"}), 403, "password.wrong")
    assert linking.identities() == []
    signed = linking.link({"password": PASSWORD})
    assert signed.status_code == 200, signed.text
    assert signed.json()["status"] == "signed_in"
    assert linking.identities() == [(alice.id, "alice-sub")]
    assert linking.oidc.session_user() == str(alice.id)
    mail = world.outbox.last("identity_linked")
    assert mail.to == "alice@x.example" and mail.values["provider"] == "Corp"
    with reading(world.database) as s:
        assert s.scalars(select(SessionRow.how).where(SessionRow.user_id == alice.id)).all() == ["oidc:corp"]
    world.client.cookies.clear()
    world.client.cookies.set("os_link", link_cookie)
    problem(linking.link({"password": PASSWORD}), 401, "oidc.expired")  # the pending link worked once


def test_an_email_with_a_second_factor_needs_its_code_too(linking: Linking) -> None:
    world = linking.world
    alice = world.user("alice@x.example", "Alice")
    world.totp_for(alice)
    linking.as_alice()
    linking.to_link()
    problem(linking.link({"password": PASSWORD}), 403, "second_factor.required")
    assert linking.identities() == []
    signed = linking.link({"password": PASSWORD, "code": world.next_code(alice)})
    assert signed.status_code == 200, signed.text
    assert linking.identities() == [(alice.id, "alice-sub")]


def test_an_instance_admins_email_links_from_settings_only(linking: Linking) -> None:
    linking.world.user("alice@x.example", "Alice", instance_admin=True)
    linking.as_alice()
    landed(linking.oidc.sign_in(), "oidc.link_from_settings", next=NEXT)
    assert linking.identities() == []


def test_a_provider_that_doesnt_link_by_email(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets)
    with made as world:
        linking = Linking(Flow(world, idp, fetches))
        world.user("alice@x.example", "Alice")
        linking.as_alice()
        landed(linking.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
        assert linking.identities() == []


def test_a_passwordless_verified_account_links_at_once(linking: Linking) -> None:
    world = linking.world
    alice = world.user("alice@x.example", "Alice", password=None)
    linking.as_alice()
    response = linking.oidc.sign_in()
    assert response.headers["location"] == f"{LOCAL}{NEXT}"
    assert linking.oidc.session_user() == str(alice.id)
    assert linking.identities() == [(alice.id, "alice-sub")]
    assert world.outbox.last("identity_linked").to == "alice@x.example"


def test_the_squatter_test(linking: Linking) -> None:
    """Mallory signs up with Alice's address before Alice has an account: the address is unverified, so Alice's
    provider never links to it, Mallory can't link a provider to it, and once Alice takes the account back through
    her mailbox, Mallory's sessions end and her own provider identity reaches nothing."""
    world = linking.world
    world.settings("instance", {"sign_up": True})
    signed_up = world.call(
        "POST", f"{APP}/auth/sign-up", {"email": "alice@x.example", "password": PASSWORD, "name": "Not Alice"}
    )
    assert signed_up.status_code == 202, signed_up.text
    linking.as_alice()
    landed(linking.oidc.sign_in(), "oidc.not_allowed", next=NEXT)  # Alice's provider: the account's email is unverified
    assert linking.identities() == []
    world.client.cookies.clear()
    assert world.login("alice@x.example").status_code == 200  # Mallory, with the password she chose
    with reading(world.database) as s:
        mallory = s.scalars(select(UserRow).where(UserRow.email_key == "alice@x.example")).one()
    malloryss = world.sign_in(mallory)
    problem(world.call("POST", f"{APP}/me/identities/corp", {}, session=malloryss), 409, "email.unverified")
    world.client.cookies.clear()
    world.call("POST", f"{APP}/auth/forgot-password", {"email": "alice@x.example"})  # Alice, at her mailbox
    code = world.secrets.secret(fragment_code(world.outbox.last("reset_password").values["link"]))
    reset = world.call("POST", f"{APP}/auth/reset-password", {"code": code, "password": NEW_PASSWORD})
    assert reset.status_code == 200, reset.text
    problem(world.call("GET", f"{APP}/session", session=malloryss), 401, "auth.required")
    linking.oidc.idp.subject = "mallory-sub"
    linking.oidc.idp.claims["email"] = "mallory@x.example"
    landed(linking.oidc.sign_in(), "oidc.not_allowed", next=NEXT)
    assert linking.identities() == []


def test_a_reset_ends_pending_links(linking: Linking) -> None:
    world = linking.world
    world.user("alice@x.example", "Alice")
    linking.as_alice()
    linking.to_link()
    link_cookie = world.client.cookies["os_link"]
    world.call("POST", f"{APP}/auth/forgot-password", {"email": "alice@x.example"})
    code = world.secrets.secret(fragment_code(world.outbox.last("reset_password").values["link"]))
    assert world.call("POST", f"{APP}/auth/reset-password", {"code": code, "password": NEW_PASSWORD}).status_code == 200
    world.client.cookies.clear()
    world.client.cookies.set("os_link", link_cookie)
    problem(linking.link({"password": NEW_PASSWORD}), 401, "oidc.expired")
    assert linking.identities() == []


# --- from settings ----------------------------------------------------------------------------------------------------


def test_linking_from_settings(linking: Linking) -> None:
    world = linking.world
    alice = world.user("alice@x.example", "Alice")
    session = world.sign_in(alice)
    stale(world)
    problem(world.call("POST", f"{APP}/me/identities/corp", {}, session=session), 403, "reauth.required")
    session = world.sign_in(alice)
    linking.oidc.idp.subject = "alice-elsewhere"
    linking.oidc.idp.claims["email"] = "someone@else.example"  # any address: she proved who she is here
    redirect = linking.from_settings(session)
    assert urlsplit(redirect).netloc == urlsplit(ISSUER).netloc
    response = linking.back(redirect)
    assert response.headers["location"] == f"{LOCAL}{SETTINGS}"
    assert linking.identities() == [(alice.id, "alice-elsewhere")]
    linked = world.outbox.last("identity_linked")
    # The provider-side account, so the owner can tell their own link from someone else's (review of M7 part E, M6).
    assert linked.to == "alice@x.example" and linked.values["identity"] == "someone@else.example"
    listed = world.call("GET", f"{APP}/me/identities", session=session)
    assert listed.status_code == 200, listed.text
    [item] = listed.json()["items"]
    assert (item["provider"], item["name"], item["email"]) == ("corp", "Corp", "someone@else.example")
    problem(world.call("POST", f"{APP}/me/identities/corp", {}, session=session), 409, "identity.exists")


def test_linking_from_settings_links_to_the_sessions_user_only(linking: Linking) -> None:
    world = linking.world
    alice, bob = world.user("alice@x.example", "Alice"), world.user("bob@x.example", "Bob")
    redirect = linking.from_settings(world.sign_in(alice))
    login = world.client.cookies["os_oidc"]
    bobs = world.sign_in(bob)  # the session cookie is now Bob's
    world.client.cookies.clear()
    world.client.cookies.set("os_session", bobs.session_id)
    world.client.cookies.set("os_oidc", login)
    page = urlsplit(linking.back(redirect).headers["location"])
    assert page.path == SETTINGS and parse_qs(page.query)["oidc_error"] == ["oidc.failed"]
    assert linking.identities() == []


def test_an_identity_linked_elsewhere_is_taken(linking: Linking) -> None:
    world = linking.world
    alice = world.user("alice@x.example", "Alice")
    bob = known(world, "bob@x.example", subject="shared-sub")
    linking.oidc.idp.subject = "shared-sub"
    page = urlsplit(linking.back(linking.from_settings(world.sign_in(alice))).headers["location"])
    assert page.path == SETTINGS and parse_qs(page.query)["oidc_error"] == ["identity.taken"]
    assert linking.identities() == [(bob.id, "shared-sub")]


def test_unlinking(linking: Linking) -> None:
    world = linking.world
    alice = world.user("alice@x.example", "Alice")
    dave = known(world, password=None)  # no password: the identity is his only way in
    with reading(world.database) as s:
        daves = s.scalars(select(IdentityRow.id).where(IdentityRow.user_id == dave.id)).one()
    session = world.sign_in(dave)
    problem(world.call("DELETE", f"{APP}/me/identities/{daves}", session=session), 409, "identity.last_way")
    linking.oidc.idp.subject = "alice-sub"
    alices_session = world.sign_in(alice)
    linking.back(linking.from_settings(alices_session))
    with reading(world.database) as s:
        alices = s.scalars(select(IdentityRow.id).where(IdentityRow.user_id == alice.id)).one()
    problem(world.call("DELETE", f"{APP}/me/identities/{daves}", session=alices_session), 404, "identity.not_found")
    stale(world)
    problem(world.call("DELETE", f"{APP}/me/identities/{alices}", session=alices_session), 403, "reauth.required")
    alices_session = world.sign_in(alice)
    assert world.call("DELETE", f"{APP}/me/identities/{alices}", session=alices_session).status_code == 204
    assert [user for user, _ in linking.identities()] == [dave.id]


# --- re-authentication through a provider -----------------------------------------------------------------------------


def confirm_at_provider(linking: Linking, session: SessionStarted, body: dict[str, Any] | None = None) -> Any:
    return linking.world.call(
        "POST", f"{APP}/auth/confirm/oidc/corp", {"next": "/settings"} | (body or {}), session=session
    )


def test_a_passwordless_account_reauthenticates_through_its_provider(linking: Linking) -> None:
    world = linking.world
    dave = known(world, password=None)
    session = world.sign_in(dave)
    stale(world)
    answer = problem(
        world.call("POST", f"{APP}/auth/confirm", {"password": "x"}, session=session), 409, "reauth.needs_provider"
    )
    assert answer["params"]["providers"] == ["corp"]
    problem(world.call("POST", f"{APP}/me/totp", session=session), 403, "reauth.required")
    started = confirm_at_provider(linking, session)
    assert started.status_code == 200, started.text
    redirect = started.json()["redirect"]
    query = parse_qs(urlsplit(redirect).query)
    assert query["prompt"] == ["login"] and query["max_age"] == ["0"]
    long_ago = world.clock.now() - timedelta(minutes=10)
    linking.oidc.idp.claims["auth_time"] = int(long_ago.timestamp())
    page = urlsplit(linking.back(redirect).headers["location"])
    assert page.path == "/settings" and parse_qs(page.query)["oidc_error"] == ["oidc.failed"]
    problem(world.call("POST", f"{APP}/me/totp", session=session), 403, "reauth.required")
    linking.oidc.idp.claims["auth_time"] = int(world.clock.now().timestamp())
    response = linking.back(confirm_at_provider(linking, session).json()["redirect"])
    assert response.headers["location"] == f"{LOCAL}/settings"
    assert world.call("POST", f"{APP}/me/totp", session=session).status_code == 200


def test_a_second_factor_comes_first_when_reauthenticating_through_a_provider(linking: Linking) -> None:
    world = linking.world
    dave = known(world, password=None)
    world.totp_for(dave)
    session = world.sessions[dave.id]
    stale(world)
    problem(confirm_at_provider(linking, session), 403, "second_factor.required")
    started = confirm_at_provider(linking, session, {"code": world.next_code(dave)})
    assert started.status_code == 200, started.text
    linking.oidc.idp.claims["auth_time"] = int(world.clock.now().timestamp())
    assert linking.back(started.json()["redirect"]).headers["location"] == f"{LOCAL}/settings"
    with reading(world.database) as s:
        row = s.scalars(select(SessionRow).where(SessionRow.user_id == dave.id)).one()
        assert row.reauthenticated_at == world.clock.now()


def test_reauthenticating_needs_an_identity_there(linking: Linking) -> None:
    world = linking.world
    alice = world.user("alice@x.example", "Alice")
    problem(confirm_at_provider(linking, world.sign_in(alice)), 409, "identity.not_linked")


@pytest.mark.parametrize(
    ("signed_in", "confirmed"),
    [(None, False), (timedelta(hours=2), False), (timedelta(minutes=1), True)],
    ids=["no auth_time", "two hours ago", "a minute ago"],
)
def test_a_sign_in_through_a_provider_confirms_only_a_fresh_sign_in_there(
    linking: Linking, signed_in: timedelta | None, confirmed: bool
) -> None:
    """Review I2: a provider may sign someone in from a session of its own hours old, without asking anything. Such a
    sign-in begins a session here, but counts as a recent confirmation only when the ID token's `auth_time` says the
    person signed in there just now, as confirming at the provider requires."""
    world = linking.world
    known(world)
    if signed_in is not None:
        linking.oidc.idp.claims["auth_time"] = int((world.clock.now() - signed_in).timestamp())
    world.client.cookies.clear()
    response = linking.oidc.sign_in()
    assert response.headers["location"] == f"{LOCAL}{NEXT}", response.headers["location"]
    csrf = world.client.get(f"{APP}/session").json()["csrf_token"]
    answer = world.client.post(f"{APP}/me/totp", headers={"X-CSRF-Token": csrf})
    if confirmed:
        assert answer.status_code == 200, answer.text
    else:
        problem(answer, 403, "reauth.required")


def test_a_second_factor_after_a_provider_keeps_its_sign_in_time(linking: Linking) -> None:
    """Review I2: with the app's second factor, the session begins when the code passes, and still counts as
    confirmed only as recently as the provider's sign-in."""
    world = linking.world
    dave = known(world)
    world.totp_for(dave)
    linking.oidc.idp.claims["auth_time"] = int((world.clock.now() - timedelta(hours=2)).timestamp())
    world.client.cookies.clear()
    response = linking.oidc.sign_in()
    assert urlsplit(response.headers["location"]).path == "/sign-in/second-factor"
    passed = world.client.post(f"{APP}/auth/login/second-factor", json={"code": world.next_code(dave)})
    assert passed.status_code == 200, passed.text
    csrf = passed.json()["csrf_token"]
    problem(world.client.delete(f"{APP}/me/totp", headers={"X-CSRF-Token": csrf}), 403, "reauth.required")
