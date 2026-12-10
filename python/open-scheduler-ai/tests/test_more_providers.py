"""A provider another package installs through the entry point group `open_scheduler_ai.providers` (M9 spec §2.1)
can be chosen in the environment, the instance's settings and an organization's own (the part A review, finding 6)."""

from typing import Any

import pytest

import open_scheduler_ai.providers as registry
from open_scheduler.storage import Database
from open_scheduler_ai.environment import read_environment
from open_scheduler_ai.settings import InstanceChange, effective, instance_view, update_instance

from .helpers import call, client_for, own_key


@pytest.fixture(autouse=True)
def bedrock(monkeypatch: pytest.MonkeyPatch) -> None:
    real = registry._factories  # pyright: ignore[reportPrivateUsage]

    def with_bedrock() -> dict[str, Any]:
        return {**real(), "bedrock": lambda: object}

    monkeypatch.setattr(registry, "_factories", with_bedrock)


def test_the_environment_takes_an_installed_provider() -> None:
    assert read_environment({"OPEN_SCHEDULER_AI_PROVIDER": "bedrock"}).provider == "bedrock"


def test_the_instance_and_an_organization_take_an_installed_provider(db: Database) -> None:
    with client_for(db) as env:
        change = InstanceChange(provider="bedrock", model="anthropic.claude", key="bedrock-key-" + "B" * 20)
        update_instance(env.scheduler, env.ai, change, by="root")
        assert instance_view(env.scheduler, env.ai).provider == "bedrock"
        call(env.client, "PUT", "/settings", own_key(provider="bedrock", model="anthropic.claude"), status=200)
        found = effective(env.scheduler, env.ai, "acme").provider
        assert found is not None and found.kind == "bedrock"


def test_a_provider_nobody_installed_is_refused(db: Database) -> None:
    with client_for(db) as env:
        got = call(env.client, "PUT", "/settings", own_key(provider="gemini", model="g"), status=422)
        assert got["code"] in ("ai.invalid", "request.invalid", "value.invalid")
