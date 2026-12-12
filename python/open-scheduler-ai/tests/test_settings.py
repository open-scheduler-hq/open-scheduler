"""Where the settings come from, and which key each organization's requests use (M9 spec §2.4, §2.6; Review Focus 1,
4 and 5)."""

from typing import Literal

import pytest
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_ai.models import AiInstance, AiSetting
from open_scheduler_ai.settings import InstanceChange, effective, hint, instance_view, update_instance

from .helpers import ANTHROPIC_KEY, call, client_for, own_key

ENV = {
    "OPEN_SCHEDULER_AI_PROVIDER": "openai",
    "OPEN_SCHEDULER_AI_API_KEY": "sk-proj-" + "E" * 40,
    "OPEN_SCHEDULER_AI_MODEL": "gpt-5.2",
}
INSTANCE = InstanceChange(provider="anthropic", model="claude-opus-5-5", key="sk-ant-instance-" + "I" * 30)


class Host:
    def __init__(self, share: Literal["all", "none"]) -> None:
        self.share: Literal["all", "none"] = share

    def share_default(self) -> Literal["all", "none"]:
        return self.share


def test_the_environment_wins_over_the_instance_row_field_by_field(db: Database) -> None:
    with client_for(db, {"OPEN_SCHEDULER_AI_MODEL": "claude-fable-5-2"}) as env:
        update_instance(env.scheduler, env.ai, INSTANCE, by="root")
        view = instance_view(env.scheduler, env.ai)
        assert (view.provider, view.model) == ("anthropic", "claude-fable-5-2")
        assert view.key == INSTANCE.key and view.from_environment == {"model"}


def test_the_organizations_choice_wins_for_it_alone(db: Database) -> None:
    with client_for(db, ENV) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        mine = effective(env.scheduler, env.ai, "acme").provider
        theirs = effective(env.scheduler, env.ai, "globex").provider
        assert mine is not None and (mine.kind, mine.key) == ("anthropic", ANTHROPIC_KEY)
        assert theirs is not None and (theirs.kind, theirs.key) == ("openai", ENV["OPEN_SCHEDULER_AI_API_KEY"])


def test_four_organizations_each_use_their_own_choice(db: Database) -> None:
    """X: its own key; Y: the instance's; Z: off; W: made by a stranger where anyone may make organizations."""
    with client_for(db, ENV) as env:
        host = Host("all")
        env.ai.attach(host)
        call(env.client, "PUT", "/settings", own_key(), status=200, headers={"X-Tenant": "x"})
        call(env.client, "PUT", "/settings", {"mode": "instance"}, status=200, headers={"X-Tenant": "y"})
        call(env.client, "PUT", "/settings", {"mode": "off"}, status=200, headers={"X-Tenant": "z"})

        def key_of(tenant: str) -> str | None:
            found = effective(env.scheduler, env.ai, tenant).provider
            return found.key if found is not None else None

        assert key_of("x") == ANTHROPIC_KEY
        assert key_of("y") == ENV["OPEN_SCHEDULER_AI_API_KEY"]
        assert key_of("z") is None
        assert key_of("w") == ENV["OPEN_SCHEDULER_AI_API_KEY"]  # only instance admins make organizations
        host.share = "none"  # anyone may now: no restart
        assert key_of("w") is None and key_of("y") is None and key_of("x") == ANTHROPIC_KEY
        update_instance(env.scheduler, env.ai, InstanceChange(share="all"), by="root")
        assert key_of("w") == ENV["OPEN_SCHEDULER_AI_API_KEY"]  # the instance admin chose to share


def test_a_key_is_sealed_and_never_read_back(db: Database) -> None:
    with client_for(db) as env:
        got = call(env.client, "PUT", "/settings", own_key(), status=200)
        assert got["key_set"] is True and got["key_hint"] == "wxyz"
        assert ANTHROPIC_KEY not in env.client.get("/v1/plugins/ai/settings").text
        with db.session("acme") as s:
            stored = s.scalars(select(AiSetting.key_sealed)).one()
        assert stored is not None and stored.startswith("v1.") and ANTHROPIC_KEY not in stored
        got = call(env.client, "PUT", "/settings", own_key(key=None, model="claude-sonnet-5-5"), status=200)
        assert got["key_set"] is True  # kept
        got = call(env.client, "PUT", "/settings", own_key(key="short-key-1234"), status=200)
        assert got["key_set"] is True and got["key_hint"] is None  # under 20 characters: no hint


def test_a_pasted_key_loses_the_spaces_and_line_breaks_around_it(db: Database) -> None:
    """Review of M9 part A, #15: a key pasted with a trailing newline was stored so, and the provider refused it."""
    with client_for(db) as env:
        got = call(env.client, "PUT", "/settings", own_key(key=f"  {ANTHROPIC_KEY}\n"), status=200)
        assert got["key_hint"] == ANTHROPIC_KEY[-4:]
        call(env.client, "POST", "/settings/test", status=200)
        assert env.made.settings[-1].key == ANTHROPIC_KEY
        typed = InstanceChange(provider="anthropic", model="claude-opus-5-5", key=f"\t{ANTHROPIC_KEY} ")
        update_instance(env.scheduler, env.ai, typed, by="root")
        settings = instance_view(env.scheduler, env.ai).provider_settings
        assert settings is not None and settings.key == ANTHROPIC_KEY
        refused = call(env.client, "PUT", "/settings", own_key(key="  \n"), status=422)
        assert refused["code"] == "ai.key_missing"


def test_hints() -> None:
    assert hint("x" * 19) is None and hint("x" * 16 + "abcd") == "abcd" and hint(None) is None


def test_a_new_provider_drops_the_old_key(db: Database) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        got = call(env.client, "PUT", "/settings", own_key(provider="openai", model="gpt-5.2", key=None), status=422)
        assert got["code"] == "ai.key_missing"


def test_remove_key(db: Database) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        got = call(
            env.client, "PUT", "/settings", {"mode": "off", "provider": "anthropic", "remove_key": True}, status=200
        )
        assert got["key_set"] is False


def test_without_a_secret_key_a_key_is_refused_and_the_environments_still_works(db: Database) -> None:
    with client_for(db, ENV, secret_key=None) as env:
        got = call(env.client, "PUT", "/settings", own_key(), status=422)
        assert got["code"] == "ai.no_secret_key" and ANTHROPIC_KEY not in str(got)
        assert call(env.client, "GET", "/status", status=200)["booking"] is True


def test_a_malformed_put_doesnt_echo_the_key(db: Database) -> None:
    with client_for(db) as env:
        for body in (own_key(mode="sometimes"), own_key(color="red"), own_key(ceiling=0), own_key(model="")):
            answer = env.client.put("/v1/plugins/ai/settings", json=body)
            assert answer.status_code == 422 and ANTHROPIC_KEY not in answer.text and "wxyz" not in answer.text


def test_a_compatible_base_url_must_be_on_the_instances_list(db: Database) -> None:
    allowed = {"OPEN_SCHEDULER_AI_ALLOWED_BASE_URLS": "https://openrouter.ai/api/v1"}
    with client_for(db, allowed) as env:
        body = {"mode": "own", "provider": "openai_compatible", "model": "meta-llama/llama-4"}
        got = call(env.client, "PUT", "/settings", {**body, "base_url": "https://evil.example/v1"}, status=422)
        assert got["code"] == "ai.base_url_not_allowed"
        got = call(env.client, "PUT", "/settings", {**body, "base_url": "https://openrouter.ai/api/v1/"}, status=200)
        assert got["effective"]["provider"] == "openai_compatible"  # keyless is fine for a compatible endpoint
        assert got["instance"]["allowed_base_urls"] == ["https://openrouter.ai/api/v1"]


def test_a_url_taken_off_the_list_stops_working(db: Database) -> None:
    with client_for(db) as env:
        update_instance(env.scheduler, env.ai, InstanceChange(allowed_base_urls=("https://llm.example/v1",)), by="r")
        body = {"mode": "own", "provider": "openai_compatible", "model": "m", "base_url": "https://llm.example/v1"}
        call(env.client, "PUT", "/settings", body, status=200)
        assert effective(env.scheduler, env.ai, "acme").provider is not None
        update_instance(env.scheduler, env.ai, InstanceChange(allowed_base_urls=()), by="r")
        assert effective(env.scheduler, env.ai, "acme").provider is None


def test_features_and_ceiling_per_organization(db: Database) -> None:
    with client_for(db, ENV) as env:
        update_instance(
            env.scheduler, env.ai, InstanceChange(ceiling=1_000_000, features=frozenset({"booking", "mcp"})), by="r"
        )
        call(env.client, "PUT", "/settings", {"booking_on": False, "ceiling": 5_000_000, "mcp": True}, status=200)
        found = effective(env.scheduler, env.ai, "acme")
        assert found.features == frozenset() and found.ceiling == 1_000_000 and found.mcp
        assert call(env.client, "GET", "/status", status=200) == {"setup": False, "booking": False, "mcp": True}


def test_a_key_the_host_cant_open_turns_ai_off_not_broken(db: Database) -> None:
    from open_scheduler.secrets import SecretBox

    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        env.scheduler.secrets = SecretBox(b"z" * 32)
        assert effective(env.scheduler, env.ai, "acme").provider is None
        assert call(env.client, "GET", "/settings", status=200)["key_set"] is True


def test_the_instance_row_seals_its_key(db: Database) -> None:
    with client_for(db) as env:
        update_instance(env.scheduler, env.ai, INSTANCE, by="root")
        with env.scheduler.system_read() as s:
            row = s.scalars(select(AiInstance)).one()
            assert row.key_sealed is not None and row.key_sealed.startswith("v1.") and row.updated_by == "root"
        assert repr(instance_view(env.scheduler, env.ai)).count("sk-ant") == 0


@pytest.mark.parametrize(
    "change",
    [
        InstanceChange(provider="gemini"),
        InstanceChange(features=frozenset({"chat"})),
        InstanceChange(base_url="ftp://llm.example"),
        InstanceChange(allowed_base_urls=("https://user:pw@llm.example/v1",)),
        InstanceChange(ceiling=0),
        InstanceChange(throttle_setup=0),
    ],
)
def test_the_instance_refuses_wrong_values(db: Database, change: InstanceChange) -> None:
    from open_scheduler.errors import Unprocessable

    with client_for(db) as env, pytest.raises(Unprocessable):
        update_instance(env.scheduler, env.ai, change, by="r")
