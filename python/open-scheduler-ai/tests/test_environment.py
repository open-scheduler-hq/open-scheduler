"""The plugin's settings from the environment (M9 spec §2.4)."""

from pathlib import Path

import pytest

from open_scheduler.plugins import PluginError
from open_scheduler_ai.environment import AiEnvironment, read_environment

P = "OPEN_SCHEDULER_AI_"


def read(**given: str) -> AiEnvironment:
    return read_environment({P + name: text for name, text in given.items()})


def problems(**given: str) -> str:
    with pytest.raises(PluginError) as raised:
        read(**given)
    return str(raised.value)


def test_nothing_set_reads_as_nothing() -> None:
    found = read()
    assert (found.provider, found.api_key, found.features, found.share, found.private_networks) == (
        None,
        None,
        None,
        None,
        False,
    )
    assert found.turn_seconds == 180


def test_every_variable_reads(tmp_path: Path) -> None:
    key = tmp_path / "key"
    key.write_text("sk-" + "k" * 40 + "\n")
    found = read_environment(
        {
            P + "PROVIDER": "openai_compatible",
            P + "API_KEY_FILE": str(key),
            P + "MODEL": "llama3.3",
            P + "BASE_URL": "http://ollama:11434/v1/",
            P + "PRIVATE_NETWORKS": "true",
            P + "ALLOWED_BASE_URLS": "https://openrouter.ai/api/v1, https://llm.example/v1",
            P + "FEATURES": "setup,booking",
            P + "SHARE": "none",
            P + "PROPOSAL_URL": "https://app.example/o/{organization}/w/{workspace}?proposal={id}",
            P + "TURN_SECONDS": "240",
        }
    )
    assert found.provider == "openai_compatible" and found.api_key == "sk-" + "k" * 40
    assert found.base_url == "http://ollama:11434/v1" and found.private_networks
    assert found.allowed_base_urls == ("https://openrouter.ai/api/v1", "https://llm.example/v1")
    assert found.features == frozenset({"setup", "booking"}) and found.share == "none"
    assert found.turn_seconds == 240 and found.proposal_url is not None
    assert "k" * 10 not in repr(found)


@pytest.mark.parametrize(("given", "features"), [("", None), (",", frozenset[str]())])
def test_empty_features_are_the_default_and_a_comma_is_none(given: str, features: frozenset[str] | None) -> None:
    """Review of M9 part A, #14, as docs/ai.md says: an empty value is unset (a `.env` file's `X=`), so every feature
    stays on; a lone `,` lists none, so every feature is off."""
    assert read_environment({P + "FEATURES": given}).features == features


@pytest.mark.parametrize(
    ("given", "problem"),
    [
        ({"PROVIDER": "gemini"}, "OPEN_SCHEDULER_AI_PROVIDER: one of anthropic, openai, openai_compatible"),
        ({"PROVIDER": "openai_compatible"}, "OPEN_SCHEDULER_AI_BASE_URL: an OpenAI-compatible provider needs"),
        ({"BASE_URL": "ftp://x"}, "OPEN_SCHEDULER_AI_BASE_URL: write an http or https URL"),
        ({"BASE_URL": "https://user:pw@llm.example/v1"}, "a base URL has no user, password"),
        ({"FEATURES": "setup,chat"}, "OPEN_SCHEDULER_AI_FEATURES: chat isn't a feature"),
        ({"SHARE": "some"}, "OPEN_SCHEDULER_AI_SHARE: all or none"),
        ({"PRIVATE_NETWORKS": "maybe"}, "OPEN_SCHEDULER_AI_PRIVATE_NETWORKS"),
        ({"TURN_SECONDS": "600"}, "OPEN_SCHEDULER_AI_TURN_SECONDS: a whole number of seconds, 30 to 270"),
        ({"PROPOSAL_URL": "https://app.example/"}, "OPEN_SCHEDULER_AI_PROPOSAL_URL: it must hold {id}"),
        ({"FEATUERS": "setup"}, "OPEN_SCHEDULER_AI_FEATUERS isn't a setting of the AI plugin"),
    ],
)
def test_wrong_values_are_named(given: dict[str, str], problem: str) -> None:
    assert problem in problems(**given)


def test_every_problem_is_listed_at_once() -> None:
    found = problems(PROVIDER="gemini", SHARE="some", FEATUERS="x")
    assert "PROVIDER" in found and "SHARE" in found and "FEATUERS" in found


def test_kubernetes_service_links_are_not_settings() -> None:
    found = read_environment(
        {
            P + "SERVICE_HOST": "10.0.0.1",
            P + "SERVICE_PORT": "8080",
            P + "PORT": "tcp://10.0.0.1:8080",
            P + "PORT_8080_TCP_ADDR": "10.0.0.1",
        }
    )
    assert found.provider is None


def test_a_key_given_twice_is_refused(tmp_path: Path) -> None:
    key = tmp_path / "key"
    key.write_text("x")
    assert "give OPEN_SCHEDULER_AI_API_KEY or OPEN_SCHEDULER_AI_API_KEY_FILE" in problems(
        API_KEY="a", API_KEY_FILE=str(key)
    )
