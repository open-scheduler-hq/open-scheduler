"""One guarded call to a provider (M9 spec §2.6–2.8): the limits first, then the call, then its count, and one log line
with the feature, the duration, the tokens and the error code; never the text or the key."""

import atexit
import logging
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from functools import partial
from typing import Final

from open_scheduler.errors import InvalidState
from open_scheduler.service import Scheduler
from open_scheduler.service.jobs import record
from open_scheduler.storage import NOTE_WAIT, database_busy

from .errors import problem_of
from .limits import check_limits
from .plugin import AiPlugin
from .providers.base import Answer, Completion, Message, Provider, ProviderError, ProviderSettings, Usage
from .settings import Effective
from .usage import record_usage

__all__ = ["MODELS_MAX", "TEST_REQUEST", "Tried", "call", "models_of", "try_settings"]

_log = logging.getLogger("open_scheduler_ai")

TEST_SCHEMA: Final = {
    "type": "object",
    "properties": {"ok": {"type": "boolean"}},
    "required": ["ok"],
    "additionalProperties": False,
}
TEST_REQUEST: Final = Completion(
    system='You check that an API connection works. Answer with the JSON object {"ok": true} and nothing else.',
    messages=[Message("user", "Is this connection working?")],
    schema=TEST_SCHEMA,
    effort="low",
    max_output_tokens=1000,
    deadline=20.0,
)
MODELS_MAX: Final = 200


@dataclass(frozen=True)
class Tried:
    """A test call's outcome."""

    ok: bool
    model: str
    latency_ms: int


def call(
    scheduler: Scheduler,
    ai: AiPlugin,
    found: Effective,
    *,
    tenant_id: str,
    user_id: str,
    feature: str,
    request: Completion,
    settings: ProviderSettings | None = None,
    for_admin: bool = False,
    throttled: bool = True,
) -> Answer:
    """The provider's answer to `request` for `feature`; `settings` overrides the effective provider (the test call of
    settings the organization typed: its own key). Raises 409 `ai.not_configured`, 429 `ai.throttled`/`ai.ceiling`,
    or the provider's error as a problem. `throttled` False: the ceiling only, for a call the person's request was
    counted for already. A call on the organization's own key is counted as its own, and held only to its own
    ceiling."""
    chosen = settings or found.provider
    if chosen is None:
        raise InvalidState("AI isn't set up for this organization", code="ai.not_configured")
    own = settings is not None or found.own_key
    check_limits(
        scheduler,
        tenant_id,
        user_id,
        feature,
        throttle=found.throttle.get(feature, found.throttle["setup"]) if throttled else None,
        ceiling=found.own_ceiling if own else found.ceiling,
        own_key=own,
    )
    started = time.monotonic()
    usage: Usage | None = None
    code: str | None = None
    provider: Provider | None = None
    try:
        provider = ai.provider(chosen, allow_private=found.private_networks)
        answer = provider.complete(request)
        usage = answer.usage
        return answer
    except ProviderError as error:
        code, usage = error.code, error.usage
        raise problem_of(error, for_admin=for_admin) from None
    finally:
        _close(provider)
        _count(scheduler, tenant_id, feature, usage, error=code is not None, own_key=own)
        _log.info(
            "ai call: feature=%s duration_ms=%d input_tokens=%d output_tokens=%d code=%s",
            feature,
            int((time.monotonic() - started) * 1000),
            usage.input_tokens if usage else 0,
            usage.output_tokens if usage else 0,
            code or "ok",
        )


def _count(
    scheduler: Scheduler, tenant_id: str, feature: str, usage: Usage | None, *, error: bool, own_key: bool
) -> None:
    """Count the call. Its answer is paid for, so a busy database never replaces it: while another write holds SQLite's
    one write lock for longer than a moment, a thread counts the call once it's free."""
    count = partial(record_usage, scheduler, tenant_id, feature, usage, error=error, own_key=own_key)
    try:
        count(wait=NOTE_WAIT)
    except Exception as failure:
        if not database_busy(failure):
            raise
        thread = threading.Thread(target=_count_later, args=(count,), name="open-scheduler-ai-count", daemon=True)
        used = usage or Usage()
        _uncounted[thread] = (tenant_id, feature, used.input_tokens, used.output_tokens)
        thread.start()


_uncounted: Final[dict[threading.Thread, tuple[str, str, int, int]]] = {}
"""The calls still to be counted, by the thread that waits to do it: tenant, feature, input and output tokens."""


def _count_later(count: Callable[[], None]) -> None:
    thread = threading.current_thread()
    try:
        record(count)
    except Exception as failure:
        _not_counted(thread, type(failure).__name__)
    _uncounted.pop(thread, None)


def _not_counted(thread: threading.Thread, why: str) -> None:
    call = _uncounted.pop(thread, None)
    if call is not None:
        said = "an ai call isn't in the use counts (%s): tenant=%r feature=%s input_tokens=%d output_tokens=%d"
        _log.warning(said, why, *call)


@atexit.register
def _say_uncounted() -> None:
    """The process ends without waiting for the database, and its threads with it."""
    for thread in list(_uncounted):
        _not_counted(thread, "the server stopped")


def try_settings(
    scheduler: Scheduler,
    ai: AiPlugin,
    found: Effective,
    *,
    tenant_id: str,
    user_id: str,
    settings: ProviderSettings | None = None,
    show_message: bool = True,
) -> Tried:
    """One small call with `settings` (default: `found`'s), counted and throttled as feature `test`; a failure is the
    problem with the provider's message for the admin, unless `show_message` is False (an organization on the
    instance's key: the message is about the instance's account)."""
    started = time.monotonic()
    answer = call(
        scheduler,
        ai,
        found,
        tenant_id=tenant_id,
        user_id=user_id,
        feature="test",
        request=TEST_REQUEST,
        settings=settings,
        for_admin=show_message,
    )
    latency = int((time.monotonic() - started) * 1000)
    return Tried(ok=answer.data.get("ok") is True, model=answer.model, latency_ms=latency)


def models_of(ai: AiPlugin, found: Effective) -> list[str]:
    """`found`'s provider's models, sorted, at most `MODELS_MAX`; empty when it has none to list or can't list them."""
    if found.provider is None:
        return []
    provider: object = None
    try:
        provider = ai.provider(found.provider, allow_private=found.private_networks)
        lister: Callable[[], Sequence[str]] | None = getattr(provider, "list_models", None)
        models = list(lister()) if lister is not None else []
    except ProviderError:
        return []
    finally:
        _close(provider)
    return sorted(models)[:MODELS_MAX]


def _close(provider: object) -> None:
    """Closes a provider's connections when it can (another package's provider may have no `close`)."""
    close: Callable[[], object] | None = getattr(provider, "close", None)
    if callable(close):
        close()
