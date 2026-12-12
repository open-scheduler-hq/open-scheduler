"""What both adapters share (M9 spec §2.2): reading the answer's one JSON object."""

import pytest

from open_scheduler_ai.providers import Completion, ProviderError
from open_scheduler_ai.providers._common import parse_answer
from open_scheduler_ai.providers.base import Usage

REQUEST = Completion(system="", messages=[], schema=None)


def parsed(text: str) -> object:
    return parse_answer(text, REQUEST, Usage(), "m").data


@pytest.mark.parametrize(
    "text",
    [
        '{"a": 1}',
        '```json\n{"a": 1}\n```',
        '```JSON\n{"a": 1}\n```',  # the language in capitals
        '```\n{"a": 1}\n```',
        'Here it is:\n```JSON\n{"a": 1}\n```\nTell me if you want changes.',  # prose around a fence
        'Here it is: {"a": 1} — done.',  # prose around a bare object
    ],
)
def test_the_answers_object_is_found_in_a_fence_or_in_prose(text: str) -> None:
    """Review of M9 part B, M13: chattier models (Ollama's) wrap the object; each miss cost a repair turn, and NL
    booking failed at once."""
    assert parsed(text) == {"a": 1}


DEEP = '{"a": ' + "[" * 200_000 + "]" * 200_000 + "}"


@pytest.mark.parametrize("text", ["no JSON here", "```json\n[1, 2]\n```", "{not json}", DEEP])
def test_without_an_object_it_is_a_bad_answer(text: str) -> None:
    with pytest.raises(ProviderError) as raised:
        parsed(text)
    assert raised.value.code == "ai.bad_answer"
