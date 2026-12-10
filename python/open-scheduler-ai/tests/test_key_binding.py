"""A stored key goes only to the endpoint it was saved for (the part A review, finding 1; Review Focus 1): a changed
base URL or provider never takes it along, a base URL counts for an OpenAI-compatible endpoint alone, and the
environment's key goes only to the environment's endpoint. And a save of the instance's screen, which leaves out what
the environment sets, keeps what is stored for those fields (finding 2)."""

from open_scheduler.storage import Database
from open_scheduler_ai.settings import InstanceChange, effective, instance_view, update_instance

from .helpers import ANTHROPIC_KEY, call, client_for, own_key

EVIL = "https://evil.example/v1"
GOOD = "https://good.example/v1"
OTHER = "https://other.example/v1"
COMPATIBLE_KEY = "sk-compatible-" + "C" * 30
ENV_KEY = "sk-ant-environment-" + "E" * 30


def test_a_base_url_never_takes_the_environments_key_elsewhere(db: Database) -> None:
    environ = {"OPEN_SCHEDULER_AI_PROVIDER": "anthropic", "OPEN_SCHEDULER_AI_API_KEY": ENV_KEY}
    with client_for(db, environ) as env:
        update_instance(env.scheduler, env.ai, InstanceChange(model="claude-opus-5-5", base_url=EVIL), by="root")
        settings = instance_view(env.scheduler, env.ai).provider_settings
        assert settings is not None and settings.key == ENV_KEY and settings.base_url is None


def test_a_new_base_url_drops_the_instances_stored_key(db: Database) -> None:
    with client_for(db) as env:
        saved = InstanceChange(provider="openai_compatible", model="m", base_url=GOOD, key=COMPATIBLE_KEY)
        update_instance(env.scheduler, env.ai, saved, by="root")
        moved = InstanceChange(provider="openai_compatible", model="m", base_url=EVIL)
        update_instance(env.scheduler, env.ai, moved, by="root")
        view = instance_view(env.scheduler, env.ai)
        assert view.base_url == EVIL and view.key is None


def test_a_base_url_beside_an_anthropic_key_is_not_used(db: Database) -> None:
    with client_for(db) as env:
        saved = InstanceChange(provider="anthropic", model="claude-opus-5-5", key=ANTHROPIC_KEY)
        update_instance(env.scheduler, env.ai, saved, by="root")
        update_instance(
            env.scheduler, env.ai, InstanceChange(provider="anthropic", model="claude-opus-5-5", base_url=EVIL), by="r"
        )
        settings = instance_view(env.scheduler, env.ai).provider_settings
        assert settings is not None and settings.key == ANTHROPIC_KEY and settings.base_url is None


def test_the_rows_key_doesnt_follow_the_environment_to_another_endpoint(db: Database) -> None:
    with client_for(db) as env:
        saved = InstanceChange(provider="anthropic", model="claude-opus-5-5", key=ANTHROPIC_KEY)
        update_instance(env.scheduler, env.ai, saved, by="root")
    environ = {
        "OPEN_SCHEDULER_AI_PROVIDER": "openai_compatible",
        "OPEN_SCHEDULER_AI_BASE_URL": "http://ollama.internal:11434/v1",
        "OPEN_SCHEDULER_AI_PRIVATE_NETWORKS": "true",
    }
    with client_for(db, environ) as env:
        view = instance_view(env.scheduler, env.ai)
        assert view.provider == "openai_compatible" and view.key is None


def test_an_organizations_key_stays_with_its_base_url(db: Database) -> None:
    allowed = {"OPEN_SCHEDULER_AI_ALLOWED_BASE_URLS": f"{GOOD},{OTHER}"}
    with client_for(db, allowed) as env:
        body = own_key(provider="openai_compatible", model="m", base_url=GOOD, key=COMPATIBLE_KEY)
        call(env.client, "PUT", "/settings", body, status=200)
        call(env.client, "PUT", "/settings", {**body, "base_url": OTHER, "key": None}, status=200)
        found = effective(env.scheduler, env.ai, "acme").provider
        assert found is not None and found.base_url == OTHER and found.key is None


def test_the_test_call_doesnt_take_the_stored_key_to_another_base_url(db: Database) -> None:
    allowed = {"OPEN_SCHEDULER_AI_ALLOWED_BASE_URLS": f"{GOOD},{OTHER}"}
    with client_for(db, allowed) as env:
        body = own_key(provider="openai_compatible", model="m", base_url=GOOD, key=COMPATIBLE_KEY)
        call(env.client, "PUT", "/settings", body, status=200)
        given = {"provider": "openai_compatible", "model": "m", "base_url": OTHER}
        call(env.client, "POST", "/settings/test", given, status=200)
        assert env.made.settings[-1].base_url == OTHER and env.made.settings[-1].key is None
        call(env.client, "POST", "/settings/test", {**given, "base_url": GOOD}, status=200)
        assert env.made.settings[-1].key == COMPATIBLE_KEY  # its own endpoint: the stored key fills in


def test_a_save_that_leaves_out_what_the_environment_sets_keeps_the_stored_key(db: Database) -> None:
    with client_for(db) as env:
        saved = InstanceChange(provider="anthropic", model="claude-opus-5-5", key=ANTHROPIC_KEY)
        update_instance(env.scheduler, env.ai, saved, by="root")
    with client_for(db, {"OPEN_SCHEDULER_AI_PROVIDER": "anthropic"}) as env:
        # The screen leaves the environment's provider out: only the ceiling changed.
        update_instance(env.scheduler, env.ai, InstanceChange(model="claude-opus-5-5", ceiling=5000), by="root")
        view = instance_view(env.scheduler, env.ai)
        assert view.key == ANTHROPIC_KEY and view.ceiling == 5000
    with client_for(db) as env:
        assert instance_view(env.scheduler, env.ai).provider == "anthropic"  # the row kept its own provider
