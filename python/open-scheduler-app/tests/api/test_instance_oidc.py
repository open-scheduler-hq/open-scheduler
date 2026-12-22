"""OIDC providers: the instance admin's saved ones and the environment's,
one list; a saved one's discovery read before it's kept; slugs unique across both, a saved one's slug and issuer
fixed; a saved slug the environment gains shadowed; deleting one removes its identities and frees its synced groups;
/status lists the usable ones; and, at sign-in, the endpoints the document names."""

import json
import logging
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.identity.keys import FetchError
from open_scheduler.storage import Database
from open_scheduler_app.oidc.discovery import endpoints
from open_scheduler_app.oidc.errors import OidcUnavailable
from open_scheduler_app.oidc.registry import usable_provider
from open_scheduler_app.secrets import OIDC_CLIENT_SECRET
from open_scheduler_app.storage import GroupRow, IdentityRow, OidcProviderRow, UserRow, reading, writing

from ..conftest import FakeClock, Secrets
from ..helpers import LOCAL
from ..oidc_provider import REMOVED, Fetches, IdentityProvider
from .conftest import World, make_world, problem

APP = "/api/app"
ISSUER = "https://id.example.test"
OTHER = "https://login.example.test"
CLIENT_SECRET = "client secret: 1%2"
ENV_SECRET = "the environment's client secret"


@dataclass
class Admin:
    world: World
    ivan: UserRow
    fetches: Fetches

    def call(self, method: str, path: str, body: Any = None) -> Any:
        session = self.world.sessions.get(self.ivan.id) or self.world.sign_in(self.ivan)
        return self.world.call(method, APP + path, body, session=session)

    def ok(self, method: str, path: str, body: Any = None, status: int = 200) -> Any:
        response = self.call(method, path, body)
        assert response.status_code == status, response.text
        return response.json() if response.content else None

    def listed(self) -> list[dict[str, Any]]:
        return self.ok("GET", "/v1/instance/oidc-providers")["items"]

    def create(self, **changes: Any) -> dict[str, Any]:
        return self.ok("POST", "/v1/instance/oidc-providers", provider(**changes), status=201)

    def status_providers(self) -> list[dict[str, Any]]:
        return self.world.client.get(f"{APP}/v1/status").json()["providers"]


def provider(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "slug": "corp",
        "name": "Corp login",
        "issuer": ISSUER,
        "client_id": "open-scheduler",
        "client_secret": CLIENT_SECRET,
    }
    return body | changes


def environment(*given: dict[str, Any]) -> str:
    return json.dumps(list(given))


def invalid(response: Any, code: str, path: list[Any]) -> dict[str, Any]:
    """A 422 `validation_failed` whose one item is `code` at `path`; the item."""
    [item] = problem(response, 422, "validation_failed")["errors"]
    assert (item["code"], item["path"]) == (code, path), item
    return item


@pytest.fixture
def fetches() -> Fetches:
    found = Fetches()
    found.add(IdentityProvider(ISSUER))
    found.add(IdentityProvider(OTHER))
    return found


def admin_world(
    database: Database,
    clock: FakeClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secrets: Secrets,
    fetches: Fetches,
    providers: str = "[]",
) -> Any:
    secrets.secret(CLIENT_SECRET)
    secrets.secret(ENV_SECRET)
    return make_world(database, clock, tmp_path / "data", monkeypatch, secrets, fetch=fetches, OIDC_PROVIDERS=providers)


@pytest.fixture
def admin(
    database: Database,
    clock: FakeClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secrets: Secrets,
    fetches: Fetches,
) -> Iterator[Admin]:
    with admin_world(database, clock, tmp_path, monkeypatch, secrets, fetches) as world:
        yield Admin(world, world.user("ivan@x.example", "Ivan Admin", instance_admin=True), fetches)


# --- saving -----------------------------------------------------------------------------------------------------------


def test_a_saved_provider_is_listed_without_its_secret(admin: Admin) -> None:
    made = admin.create()
    assert f"{ISSUER}/.well-known/openid-configuration" in admin.fetches.seen  # discovery read before saving
    assert made["slug"] == "corp" and made["source"] == "saved" and made["shadowed"] is False
    assert made["has_client_secret"] is True and "client_secret" not in made
    assert made["redirect_uri"] == f"{LOCAL}/api/app/v1/auth/oidc/corp/callback"
    assert made["scopes"] == ["openid", "email", "profile"] and made["email_verified_claim"] == "email_verified"
    assert admin.listed() == [made]
    with reading(admin.world.database) as s:
        row = s.scalars(select(OidcProviderRow)).one()
        assert row.client_secret is not None and CLIENT_SECRET not in row.client_secret
        assert admin.world.state.box.open(row.client_secret, where=OIDC_CLIENT_SECRET, row_id=row.id) == (
            CLIENT_SECRET.encode()
        )


def test_a_public_client_has_no_secret(admin: Admin) -> None:
    made = admin.create(client_secret=None)
    assert made["has_client_secret"] is False


def test_a_slug_is_taken_once(admin: Admin) -> None:
    admin.create()
    problem(admin.call("POST", "/v1/instance/oidc-providers", provider(issuer=OTHER)), 409, "oidc.slug_taken")


@pytest.mark.parametrize(
    ("given", "reason"),
    [
        ({"issuer": "https://nobody.example.test"}, "couldn't be read"),
        ({"document_changes": {"issuer": OTHER}}, "another issuer"),
        ({"answer": b"<html>sign in</html>"}, "not JSON"),
        ({"answer": b"[1, 2]"}, "not a JSON object"),
        ({"document_changes": {"jwks_uri": REMOVED}}, "jwks_uri"),
        ({"document_changes": {"token_endpoint": "http://id.example.test/token"}}, "token_endpoint"),
        ({"document_changes": {"code_challenge_methods_supported": ["plain"]}}, "S256"),
    ],
)
def test_a_discovery_the_app_cant_use_is_refused(admin: Admin, given: dict[str, Any], reason: str) -> None:
    found = admin.fetches.providers[0]
    found.document_changes.update(given.get("document_changes", {}))
    if "answer" in given:
        found.answers[f"{ISSUER}/.well-known/openid-configuration"] = given["answer"]
    response = admin.call("POST", "/v1/instance/oidc-providers", provider(issuer=given.get("issuer", ISSUER)))
    item = invalid(response, "oidc.discovery_failed", ["body", "issuer"])
    assert reason in item["params"]["reason"]
    assert admin.listed() == []


def test_a_fetch_that_fails_says_so(admin: Admin) -> None:
    admin.fetches.providers[0].answers[f"{ISSUER}/.well-known/openid-configuration"] = FetchError("timed out")
    item = invalid(
        admin.call("POST", "/v1/instance/oidc-providers", provider()), "oidc.discovery_failed", ["body", "issuer"]
    )
    assert "timed out" in item["params"]["reason"]


def groups_world(admin: Admin) -> tuple[uuid.UUID, uuid.UUID, dict[str, uuid.UUID]]:
    """Acme and Globex, Acme's manual and synced groups and Globex's group."""
    alice = admin.world.user("alice@x.example", "Alice")
    acme = admin.world.organization("Acme", alice)
    globex = admin.world.organization("Globex", alice)
    groups: dict[str, uuid.UUID] = {}
    with writing(admin.world.database) as s:
        for name, organization, source in (
            ("staff", acme, "manual"),
            ("synced", acme, "oidc:other"),
            ("globex", globex, "manual"),
        ):
            group = GroupRow(
                id=uuid.uuid4(),
                organization_id=organization,
                name=name,
                source=source,
                created_at=admin.world.clock.now(),
            )
            s.add(group)
            groups[name] = group.id
    return acme, globex, groups


def test_default_groups_are_the_organizations_manual_ones(admin: Admin) -> None:
    acme, _, groups = groups_world(admin)
    made = admin.create(organization_id=str(acme), default_groups=[str(groups["staff"])])
    assert made["default_groups"] == [str(groups["staff"])] and made["organization_id"] == str(acme)
    admin.create(slug="other", issuer=OTHER)  # the synced group's provider
    for name, code in (("globex", "group.not_found"), ("synced", "group.synced")):
        body = provider(slug=f"x-{name}", organization_id=str(acme), default_groups=[str(groups[name])])
        invalid(admin.call("POST", "/v1/instance/oidc-providers", body), code, ["body", "default_groups", 0])
    unknown = provider(slug="nowhere", organization_id=str(uuid.uuid4()))
    response = admin.call("POST", "/v1/instance/oidc-providers", unknown)
    invalid(response, "organization.not_found", ["body", "organization_id"])


# --- changing ---------------------------------------------------------------------------------------------------------


def test_a_change_keeps_what_it_leaves_out(admin: Admin) -> None:
    made = admin.create()
    changed = admin.ok("PATCH", f"/v1/instance/oidc-providers/{made['id']}", {"name": "Corp SSO", "enabled": False})
    assert changed == made | {"name": "Corp SSO", "enabled": False}
    assert admin.listed() == [changed]


def test_email_domains_are_saved_changed_and_cleared(admin: Admin) -> None:
    made = admin.create(email_domains=["Corp.Example"])
    assert made["email_domains"] == ["corp.example"] and admin.listed() == [made]
    path = f"/v1/instance/oidc-providers/{made['id']}"
    assert admin.ok("PATCH", path, {"email_domains": ["straße.example"]})["email_domains"] == ["xn--strae-oqa.example"]
    problem(admin.call("PATCH", path, {"email_domains": ["*.corp.example"]}), 422, "validation_failed")
    assert admin.ok("PATCH", path, {"email_domains": []}) == made | {"email_domains": []}


def test_the_secret_is_kept_replaced_or_removed(admin: Admin) -> None:
    made = admin.create()
    path = f"/v1/instance/oidc-providers/{made['id']}"
    admin.world.secrets.secret("a new secret")
    assert admin.ok("PATCH", path, {"client_secret": "a new secret"})["has_client_secret"] is True
    with reading(admin.world.database) as s:
        row = s.scalars(select(OidcProviderRow)).one()
        assert row.client_secret is not None
        assert admin.world.state.box.open(row.client_secret, where=OIDC_CLIENT_SECRET, row_id=row.id) == (
            b"a new secret"
        )
    assert admin.ok("PATCH", path, {"client_secret": None})["has_client_secret"] is False


@pytest.mark.parametrize("field", ["slug", "issuer"])
def test_the_slug_and_the_issuer_are_fixed(admin: Admin, field: str) -> None:
    made = admin.create()
    other = {"slug": "corp-2", "issuer": OTHER}[field]
    path = f"/v1/instance/oidc-providers/{made['id']}"
    invalid(admin.call("PATCH", path, {field: other}), "value.fixed", ["body", field])
    assert admin.ok("PATCH", path, {field: made[field]}) == made  # the same value is no change


def test_a_change_is_checked_as_a_whole(admin: Admin) -> None:
    made = admin.create()
    response = admin.call("PATCH", f"/v1/instance/oidc-providers/{made['id']}", {"sync_groups": True})
    problem(response, 422, "validation_failed")  # no groups_claim nor organization_id
    assert admin.listed() == [made]


def test_an_unknown_provider_is_404(admin: Admin) -> None:
    for method, body in (("PATCH", {"name": "x"}), ("DELETE", None)):
        problem(admin.call(method, f"/v1/instance/oidc-providers/{uuid.uuid4()}", body), 404, "oidc.not_found")
        problem(admin.call(method, "/v1/instance/oidc-providers/env:nobody", body), 404, "oidc.not_found")


# --- the environment's ------------------------------------------------------------------------------------------------


ENV_CORP = provider(name="Corp (env)", client_secret=ENV_SECRET)


def test_the_environments_come_first_and_are_read_only(
    database: Database,
    clock: FakeClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secrets: Secrets,
    fetches: Fetches,
) -> None:
    given = environment(ENV_CORP)
    with admin_world(database, clock, tmp_path, monkeypatch, secrets, fetches, given) as world:
        admin = Admin(world, world.user("ivan@x.example", instance_admin=True), fetches)
        saved = admin.create(slug="other", issuer=OTHER)
        listed = admin.listed()
        assert [(item["id"], item["source"]) for item in listed] == [
            ("env:corp", "environment"),
            (saved["id"], "saved"),
        ]
        assert listed[0]["has_client_secret"] is True and "client_secret" not in listed[0]
        assert listed[0]["redirect_uri"] == f"{LOCAL}/api/app/v1/auth/oidc/corp/callback"
        problem(admin.call("POST", "/v1/instance/oidc-providers", provider(issuer=OTHER)), 409, "oidc.slug_taken")
        for method, body in (("PATCH", {"name": "x"}), ("DELETE", None)):
            response = admin.call(method, "/v1/instance/oidc-providers/env:corp", body)
            problem(response, 409, "oidc.from_environment")
        assert admin.listed() == listed


def test_a_saved_slug_the_environment_gains_is_shadowed(
    database: Database,
    clock: FakeClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secrets: Secrets,
    fetches: Fetches,
    caplog: pytest.LogCaptureFixture,
) -> None:
    with admin_world(database, clock, tmp_path, monkeypatch, secrets, fetches) as world:
        admin = Admin(world, world.user("ivan@x.example", instance_admin=True), fetches)
        saved = admin.create(issuer=OTHER)
        admin.create(slug="off", enabled=False)
        assert [item["slug"] for item in admin.status_providers()] == ["corp"]
    caplog.set_level(logging.WARNING)
    given = environment(ENV_CORP)
    with admin_world(database, clock, tmp_path, monkeypatch, secrets, fetches, given) as world:
        admin = Admin(world, admin.ivan, fetches)
        listed = admin.listed()
        assert [(item["id"], item["shadowed"]) for item in listed] == [
            ("env:corp", False),
            (saved["id"], True),
            (listed[2]["id"], False),
        ]
        assert admin.status_providers() == [{"slug": "corp", "name": "Corp (env)"}]
        with reading(world.database) as s:
            found = usable_provider(s, world.state, "corp")
            assert found is not None and found.source == "environment" and found.issuer == ISSUER
            assert usable_provider(s, world.state, "off") is None  # switched off
            assert usable_provider(s, world.state, "nobody") is None
    assert any("shadowed" in record.getMessage() and "corp" in record.getMessage() for record in caplog.records)


# --- deleting ---------------------------------------------------------------------------------------------------------


def test_deleting_removes_its_identities_and_frees_its_groups(admin: Admin) -> None:
    acme, _, _ = groups_world(admin)
    made = admin.create()
    admin.create(slug="other", issuer=OTHER)
    alice = admin.world.user("carol@x.example")
    with writing(admin.world.database) as s:
        now = admin.world.clock.now()
        for slug, issuer in (("corp", ISSUER), ("other", OTHER)):
            s.add(IdentityRow(id=uuid.uuid4(), user_id=alice.id, provider=slug, issuer=issuer, subject="s-1",
                              email=None, created_at=now, last_used_at=now))  # fmt: skip
        s.add(GroupRow(id=uuid.uuid4(), organization_id=acme, name="from corp", source="oidc:corp", created_at=now))
    assert admin.ok("DELETE", f"/v1/instance/oidc-providers/{made['id']}", status=204) is None
    with reading(admin.world.database) as s:
        assert [row.provider for row in s.scalars(select(IdentityRow))] == ["other"]
        sources = {row.name: row.source for row in s.scalars(select(GroupRow))}
    assert sources["from corp"] == "manual" and sources["synced"] == "oidc:other"
    assert [item["slug"] for item in admin.listed()] == ["other"]


# --- at sign-in: the endpoints ---------------------------------------------------------------------------------------


def test_the_endpoints_are_read_from_the_document(admin: Admin) -> None:
    admin.create()
    with reading(admin.world.database) as s:
        found = usable_provider(s, admin.world.state, "corp")
    assert found is not None and found.client_secret == CLIENT_SECRET
    known = endpoints(admin.world.state, found)
    assert (known.authorization, known.token, known.pkce_methods) == (
        f"{ISSUER}/authorize",
        f"{ISSUER}/token",
        ("S256",),
    )


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"token_endpoint": "http://id.example.test/token"}, "token_endpoint"),
        ({"code_challenge_methods_supported": ["plain"]}, "S256"),
    ],
)
def test_endpoints_the_app_wont_use_are_unavailable(admin: Admin, changes: dict[str, Any], reason: str) -> None:
    admin.create()
    admin.fetches.providers[0].document_changes.update(changes)  # changed after saving
    with reading(admin.world.database) as s:
        found = usable_provider(s, admin.world.state, "corp")
    assert found is not None
    with pytest.raises(OidcUnavailable) as raised:
        endpoints(admin.world.state, found)
    assert raised.value.code == "oidc.unavailable" and reason in raised.value.reason


def test_an_unreachable_document_is_unavailable(admin: Admin) -> None:
    admin.create()
    admin.fetches.providers[0].answers[f"{ISSUER}/.well-known/openid-configuration"] = FetchError("refused")
    with reading(admin.world.database) as s:
        found = usable_provider(s, admin.world.state, "corp")
    assert found is not None
    with pytest.raises(OidcUnavailable):
        endpoints(admin.world.state, found)
