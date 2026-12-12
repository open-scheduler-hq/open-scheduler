"""What the adapters share (M9 spec §2.2): one deadline over two tries, the errors' vocabulary, a parsed answer, the
SDKs' own logging kept quiet, and the headers a request may carry."""

import json
import logging
import math
import re
import time
from collections.abc import Callable, Iterator
from typing import Any, Final, TypeVar, cast

from .base import Answer, Completion, ProviderError, Usage, conforms
from .transport import Refused

__all__ = ["Deadline", "headers_kept", "parse_answer", "quiet_sdk_logs", "redact", "retry_after", "with_retry"]

T = TypeVar("T")
COMMON_HEADERS: Final = frozenset(
    {"accept", "accept-encoding", "content-type", "content-length", "user-agent", "host", "connection"}
)


def quiet_sdk_logs(*names: str) -> None:
    """The SDKs set their loggers' level from `ANTHROPIC_LOG`/`OPENAI_LOG` when imported; at debug they log requests.
    Ours stay at warning or above whatever those say."""
    for name in (*names, "httpx2", "httpcore2"):
        logger = logging.getLogger(name)
        if logger.level < logging.WARNING:
            logger.setLevel(logging.WARNING)


def headers_kept(extra: frozenset[str]) -> Callable[[str], bool]:
    """Whether a request header is one we send: the common ones, the SDK's own `x-stainless-*`, and `extra` (the
    provider's auth and version headers). Anything an environment variable added (`*_CUSTOM_HEADERS`, an
    organization, a project, a trace) is dropped."""

    def keep(name: str) -> bool:
        lowered = name.lower()
        return lowered in COMMON_HEADERS or lowered in extra or lowered.startswith("x-stainless-")

    return keep


def redact(text: str, key: str | None) -> str:
    return text.replace(key, "***") if key else text


class Deadline:
    def __init__(self, seconds: float, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._end = clock() + seconds

    def left(self) -> float:
        return max(0.0, self._end - self._clock())


def with_retry(
    call: Callable[[float], T],
    classify: Callable[[Exception], ProviderError],
    deadline: Deadline,
    sleep: Callable[[float], None] = time.sleep,
) -> T:
    """`call(seconds_left)`, tried at most twice: again only after a connection error, or a 429 whose retry-after
    fits the deadline (spec §2.2)."""
    for attempt in (1, 2):
        left = deadline.left()
        if left <= 0:
            raise ProviderError("ai.timeout", "the deadline passed")
        try:
            return call(left)
        except ProviderError:
            raise
        except Exception as error:  # the SDK's errors, classified
            failure = classify(error)
            if attempt == 2:
                raise failure from None
            if failure.code == "ai.unreachable" and not _refused(error):
                continue
            if (
                failure.code == "ai.rate_limited"
                and failure.retry_after is not None
                and failure.retry_after < deadline.left()
            ):
                sleep(failure.retry_after)
                continue
            raise failure from None
    raise AssertionError("unreachable")


def _refused(error: BaseException) -> bool:
    """Whether our transport refused the request (an address, a redirect, a size): trying again changes nothing."""
    seen: BaseException | None = error
    while seen is not None:
        if isinstance(seen, Refused):
            return True
        seen = seen.__cause__ or seen.__context__
    return False


def retry_after(error: BaseException) -> float | None:
    """A 429's `retry-after` in seconds; None when it's absent, or not a number of seconds a wait can use: negative,
    not finite (`nan`, `inf`, `1e400`) or a date (review of M9 part A, #5: a negative one made the wait raise)."""
    response = getattr(error, "response", None)
    text = response.headers.get("retry-after") if response is not None else None
    try:
        seconds = float(text) if text is not None else None
    except ValueError:
        return None
    return seconds if seconds is not None and math.isfinite(seconds) and seconds >= 0 else None


def refused_code(error: BaseException) -> str | None:
    seen: BaseException | None = error
    while seen is not None:
        if isinstance(seen, Refused):
            return seen.code
        seen = seen.__cause__ or seen.__context__
    return None


_FENCE: Final = re.compile(r"```(?:json)?[ \t]*\r?\n?(.*?)```", re.IGNORECASE | re.DOTALL)


def _json_texts(text: str) -> Iterator[str]:
    """Where the answer's JSON may be, in order: all of it; the first fenced block, which some models add anyway
    (```json or ```JSON); the span from the first `{` to the last `}`, for prose around it (the part B review, M13)."""
    stripped = text.strip()
    yield stripped
    fenced = _FENCE.search(stripped)
    if fenced is not None:
        yield fenced.group(1).strip()
    start, end = stripped.find("{"), stripped.rfind("}")
    if 0 <= start < end:
        yield stripped[start : end + 1]


def parse_answer(text: str, request: Completion, usage: Usage, model: str) -> Answer:
    """The answer's one JSON object, checked against the request's schema; `ai.bad_answer` otherwise."""
    data: Any = None
    for candidate in _json_texts(text):
        try:
            data = json.loads(candidate)
        except (ValueError, RecursionError):  # not JSON, or nested deeper than Python recurses
            continue
        if isinstance(data, dict):
            break
    else:
        if data is None:
            raise ProviderError("ai.bad_answer", "the answer isn't JSON", usage=usage)
    if not isinstance(data, dict):
        raise ProviderError("ai.bad_answer", "the answer isn't a JSON object", usage=usage)
    if request.schema is not None and not conforms(data, request.schema):
        raise ProviderError("ai.bad_answer", "the answer doesn't fit the schema", usage=usage)
    answer = cast("dict[str, Any]", data)
    return Answer(data=answer, usage=usage, model=model)
