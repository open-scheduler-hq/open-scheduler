"""A provider is closed after its call or its model list, so its connections don't wait for a garbage collection
(the part A review, finding 10); a provider without `close` (another package's) is used as it is."""

from typing import Any

from open_scheduler.storage import Database
from open_scheduler_ai.calls import models_of
from open_scheduler_ai.providers import ProviderSettings, build_provider
from open_scheduler_ai.providers.base import Answer, Completion, Usage
from open_scheduler_ai.settings import effective

from .helpers import call, client_for, own_key


class Closing:
    def __init__(self) -> None:
        self.closed = 0

    def complete(self, request: Completion) -> Answer:
        return Answer(data={"ok": True}, usage=Usage(input_tokens=1, output_tokens=1), model="m")

    def list_models(self) -> list[str]:
        return ["m"]

    def close(self) -> None:
        self.closed += 1


def test_a_provider_is_closed_after_the_call_and_the_model_list(db: Database) -> None:
    made = Closing()

    def factory(settings: ProviderSettings) -> Any:
        return made

    with client_for(db, factory=factory) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        call(env.client, "POST", "/settings/test", None, status=200)
        assert made.closed == 1
        assert models_of(env.ai, effective(env.scheduler, env.ai, "acme")) == ["m"]
        assert made.closed == 2


def test_the_built_in_providers_close_their_connections() -> None:
    for kind, base_url in (("anthropic", None), ("openai", None), ("openai_compatible", "https://llm.example/v1")):
        settings = ProviderSettings(kind=kind, model="m", base_url=base_url, key="k" * 30)
        provider: Any = build_provider(settings, allow_private=False, environ={})
        provider.close()
        assert provider._http.is_closed, kind
