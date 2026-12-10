"""Providers by kind, through the entry point group (M9 spec §2.1), and the fake for tests."""

import builtins
from typing import Any

import pytest

from open_scheduler_ai.providers import ProviderError, ProviderSettings, build_provider, kinds, list_models
from open_scheduler_ai.providers.anthropic import AnthropicProvider
from open_scheduler_ai.providers.openai import OpenAIProvider
from open_scheduler_ai.testing import FakeProvider

from .wire import KEY, SCHEMA, Wire, booking, ok


def test_the_three_kinds_are_registered() -> None:
    assert {"anthropic", "openai", "openai_compatible"} <= set(kinds())


def test_build_provider_by_kind() -> None:
    made = build_provider(ProviderSettings(kind="anthropic", model="m", key=KEY), allow_private=False, environ={})
    assert isinstance(made, AnthropicProvider)
    compatible = ProviderSettings(kind="openai_compatible", model="m", base_url="https://openrouter.ai/api/v1")
    assert isinstance(build_provider(compatible, allow_private=False, environ={}), OpenAIProvider)


def test_an_unknown_kind_is_provider_missing() -> None:
    with pytest.raises(ProviderError) as raised:
        build_provider(ProviderSettings(kind="gemini", model="m", key=KEY), allow_private=False, environ={})
    assert raised.value.code == "ai.provider_missing"


def test_a_missing_sdk_names_the_pip_command(monkeypatch: pytest.MonkeyPatch) -> None:
    real = builtins.__import__

    def without_anthropic(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "anthropic":
            raise ImportError("No module named 'anthropic'")
        return real(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", without_anthropic)
    with pytest.raises(ProviderError) as raised:
        build_provider(ProviderSettings(kind="anthropic", model="m", key=KEY), allow_private=False, environ={})
    assert raised.value.code == "ai.provider_missing"
    assert "pip install 'open-scheduler-ai[anthropic]'" in raised.value.detail


def test_list_models_through_the_registry() -> None:
    models = {
        "data": [
            {"id": "claude-opus-5-5", "type": "model", "display_name": "Opus", "created_at": "2026-01-01T00:00:00Z"}
        ],
        "has_more": False,
        "first_id": "claude-opus-5-5",
        "last_id": "claude-opus-5-5",
    }
    wire = Wire(ok(models))
    found = list_models(
        ProviderSettings(kind="anthropic", model="m", key=KEY), allow_private=False, environ={}, network=wire.network
    )
    assert found == ["claude-opus-5-5"]


def test_the_fake_answers_from_its_script_and_checks_the_schema() -> None:
    fake = FakeProvider(replies=[{"start": "a", "end": "b", "type": "c"}, ProviderError("ai.timeout"), {"start": 1}])
    assert fake.complete(booking()).data == {"start": "a", "end": "b", "type": "c"}
    with pytest.raises(ProviderError):
        fake.complete(booking())
    with pytest.raises(ProviderError) as raised:
        fake.complete(booking(schema=SCHEMA))
    assert raised.value.code == "ai.bad_answer" and len(fake.requests) == 3


def test_a_missing_sdk_for_a_compatible_endpoint_names_the_openai_extra(monkeypatch: pytest.MonkeyPatch) -> None:
    """The compatible provider speaks through the OpenAI SDK: there's no `openai_compatible` extra to install."""
    real = builtins.__import__

    def without_openai(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "openai":
            raise ImportError("No module named 'openai'")
        return real(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", without_openai)
    settings = ProviderSettings(kind="openai_compatible", model="m", base_url="https://llm.example/v1")
    with pytest.raises(ProviderError) as raised:
        build_provider(settings, allow_private=False, environ={})
    assert raised.value.code == "ai.provider_missing"
    assert raised.value.detail == "pip install 'open-scheduler-ai[openai]'"


def test_a_provider_package_that_wont_load_is_named_not_given_an_extra(monkeypatch: pytest.MonkeyPatch) -> None:
    import open_scheduler_ai.providers as registry

    def broken() -> Any:
        raise ImportError("No module named 'gemini_sdk'")

    monkeypatch.setattr(registry, "_factories", lambda: {"gemini": broken})
    with pytest.raises(ProviderError) as raised:
        build_provider(ProviderSettings(kind="gemini", model="m", key=KEY), allow_private=False, environ={})
    assert raised.value.code == "ai.provider_missing"
    assert "open-scheduler-ai[" not in raised.value.detail and "'gemini'" in raised.value.detail
