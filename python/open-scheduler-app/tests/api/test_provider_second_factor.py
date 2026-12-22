"""The exemption from an organization's `require_2fa` through providers that check a second factor themselves
(`checks_second_factor`): an account whose only ways in are such providers is exempt, with its sessions, API tokens and
MCP; any other account only in a session such a provider began. Judged on each request, so it ends with the setting,
the provider, a password or an identity elsewhere; the tokens are refused then, not deleted."""

import json
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import event, select

from open_scheduler.storage import Database
from open_scheduler_ai.testing import FakeProvider
from open_scheduler_app.accounts import new_password
from open_scheduler_app.org_settings import OrganizationSettings, store_settings
from open_scheduler_app.sessions import SessionStarted
from open_scheduler_app.storage import (
    ApiTokenRow,
    IdentityRow,
    OidcProviderRow,
    OrganizationRow,
    UserRow,
    reading,
    writing,
)

from ..conftest import FakeClock, Secrets
from ..helpers import LOCAL, PASSWORD
from ..oidc_provider import Fetches, IdentityProvider
from .conftest import ORG, World, make_world, problem
from .test_instance_ai import with_ai
from .test_instance_oidc import CLIENT_SECRET, ISSUER, OTHER, Admin, environment
from .test_mcp_app import INITIALIZE, MCP
from .test_oidc_flow import Flow
from .test_tokens import as_token, make_token

APP = "/api/app/v1"
SETUP = "second_factor.setup_required"


@dataclass
class Exempt:
    """Ivan, the instance admin, with two saved providers that check the second factor, `corp` and `partner`; and
    Acme, which asks everyone for a second factor, and whose owner is Alice, with an identity at `corp`."""

    admin: Admin
    flow: Flow
    partner: IdentityProvider
    providers: dict[str, str]  # slug → id
    alice: UserRow
    acme: uuid.UUID

    @property
    def world(self) -> World:
        return self.admin.world

    def require(self, value: Any) -> None:
        with writing(self.world.database) as s:
            organization = s.get(OrganizationRow, self.acme)
            assert organization is not None
            store_settings(organization, OrganizationSettings(require_2fa=value))

    def set(self, slug: str, **changes: Any) -> None:
        """The instance admin changes the provider."""
        self.admin.ok("PATCH", f"/v1/instance/oidc-providers/{self.providers[slug]}", changes)

    def identity(self, slug: str, issuer: str, subject: str = "alice-sub") -> None:
        now = self.world.clock.now()
        with writing(self.world.database) as s:
            s.add(IdentityRow(id=uuid.uuid4(), user_id=self.alice.id, provider=slug, issuer=issuer, subject=subject,
                              email=None, created_at=now, last_used_at=now))  # fmt: skip

    def forget_identities(self) -> None:
        with writing(self.world.database) as s:
            for row in s.scalars(select(IdentityRow).where(IdentityRow.user_id == self.alice.id)):
                s.delete(row)

    def password(self) -> None:
        prepared = new_password(PASSWORD, self.alice.email)
        with writing(self.world.database) as s:
            found = s.get(UserRow, self.alice.id)
            assert found is not None
            found.password_hash = prepared.hash

    def through(self, slug: str = "corp") -> SessionStarted:
        """Alice signed in through the provider."""
        idp = self.flow.idp if slug == "corp" else self.partner
        idp.subject = "alice-sub"
        idp.claims["email"] = "alice@x.example"
        idp.token_changes["auth_time"] = int(self.world.clock.now().timestamp())  # a fresh one: it may make tokens
        self.world.client.cookies.clear()
        answer = Flow(self.world, idp, self.flow.fetches).sign_in(slug, "/")
        assert answer.headers["location"] == f"{LOCAL}/", answer.headers
        return self.session()

    def session(self) -> SessionStarted:
        """The session whose cookie the client just got."""
        cookie = self.world.client.cookies["os_session"]
        read = self.world.client.get(f"{APP}/session")
        assert read.status_code == 200, read.text
        return SessionStarted(cookie, read.json()["csrf_token"], self.world.clock.now(), uuid.uuid4())

    def workspaces(self, asking: SessionStarted | str) -> Any:
        path = "/api/v1/workspaces"
        if isinstance(asking, str):
            return as_token(self.world, "GET", path, asking)
        return self.world.call("GET", path, session=asking, organization=self.acme)

    def passes(self, *asking: SessionStarted | str) -> None:
        for one in asking:
            answer = self.workspaces(one)
            assert answer.status_code == 200, answer.text
            if isinstance(one, SessionStarted):
                read = self.world.call("GET", f"{APP}/session", session=one)
                assert read.json()["second_factor_required"] is False

    def refused(self, *asking: SessionStarted | str) -> None:
        for one in asking:
            problem(self.workspaces(one), 403, SETUP)
            if isinstance(one, SessionStarted):
                read = self.world.call("GET", f"{APP}/session", session=one)
                assert read.json()["second_factor_required"] is True


@pytest.fixture
def exempt(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[Exempt]:
    secrets.secret(CLIENT_SECRET)
    with_ai(monkeypatch, fake=FakeProvider())
    fetches = Fetches()
    corp = fetches.add(IdentityProvider(ISSUER, clock=clock.now))
    partner = fetches.add(IdentityProvider(OTHER, clock=clock.now))
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets, fetch=fetches) as world:
        admin = Admin(world, world.user("ivan@x.example", "Ivan Admin", instance_admin=True), fetches)
        made = {
            slug: admin.create(slug=slug, issuer=issuer, checks_second_factor=True, link_by_email=True)["id"]
            for slug, issuer in (("corp", ISSUER), ("partner", OTHER))
        }
        alice = world.user("alice@x.example", "Alice", password=None)
        acme = world.organization("Acme", alice)
        world.state.scheduler.bootstrap_owner(str(acme), str(alice.id))
        found = Exempt(admin, Flow(world, corp, fetches), partner, made, alice, acme)
        found.identity("corp", ISSUER)
        found.require("everyone")
        yield found


# --- an account whose only ways in check the second factor ------------------------------------------------------------


@pytest.mark.parametrize("asked", ["everyone", "admins"])
def test_its_sessions_tokens_and_mcp_work(exempt: Exempt, asked: str) -> None:
    exempt.require(asked)
    world = exempt.world
    session = exempt.through()
    token = make_token(world, session)
    exempt.passes(session, token)
    people = world.call("GET", f"{APP}/organization/people", session=session, organization=exempt.acme)
    assert people.status_code == 200, people.text
    named = {ORG: str(exempt.acme)}
    turned = world.call("PUT", "/api/v1/plugins/ai/settings", {"mcp": True}, session=session, headers=named)
    assert turned.status_code == 200, turned.text
    for read_only in (False, True):
        assistant = make_token(world, session, name=f"Assistant {read_only}", read_only=read_only)
        answer = as_token(world, "POST", MCP, assistant, INITIALIZE)
        assert answer.status_code == 200, answer.text


@pytest.mark.parametrize("change", [{"checks_second_factor": False}, {"enabled": False}])
def test_it_ends_at_once_with_the_setting_or_the_provider(exempt: Exempt, change: dict[str, Any]) -> None:
    session = exempt.through()
    token = make_token(exempt.world, session)
    exempt.passes(session, token)
    exempt.set("corp", **change)
    exempt.refused(session, token)
    problem(as_token(exempt.world, "POST", MCP, token, INITIALIZE), 403, SETUP)
    exempt.set("corp", **{name: not value for name, value in change.items()})
    exempt.passes(session, token)  # refused meanwhile, not deleted


def test_a_session_begun_before_the_setting_counts_too(exempt: Exempt) -> None:
    exempt.set("corp", checks_second_factor=False)
    session = exempt.through()
    token = make_token(exempt.world, session)
    exempt.refused(session, token)
    exempt.set("corp", checks_second_factor=True)
    exempt.passes(session, token)


def test_a_password_ends_it(exempt: Exempt) -> None:
    session = exempt.through()
    token = make_token(exempt.world, session)
    exempt.password()
    exempt.refused(token)
    exempt.passes(session)  # its own sign-in was checked
    with reading(exempt.world.database) as s:
        assert s.scalars(select(ApiTokenRow)).one().user_id == exempt.alice.id
    exempt.world.totp_for(exempt.alice)
    exempt.passes(token)  # a second factor of the account's own


def test_a_reset_gives_a_password_so_ends_it(exempt: Exempt) -> None:
    world = exempt.world
    exempt.passes(exempt.through())
    world.client.cookies.clear()
    asked = world.client.post(f"{APP}/auth/forgot-password", json={"email": "alice@x.example"})
    assert asked.status_code == 202
    code = world.outbox.last("reset_password").values["link"].split("#code=", 1)[1]
    done = world.client.post(f"{APP}/auth/reset-password", json={"code": code, "password": PASSWORD})
    assert done.status_code == 200, done.text
    session = exempt.session()
    exempt.refused(session, make_token(world, session))


def test_an_identity_elsewhere_ends_it_unless_that_provider_checks_too(exempt: Exempt) -> None:
    session = exempt.through()
    token = make_token(exempt.world, session)
    exempt.identity("partner", OTHER)
    exempt.passes(session, token)
    exempt.set("partner", checks_second_factor=False)
    exempt.refused(token)
    exempt.passes(session)  # corp's, which still checks
    elsewhere = exempt.through("partner")
    exempt.refused(elsewhere, token)
    exempt.set("partner", checks_second_factor=True, enabled=False)
    exempt.refused(token)


def test_an_identity_at_no_provider_or_none_at_all_is_not_exempt(exempt: Exempt) -> None:
    token = make_token(exempt.world, exempt.through())
    exempt.identity("gone", "https://gone.example.test")  # a provider that isn't there any more
    exempt.refused(token)
    exempt.forget_identities()
    exempt.refused(token)  # no way in at all isn't a checked one
    exempt.identity("corp", "https://corp.before.example.test")  # the slug, at another issuer
    exempt.refused(token)
    exempt.forget_identities()
    exempt.identity("corp", ISSUER)
    exempt.passes(token)


def test_an_instance_admin_is_judged_alike(exempt: Exempt) -> None:
    token = make_token(exempt.world, exempt.through())
    with writing(exempt.world.database) as s:
        found = s.get(UserRow, exempt.alice.id)
        assert found is not None
        found.instance_admin = True
    exempt.passes(token)
    exempt.password()
    exempt.refused(token)


def test_a_disabled_account_gets_nothing_from_it(exempt: Exempt) -> None:
    session = exempt.through()
    token = make_token(exempt.world, session)
    with writing(exempt.world.database) as s:
        found = s.get(UserRow, exempt.alice.id)
        assert found is not None
        found.disabled_at = exempt.world.clock.now()
    problem(exempt.workspaces(token), 401, "token.invalid")
    assert exempt.workspaces(session).status_code == 401


# --- an account with other ways in ------------------------------------------------------------------------------------


def test_a_password_account_is_exempt_only_in_the_providers_session(exempt: Exempt) -> None:
    exempt.password()
    through = exempt.through()
    token = make_token(exempt.world, through)
    exempt.passes(through)
    exempt.refused(token)
    signed = exempt.world.login("alice@x.example")
    assert signed.status_code == 200 and signed.json()["status"] == "signed_in", signed.text
    by_password = exempt.session()
    exempt.refused(by_password)
    exempt.set("corp", checks_second_factor=False)
    exempt.refused(through, by_password, token)
    exempt.set("corp", checks_second_factor=True)
    exempt.passes(through)
    exempt.refused(by_password, token)
    exempt.set("corp", enabled=False)
    exempt.refused(through, by_password, token)


def test_a_password_account_whose_other_provider_checks_loses_it_with_the_sessions_own(exempt: Exempt) -> None:
    """Corp's session on an account with a password and an identity at partner too, which still checks."""
    exempt.password()
    through = exempt.through()
    exempt.identity("partner", OTHER)
    exempt.passes(through)
    exempt.set("corp", checks_second_factor=False)
    exempt.refused(through)


@pytest.mark.parametrize("password", [False, True])
def test_a_session_ends_it_when_its_provider_moves_to_another_issuer(exempt: Exempt, password: bool) -> None:
    """The slug is the same, but nobody has signed in at the issuer it names now, which checks as well."""
    if password:
        exempt.password()
    through = exempt.through()
    exempt.passes(through)
    exempt.set("partner", enabled=False)
    with writing(exempt.world.database) as s:
        for row in s.scalars(select(OidcProviderRow).where(OidcProviderRow.slug == "corp")):
            row.issuer = OTHER
    exempt.refused(through)


def test_a_session_ends_it_when_its_sign_in_is_unlinked(exempt: Exempt) -> None:
    exempt.password()
    through = exempt.through()
    exempt.passes(through)
    exempt.forget_identities()
    exempt.refused(through)


def test_a_session_from_a_proven_link_counts_as_the_providers(exempt: Exempt) -> None:
    exempt.forget_identities()
    exempt.password()
    world = exempt.world
    exempt.flow.idp.subject = "alice-sub"
    exempt.flow.idp.claims["email"] = "alice@x.example"
    exempt.flow.idp.token_changes["auth_time"] = int(world.clock.now().timestamp())
    world.client.cookies.clear()
    to_link = exempt.flow.sign_in(next_path="/")
    assert "/sign-in/link" in to_link.headers["location"]
    linked = world.client.post(f"{APP}/auth/oidc/link", json={"password": PASSWORD}, headers={"Origin": LOCAL})
    assert linked.status_code == 200 and linked.json()["status"] == "signed_in", linked.text
    session = exempt.session()
    exempt.passes(session)
    exempt.refused(make_token(world, session))  # the account has a password too
    exempt.set("corp", checks_second_factor=False)
    exempt.refused(session)


# --- a provider bound to an organization ------------------------------------------------------------------------------


@pytest.mark.parametrize("password", [False, True])
def test_a_provider_bound_to_another_organization_exempts_nobody_here(exempt: Exempt, password: bool) -> None:
    """A provider bound to an organization speaks for that organization alone: its word that it checked a second
    factor passes that organization's `require_2fa`, never another's; an instance-wide one's passes every one."""
    if password:
        exempt.password()
    world = exempt.world
    other = world.organization("Other", world.user("olga@other.example", "Olga"))
    exempt.set("corp", organization_id=str(other))
    through = exempt.through()
    token = make_token(world, through)
    exempt.refused(through, token)
    exempt.set("corp", organization_id=str(exempt.acme))
    exempt.passes(through)
    (exempt.refused if password else exempt.passes)(token)
    exempt.set("corp", organization_id=None)
    exempt.passes(through)


# --- the environment's providers, and the cost ------------------------------------------------------------------------


def test_the_environments_providers_count_and_shadow_the_saved(
    exempt: Exempt,
    database: Database,
    clock: FakeClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secrets: Secrets,
) -> None:
    token = make_token(exempt.world, exempt.through())
    corp = json.loads(environment({"slug": "corp", "name": "Corp", "issuer": ISSUER, "client_id": "open-scheduler"}))[0]
    for given, passes in (
        (corp | {"checks_second_factor": True}, True),
        (corp, False),  # the saved one checks, but isn't used
        (corp | {"checks_second_factor": True, "enabled": False}, False),
        (corp | {"checks_second_factor": True, "issuer": OTHER}, False),
        (corp | {"checks_second_factor": True, "organization_id": str(uuid.uuid4())}, False),  # another's
        (corp | {"checks_second_factor": True, "organization_id": str(exempt.acme)}, True),  # Acme's own
    ):
        with make_world(
            database, clock, tmp_path / "data", monkeypatch, secrets, fetch=exempt.flow.fetches,
            OIDC_PROVIDERS=environment(given),
        ) as world:  # fmt: skip
            answer = as_token(world, "GET", "/api/v1/workspaces", token)
            if passes:
                assert answer.status_code == 200, answer.text
            else:
                problem(answer, 403, SETUP)


def test_a_tokens_request_reads_at_most_twice_more_and_only_when_asked(exempt: Exempt) -> None:
    """The identities and the providers are read only for an account without a password or a second factor, in an
    organization that asks for one."""
    token = make_token(exempt.world, exempt.through())
    exempt.passes(token)  # notes the token's use, once a minute

    def read() -> list[str]:
        found: list[str] = []

        def note(*args: Any) -> None:
            found.append(str(args[2]))

        engine = exempt.world.state.database.engine
        event.listen(engine, "before_cursor_execute", note)
        try:
            exempt.workspaces(token)
        finally:
            event.remove(engine, "before_cursor_execute", note)
        return [text for text in found if "osa_identity" in text or "osa_oidc_provider" in text]

    assert 1 <= len(read()) <= 2
    exempt.require("off")
    assert read() == []
    exempt.require("everyone")
    exempt.password()
    assert read() == []
