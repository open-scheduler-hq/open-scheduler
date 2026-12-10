"""OpenAI's Chat Completions API through its SDK, for OpenAI and for any OpenAI-compatible endpoint (M9 spec §2.2):
`response_format` `json_schema` (strict) where a schema is given, `json_object` otherwise or where an endpoint
refuses schemas; `max_completion_tokens` for OpenAI, `max_tokens` elsewhere; `reasoning_effort` for OpenAI's
reasoning models."""

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Final, cast

import httpx2

from ._common import Deadline, headers_kept, parse_answer, quiet_sdk_logs, redact, refused_code, with_retry
from .base import Answer, Completion, ProviderError, ProviderSettings, Usage
from .transport import Network, deadline_scope, pinned_client

if TYPE_CHECKING:
    from openai.types.chat import ChatCompletion

__all__ = ["DEFAULT_BASE_URL", "KEYLESS", "OpenAIProvider"]

DEFAULT_BASE_URL: Final = "https://api.openai.com/v1"
KEYLESS: Final = "none"  # what a compatible endpoint without a key gets, never OPENAI_API_KEY
INSTALL: Final = "pip install 'open-scheduler-ai[openai]'"
_REASONING: Final = ("o1", "o3", "o4", "gpt-5")


class OpenAIProvider:
    def __init__(
        self,
        settings: ProviderSettings,
        *,
        allow_private: bool = False,
        environ: Mapping[str, str] | None = None,
        network: Network | None = None,
    ) -> None:
        try:
            import openai
        except ImportError:
            raise ProviderError("ai.provider_missing", INSTALL) from None
        quiet_sdk_logs("openai")
        self._sdk = openai
        self._settings = settings
        self._compatible = settings.kind == "openai_compatible"
        self._json_schema = True  # False once a compatible endpoint refused a schema
        self._http = pinned_client(
            allow_private=allow_private,
            environ=environ or {},
            timeout=60,
            keep_header=headers_kept(frozenset({"authorization"})),
            network=network,
        )
        key = settings.key or KEYLESS
        self._client = openai.OpenAI(
            api_key=key,
            organization=None,  # the SDK reads OPENAI_ORG_ID/OPENAI_PROJECT_ID then; the transport drops their headers
            project=None,
            base_url=settings.base_url or DEFAULT_BASE_URL,
            max_retries=0,
            http_client=self._http,
            # Explicit, so `OPENAI_CUSTOM_HEADERS` can't put another key in its place.
            default_headers={"Authorization": f"Bearer {key}"},
        )

    def __repr__(self) -> str:
        return f"OpenAIProvider({self._settings!r})"

    def close(self) -> None:
        """Closes its connections; `calls` does after each use."""
        self._http.close()

    def complete(self, request: Completion) -> Answer:
        deadline = Deadline(request.deadline)
        with deadline_scope(request.deadline):  # the whole call, every read included (decision 17)
            return with_retry(lambda left: self._schema_or_object(request, left), self._classify, deadline)

    def list_models(self) -> list[str]:
        try:
            return sorted(model.id for model in self._client.models.list(timeout=15))
        except Exception as error:
            raise self._classify(error) from None

    def _schema_or_object(self, request: Completion, left: float) -> Answer:
        if request.schema is not None and self._json_schema:
            try:
                return self._once(request, left, schema=True)
            except self._sdk.BadRequestError:
                if not self._compatible:
                    raise
                self._json_schema = False  # an endpoint without json_schema: json_object from now on
        return self._once(request, left, schema=False)

    def _params(self, request: Completion, *, schema: bool) -> dict[str, Any]:
        params: dict[str, Any] = {
            "model": self._settings.model,
            "messages": [
                {"role": "system", "content": request.system},
                *({"role": m.role, "content": m.text} for m in request.messages),
            ],
        }
        if schema and request.schema is not None:
            params["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "answer", "schema": dict(request.schema), "strict": True},
            }
        else:
            params["response_format"] = {"type": "json_object"}
        if self._compatible:
            params["max_tokens"] = request.max_output_tokens
        else:
            params["max_completion_tokens"] = request.max_output_tokens
            if self._settings.model.startswith(_REASONING):
                params["reasoning_effort"] = request.effort
        return params

    def _once(self, request: Completion, left: float, *, schema: bool) -> Answer:
        completion = cast(
            "ChatCompletion",
            self._client.chat.completions.create(**self._params(request, schema=schema), timeout=left),
        )
        usage = Usage(
            input_tokens=getattr(completion.usage, "prompt_tokens", 0) or 0,
            output_tokens=getattr(completion.usage, "completion_tokens", 0) or 0,
        )
        if not completion.choices:
            raise ProviderError("ai.bad_answer", "the answer has no choices", usage=usage)
        choice = completion.choices[0]
        if getattr(choice.message, "refusal", None) or choice.finish_reason == "content_filter":
            raise ProviderError("ai.refused", f"refusal ({choice.finish_reason})", usage=usage)
        if choice.finish_reason == "length":
            raise ProviderError("ai.too_long", "stopped at length", usage=usage)
        return parse_answer(choice.message.content or "", request, usage, completion.model or self._settings.model)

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
            response = getattr(error, "response", None)
            text = response.headers.get("retry-after") if response is not None else None
            try:
                wait = float(text) if text is not None else None
            except ValueError:
                wait = None
            return ProviderError("ai.rate_limited", detail, retry_after=wait)
        if isinstance(error, sdk.APIStatusError):
            return ProviderError("ai.provider_error", f"{error.status_code}: {detail}")
        return ProviderError("ai.provider_error", detail)
