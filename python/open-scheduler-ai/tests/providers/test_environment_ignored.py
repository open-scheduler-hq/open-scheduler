"""The SDKs never read the environment (part A plan, Global Constraints): each of their variables set, and nothing of
it on the wire."""

import logging

import pytest

from open_scheduler_ai.providers import ProviderSettings
from open_scheduler_ai.providers.anthropic import AnthropicProvider
from open_scheduler_ai.providers.openai import OpenAIProvider

from .wire import KEY, Wire, booking, exchange, ok

PLANTED = {
    "ANTHROPIC_API_KEY": "sk-ant-planted",
    "ANTHROPIC_AUTH_TOKEN": "planted-token",
    "ANTHROPIC_BASE_URL": "https://planted.example",
    "ANTHROPIC_CUSTOM_HEADERS": "x-api-key: sk-ant-planted\nx-planted: 1\nanthropic-beta: planted-beta",
    "ANTHROPIC_LOG": "debug",
    "OPENAI_API_KEY": "sk-planted",
    "OPENAI_BASE_URL": "https://planted.example/v1",
    "OPENAI_ORG_ID": "org-planted",
    "OPENAI_PROJECT_ID": "proj-planted",
    "OPENAI_CUSTOM_HEADERS": "Authorization: Bearer sk-planted\nx-planted: 1",
    "OPENAI_LOG": "debug",
}


@pytest.fixture
def planted(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in PLANTED.items():
        monkeypatch.setenv(name, value)


def assert_clean(wire: Wire) -> None:
    request = wire.requests[-1]
    assert request.url.host in ("api.anthropic.com", "api.openai.com")
    sent = f"{request.url} {dict(request.headers)} {request.content!r}"
    assert "planted" not in sent


def test_anthropic_reads_none_of_them(planted: None) -> None:
    wire = Wire(ok(exchange("anthropic_message")))
    AnthropicProvider(ProviderSettings(kind="anthropic", model="m", key=KEY), network=wire.network).complete(booking())
    assert_clean(wire)
    assert wire.headers()["x-api-key"] == KEY
    assert logging.getLogger("anthropic").getEffectiveLevel() >= logging.WARNING


def test_openai_reads_none_of_them(planted: None) -> None:
    wire = Wire(ok(exchange("openai_completion")))
    OpenAIProvider(ProviderSettings(kind="openai", model="gpt-5.2", key=KEY), network=wire.network).complete(booking())
    assert_clean(wire)
    headers = wire.headers()
    assert headers["authorization"] == f"Bearer {KEY}"
    assert "openai-organization" not in headers and "openai-project" not in headers
    assert logging.getLogger("openai").getEffectiveLevel() >= logging.WARNING
