"""What every webhook follows (M3 spec §7.3, §7.6): which URLs and patterns it may have, and the kinds of the jobs that
deliver its messages. It imports nothing that imports `context`, so that recording events can queue deliveries."""

import re
from collections.abc import Sequence
from typing import Final
from urllib.parse import urlsplit

from ..engine.fields import Issue
from ..schemas import EVENT_ACTIONS

__all__ = ["DELIVERY", "PING", "is_pattern", "pattern_issues", "url_issues"]

DELIVERY: Final = "webhook.delivery"  # the job that delivers one event to one webhook; payload `webhook_id`, `event_id`
PING: Final = "webhook.ping"  # the job that delivers a ping; payload `webhook_id`, `message_id`

_PRINTABLE: Final = re.compile(r"[\x21-\x7e]+")  # printable ASCII, no spaces


def url_issues(url: str) -> list[Issue]:
    """`webhook.url_invalid` at `url`, with the `reason`, unless the URL is `http` or `https` with a host, a valid
    port and no user name or password, in printable ASCII without spaces."""
    reason = _url_problem(url)
    return [] if reason is None else [Issue("webhook.url_invalid", ("url",), {"reason": reason})]


def _url_problem(url: str) -> str | None:
    if not _PRINTABLE.fullmatch(url):
        return "characters"  # spaces, control characters, letters outside ASCII (write a host as punycode)
    try:
        parts = urlsplit(url)
    except ValueError:  # an unclosed IPv6 bracket
        return "host"
    if parts.scheme not in ("http", "https"):
        return "scheme"
    if "@" in parts.netloc:
        return "credentials"  # the receiver gets the secret's signature, never credentials in the URL
    try:
        port = parts.port
    except ValueError:
        return "port"
    if port == 0:
        return "port"
    if not parts.hostname:
        return "host"
    return None


def is_pattern(pattern: str) -> bool:
    """`*`, `<kind>.*` or `<kind>.<action>`, with a kind and an action of the event log (M3 spec §5.2)."""
    if pattern == "*":
        return True
    kind, dot, action = pattern.partition(".")
    actions = EVENT_ACTIONS.get(kind)
    return bool(dot) and actions is not None and (action == "*" or action in actions)


def pattern_issues(patterns: Sequence[str]) -> list[Issue]:
    """`value.invalid` at `events/<index>` for each pattern that isn't one, or comes again."""
    issues: list[Issue] = []
    seen: set[str] = set()
    for index, pattern in enumerate(patterns):
        if not is_pattern(pattern):
            issues.append(Issue("value.invalid", ("events", index), {"reason": "unknown_pattern"}))
        elif pattern in seen:
            issues.append(Issue("value.invalid", ("events", index), {"reason": "duplicate"}))
        seen.add(pattern)
    return issues
