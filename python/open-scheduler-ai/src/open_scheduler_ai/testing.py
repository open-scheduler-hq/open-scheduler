"""For hosts' and plugins' tests: a provider that answers from a script, with no network (M9 part A, Task 4)."""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from .providers.base import Answer, Completion, ProviderError, Usage, conforms

__all__ = ["FakeProvider"]

Reply = Mapping[str, Any] | ProviderError | Callable[[Completion], Mapping[str, Any]]


@dataclass
class FakeProvider:
    """Answers each `complete` with the next of `replies` (a JSON object, a `ProviderError` to raise, or a function of
    the request); the last one repeats. Every request is kept in `requests`."""

    replies: Sequence[Reply] = ({},)
    usage: Usage = field(default_factory=lambda: Usage(input_tokens=10, output_tokens=5))
    model: str = "fake-model"
    models: Sequence[str] = ("fake-model",)
    requests: list[Completion] = field(default_factory=lambda: list[Completion]())

    def complete(self, request: Completion) -> Answer:
        self.requests.append(request)
        reply = self.replies[min(len(self.requests), len(self.replies)) - 1]
        if isinstance(reply, ProviderError):
            raise reply
        data = reply(request) if callable(reply) else reply
        if request.schema is not None and not conforms(data, request.schema):
            raise ProviderError("ai.bad_answer", "the answer doesn't fit the schema", usage=self.usage)
        return Answer(data=dict(data), usage=self.usage, model=self.model)

    def list_models(self) -> list[str]:
        return list(self.models)
