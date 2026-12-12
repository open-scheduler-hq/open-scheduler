"""The OpenAI adapter, for OpenAI and compatible endpoints (M9 spec §2.2), on recorded exchanges."""

import pytest

from open_scheduler_ai.providers import ProviderError, ProviderSettings
from open_scheduler_ai.providers.openai import OpenAIProvider

from .wire import KEY, Wire, booking, exchange, failed, ok

OPENAI = ProviderSettings(kind="openai", model="gpt-5.2", key=KEY)
OLLAMA = ProviderSettings(kind="openai_compatible", model="llama3.3", base_url="http://ollama.internal:11434/v1")


def provider(wire: Wire, settings: ProviderSettings = OPENAI, *, allow_private: bool = False) -> OpenAIProvider:
    return OpenAIProvider(settings, allow_private=allow_private, environ={}, network=wire.network)


def error_of(wire: Wire, settings: ProviderSettings = OPENAI, **changes: object) -> ProviderError:
    with pytest.raises(ProviderError) as raised:
        provider(wire, settings).complete(booking(**changes))
    return raised.value


def test_openai_gets_a_strict_schema_and_max_completion_tokens() -> None:
    wire = Wire(ok(exchange("openai_completion")))
    answer = provider(wire).complete(booking())
    assert answer.data["type"] == "Vacation" and answer.usage.input_tokens == 790
    body = wire.body()
    assert body["response_format"]["type"] == "json_schema"
    assert body["response_format"]["json_schema"]["strict"] is True
    assert body["max_completion_tokens"] == 2000 and "max_tokens" not in body
    assert body["reasoning_effort"] == "low"
    assert body["messages"][0] == {"role": "system", "content": "Turn the request into a booking."}
    assert str(wire.requests[0].url) == "https://api.openai.com/v1/chat/completions"
    assert wire.headers()["authorization"] == f"Bearer {KEY}"


def test_without_a_schema_it_asks_for_a_json_object() -> None:
    wire = Wire(ok(exchange("openai_completion")))
    provider(wire).complete(booking(schema=None))
    assert wire.body()["response_format"] == {"type": "json_object"}


def test_a_compatible_endpoint_that_refuses_schemas_gets_json_object() -> None:
    wire = Wire(failed(400, "response_format json_schema is not supported"), ok(exchange("openai_completion")))
    compatible = provider(wire, OLLAMA, allow_private=True)
    assert compatible.complete(booking()).data["type"] == "Vacation"
    assert [wire.body(i)["response_format"]["type"] for i in (0, 1)] == ["json_schema", "json_object"]
    assert wire.body(1)["max_tokens"] == 2000 and "max_completion_tokens" not in wire.body(1)
    assert "reasoning_effort" not in wire.body(1)
    compatible.complete(booking())
    assert wire.body()["response_format"]["type"] == "json_object"  # remembered


def test_openai_itself_doesnt_fall_back_from_a_schema() -> None:
    wire = Wire(failed(400, "bad schema"))
    assert error_of(wire).code == "ai.provider_error" and len(wire.requests) == 1


def test_a_keyless_compatible_endpoint_sends_the_placeholder_never_openai_api_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-from-the-environment")
    wire = Wire(ok(exchange("openai_completion")))
    provider(wire, OLLAMA, allow_private=True).complete(booking())
    assert wire.headers()["authorization"] == "Bearer none"
    assert str(wire.requests[0].url) == "http://ollama.internal:11434/v1/chat/completions"


def test_a_private_endpoint_needs_private_networks() -> None:
    assert error_of(Wire(ok(exchange("openai_completion"))), OLLAMA).code == "ai.address_refused"


@pytest.mark.parametrize(("finish", "code"), [("content_filter", "ai.refused"), ("length", "ai.too_long")])
def test_finish_reasons(finish: str, code: str) -> None:
    completion = exchange("openai_completion")
    completion["choices"][0]["finish_reason"] = finish
    assert error_of(Wire(ok(completion))).code == code


def test_a_refusal_in_the_message_is_ai_refused() -> None:
    completion = exchange("openai_completion")
    completion["choices"][0]["message"].update(content=None, refusal="I can't help with that.")
    assert error_of(Wire(ok(completion))).code == "ai.refused"


def test_a_refused_key_never_shows_the_key() -> None:
    error = error_of(Wire(failed(401, f"Incorrect API key provided: {KEY}")))
    assert error.code == "ai.key_refused" and KEY not in error.detail


@pytest.mark.parametrize("wait", ["-1", "nan", "inf", "1e400", "soon"])
def test_a_429_with_a_malformed_retry_after_is_rate_limited_without_a_wait(wait: str) -> None:
    """Review of M9 part A, #5: a negative wait made the retry's sleep raise (a 500), and nan or inf passed through."""
    wire = Wire(failed(429, "slow down", **{"retry-after": wait}))
    error = error_of(wire)
    assert (error.code, error.retry_after, len(wire.requests)) == ("ai.rate_limited", None, 1)


def test_an_answer_off_the_schema_is_a_bad_answer() -> None:
    completion = exchange("openai_completion")
    completion["choices"][0]["message"]["content"] = '{"start": 5}'
    assert error_of(Wire(ok(completion))).code == "ai.bad_answer"


def test_the_model_list() -> None:
    models = {
        "object": "list",
        "data": [
            {"id": "gpt-5.2", "object": "model", "created": 1, "owned_by": "openai"},
            {"id": "gpt-5-mini", "object": "model", "created": 1, "owned_by": "openai"},
        ],
    }
    assert provider(Wire(ok(models))).list_models() == ["gpt-5-mini", "gpt-5.2"]
