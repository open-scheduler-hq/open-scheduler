"""A network for the adapters' tests: every request kept, answers from a script; the transport's checks still run."""

import copy
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx2

from open_scheduler_ai.providers import Completion, Message, Network
from open_scheduler_ai.providers.transport import host_resolver

EXCHANGES = Path(__file__).parent / "exchanges"
HOSTS = {
    "api.anthropic.com": ["160.79.104.10"],
    "api.openai.com": ["162.159.140.245"],
    "openrouter.ai": ["104.18.2.115"],
    "ollama.internal": ["10.0.0.7"],
}
SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"start": {"type": "string"}, "end": {"type": "string"}, "type": {"type": "string"}},
    "required": ["start", "end", "type"],
    "additionalProperties": False,
}
KEY = "sk-test-" + "Q" * 40


def exchange(name: str) -> dict[str, Any]:
    found: dict[str, Any] = json.loads((EXCHANGES / f"{name}.json").read_text())
    return copy.deepcopy(found)


def booking(**changes: Any) -> Completion:
    given: dict[str, Any] = {
        "system": "Turn the request into a booking.",
        "messages": [Message("user", "I'm off Dec 23 – Jan 2")],
        "schema": SCHEMA,
        "effort": "low",
        "max_output_tokens": 2000,
        "deadline": 20.0,
    }
    return Completion(**{**given, **changes})


Answerer = Callable[[httpx2.Request], httpx2.Response]


class Wire:
    def __init__(self, *answers: httpx2.Response | Answerer) -> None:
        self.requests: list[httpx2.Request] = []
        self._answers = list(answers)

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        request.read()
        self.requests.append(request)
        answer = self._answers[min(len(self.requests), len(self._answers)) - 1]
        return answer(request) if callable(answer) else answer

    @property
    def network(self) -> Network:
        return Network(resolve=host_resolver(HOSTS), send=httpx2.MockTransport(self.handle))

    def body(self, index: int = -1) -> dict[str, Any]:
        found: dict[str, Any] = json.loads(self.requests[index].content)
        return found

    def headers(self, index: int = -1) -> dict[str, str]:
        return {name.lower(): value for name, value in self.requests[index].headers.items()}


def ok(body: dict[str, Any], **headers: str) -> httpx2.Response:
    return httpx2.Response(200, json=body, headers=headers)


def failed(status: int, message: str = "nope", **headers: str) -> httpx2.Response:
    body = {"type": "error", "error": {"type": "error", "message": message}}
    return httpx2.Response(status, json=body, headers=headers)
