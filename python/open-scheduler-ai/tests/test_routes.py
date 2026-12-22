"""The organization's routes (M9 spec §2.9): who may call them, the test call, the model list; and tenant isolation
for every route and counter (CLAUDE.md §4.12)."""

import pytest

from open_scheduler.storage import Database
from open_scheduler_ai.providers import ProviderError
from open_scheduler_ai.testing import FakeProvider
from open_scheduler_ai.usage import tenant_usage

from .helpers import ANTHROPIC_KEY, call, client_for, own_key

INSTANCE_KEY_ENV = {
    "OPEN_SCHEDULER_AI_PROVIDER": "anthropic",
    "OPEN_SCHEDULER_AI_API_KEY": "sk-ant-INSTANCE-" + "Z" * 30,
    "OPEN_SCHEDULER_AI_MODEL": "claude-opus-5-5",
    "OPEN_SCHEDULER_AI_SHARE": "all",
}

ADMIN_ROUTES = [
    ("GET", "/settings", None),
    ("PUT", "/settings", {"mode": "off"}),
    ("POST", "/settings/test", None),
    ("GET", "/usage", None),
    ("GET", "/models", None),
]


@pytest.mark.parametrize(("method", "path", "body"), ADMIN_ROUTES)
def test_only_the_organizations_admin(db: Database, method: str, path: str, body: object) -> None:
    with client_for(db) as env:
        got = call(env.client, method, path, body, status=403, headers={"X-User": "bob"})
        assert got["code"] == "forbidden"
        assert env.client.request(method, f"/v1/plugins/ai{path}", json=body, headers={"X-User": ""}).status_code == 401


def test_the_test_call_with_the_stored_settings(db: Database) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        got = call(env.client, "POST", "/settings/test", status=200)
        assert got["ok"] is True and got["model"] == "fake-model" and got["latency_ms"] >= 0
        [made] = env.made.settings
        assert (made.kind, made.model, made.key) == ("anthropic", "claude-opus-5-5", ANTHROPIC_KEY)
        request = env.made.fake.requests[0]
        assert request.max_output_tokens == 1000 and request.deadline == 20.0
        assert tenant_usage(env.scheduler, "acme", 1)[0].feature == "test"


def test_the_test_call_with_given_settings_and_the_stored_key(db: Database) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        call(env.client, "POST", "/settings/test", {"provider": "anthropic", "model": "claude-sonnet-5-5"}, status=200)
        assert env.made.settings[-1].key == ANTHROPIC_KEY and env.made.settings[-1].model == "claude-sonnet-5-5"
        call(
            env.client,
            "POST",
            "/settings/test",
            {"provider": "openai", "model": "gpt-5.2", "key": "sk-new-" + "n" * 30},
            status=200,
        )
        assert env.made.settings[-1].key == "sk-new-" + "n" * 30
        got = call(env.client, "POST", "/settings/test", {"provider": "openai"}, status=422)
        assert got["code"] == "ai.invalid"


@pytest.mark.parametrize("provider", ["anthropic", "openai"])
def test_a_test_of_a_keyed_provider_without_a_key_is_refused(db: Database, provider: str) -> None:
    """Without a key typed or stored for it, the test sent an empty key to the provider."""
    with client_for(db) as env:
        got = call(env.client, "POST", "/settings/test", {"provider": provider, "model": "m"}, status=422)
        assert got["code"] == "ai.key_missing" and env.made.settings == []


def test_a_failing_test_shows_the_admin_the_providers_message_cut_and_without_the_key(db: Database) -> None:
    message = f"invalid x-api-key {ANTHROPIC_KEY} " + "x" * 400
    fake = FakeProvider(replies=[ProviderError("ai.key_refused", message.replace(ANTHROPIC_KEY, "***"))])
    with client_for(db, fake=fake) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        got = call(env.client, "POST", "/settings/test", status=502)
        assert got["code"] == "ai.key_refused"
        assert got["params"]["message"].startswith("invalid x-api-key ***") and len(got["params"]["message"]) == 300
        assert ANTHROPIC_KEY not in str(got)
        [use] = tenant_usage(env.scheduler, "acme", 1)
        assert (use.requests, use.errors) == (1, 1)


def test_the_test_call_is_throttled_as_setup(db: Database) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        for _ in range(5):
            call(env.client, "POST", "/settings/test", status=200)
        got = call(env.client, "POST", "/settings/test", status=429)
        assert got["code"] == "ai.throttled"


def test_with_nothing_set_the_test_is_not_configured(db: Database) -> None:
    with client_for(db) as env:
        assert call(env.client, "POST", "/settings/test", status=409)["code"] == "ai.not_configured"
        assert call(env.client, "GET", "/models", status=200) == {"models": []}


def test_the_model_list(db: Database) -> None:
    fake = FakeProvider(models=[f"model-{n:03}" for n in range(250, 0, -1)])
    with client_for(db, fake=fake) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        models = call(env.client, "GET", "/models", status=200)["models"]
        assert len(models) == 200 and models[0] == "model-001"


def test_a_model_list_that_fails_is_empty(db: Database) -> None:
    class Failing(FakeProvider):
        def list_models(self) -> list[str]:
            raise ProviderError("ai.unreachable")

    with client_for(db, fake=Failing()) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        assert call(env.client, "GET", "/models", status=200) == {"models": []}


def test_on_the_instances_key_the_model_list_is_its_model_alone(db: Database) -> None:
    """The instance's account's models (its fine-tunes' names among them) aren't an organization admin's to list: on
    the instance's key the list is the model it uses, and the instance's provider isn't asked."""
    fake = FakeProvider(models=("ft:gpt-4o:instance-corp:secret-project:abc", "gpt-5.2"))
    with client_for(db, INSTANCE_KEY_ENV, fake=fake) as env:
        assert call(env.client, "GET", "/models", status=200) == {"models": ["claude-opus-5-5"]}
        assert env.made.settings == []
        call(env.client, "PUT", "/settings", {"mode": "off"}, status=200)
        assert call(env.client, "GET", "/models", status=200) == {"models": []}
        call(env.client, "PUT", "/settings", own_key(), status=200)
        assert "gpt-5.2" in call(env.client, "GET", "/models", status=200)["models"]  # its own key: the full list


def test_the_model_list_is_throttled_as_the_test(db: Database) -> None:
    """Each list is a call to the provider from the server: five in ten minutes per person, as the test call."""
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        for _ in range(5):
            call(env.client, "GET", "/models", status=200)
        got = call(env.client, "GET", "/models", status=429)
        assert got["code"] == "ai.throttled" and len(env.made.settings) == 5
        env.clock.move(minutes=10)
        call(env.client, "GET", "/models", status=200)


def test_status_says_nothing_of_the_key_or_provider(db: Database) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        answer = env.client.get("/v1/plugins/ai/status", headers={"X-User": "bob"})
        assert answer.json() == {"setup": True, "booking": True, "mcp": False}
        assert "anthropic" not in answer.text and "wxyz" not in answer.text


def test_one_organization_sees_and_spends_nothing_of_another(db: Database) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(ceiling=12345), status=200)
        call(env.client, "POST", "/settings/test", status=200)
        other = {"X-Tenant": "globex"}
        got = call(env.client, "GET", "/settings", status=200, headers=other)
        assert got["key_set"] is False and got["mode"] is None and got["ceiling"] is None
        assert got["effective"]["provider"] is None
        assert call(env.client, "GET", "/status", status=200, headers=other) == {
            "setup": False,
            "booking": False,
            "mcp": False,
        }
        assert call(env.client, "GET", "/usage", status=200, headers=other) == {"months": []}
        assert call(env.client, "GET", "/models", status=200, headers=other) == {"models": []}
        assert call(env.client, "POST", "/settings/test", status=409, headers=other)["code"] == "ai.not_configured"
        call(env.client, "PUT", "/settings", {"mode": "off"}, status=200, headers=other)
        mine = call(env.client, "GET", "/settings", status=200)
        assert mine["key_set"] is True and mine["ceiling"] == 12345
        # the throttle is per organization too: the same person id in another organization starts afresh
        for _ in range(4):
            call(env.client, "POST", "/settings/test", status=200)
        call(env.client, "POST", "/settings/test", status=429)
        call(env.client, "PUT", "/settings", own_key(), status=200, headers=other)
        call(env.client, "POST", "/settings/test", status=200, headers=other)


def test_an_organization_testing_the_instances_key_doesnt_see_the_providers_message(db: Database) -> None:
    """The message is about the instance's account; on an instance that shares, the organization's admin may be a
    stranger. With the organization's own key, its admin sees it."""
    fake = FakeProvider(replies=[ProviderError("ai.key_refused", "Incorrect API key (organization org-INSTANCEOWNER)")])
    environ = {
        "OPEN_SCHEDULER_AI_PROVIDER": "openai",
        "OPEN_SCHEDULER_AI_API_KEY": "sk-proj-" + "E" * 40,
        "OPEN_SCHEDULER_AI_MODEL": "gpt-5.2",
        "OPEN_SCHEDULER_AI_SHARE": "all",
    }
    with client_for(db, environ, fake=fake) as env:
        got = call(env.client, "POST", "/settings/test", None, status=502)
        assert got["code"] == "ai.key_refused" and "message" not in got.get("params", {})
        assert "INSTANCEOWNER" not in str(got)
        call(env.client, "PUT", "/settings", own_key(), status=200)
        got = call(env.client, "POST", "/settings/test", None, status=502)
        assert "INSTANCEOWNER" in got["params"]["message"]
