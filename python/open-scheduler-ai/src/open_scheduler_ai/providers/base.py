"""What a provider is (M9 spec §2.2): one call, `complete`, from a request of ours to a parsed JSON answer, and one
error vocabulary for every provider."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Final, Literal, Protocol, cast

__all__ = [
    "CODES",
    "Answer",
    "Completion",
    "Message",
    "Provider",
    "ProviderError",
    "ProviderSettings",
    "Usage",
    "conforms",
]

CODES: Final = frozenset(
    {
        "ai.unreachable",
        "ai.timeout",
        "ai.key_refused",
        "ai.rate_limited",
        "ai.refused",
        "ai.too_long",
        "ai.bad_answer",
        "ai.provider_error",
        "ai.provider_missing",
        "ai.address_refused",
    }
)
_DETAIL: Final = 300


@dataclass(frozen=True)
class ProviderSettings:
    """Which provider, model and key; `key` never shows in a `repr`."""

    kind: str
    model: str
    base_url: str | None = None
    key: str | None = field(default=None, repr=False)
    fallback: bool = False

    def __repr__(self) -> str:
        return (
            f"ProviderSettings(kind={self.kind!r}, model={self.model!r}, base_url={self.base_url!r}, "
            f"key={'***' if self.key else None}, fallback={self.fallback})"
        )


@dataclass(frozen=True)
class Message:
    role: Literal["user", "assistant"]
    text: str


@dataclass(frozen=True)
class Completion:
    system: str
    messages: Sequence[Message]
    schema: Mapping[str, Any] | None
    effort: Literal["low", "medium", "high"] = "medium"
    max_output_tokens: int = 8000
    deadline: float = 30.0
    stream: bool = False


@dataclass(frozen=True)
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0


@dataclass(frozen=True)
class Answer:
    data: Mapping[str, Any]
    usage: Usage
    model: str


class ProviderError(Exception):
    """A provider's call failed: `code` is one of `CODES`; `detail` is for the admin's eyes only (the test call, the
    log), cut to 300 characters and never holding the key; `retry_after` in seconds where the provider said."""

    def __init__(
        self, code: str, detail: str = "", *, retry_after: float | None = None, usage: Usage | None = None
    ) -> None:
        assert code in CODES, code
        super().__init__(code)
        self.code = code
        self.detail = detail[:_DETAIL]
        self.retry_after = retry_after
        self.usage = usage

    def __repr__(self) -> str:
        return f"ProviderError({self.code!r})"


class Provider(Protocol):
    def complete(self, request: Completion) -> Answer: ...


_TYPES: Final = {
    "object": dict,
    "array": list,
    "string": str,
    "integer": int,
    "number": (int, float),
    "boolean": bool,
    "null": type(None),
}


def conforms(value: Any, schema: Mapping[str, Any]) -> bool:
    """Whether `value` fits `schema`, for the subset our schemas use: `type` (one or a list), `enum`, `const`,
    `properties`, `required`, `additionalProperties: false`, `items`, `anyOf`, `minLength`, `maxLength`, `minimum`,
    `maximum`. A provider that held the schema answers within it; this checks the ones that didn't."""
    if "anyOf" in schema:
        return any(conforms(value, option) for option in schema["anyOf"])
    kinds = schema.get("type")
    if kinds is not None:
        names = [kinds] if isinstance(kinds, str) else list(kinds)
        if not any(_is(value, name) for name in names):
            return False
    if "enum" in schema and value not in schema["enum"]:
        return False
    if "const" in schema and value != schema["const"]:
        return False
    if isinstance(value, str) and not schema.get("minLength", 0) <= len(value) <= schema.get("maxLength", len(value)):
        return False
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            return False
        if "maximum" in schema and value > schema["maximum"]:
            return False
    if isinstance(value, dict):
        value = cast("dict[str, Any]", value)
        properties: Mapping[str, Any] = schema.get("properties", {})
        if any(name not in value for name in schema.get("required", ())):
            return False
        if schema.get("additionalProperties") is False and any(name not in properties for name in value):
            return False
        if not all(conforms(value[name], sub) for name, sub in properties.items() if name in value):
            return False
    if isinstance(value, list) and "items" in schema:
        return all(conforms(item, schema["items"]) for item in cast("list[Any]", value))
    return True


def _is(value: Any, name: str) -> bool:
    if name in ("integer", "number") and isinstance(value, bool):
        return False
    if name == "integer" and isinstance(value, float):
        return value.is_integer()
    expected = _TYPES.get(name)
    return expected is not None and isinstance(value, expected)
