"""The plugin's problems (M9 spec §2.2): each provider error as a problem+json answer with its code; the app shows the
code's sentence (`messages.py`) in the person's language. The provider's own message goes only to an admin's test."""

from typing import Final

from open_scheduler.errors import SchedulerError

from .providers.base import ProviderError, Usage

__all__ = ["AiProblem", "problem_of"]

_STATUS: Final = {
    "ai.unreachable": 502,
    "ai.timeout": 504,
    "ai.key_refused": 502,
    "ai.rate_limited": 429,
    "ai.refused": 422,
    "ai.too_long": 422,
    "ai.bad_answer": 502,
    "ai.provider_error": 502,
    "ai.provider_missing": 501,
    "ai.address_refused": 422,
}


class AiProblem(SchedulerError):
    """A provider's failure as a problem; `usage`: what the failed call still cost, as the provider reported it."""

    def __init__(
        self,
        status: int,
        detail: str,
        *,
        code: str,
        params: dict[str, object] | None = None,
        usage: Usage | None = None,
    ) -> None:
        super().__init__(detail, code=code, params=params)
        self.status = status  # pyright: ignore[reportAttributeAccessIssue]  # per instance: one class, many codes
        self.usage = usage


def problem_of(error: ProviderError, *, for_admin: bool) -> AiProblem:
    """The problem for `error`; `for_admin` adds the provider's message (already cut, and without the key)."""
    params: dict[str, object] = {"message": error.detail} if for_admin and error.detail else {}
    if error.code == "ai.provider_missing":  # what to install: the texts say it to everyone
        params["install"] = error.detail
    headers_wait = int(error.retry_after) if error.retry_after is not None else None
    problem = AiProblem(
        _STATUS.get(error.code, 502),
        f"the AI provider's call failed: {error.code}",
        code=error.code,
        params=params,
        usage=error.usage,
    )
    if headers_wait is not None:
        problem.headers["Retry-After"] = str(max(1, headers_wait))
    return problem
