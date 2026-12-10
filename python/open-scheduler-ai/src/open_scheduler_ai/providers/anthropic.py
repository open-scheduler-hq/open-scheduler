"""Anthropic's Messages API through its SDK (M9 spec §2.2): structured answers with `output_config.format`, effort
with `output_config.effort`, no prefill, no tool calls; the server-side fallback only when the admin turned it on."""

from collections.abc import Mapping
from typing import Any, Final

import httpx2

from ._common import Deadline, headers_kept, parse_answer, quiet_sdk_logs, redact, refused_code, with_retry
from .base import Answer, Completion, ProviderError, ProviderSettings, Usage
from .transport import Network, deadline_scope, pinned_client

__all__ = ["DEFAULT_BASE_URL", "FALLBACK_BETA", "AnthropicProvider"]

DEFAULT_BASE_URL: Final = "https://api.anthropic.com"
FALLBACK_BETA: Final = "server-side-fallback-2026-07-01"
INSTALL: Final = "pip install 'open-scheduler-ai[anthropic]'"


class AnthropicProvider:
    def __init__(
        self,
        settings: ProviderSettings,
        *,
        allow_private: bool = False,
        environ: Mapping[str, str] | None = None,
        network: Network | None = None,
    ) -> None:
        try:
            import anthropic
        except ImportError:
            raise ProviderError("ai.provider_missing", INSTALL) from None
        quiet_sdk_logs("anthropic")
        self._sdk = anthropic
        self._settings = settings
        extra = {"x-api-key", "anthropic-version"} | ({"anthropic-beta"} if settings.fallback else set[str]())
        self._http = pinned_client(
            allow_private=allow_private,
            environ=environ or {},
            timeout=60,
            keep_header=headers_kept(frozenset(extra)),
            network=network,
        )
        self._client = anthropic.Anthropic(
            api_key=settings.key or "",
            base_url=settings.base_url or DEFAULT_BASE_URL,
            max_retries=0,
            http_client=self._http,
            # Explicit, so `ANTHROPIC_CUSTOM_HEADERS` can't put another key in its place (it merges under these).
            default_headers={"x-api-key": settings.key or ""},
            open_telemetry=False,
        )

    def __repr__(self) -> str:
        return f"AnthropicProvider({self._settings!r})"

    def close(self) -> None:
        """Closes its connections; `calls` does after each use."""
        self._http.close()

    def complete(self, request: Completion) -> Answer:
        deadline = Deadline(request.deadline)
        with deadline_scope(request.deadline):  # the whole call, every read included (decision 17)
            return with_retry(lambda left: self._once(request, left), self._classify, deadline)

    def list_models(self) -> list[str]:
        try:
            return sorted(model.id for model in self._client.models.list(timeout=15))
        except Exception as error:
            raise self._classify(error) from None

    def _params(self, request: Completion) -> dict[str, Any]:
        output: dict[str, Any] = {"effort": request.effort}
        if request.schema is not None:
            output["format"] = {"type": "json_schema", "schema": dict(request.schema)}
        params: dict[str, Any] = {
            "model": self._settings.model,
            "max_tokens": request.max_output_tokens,
            "system": request.system,
            "messages": [{"role": message.role, "content": message.text} for message in request.messages],
            "output_config": output,
        }
        if self._settings.fallback:
            params["fallbacks"] = "default"
            params["betas"] = [FALLBACK_BETA]
        return params

    def _once(self, request: Completion, left: float) -> Answer:
        params = self._params(request)
        messages: Any = self._client.beta.messages if self._settings.fallback else self._client.messages
        if request.stream:
            with messages.stream(**params, timeout=left) as stream:
                message = stream.get_final_message()
        else:
            message = messages.create(**params, timeout=left)
        usage = Usage(
            input_tokens=getattr(message.usage, "input_tokens", 0) or 0,
            output_tokens=getattr(message.usage, "output_tokens", 0) or 0,
        )
        if message.stop_reason == "refusal":
            details = getattr(message, "stop_details", None)
            category = getattr(details, "category", None) if details is not None else None
            raise ProviderError("ai.refused", f"refusal ({category or 'no category'})", usage=usage)
        if message.stop_reason in ("max_tokens", "model_context_window_exceeded"):
            raise ProviderError("ai.too_long", f"stopped at {message.stop_reason}", usage=usage)
        text = "".join(block.text for block in message.content if getattr(block, "type", None) == "text")
        return parse_answer(text, request, usage, getattr(message, "model", self._settings.model))

    def _classify(self, error: Exception) -> ProviderError:
        sdk = self._sdk
        detail = redact(str(error), self._settings.key)
        code = refused_code(error)
        if code is not None:
            return ProviderError(code, detail)
        if isinstance(error, (sdk.APITimeoutError, httpx2.TimeoutException)):
            return ProviderError("ai.timeout", detail)
        if isinstance(error, sdk.APIConnectionError):
            return ProviderError("ai.unreachable", detail)
        if isinstance(error, (sdk.AuthenticationError, sdk.PermissionDeniedError)):
            return ProviderError("ai.key_refused", detail)
        if isinstance(error, sdk.RateLimitError):
            return ProviderError("ai.rate_limited", detail, retry_after=_retry_after(error))
        if isinstance(error, sdk.APIStatusError):
            return ProviderError("ai.provider_error", f"{error.status_code}: {detail}")
        return ProviderError("ai.provider_error", detail)


def _retry_after(error: Any) -> float | None:
    response = getattr(error, "response", None)
    text = response.headers.get("retry-after") if response is not None else None
    try:
        return float(text) if text is not None else None
    except ValueError:
        return None
