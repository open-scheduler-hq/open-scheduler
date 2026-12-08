"""How the app reaches an identity provider (part E plan, decision 13): a function with the library's
`default_fetch`'s signature, which `create_app(fetch=)` takes, so tests answer as a provider would without a server."""

from collections.abc import Mapping
from typing import Protocol

__all__ = ["Fetch"]


class Fetch(Protocol):
    def __call__(
        self,
        url: str,
        *,
        form: Mapping[str, str] | None = ...,
        headers: Mapping[str, str] | None = ...,
        deadline_s: float = ...,
        limit: int = ...,
    ) -> bytes: ...
