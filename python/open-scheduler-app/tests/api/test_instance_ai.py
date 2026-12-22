"""The instance admin's AI settings (M9 spec §2.4, §2.9, §2.10): read with the environment's
values marked, saved with the key sealed and never shown, removed, tested, the models listed, and the use counted per
organization. The share follows who may create organizations, live."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

import open_scheduler_ai
from open_scheduler.storage import Database
from open_scheduler_ai.models import AiInstance
from open_scheduler_ai.providers import Provider, ProviderError, ProviderSettings, Usage
from open_scheduler_ai.testing import FakeProvider
from open_scheduler_ai.usage import record_usage
from open_scheduler_app.storage import UserRow

from ..conftest import FakeClock, Secrets
from .conftest import World, make_world, problem

APP = "/api/app/v1"
AI = "/api/v1/plugins/ai"
KEY = "sk-ant-api03-" + "Q" * 30 + "wxyz"


@dataclass
class Made:
    fake: FakeProvider
    settings: list[ProviderSettings] = field(default_factory=lambda: list[ProviderSettings]())

    def factory(self, settings: ProviderSettings) -> Provider:
        self.settings.append(settings)
        return self.fake


@dataclass
class Inst:
    world: World
    ivan: UserRow
    made: Made

    def call(self, method: str, path: str, body: Any = None, *, user: UserRow | None = None) -> Any:
        who = user or self.ivan
        session = self.world.sessions.get(who.id) or self.world.sign_in(who)
        return self.world.call(method, APP + path, body, session=session)

    def ok(self, method: str, path: str, body: Any = None, status: int = 200) -> Any:
        response = self.call(method, path, body)
        assert response.status_code == status, response.text
        return response.json() if response.content else None


def with_ai(
    monkeypatch: pytest.MonkeyPatch, environ: dict[str, str] | None = None, fake: FakeProvider | None = None
) -> Made:
    """The installed plugin, reading `environ` instead of the process's and making `fake` for every provider."""
    made = Made(fake or FakeProvider(replies=[{"ok": True}], models=["model-b", "model-a"]))
    monkeypatch.setattr(open_scheduler_ai.plugin, "_environ", dict(environ or {}))
    monkeypatch.setattr(open_scheduler_ai.plugin, "factory", made.factory)
    return made


@pytest.fixture
def made(monkeypatch: pytest.MonkeyPatch) -> Made:
    return with_ai(monkeypatch)


@pytest.fixture
def inst(
    made: Made, database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[Inst]:
    secrets.secret(KEY)
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets) as world:
        yield Inst(world, world.user("ivan@x.example", "Ivan Admin", instance_admin=True), made)


def saved(**more: Any) -> dict[str, Any]:
    return {"provider": "anthropic", "model": "claude-opus-5-5", "key": KEY, **more}


def test_nothing_set(inst: Inst) -> None:
    got = inst.ok("GET", "/instance/ai")
    assert got["provider"] is None and got["key_set"] is False and got["key_hint"] is None
    assert got["features"] == ["booking", "mcp", "setup"]
    assert (got["share"], got["share_choice"]) == ("all", None)
    assert (got["ceiling"], got["throttle_booking"], got["throttle_setup"]) == (2_000_000, 20, 5)
    assert got["from_environment"] == [] and got["private_networks"] is False
    assert set(got["providers"]) == {"anthropic", "openai", "openai_compatible"}


def test_a_saved_key_is_sealed_and_never_shown(inst: Inst) -> None:
    got = inst.ok("PUT", "/instance/ai", saved())
    assert (got["provider"], got["model"], got["key_set"], got["key_hint"]) == (
        "anthropic",
        "claude-opus-5-5",
        True,
        "wxyz",
    )
    assert KEY not in inst.call("GET", "/instance/ai").text
    with inst.world.state.scheduler.system_read() as s:
        sealed = s.scalars(select(AiInstance.key_sealed)).one()
    assert sealed is not None and sealed.startswith("v1.") and KEY not in sealed


def test_a_key_left_out_stays_and_remove_key_removes_it(inst: Inst) -> None:
    inst.ok("PUT", "/instance/ai", saved())
    got = inst.ok("PUT", "/instance/ai", saved(key=None, model="claude-sonnet-5-5"))
    assert got["key_set"] is True and got["model"] == "claude-sonnet-5-5"
    got = inst.ok("PUT", "/instance/ai", saved(key=None, remove_key=True))
    assert got["key_set"] is False


def test_a_malformed_put_doesnt_echo_the_key(inst: Inst) -> None:
    for body in (saved(ceiling=0), saved(color="red"), saved(provider="gemini"), saved(features=["chat"])):
        response = inst.call("PUT", "/instance/ai", body)
        assert response.status_code == 422, response.text
        assert KEY not in response.text and "wxyz" not in response.text


def test_a_compatible_url_that_isnt_http_is_refused(inst: Inst) -> None:
    body = {"provider": "openai_compatible", "model": "m", "base_url": "ftp://llm.example/v1"}
    assert inst.call("PUT", "/instance/ai", body).status_code == 422
    body = {"allowed_base_urls": ["https://user:pw@llm.example/v1"]}
    assert inst.call("PUT", "/instance/ai", body).status_code == 422


def test_the_environments_values_win_and_show_as_such(
    monkeypatch: pytest.MonkeyPatch, database: Database, clock: FakeClock, tmp_path: Path, secrets: Secrets
) -> None:
    environ = {
        "OPEN_SCHEDULER_AI_PROVIDER": "anthropic",
        "OPEN_SCHEDULER_AI_MODEL": "claude-fable-5-2",
        "OPEN_SCHEDULER_AI_API_KEY": KEY,
        "OPEN_SCHEDULER_AI_PRIVATE_NETWORKS": "true",
    }
    made = with_ai(monkeypatch, environ)
    secrets.secret(KEY)
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets) as world:
        inst = Inst(world, world.user("ivan@x.example", "Ivan Admin", instance_admin=True), made)
        inst.ok("PUT", "/instance/ai", {"provider": "openai", "model": "gpt-5.2"})
        got = inst.ok("GET", "/instance/ai")
        assert (got["provider"], got["model"], got["key_set"], got["key_hint"]) == (
            "anthropic",
            "claude-fable-5-2",
            True,
            "wxyz",
        )
        # The environment's key binds its endpoint: the provider and the base URL are the environment's too.
        assert got["from_environment"] == ["base_url", "key", "model", "private_networks", "provider"]
        assert got["private_networks"] is True
        assert KEY not in inst.call("GET", "/instance/ai").text


def test_removing_forgets_the_saved_settings(inst: Inst) -> None:
    inst.ok("PUT", "/instance/ai", saved(ceiling=1000, share="none"))
    inst.ok("DELETE", "/instance/ai", status=204)
    got = inst.ok("GET", "/instance/ai")
    assert got["provider"] is None and got["key_set"] is False
    assert (got["ceiling"], got["share_choice"]) == (2_000_000, None)


def organization_status(inst: Inst, name: str) -> tuple[uuid.UUID, dict[str, bool]]:
    owner = inst.world.user(f"owner@{name.lower()}.example", f"{name} Owner")
    organization = inst.world.organization(name, owner)
    session = inst.world.sign_in(owner, organization)
    response = inst.world.call("GET", f"{AI}/status", session=session, organization=organization)
    assert response.status_code == 200, response.text
    return organization, response.json()


def test_the_share_follows_who_may_create_organizations_live(inst: Inst) -> None:
    inst.ok("PUT", "/instance/ai", saved())
    assert organization_status(inst, "Acme")[1]["booking"] is True
    inst.ok("PATCH", "/instance", {"organization_creation": "everyone"})
    got = inst.ok("GET", "/instance/ai")
    assert (got["share"], got["share_choice"]) == ("none", None)
    assert organization_status(inst, "Globex")[1]["booking"] is False  # a stranger's organization: no key
    inst.ok("PUT", "/instance/ai", saved(key=None, share="all"))
    assert inst.ok("GET", "/instance/ai")["share"] == "all"
    assert organization_status(inst, "Initech")[1]["booking"] is True  # the instance admin chose to share


def test_closing_organization_creation_keeps_the_key_unshared(inst: Inst) -> None:
    """Strangers may have opened organizations while anyone could: closing creation again must not hand those the
    instance's key, so the default it had then is saved, until the instance admin chooses."""
    inst.ok("PUT", "/instance/ai", saved())
    inst.ok("PATCH", "/instance", {"organization_creation": "everyone"})
    mallory = inst.world.user("mallory@stranger.example", "Mallory")
    stranger = inst.world.organization("Strangers", mallory)

    def status() -> dict[str, bool]:
        session = inst.world.sign_in(mallory, stranger)
        response = inst.world.call("GET", f"{AI}/status", session=session, organization=stranger)
        assert response.status_code == 200, response.text
        return response.json()

    assert status()["booking"] is False
    inst.ok("PATCH", "/instance", {"organization_creation": "instance_admins"})
    got = inst.ok("GET", "/instance/ai")
    assert (got["share"], got["share_choice"]) == ("none", "none")
    assert status()["booking"] is False and status()["setup"] is False
    inst.ok("PUT", "/instance/ai", saved(key=None, share="all"))  # the instance admin's choice still counts
    assert organization_status(inst, "Initech")[1]["booking"] is True


def test_closing_organization_creation_keeps_a_chosen_share(inst: Inst) -> None:
    inst.ok("PUT", "/instance/ai", saved(share="all"))
    inst.ok("PATCH", "/instance", {"organization_creation": "everyone"})
    inst.ok("PATCH", "/instance", {"organization_creation": "instance_admins"})
    assert inst.ok("GET", "/instance/ai")["share_choice"] == "all"


def test_closing_organization_creation_while_the_plugin_is_off_keeps_the_key_unshared(
    monkeypatch: pytest.MonkeyPatch, database: Database, clock: FakeClock, tmp_path: Path, secrets: Secrets
) -> None:
    """The plugin's own settings can't be written while it's switched off, so the app remembers: switching it on again
    doesn't hand the instance's key to the organizations strangers opened."""
    made = with_ai(monkeypatch)
    secrets.secret(KEY)
    data = tmp_path / "data"
    with make_world(database, clock, data, monkeypatch, secrets) as world:
        ivan = world.user("ivan@x.example", "Ivan Admin", instance_admin=True)
        inst = Inst(world, ivan, made)
        inst.ok("PUT", "/instance/ai", saved())
        inst.ok("PATCH", "/instance", {"organization_creation": "everyone"})
    with make_world(database, clock, data, monkeypatch, secrets, DISABLED_PLUGINS="ai") as world:
        inst = Inst(world, ivan, made)
        problem(inst.call("GET", "/instance/ai"), 404, "ai.off")
        inst.ok("PATCH", "/instance", {"organization_creation": "instance_admins"})
        inst.ok("PATCH", "/instance", {"instance_name": "Ours"})  # another change keeps it
    with make_world(database, clock, data, monkeypatch, secrets) as world:
        inst = Inst(world, ivan, made)
        assert inst.ok("GET", "/instance/ai")["share"] == "none"
        assert organization_status(inst, "Globex")[1]["booking"] is False
        inst.ok("PUT", "/instance/ai", saved(key=None, share="all"))  # the instance admin's choice still counts
        assert organization_status(inst, "Initech")[1]["booking"] is True


def test_a_save_that_leaves_the_share_out_keeps_the_choice(inst: Inst) -> None:
    """A client that saves a new model without naming the share doesn't share the key by it; null gives the choice up
    for the default."""
    inst.ok("PUT", "/instance/ai", saved(share="none"))
    got = inst.ok("PUT", "/instance/ai", saved(key=None, model="claude-sonnet-5-5"))
    assert (got["model"], got["share"], got["share_choice"]) == ("claude-sonnet-5-5", "none", "none")
    got = inst.ok("PUT", "/instance/ai", saved(key=None, share=None))
    assert (got["share"], got["share_choice"]) == ("all", None)


def test_giving_the_choice_up_after_closing_doesnt_share_the_key(inst: Inst) -> None:
    """Once anyone could create organizations, only choosing `all` shares the key: neither a null nor removing the
    settings does."""
    inst.ok("PATCH", "/instance", {"organization_creation": "everyone"})
    inst.ok("PATCH", "/instance", {"organization_creation": "instance_admins"})
    assert inst.ok("PUT", "/instance/ai", saved(share=None))["share"] == "none"
    inst.ok("DELETE", "/instance/ai", status=204)
    assert inst.ok("GET", "/instance/ai")["share"] == "none"


def test_the_test_call_uses_the_saved_settings(inst: Inst) -> None:
    inst.ok("PUT", "/instance/ai", saved())
    got = inst.ok("POST", "/instance/ai/test")
    assert got["ok"] is True and got["model"] == "fake-model" and got["latency_ms"] >= 0
    [settings] = inst.made.settings
    assert (settings.kind, settings.model, settings.key) == ("anthropic", "claude-opus-5-5", KEY)
    [use] = inst.ok("GET", "/instance/ai/usage")["items"]
    assert (use["organization_id"], use["organization_name"], use["feature"], use["requests"]) == (
        None,
        None,
        "test",
        1,
    )


def test_a_failing_test_shows_the_providers_message(
    monkeypatch: pytest.MonkeyPatch, database: Database, clock: FakeClock, tmp_path: Path, secrets: Secrets
) -> None:
    made = with_ai(monkeypatch, fake=FakeProvider(replies=[ProviderError("ai.key_refused", "invalid x-api-key")]))
    secrets.secret(KEY)
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets) as world:
        inst = Inst(world, world.user("ivan@x.example", "Ivan Admin", instance_admin=True), made)
        inst.ok("PUT", "/instance/ai", saved())
        body = problem(inst.call("POST", "/instance/ai/test"), 502, "ai.key_refused")
        assert body["params"]["message"] == "invalid x-api-key" and KEY not in str(body)


def test_the_test_without_settings_is_409(inst: Inst) -> None:
    problem(inst.call("POST", "/instance/ai/test"), 409, "ai.not_configured")


def test_the_models_of_the_saved_provider(inst: Inst) -> None:
    assert inst.ok("GET", "/instance/ai/models") == {"models": []}
    inst.ok("PUT", "/instance/ai", saved())
    assert inst.ok("GET", "/instance/ai/models") == {"models": ["model-a", "model-b"]}


def test_the_use_per_organization(inst: Inst) -> None:
    acme = inst.world.organization("Acme", inst.world.user("owner@acme.example", "Acme Owner"))
    scheduler = inst.world.state.scheduler
    record_usage(scheduler, str(acme), "booking", Usage(100, 10), error=False)
    record_usage(scheduler, str(acme), "booking", None, error=True)
    record_usage(scheduler, str(uuid.uuid4()), "setup", Usage(5, 5), error=False)  # an organization since deleted
    items = inst.ok("GET", "/instance/ai/usage?months=1")["items"]
    by_name = {item["organization_name"]: item for item in items}
    acme_use = by_name["Acme"]
    assert acme_use["organization_id"] == str(acme)
    assert (acme_use["requests"], acme_use["errors"], acme_use["input_tokens"]) == (2, 1, 100)
    assert by_name[None]["feature"] == "setup"


def test_an_organizations_own_key_is_neither_shown_nor_held_to_the_instances_ceiling(inst: Inst) -> None:
    """CLAUDE.md §5: the use of an organization's own key is never metered. The instance's ceiling and its view of
    the use are for its own key; the organization still sees its own counts."""
    inst.ok("PUT", "/instance/ai", saved(ceiling=1))
    owner = inst.world.user("owner@acme.example", "Acme Owner")
    acme = inst.world.organization("Acme", owner)
    inst.world.state.scheduler.bootstrap_owner(str(acme), str(owner.id))  # its tenant.admin
    session = inst.world.sign_in(owner, acme)

    def as_acme(method: str, path: str, body: Any = None) -> Any:
        response = inst.world.call(method, f"{AI}{path}", body, session=session, organization=acme)
        assert response.status_code == 200, response.text
        return response.json()

    as_acme("PUT", "/settings", {"mode": "own", "provider": "openai", "model": "gpt-5.2", "key": "sk-acme-" + "a" * 30})
    for _ in range(3):  # 15 tokens each, past the instance's ceiling of 1
        assert as_acme("POST", "/settings/test")["ok"] is True
    assert [(m["feature"], m["requests"]) for m in as_acme("GET", "/usage")["months"]] == [("test", 3)]
    inst.ok("POST", "/instance/ai/test")  # the instance's own key: shown
    items = inst.ok("GET", "/instance/ai/usage")["items"]
    assert [(item["organization_id"], item["requests"]) for item in items] == [(None, 1)]


def test_a_provider_another_package_installs_is_offered_and_saved(inst: Inst, monkeypatch: pytest.MonkeyPatch) -> None:
    """The plugin's providers come from an entry point group (M9 spec §2.1): one more installed is offered, saved and
    read back, not a 500."""
    import open_scheduler_ai.providers as registry

    real = registry._factories  # pyright: ignore[reportPrivateUsage]
    monkeypatch.setattr(registry, "_factories", lambda: {**real(), "bedrock": lambda: object})
    assert "bedrock" in inst.ok("GET", "/instance/ai")["providers"]
    got = inst.ok("PUT", "/instance/ai", saved(provider="bedrock", model="anthropic.claude"))
    assert got["provider"] == "bedrock" and got["key_set"] is True
    assert inst.ok("GET", "/instance/ai")["provider"] == "bedrock"
