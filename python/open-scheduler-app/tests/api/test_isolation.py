"""Isolation, route by route (CLAUDE.md §4.12): Alice, of Acme, probes Globex through every
route of the app's API: with the header naming Globex, with the ids of Globex's members and sessions, with Globex's
invitation code. Each route of the app's document has a probe in `CHECKS` (`test_every_route_has_a_probe` fails
otherwise); a route that acts in no organization is also listed in `NOT_SCOPED` with the reason, and its probe shows
it reveals nothing of Globex. An instance admin who isn't a member of Globex gets nothing of it through either API."""

import json
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler_app import invitations
from open_scheduler_app.api import render_app_openapi
from open_scheduler_app.org_settings import OrganizationSettings
from open_scheduler_app.sessions import SessionStarted
from open_scheduler_app.storage import (
    ApiTokenRow,
    GroupMemberRow,
    GroupRow,
    IdentityRow,
    InvitationRow,
    MembershipRow,
    NotificationPrefRow,
    OidcProviderRow,
    OrganizationRow,
    ProductRow,
    SessionRow,
    SettingRow,
    UserRow,
    reading,
    writing,
)
from open_scheduler_app.tokens import create_token

from ..helpers import LOCAL, PASSWORD
from .conftest import World, problem

APP = "/api/app"


@dataclass
class Two:
    """Acme (Alice's) and Globex (Bob's, with Carol, invited Dave, a workspace and Bob's sessions)."""

    world: World
    alice: UserRow
    acme: uuid.UUID
    globex: uuid.UUID
    bob: UserRow
    bobs: SessionStarted
    invitation: str
    workspace: str
    alices: SessionStarted

    def secrets(self) -> list[str]:
        """What no answer to Alice may contain."""
        return [
            str(self.globex),
            "Globex",
            "bob@x.example",
            "Bob Globex",
            "carol@x.example",
            "Carol Globex",
            "dave@x.example",
            str(self.bob.id),
            str(self.bobs.row_id),
            self.bobs.session_id,
            self.bobs.csrf_token,
            self.invitation,
            self.workspace,
        ]

    def reveals_nothing(self, response: Any) -> None:
        text = response.text + json.dumps(dict(response.headers))
        leaked = [secret for secret in self.secrets() if secret in text]
        assert not leaked, (response.status_code, leaked, response.text)

    def call(self, method: str, path: str, body: Any = None, *, header: bool = False, **more: Any) -> Any:
        """Alice's request (with the header naming Globex when `header`); checked to reveal nothing of Globex."""
        organization = self.globex if header else self.acme
        response = self.world.call(method, APP + path, body, session=self.alices, organization=organization, **more)
        self.reveals_nothing(response)
        return response

    def bob_still_signed_in(self) -> None:
        response = self.world.call("GET", f"{APP}/v1/session", session=self.bobs)
        assert response.status_code == 200 and response.json()["user"]["id"] == str(self.bob.id)

    def globex_members(self) -> set[uuid.UUID]:
        with reading(self.world.database) as s:
            return set(s.scalars(select(MembershipRow.user_id).where(MembershipRow.organization_id == self.globex)))


@pytest.fixture
def two(world: World) -> Two:
    alice = world.user("alice@x.example", "Alice Acme")
    bob = world.user("bob@x.example", "Bob Globex")
    carol = world.user("carol@x.example", "Carol Globex", verified=False)
    acme = world.organization("Acme", alice)
    globex = world.organization("Globex", bob)
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=globex, user_id=carol.id, joined_at=world.clock.now()))
        _, code = invitations.create(
            s, organization_id=globex, email="dave@x.example", invited_by=bob.id, clock=world.clock
        )
    for organization, owner in ((acme, alice), (globex, bob)):
        world.state.scheduler.bootstrap_owner(str(organization), str(owner.id))
    bobs = world.sign_in(bob, globex)
    made = world.call("POST", "/api/v1/workspaces", {"name": "Globex Secret Lab"}, session=bobs, organization=globex)
    assert made.status_code == 201, made.text
    alices = world.sign_in(alice, acme)
    return Two(world, alice, acme, globex, bob, bobs, code, "Globex Secret Lab", alices)


Probe = Callable[[Two], None]
CHECKS: dict[tuple[str, str], Probe] = {}
NOT_SCOPED: dict[tuple[str, str], str] = {}


def probe(method: str, path: str, *, not_scoped: str | None = None) -> Callable[[Probe], Probe]:
    def register(check: Probe) -> Probe:
        CHECKS[(method, path)] = check
        if not_scoped is not None:
            NOT_SCOPED[(method, path)] = not_scoped
        return check

    return register


def not_member(two: Two, method: str, path: str, body: Any = None) -> None:
    """The header naming Globex is refused before the route runs."""
    problem(two.call(method, path, body, header=True), 403, "organization.not_member")


# --- without a session -------------------------------------------------------------------------------------------


@probe("GET", "/v1/status", not_scoped="the installation's name and sign-in options, the same for everyone")
def _status(two: Two) -> None:
    assert two.call("GET", "/v1/status").status_code == 200


@probe("POST", "/v1/setup", not_scoped="the installation's first admin and organization, once, with the setup code")
def _setup(two: Two) -> None:
    body = {
        "code": "WRONG-CODE-0000-0000",
        "name": "X",
        "email": "x@x.example",
        "password": PASSWORD,
        "organization": "X",
    }
    problem(two.call("POST", "/v1/setup", body), 403, "setup.code_invalid")


@probe("POST", "/v1/auth/login", not_scoped="signs in an account; the session starts in none of Globex")
def _login(two: Two) -> None:
    response = two.world.login("alice@x.example")
    two.reveals_nothing(response)
    session = two.world.client.get(f"{APP}/v1/session").json()
    assert str(two.globex) not in json.dumps(session)
    problem(two.world.login("bob@x.example", "wrong password!"), 401, "auth.invalid")


@probe("POST", "/v1/auth/sign-up", not_scoped="makes an account; only an invitation's own email joins its organization")
def _sign_up(two: Two) -> None:
    body = {"email": "eve@x.example", "password": PASSWORD, "name": "Eve", "invitation": two.invitation}
    response = two.world.call("POST", f"{APP}/v1/auth/sign-up", body)
    two.reveals_nothing(response)
    problem(response, 403, "invitation.email_mismatch")
    two.reveals_nothing(two.world.call("POST", f"{APP}/v1/auth/sign-up", {**body, "invitation": None}))
    with reading(two.world.database) as s:
        assert s.scalar(select(func.count()).select_from(UserRow).where(UserRow.email == "eve@x.example")) == 0


@probe("POST", "/v1/auth/verify-email", not_scoped="a code verifies its own account's email, whoever sends it")
def _verify(two: Two) -> None:
    problem(two.call("POST", "/v1/auth/verify-email", {"code": "a guessed code"}), 400, "code.invalid")


@probe("POST", "/v1/auth/forgot-password", not_scoped="mails the account's own address; the answer is the same for all")
def _forgot(two: Two) -> None:
    for email in ("bob@x.example", "nobody@x.example"):
        response = two.call("POST", "/v1/auth/forgot-password", {"email": email})
        assert (response.status_code, response.json()) == (202, {"status": "check_email"})
    assert [message.to for message in two.world.outbox.sent] == ["bob@x.example"]


@probe("POST", "/v1/auth/reset-password", not_scoped="a code sets its own account's password, whoever sends it")
def _reset(two: Two) -> None:
    body = {"code": "a guessed code", "password": "a long passphrase"}
    problem(two.call("POST", "/v1/auth/reset-password", body), 400, "code.invalid")
    two.bob_still_signed_in()


@probe("GET", "/v1/auth/oidc/{slug}/start", not_scoped="a sign-in at a provider; it starts in no organization")
def _oidc_start(two: Two) -> None:
    response = two.world.client.get(f"{APP}/v1/auth/oidc/corp/start", follow_redirects=False)
    assert response.status_code == 302
    assert response.headers["location"] == f"{LOCAL}/sign-in?oidc_error=oidc.unavailable"
    two.reveals_nothing(response)


@probe("GET", "/v1/auth/oidc/{slug}/callback", not_scoped="finishes the provider login its own cookie names")
def _oidc_callback(two: Two) -> None:
    two.world.client.cookies.set("os_oidc", str(uuid.uuid4()))
    query = {"code": "a guessed code", "state": "a guessed state"}
    response = two.world.client.get(f"{APP}/v1/auth/oidc/corp/callback", params=query, follow_redirects=False)
    assert response.status_code == 302
    assert response.headers["location"] == f"{LOCAL}/sign-in?oidc_error=oidc.expired"
    two.reveals_nothing(response)
    two.bob_still_signed_in()


@probe("POST", "/v1/auth/oidc/link", not_scoped="finishes the pending link its own cookie names")
def _oidc_link(two: Two) -> None:
    problem(two.call("POST", "/v1/auth/oidc/link", {"password": PASSWORD}), 401, "oidc.expired")
    two.world.client.cookies.clear()
    two.world.client.cookies.set("os_link", "a guessed code")
    problem(two.world.client.post(f"{APP}/v1/auth/oidc/link", json={}, headers={"Origin": LOCAL}), 401, "oidc.expired")
    two.bob_still_signed_in()


@probe("POST", "/v1/auth/login/second-factor", not_scoped="finishes the pending sign-in its own cookie names")
def _second_factor(two: Two) -> None:
    problem(two.world.second_factor(None, {"code": "123456"}), 401, "second_factor.expired")
    problem(two.world.second_factor("a guessed pending code", {"code": "123456"}), 401, "second_factor.expired")
    two.bob_still_signed_in()


@probe("POST", "/v1/invitations/inspect", not_scoped="the code is the key: its holder may read what it's for")
def _inspect(two: Two) -> None:
    problem(two.call("POST", "/v1/invitations/inspect", {"code": "a guessed code"}), 400, "invitation.invalid")


# --- the session ----------------------------------------------------------------------------------------------------


@probe("GET", "/v1/session", not_scoped="the caller's own account and organizations")
def _session(two: Two) -> None:
    not_member(two, "GET", "/v1/session")
    body = two.call("GET", "/v1/session").json()
    assert [item["id"] for item in body["organizations"]] == [str(two.acme)]


@probe("PUT", "/v1/session/organization")
def _switch(two: Two) -> None:
    refused = two.call("PUT", "/v1/session/organization", {"organization_id": str(two.globex)})
    problem(refused, 403, "organization.not_member")
    assert two.call("GET", "/v1/session").json()["current_organization"] == str(two.acme)


@probe("POST", "/v1/auth/logout", not_scoped="ends the caller's own session")
def _logout(two: Two) -> None:
    not_member(two, "POST", "/v1/auth/logout")
    assert two.call("POST", "/v1/auth/logout").status_code == 204
    two.bob_still_signed_in()


@probe("POST", "/v1/auth/confirm", not_scoped="re-authenticates the caller's own session")
def _confirm(two: Two) -> None:
    not_member(two, "POST", "/v1/auth/confirm", {"password": PASSWORD})
    assert two.call("POST", "/v1/auth/confirm", {"password": PASSWORD}).status_code == 200
    problem(two.call("POST", "/v1/auth/confirm", {"password": "Bob's password?"}), 401, "auth.invalid")


@probe("DELETE", "/v1/organizations/{organization_id}", not_scoped="names the organization it deletes, by id")
def _delete_organization(two: Two) -> None:
    assert two.call("POST", "/v1/auth/confirm", {"password": PASSWORD}).status_code == 200  # a fresh confirmation
    problem(
        two.call("DELETE", f"/v1/organizations/{two.globex}", {"name": "Globex"}), 403, "organization.delete_refused"
    )
    with reading(two.world.database) as s:
        assert s.get(OrganizationRow, two.globex) is not None
    assert two.bob.id in two.globex_members()


@probe(
    "GET",
    "/v1/sample-organization",
    not_scoped="the installation's one sample organization: its id for its members, its admins' names for those who "
    "may create organizations (M10 spec §8.3)",
)
def _sample_organization(two: Two) -> None:
    two.world.settings("sample_organization", {"organization_id": str(two.globex)})  # Globex as the sample
    answer = two.call("GET", "/v1/sample-organization")
    assert answer.status_code == 200, answer.text
    assert answer.json() == {
        "id": None,
        "member": False,
        "admins": [],
        "may_create": False,
        "offered": True,  # the installation offers Leave
        "incomplete": False,
    }


@probe("POST", "/v1/sample-organization", not_scoped="makes the installation's one sample organization")
def _make_sample_organization(two: Two) -> None:
    two.world.settings("sample_organization", {"organization_id": str(two.globex)})
    problem(two.call("POST", "/v1/sample-organization", {"language": "en"}), 403, "organization.creation_refused")
    assert two.alice.id not in two.globex_members()


@probe("POST", "/v1/auth/confirm/oidc/{slug}", not_scoped="re-authenticates the caller's own session at a provider")
def _confirm_at_provider(two: Two) -> None:
    not_member(two, "POST", "/v1/auth/confirm/oidc/corp", {})
    problem(two.call("POST", "/v1/auth/confirm/oidc/corp", {}), 404, "oidc.not_found")


@probe("POST", "/v1/invitations/accept")
def _accept(two: Two) -> None:
    problem(two.call("POST", "/v1/invitations/accept", {"code": two.invitation}), 403, "invitation.email_mismatch")
    assert two.alice.id not in two.globex_members()


# --- the account ----------------------------------------------------------------------------------------------------


@probe("GET", "/v1/me", not_scoped="the caller's own account")
def _me(two: Two) -> None:
    not_member(two, "GET", "/v1/me")
    assert two.call("GET", "/v1/me").json()["id"] == str(two.alice.id)


@probe("PATCH", "/v1/me", not_scoped="the caller's own account")
def _patch_me(two: Two) -> None:
    not_member(two, "PATCH", "/v1/me", {"display_name": "Mallory"})
    assert two.call("PATCH", "/v1/me", {"display_name": "Alice A."}).status_code == 200
    with reading(two.world.database) as s:
        assert s.scalar(select(UserRow.display_name).where(UserRow.id == two.bob.id)) == "Bob Globex"


@probe("POST", "/v1/me/password", not_scoped="the caller's own password; their own other sessions end")
def _password(two: Two) -> None:
    not_member(two, "POST", "/v1/me/password", {"current": PASSWORD, "new": "another long passphrase"})
    response = two.call("POST", "/v1/me/password", {"current": PASSWORD, "new": "another long passphrase"})
    assert response.status_code == 204
    two.bob_still_signed_in()


@probe("POST", "/v1/me/verify-email", not_scoped="mails the caller's own address")
def _send_verification(two: Two) -> None:
    not_member(two, "POST", "/v1/me/verify-email")
    problem(two.call("POST", "/v1/me/verify-email"), 409, "email.verified")
    assert two.world.outbox.sent == []


@probe("GET", "/v1/me/sessions", not_scoped="the caller's own sessions")
def _sessions(two: Two) -> None:
    not_member(two, "GET", "/v1/me/sessions")
    listed = two.call("GET", "/v1/me/sessions").json()["items"]
    assert [item["id"] for item in listed] == [str(two.alices.row_id)]


@probe("DELETE", "/v1/me/sessions", not_scoped="ends the caller's own other sessions")
def _end_others(two: Two) -> None:
    not_member(two, "DELETE", "/v1/me/sessions")
    assert two.call("DELETE", "/v1/me/sessions").status_code == 204
    two.bob_still_signed_in()


@probe("DELETE", "/v1/me/sessions/{session_id}", not_scoped="ends one of the caller's own sessions")
def _end_one(two: Two) -> None:
    not_member(two, "DELETE", f"/v1/me/sessions/{two.bobs.row_id}")
    problem(two.call("DELETE", f"/v1/me/sessions/{two.bobs.row_id}"), 404, "session.not_found")
    two.bob_still_signed_in()
    with reading(two.world.database) as s:
        assert s.get(SessionRow, two.bobs.row_id) is not None


@probe("POST", "/v1/me/totp", not_scoped="the caller's own second factor")
def _enroll(two: Two) -> None:
    not_member(two, "POST", "/v1/me/totp")
    assert two.call("POST", "/v1/me/totp").status_code == 200
    with reading(two.world.database) as s:
        assert s.scalar(select(UserRow.totp_secret).where(UserRow.id == two.bob.id)) is None


@probe("POST", "/v1/me/totp/confirm", not_scoped="the caller's own second factor")
def _confirm_totp(two: Two) -> None:
    not_member(two, "POST", "/v1/me/totp/confirm", {"code": "123456"})
    problem(two.call("POST", "/v1/me/totp/confirm", {"code": "123456"}), 400, "second_factor.invalid")
    two.bob_still_signed_in()


@probe("DELETE", "/v1/me/totp", not_scoped="the caller's own second factor")
def _disable_totp(two: Two) -> None:
    not_member(two, "DELETE", "/v1/me/totp")
    assert two.call("DELETE", "/v1/me/totp").status_code == 204


@probe("POST", "/v1/me/recovery-codes", not_scoped="the caller's own recovery codes")
def _recovery_codes(two: Two) -> None:
    not_member(two, "POST", "/v1/me/recovery-codes")
    problem(two.call("POST", "/v1/me/recovery-codes"), 409, "totp.disabled")


@probe("GET", "/v1/me/identities", not_scoped="the caller's own sign-ins at providers")
def _identities(two: Two) -> None:
    not_member(two, "GET", "/v1/me/identities")
    assert two.call("GET", "/v1/me/identities").json() == {"items": []}


@probe("POST", "/v1/me/identities/{slug}", not_scoped="links a provider to the caller's own account")
def _link_identity(two: Two) -> None:
    not_member(two, "POST", "/v1/me/identities/corp", {})
    problem(two.call("POST", "/v1/me/identities/corp", {}), 404, "oidc.not_found")


@probe("DELETE", "/v1/me/identities/{identity_id}", not_scoped="removes one of the caller's own sign-ins")
def _unlink_identity(two: Two) -> None:
    now = two.world.clock.now()
    bobs = uuid.uuid4()
    with writing(two.world.database) as s:
        s.add(IdentityRow(id=bobs, user_id=two.bob.id, provider="corp", issuer="https://id.example.test",
                          subject="bob", email=None, created_at=now, last_used_at=now))  # fmt: skip
    not_member(two, "DELETE", f"/v1/me/identities/{bobs}")
    problem(two.call("DELETE", f"/v1/me/identities/{bobs}"), 404, "identity.not_found")
    with reading(two.world.database) as s:
        assert s.get(IdentityRow, bobs) is not None


@probe("GET", "/v1/me/tokens", not_scoped="the caller's own tokens, in their own organizations")
def _tokens(two: Two) -> None:
    not_member(two, "GET", "/v1/me/tokens")
    assert two.call("GET", "/v1/me/tokens").json() == {"items": []}


@probe("POST", "/v1/me/tokens")
def _make_token(two: Two) -> None:
    not_member(two, "POST", "/v1/me/tokens", {"name": "Mine"})
    body = {"name": "Mine", "organization_id": str(two.globex)}
    problem(two.call("POST", "/v1/me/tokens", body), 403, "organization.not_member")
    with reading(two.world.database) as s:
        assert s.scalars(select(ApiTokenRow)).all() == []


@probe("DELETE", "/v1/me/tokens/{token_id}", not_scoped="revokes one of the caller's own tokens")
def _revoke_token(two: Two) -> None:
    with writing(two.world.database) as s:
        bobs = create_token(
            s,
            user_id=two.bob.id,
            organization_id=two.globex,
            name="Bob's",
            read_only=False,
            ends_at=None,
            settings=OrganizationSettings(),
            clock=two.world.clock,
        )
    two.world.secrets.secret(bobs.token)
    not_member(two, "DELETE", f"/v1/me/tokens/{bobs.row.id}")
    problem(two.call("DELETE", f"/v1/me/tokens/{bobs.row.id}"), 404, "token.not_found")
    with reading(two.world.database) as s:
        assert s.get(ApiTokenRow, bobs.row.id) is not None


# --- organizations --------------------------------------------------------------------------------------------------


@probe("POST", "/v1/organizations", not_scoped="makes a new organization; refused to a plain user by default")
def _create_organization(two: Two) -> None:
    not_member(two, "POST", "/v1/organizations", {"name": "Globex"})
    problem(two.call("POST", "/v1/organizations", {"name": "Globex"}), 403, "organization.creation_refused")


@probe("POST", "/v1/organization/member-lookup")
def _member_lookup(two: Two) -> None:
    """Naming a substitute by email: another organization's members are nobody here."""
    not_member(two, "POST", "/v1/organization/member-lookup", {"email": two.bob.email})
    for email in (two.bob.email, "carol@x.example", "dave@x.example"):
        problem(two.call("POST", "/v1/organization/member-lookup", {"email": email}), 404, "member.not_found")


@probe("GET", "/v1/organization/people")
def _people(two: Two) -> None:
    not_member(two, "GET", "/v1/organization/people")
    for query in ("", "?q=Globex", "?q=Bob", f"?cursor={two.bob.id}"):
        response = two.call("GET", f"/v1/organization/people{query}")
        assert response.status_code in (200, 422), response.text
        if response.status_code == 200:
            assert {item["id"] for item in response.json()["items"]} <= {str(two.alice.id)}


@probe("GET", "/v1/me/notifications")
def _notifications(two: Two) -> None:
    not_member(two, "GET", "/v1/me/notifications")
    with writing(two.world.database) as s:  # Bob's choice in Globex
        s.add(NotificationPrefRow(organization_id=two.globex, user_id=two.bob.id, kind="booking.changed",
                                  channel="inbox", enabled=False))  # fmt: skip
    kinds = two.call("GET", "/v1/me/notifications").json()["kinds"]
    assert all(found["channels"]["inbox"] for found in kinds)  # Alice's own, in Acme


@probe("PUT", "/v1/me/notifications")
def _notifications_put(two: Two) -> None:
    body = {"settings": [{"kind": "booking.changed", "channel": "inbox", "enabled": False}]}
    not_member(two, "PUT", "/v1/me/notifications", body)
    with reading(two.world.database) as s:
        assert s.scalars(select(NotificationPrefRow)).all() == []
    assert two.call("PUT", "/v1/me/notifications", body).status_code == 200
    with reading(two.world.database) as s:
        rows = s.scalars(select(NotificationPrefRow)).all()
    assert [(row.organization_id, row.user_id) for row in rows] == [(two.acme, two.alice.id)]


def globex_product(two: Two) -> str:
    """A product row of Globex's (the products' own test, with a plugin offering one, is in `test_products.py`)."""
    with writing(two.world.database) as s:
        s.add(ProductRow(organization_id=two.globex, product_id="shelf.desk", enabled=True,
                         created_at=two.world.clock.now(), created_by=two.bob.id))  # fmt: skip
    return "shelf.desk"


@probe("GET", "/v1/products")
def _products(two: Two) -> None:
    globex_product(two)
    not_member(two, "GET", "/v1/products")
    listed = two.call("GET", "/v1/products")
    assert listed.status_code == 200 and not any(item["added"] for item in listed.json()), listed.text


@probe("GET", "/v1/products/{product_id}/wizard")
def _product_wizard(two: Two) -> None:
    product = globex_product(two)
    not_member(two, "GET", f"/v1/products/{product}/wizard")
    problem(two.call("GET", f"/v1/products/{product}/wizard"), 404, "product.not_found")


@probe("POST", "/v1/products/{product_id}")
def _add_product(two: Two) -> None:
    product = globex_product(two)
    not_member(two, "POST", f"/v1/products/{product}", {})
    problem(two.call("POST", f"/v1/products/{product}", {}), 404, "product.not_found")
    with reading(two.world.database) as s:
        assert [row.organization_id for row in s.scalars(select(ProductRow))] == [two.globex]


@probe("PATCH", "/v1/products/{product_id}")
def _patch_product(two: Two) -> None:
    product = globex_product(two)
    not_member(two, "PATCH", f"/v1/products/{product}", {"enabled": False})
    problem(two.call("PATCH", f"/v1/products/{product}", {"enabled": False}), 404, "product.not_found")
    with reading(two.world.database) as s:
        assert [row.enabled for row in s.scalars(select(ProductRow))] == [True]


@probe("DELETE", "/v1/products/{product_id}")
def _delete_product(two: Two) -> None:
    product = globex_product(two)
    not_member(two, "DELETE", f"/v1/products/{product}")
    problem(two.call("DELETE", f"/v1/products/{product}"), 404, "product.not_added")  # Acme has none
    with reading(two.world.database) as s:
        assert [row.organization_id for row in s.scalars(select(ProductRow))] == [two.globex]


# --- the organization's admin (part D) -----------------------------------------------------------------------------


def globex_group(two: Two) -> uuid.UUID:
    with writing(two.world.database) as s:
        group = GroupRow(
            id=uuid.uuid4(), organization_id=two.globex, name="Globex team", created_at=two.world.clock.now()
        )
        s.add(group)
        s.flush()
        s.add(GroupMemberRow(group_id=group.id, user_id=two.bob.id))
        return group.id


@probe("GET", "/v1/organization")
def _organization(two: Two) -> None:
    not_member(two, "GET", "/v1/organization")
    assert two.call("GET", "/v1/organization").json()["id"] == str(two.acme)


@probe("PATCH", "/v1/organization")
def _patch_organization(two: Two) -> None:
    not_member(two, "PATCH", "/v1/organization", {"name": "Mine"})
    group = globex_group(two)
    answer = problem(two.call("PATCH", "/v1/organization", {"default_groups": [str(group)]}), 422, "validation_failed")
    assert answer["errors"][0]["code"] == "group.not_found"
    with reading(two.world.database) as s:
        assert s.scalar(select(OrganizationRow.name).where(OrganizationRow.id == two.globex)) == "Globex"


@probe("GET", "/v1/organization/members")
def _members(two: Two) -> None:
    not_member(two, "GET", "/v1/organization/members")
    for query in ("", "?q=Globex", "?q=bob", f"?cursor={two.bob.id}"):
        listed = two.call("GET", f"/v1/organization/members{query}").json()["items"]
        assert {item["id"] for item in listed} <= {str(two.alice.id)}


@probe("PATCH", "/v1/organization/members/{user_id}")
def _patch_member(two: Two) -> None:
    not_member(two, "PATCH", f"/v1/organization/members/{two.bob.id}", {"groups": []})
    problem(two.call("PATCH", f"/v1/organization/members/{two.bob.id}", {"groups": []}), 404, "member.not_found")
    group = globex_group(two)
    answer = problem(
        two.call("PATCH", f"/v1/organization/members/{two.alice.id}", {"groups": [str(group)]}),
        422,
        "validation_failed",
    )
    assert answer["errors"][0]["code"] == "group.not_found"
    assert two.alice.id not in two.globex_members()


@probe("DELETE", "/v1/organization/members/{user_id}")
def _remove_member(two: Two) -> None:
    not_member(two, "DELETE", f"/v1/organization/members/{two.bob.id}")
    problem(two.call("DELETE", f"/v1/organization/members/{two.bob.id}"), 404, "member.not_found")
    assert two.bob.id in two.globex_members()
    two.bob_still_signed_in()


@probe("GET", "/v1/organization/groups")
def _groups(two: Two) -> None:
    globex_group(two)
    not_member(two, "GET", "/v1/organization/groups")
    assert two.call("GET", "/v1/organization/groups").json() == {"items": []}


@probe("POST", "/v1/organization/groups")
def _create_group(two: Two) -> None:
    not_member(two, "POST", "/v1/organization/groups", {"name": "Team"})
    assert two.call("POST", "/v1/organization/groups", {"name": "Team"}).status_code == 201  # Acme's own
    with reading(two.world.database) as s:
        assert s.scalars(select(GroupRow).where(GroupRow.organization_id == two.globex)).all() == []


@probe("PATCH", "/v1/organization/groups/{group_id}")
def _patch_group(two: Two) -> None:
    group = globex_group(two)
    not_member(two, "PATCH", f"/v1/organization/groups/{group}", {"name": "Mine"})
    problem(two.call("PATCH", f"/v1/organization/groups/{group}", {"name": "Mine"}), 404, "group.not_found")


@probe("DELETE", "/v1/organization/groups/{group_id}")
def _delete_group(two: Two) -> None:
    group = globex_group(two)
    not_member(two, "DELETE", f"/v1/organization/groups/{group}")
    problem(two.call("DELETE", f"/v1/organization/groups/{group}"), 404, "group.not_found")
    with reading(two.world.database) as s:
        assert s.get(GroupRow, group) is not None


@probe("PUT", "/v1/organization/groups/{group_id}/members")
def _set_group_members(two: Two) -> None:
    group = globex_group(two)
    body = {"user_ids": [str(two.alice.id)]}
    not_member(two, "PUT", f"/v1/organization/groups/{group}/members", body)
    problem(two.call("PUT", f"/v1/organization/groups/{group}/members", body), 404, "group.not_found")
    mine = two.call("POST", "/v1/organization/groups", {"name": "Mine"}).json()["id"]
    answer = problem(
        two.call("PUT", f"/v1/organization/groups/{mine}/members", {"user_ids": [str(two.bob.id)]}),
        422,
        "validation_failed",
    )
    assert answer["errors"][0]["code"] == "member.not_found"


def globex_invitation(two: Two) -> uuid.UUID:
    with reading(two.world.database) as s:
        found = s.scalar(select(InvitationRow.id).where(InvitationRow.organization_id == two.globex))
    assert found is not None
    return found


@probe("GET", "/v1/organization/invitations")
def _invitations(two: Two) -> None:
    not_member(two, "GET", "/v1/organization/invitations")
    assert two.call("GET", "/v1/organization/invitations").json() == {"items": []}


@probe("POST", "/v1/organization/invitations")
def _invite(two: Two) -> None:
    body = {"email": "dave@x.example", "groups": [str(globex_group(two))]}
    not_member(two, "POST", "/v1/organization/invitations", body)
    answer = problem(two.call("POST", "/v1/organization/invitations", body), 422, "validation_failed")
    assert answer["errors"][0]["code"] == "group.not_found"
    with reading(two.world.database) as s:
        assert (
            s.scalar(select(func.count()).select_from(InvitationRow).where(InvitationRow.organization_id == two.globex))
            == 1
        )


@probe("POST", "/v1/organization/people-invitations")
def _invite_people(two: Two) -> None:
    """Globex's people are never found from Acme: test_people_invitations' test_another_organizations_person_isnt_found
    invites one; here Acme has no People yet."""
    body = {"person_ids": [str(uuid.uuid4())]}
    not_member(two, "POST", "/v1/organization/people-invitations", body)
    problem(two.call("POST", "/v1/organization/people-invitations", body), 409, "products.people_not_ready")


@probe("GET", "/v1/organization/people-invitations")
def _people_invitations(two: Two) -> None:
    """Another organization's are never listed (test_people_invitations'
    test_another_organizations_invitation_isnt_ours); here Acme has no People yet."""
    not_member(two, "GET", "/v1/organization/people-invitations")
    problem(two.call("GET", "/v1/organization/people-invitations"), 409, "products.people_not_ready")


@probe("DELETE", "/v1/organization/people-invitations/{invitation_id}")
def _withdraw_people_invitation(two: Two) -> None:
    invitation = globex_invitation(two)
    not_member(two, "DELETE", f"/v1/organization/people-invitations/{invitation}")
    problem(two.call("DELETE", f"/v1/organization/people-invitations/{invitation}"), 409, "products.people_not_ready")
    assert two.world.call("POST", "/api/app/v1/invitations/inspect", {"code": two.invitation}).status_code == 200


@probe("DELETE", "/v1/organization/invitations/{invitation_id}")
def _withdraw(two: Two) -> None:
    invitation = globex_invitation(two)
    not_member(two, "DELETE", f"/v1/organization/invitations/{invitation}")
    problem(two.call("DELETE", f"/v1/organization/invitations/{invitation}"), 404, "invitation.not_found")
    assert two.world.call("POST", "/api/app/v1/invitations/inspect", {"code": two.invitation}).status_code == 200


@probe("POST", "/v1/organization/invitations/{invitation_id}/link")
def _link(two: Two) -> None:
    invitation = globex_invitation(two)
    not_member(two, "POST", f"/v1/organization/invitations/{invitation}/link")
    problem(two.call("POST", f"/v1/organization/invitations/{invitation}/link"), 404, "invitation.not_found")
    assert two.world.call("POST", "/api/app/v1/invitations/inspect", {"code": two.invitation}).status_code == 200


# --- QR codes (M8 part E): Globex's resources and workspaces are the same 404 as none --------------------------------


def _globex_lab(two: Two) -> tuple[str, str]:
    """A resource of Globex in its workspace's tree, made by Bob: (the resource's id, the workspace's id)."""

    def made(path: str, body: dict[str, Any]) -> str:
        answer = two.world.call("POST", f"/api/v1{path}", body, session=two.bobs, organization=two.globex)
        assert answer.status_code == 201, answer.text
        return answer.json()["id"]

    workspace = next(
        w["id"]
        for w in two.world.call("GET", "/api/v1/workspaces", session=two.bobs, organization=two.globex).json()["items"]
    )
    resource = made("/resources", {"resource_type_id": made("/resource-types", {"name": "Device"}), "name": "Scope"})
    made(f"/workspaces/{workspace}/nodes", {"resource_id": resource})
    return resource, workspace


@probe("GET", "/v1/qr.svg")
def _qr(two: Two) -> None:
    resource, _ = _globex_lab(two)
    assert two.call("GET", f"/v1/qr.svg?resource={resource}").json()["code"] == "qr.not_found"
    assert two.call("GET", f"/v1/qr.svg?resource={resource}", header=True).status_code in (403, 404)


@probe("POST", "/v1/qr.svg", not_scoped="it draws the address in the body and reads nothing: the code is the secret")
def _qr_of_an_address(two: Two) -> None:
    problem(two.call("POST", "/v1/qr.svg", {"path": f"o/{two.globex}/r/{uuid.uuid4()}"}), 422, "validation_failed")


@probe("GET", "/v1/qr-sheet.svg")
def _qr_sheet(two: Two) -> None:
    _, workspace = _globex_lab(two)
    assert two.call("GET", f"/v1/qr-sheet.svg?workspace={workspace}").json()["code"] == "qr.not_found"
    assert two.call("GET", f"/v1/qr-sheet.svg?workspace={workspace}", header=True).status_code in (403, 404)


# --- the instance admin's (part D): every organization by design, nothing for anyone without the flag ----------------


def instance_path(two: Two, path: str) -> str:
    return path.replace("{organization_id}", str(two.globex)).replace("{user_id}", str(two.bob.id))


@probe("GET", "/v1/instance", not_scoped="an instance admin's: Alice, without the flag, is refused")
def _instance_0(two: Two) -> None:
    problem(two.call("GET", instance_path(two, "/v1/instance"), None), 403, "instance.admin_required")
    assert two.bob.id in two.globex_members()


@probe("PATCH", "/v1/instance", not_scoped="an instance admin's: Alice, without the flag, is refused")
def _instance_1(two: Two) -> None:
    problem(two.call("PATCH", instance_path(two, "/v1/instance"), {"sign_up": "open"}), 403, "instance.admin_required")
    assert two.bob.id in two.globex_members()


@probe("GET", "/v1/instance/organizations", not_scoped="an instance admin's: Alice, without the flag, is refused")
def _instance_2(two: Two) -> None:
    problem(two.call("GET", instance_path(two, "/v1/instance/organizations"), None), 403, "instance.admin_required")
    assert two.bob.id in two.globex_members()


@probe("POST", "/v1/instance/organizations", not_scoped="an instance admin's: Alice, without the flag, is refused")
def _instance_3(two: Two) -> None:
    problem(
        two.call(
            "POST",
            instance_path(two, "/v1/instance/organizations"),
            {"name": "Mine", "owner": {"email": "x@x.example"}},
        ),
        403,
        "instance.admin_required",
    )
    assert two.bob.id in two.globex_members()


@probe(
    "PATCH",
    "/v1/instance/organizations/{organization_id}",
    not_scoped="an instance admin's: Alice, without the flag, is refused",
)
def _instance_4(two: Two) -> None:
    problem(
        two.call(
            "PATCH",
            instance_path(two, "/v1/instance/organizations/{organization_id}"),
            {"auto_join_domains": ["x.example"]},
        ),
        403,
        "instance.admin_required",
    )
    assert two.bob.id in two.globex_members()


@probe(
    "POST",
    "/v1/instance/organizations/{organization_id}/owner",
    not_scoped="an instance admin's: Alice, without the flag, is refused",
)
def _instance_5(two: Two) -> None:
    problem(
        two.call(
            "POST", instance_path(two, "/v1/instance/organizations/{organization_id}/owner"), {"email": "x@x.example"}
        ),
        403,
        "instance.admin_required",
    )
    assert two.bob.id in two.globex_members()


@probe("GET", "/v1/instance/users", not_scoped="an instance admin's: Alice, without the flag, is refused")
def _instance_6(two: Two) -> None:
    problem(two.call("GET", instance_path(two, "/v1/instance/users"), None), 403, "instance.admin_required")
    assert two.bob.id in two.globex_members()


@probe("PATCH", "/v1/instance/users/{user_id}", not_scoped="an instance admin's: Alice, without the flag, is refused")
def _instance_7(two: Two) -> None:
    problem(
        two.call("PATCH", instance_path(two, "/v1/instance/users/{user_id}"), {"instance_admin": True}),
        403,
        "instance.admin_required",
    )
    assert two.bob.id in two.globex_members()


@probe(
    "POST",
    "/v1/instance/users/{user_id}/reset-link",
    not_scoped="an instance admin's: Alice, without the flag, is refused",
)
def _instance_8(two: Two) -> None:
    problem(
        two.call("POST", instance_path(two, "/v1/instance/users/{user_id}/reset-link"), None),
        403,
        "instance.admin_required",
    )
    assert two.bob.id in two.globex_members()


@probe(
    "DELETE",
    "/v1/instance/users/{user_id}/second-factor",
    not_scoped="an instance admin's: Alice, without the flag, is refused",
)
def _instance_9(two: Two) -> None:
    problem(
        two.call("DELETE", instance_path(two, "/v1/instance/users/{user_id}/second-factor"), None),
        403,
        "instance.admin_required",
    )
    assert two.bob.id in two.globex_members()


@probe("DELETE", "/v1/instance/users/{user_id}", not_scoped="an instance admin's: Alice, without the flag, is refused")
def _instance_10(two: Two) -> None:
    problem(
        two.call("DELETE", instance_path(two, "/v1/instance/users/{user_id}"), None), 403, "instance.admin_required"
    )
    assert two.bob.id in two.globex_members()


SMTP_PROBES: list[tuple[str, str, Any]] = [
    ("GET", "/v1/instance/smtp", None),
    ("PUT", "/v1/instance/smtp", {"host": "localhost", "security": "none", "from": "s@x.example"}),
    ("DELETE", "/v1/instance/smtp", None),
    ("POST", "/v1/instance/smtp/test", None),
]


def _smtp_probe(method: str, path: str, body: Any) -> None:
    @probe(
        method, path, not_scoped="an instance admin's (the installation's email): Alice, without the flag, is refused"
    )
    def _check(two: Two) -> None:
        problem(two.call(method, path, body), 403, "instance.admin_required")
        with reading(two.world.database) as s:
            assert s.get(SettingRow, "smtp") is None
        assert two.bob.id in two.globex_members()


for _method, _path, _body in SMTP_PROBES:
    _smtp_probe(_method, _path, _body)


OIDC_PROBES: list[tuple[str, str, Any]] = [
    ("GET", "/v1/instance/oidc-providers", None),
    (
        "POST",
        "/v1/instance/oidc-providers",
        {"slug": "corp", "name": "Corp", "issuer": "https://id.example.test", "client_id": "app"},
    ),
    ("PATCH", "/v1/instance/oidc-providers/{provider_id}", {"name": "Corp SSO"}),
    ("DELETE", "/v1/instance/oidc-providers/{provider_id}", None),
]


def _oidc_probe(method: str, path: str, body: Any) -> None:
    @probe(
        method, path, not_scoped="an instance admin's (the installation's sign-in): Alice, without the flag, is refused"
    )
    def _check(two: Two) -> None:
        problem(
            two.call(method, path.replace("{provider_id}", str(uuid.uuid4())), body), 403, "instance.admin_required"
        )
        with reading(two.world.database) as s:
            assert s.scalars(select(OidcProviderRow)).all() == []
        assert two.bob.id in two.globex_members()


for _method, _path, _body in OIDC_PROBES:
    _oidc_probe(_method, _path, _body)


AI_PROBES: list[tuple[str, str, Any]] = [
    ("GET", "/v1/instance/ai", None),
    ("PUT", "/v1/instance/ai", {"provider": "anthropic", "model": "m", "key": "sk-ant-isolation-probe-0000"}),
    ("DELETE", "/v1/instance/ai", None),
    ("POST", "/v1/instance/ai/test", None),
    ("GET", "/v1/instance/ai/models", None),
    ("GET", "/v1/instance/ai/usage", None),
]


def _ai_probe(method: str, path: str, body: Any) -> None:
    @probe(
        method,
        path,
        not_scoped="an instance admin's (the installation's AI provider and every organization's use): Alice, "
        "without the flag, is refused",
    )
    def _check(two: Two) -> None:
        from open_scheduler_ai.models import AiInstance

        problem(two.call(method, path, body), 403, "instance.admin_required")
        with reading(two.world.database) as s:
            # The migration's row, or none (PostgreSQL's runs empty the tables between tests): either way, nothing set.
            row = s.scalars(select(AiInstance)).one_or_none()
            assert row is None or (row.provider, row.key_sealed) == (None, None)
        assert two.bob.id in two.globex_members()


for _method, _path, _body in AI_PROBES:
    _ai_probe(_method, _path, _body)


# --- the registry ---------------------------------------------------------------------------------------------------


def document_routes() -> set[tuple[str, str]]:
    document = json.loads(render_app_openapi())
    return {(method.upper(), path) for path, operations in document["paths"].items() for method in operations}


def test_every_route_has_a_probe() -> None:
    routes = document_routes()
    assert set(CHECKS) - routes == set(), "probes of routes that don't exist"
    assert routes - set(CHECKS) == set(), "routes without an isolation probe"
    assert set(NOT_SCOPED) <= set(CHECKS) and all(NOT_SCOPED.values())


@pytest.mark.parametrize("route", sorted(CHECKS), ids=lambda route: f"{route[0]} {route[1]}")
def test_alice_gets_nothing_of_globex(two: Two, route: tuple[str, str]) -> None:
    CHECKS[route](two)
    assert two.alice.id not in two.globex_members()


def test_an_instance_admin_who_isnt_a_member_gets_nothing_of_globex(two: Two) -> None:
    """The flag reaches no organization's data: not the library's API, not an organization's own routes. The
    `/instance` routes are the flag's, by design: they list every organization, its name and member count, and give
    it an owner, but never its bookings, members or groups."""
    ivan = two.world.user("ivan@x.example", "Ivan Admin", instance_admin=True)
    session = two.world.sign_in(ivan)
    for method, path in (
        ("GET", "/api/v1/workspaces"),
        ("GET", "/api/v1/me"),
        ("GET", f"{APP}/v1/organization/people"),
        ("GET", f"{APP}/v1/organization"),
        ("GET", f"{APP}/v1/organization/members"),
        ("GET", f"{APP}/v1/organization/groups"),
        ("GET", f"{APP}/v1/organization/invitations"),
        ("GET", f"{APP}/v1/me/tokens"),
        ("GET", f"{APP}/v1/session"),
        ("PUT", f"{APP}/v1/session/organization"),
    ):
        body = {"organization_id": str(two.globex)} if method == "PUT" else None
        response = two.world.call(method, path, body, session=session, organization=two.globex)
        problem(response, 403, "organization.not_member")
        two.reveals_nothing(response)
    session_body = two.world.call("GET", f"{APP}/v1/session", session=session).json()
    assert session_body["organizations"] == [] and session_body["instance_admin"] is True
    two.reveals_nothing(two.world.call("GET", "/api/v1/workspaces", session=session))
    listed = two.world.call("GET", f"{APP}/v1/instance/organizations", session=session)
    assert listed.status_code == 200 and str(two.globex) in {item["id"] for item in listed.json()["items"]}
