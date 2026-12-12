"""The Anthropic adapter (M9 spec §2.2), on recorded exchanges."""

import pytest

from open_scheduler_ai.providers import ProviderError, ProviderSettings
from open_scheduler_ai.providers.anthropic import FALLBACK_BETA, AnthropicProvider

from .wire import KEY, Wire, booking, exchange, failed, ok

SETTINGS = ProviderSettings(kind="anthropic", model="claude-opus-5-5", key=KEY)


def provider(wire: Wire, settings: ProviderSettings = SETTINGS) -> AnthropicProvider:
    return AnthropicProvider(settings, environ={}, network=wire.network)


def error_of(wire: Wire, **changes: object) -> ProviderError:
    with pytest.raises(ProviderError) as raised:
        provider(wire).complete(booking(**changes))
    return raised.value


def test_the_request_holds_the_schema_the_effort_and_no_prefill() -> None:
    wire = Wire(ok(exchange("anthropic_message")))
    answer = provider(wire).complete(booking())
    assert answer.data == {"start": "2026-12-23", "end": "2027-01-02", "type": "Vacation"}
    assert (answer.usage.input_tokens, answer.usage.output_tokens) == (812, 64)
    body = wire.body()
    assert body["model"] == "claude-opus-5-5" and body["max_tokens"] == 2000
    assert body["output_config"] == {"effort": "low", "format": {"type": "json_schema", "schema": booking().schema}}
    assert [m["role"] for m in body["messages"]] == ["user"]  # no assistant prefill
    assert "tools" not in body and "tool_choice" not in body and "fallbacks" not in body
    assert str(wire.requests[0].url) == "https://api.anthropic.com/v1/messages"
    headers = wire.headers()
    assert headers["x-api-key"] == KEY and "anthropic-beta" not in headers


def test_setup_streams_and_asks_for_one_json_object_without_a_schema() -> None:
    events = exchange("anthropic_message")
    text = events["content"][0]["text"]
    stream = "".join(
        f"event: {name}\ndata: {data}\n\n"
        for name, data in [
            (
                "message_start",
                '{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant",'
                '"model":"claude-opus-5-5","content":[],"stop_reason":null,"stop_sequence":null,'
                '"usage":{"input_tokens":812,"output_tokens":1}}}',
            ),
            (
                "content_block_start",
                '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
            ),
            (
                "content_block_delta",
                '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":'
                + __import__("json").dumps(text)
                + "}}",
            ),
            ("content_block_stop", '{"type":"content_block_stop","index":0}'),
            (
                "message_delta",
                '{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},'
                '"usage":{"output_tokens":64}}',
            ),
            ("message_stop", '{"type":"message_stop"}'),
        ]
    )
    import httpx2

    wire = Wire(httpx2.Response(200, content=stream.encode(), headers={"content-type": "text/event-stream"}))
    answer = provider(wire).complete(booking(schema=None, stream=True))
    assert answer.data["type"] == "Vacation" and answer.usage.output_tokens == 64
    body = wire.body()
    assert body["stream"] is True and "format" not in body["output_config"]


def test_a_refusal_is_ai_refused() -> None:
    message = exchange("anthropic_message")
    message.update(stop_reason="refusal", stop_details={"type": "refusal", "category": None, "explanation": None})
    assert error_of(Wire(ok(message))).code == "ai.refused"


def test_a_max_tokens_stop_is_too_long() -> None:
    message = exchange("anthropic_message")
    message["stop_reason"] = "max_tokens"
    assert error_of(Wire(ok(message))).code == "ai.too_long"


def test_a_refused_key_never_shows_the_key() -> None:
    error = error_of(Wire(failed(401, f"invalid x-api-key {KEY}")))
    assert error.code == "ai.key_refused"
    assert KEY not in error.detail and KEY not in str(error) and KEY not in repr(error)


def test_a_429_is_retried_once_when_its_wait_fits_the_deadline() -> None:
    wire = Wire(failed(429, "slow down", **{"retry-after": "0"}), ok(exchange("anthropic_message")))
    assert provider(wire).complete(booking()).data["type"] == "Vacation"
    assert len(wire.requests) == 2
    wire = Wire(failed(429, "slow down", **{"retry-after": "120"}))
    assert error_of(wire).code == "ai.rate_limited" and len(wire.requests) == 1


@pytest.mark.parametrize("wait", ["-1", "nan", "inf", "1e400", "soon"])
def test_a_429_with_a_malformed_retry_after_is_rate_limited_without_a_wait(wait: str) -> None:
    """Review of M9 part A, #5: a negative wait made the retry's sleep raise (a 500), and nan or inf passed through."""
    wire = Wire(failed(429, "slow down", **{"retry-after": wait}))
    error = error_of(wire)
    assert (error.code, error.retry_after, len(wire.requests)) == ("ai.rate_limited", None, 1)


def test_a_server_error_is_not_retried() -> None:
    wire = Wire(failed(500, "overloaded"))
    assert error_of(wire).code == "ai.provider_error" and len(wire.requests) == 1


def test_an_answer_that_isnt_json_or_off_the_schema_is_a_bad_answer() -> None:
    message = exchange("anthropic_message")
    message["content"][0]["text"] = "Sure! Here it is."
    assert error_of(Wire(ok(message))).code == "ai.bad_answer"
    message["content"][0]["text"] = '{"start": "2026-12-23"}'
    assert error_of(Wire(ok(message))).code == "ai.bad_answer"


def test_the_fallback_is_sent_only_when_turned_on() -> None:
    wire = Wire(ok(exchange("anthropic_message")))
    settings = ProviderSettings(kind="anthropic", model="claude-opus-5-5", key=KEY, fallback=True)
    provider(wire, settings).complete(booking())
    assert wire.body()["fallbacks"] == "default"
    assert FALLBACK_BETA in wire.headers()["anthropic-beta"]


def test_a_base_url_is_used_as_given() -> None:
    wire = Wire(ok(exchange("anthropic_message")))
    settings = ProviderSettings(kind="anthropic", model="m", key=KEY, base_url="https://openrouter.ai/api")
    provider(wire, settings).complete(booking())
    assert str(wire.requests[0].url) == "https://openrouter.ai/api/v1/messages"


def test_the_settings_repr_hides_the_key() -> None:
    assert KEY not in repr(SETTINGS) and KEY not in repr(provider(Wire()))
