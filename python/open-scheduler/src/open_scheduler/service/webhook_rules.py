"""What every webhook follows (M3 spec §7.3, §7.6): which URLs and patterns it may have, which events go to it, and
the kinds of the jobs that deliver its messages. It imports nothing that imports `context`, so that recording events
can queue deliveries (`queue_deliveries`)."""

import re
import uuid
from collections.abc import Collection, Mapping, Sequence
from datetime import datetime
from typing import Any, Final
from urllib.parse import urlsplit

from sqlalchemy import select

from ..engine.fields import Issue
from ..schemas import EVENT_ACTIONS, event_patterns_match, is_event_pattern
from ..storage.models import Event, Webhook
from ..storage.tenant import OSSession
from . import jobs

__all__ = [
    "DELIVERY",
    "PING",
    "delivered",
    "matches",
    "pattern_issues",
    "private_subject",
    "queue_deliveries",
    "url_issues",
]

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


def pattern_issues(
    patterns: Sequence[str], actions: Mapping[str, tuple[str, ...]], kept: Collection[str] = ()
) -> list[Issue]:
    """`value.invalid` at `events/<index>` for each pattern that names nothing in `actions`, the log's kinds with their
    actions, or comes again. `kept`: the patterns the webhook has already, which may name a kind whose plugin is gone:
    they match nothing then."""
    issues: list[Issue] = []
    seen: set[str] = set()
    for index, pattern in enumerate(patterns):
        if pattern not in kept and not is_event_pattern(pattern, actions):
            issues.append(Issue("value.invalid", ("events", index), {"reason": "unknown_pattern"}))
        elif pattern in seen:
            issues.append(Issue("value.invalid", ("events", index), {"reason": "duplicate"}))
        seen.add(pattern)
    return issues


def matches(webhook: Webhook, event_type: str, workspace_id: uuid.UUID | None) -> bool:
    """Whether an event of this type and workspace goes to the webhook (M3 spec §7.3): it's active, one of its patterns
    names the type, and it reaches every workspace (also no workspace) or the event's. Ids of deleted workspaces match
    nothing, since no new event names them."""
    if not webhook.active:
        return False
    if webhook.workspace_ids and (workspace_id is None or str(workspace_id) not in webhook.workspace_ids):
        return False
    return event_patterns_match(webhook.events, event_type)


def private_subject(subject_kind: str, facts: Mapping[str, Any]) -> bool:
    """Whether an event is about something private, from its facts (M3 spec §7.4): a booking or a series that is
    private before or after the change, or an allowance or a grant that tells about a private type's bookings (the log
    shows those only with `quota.view_private`, §4.5), or of one that keeps balances to their own (M8 spec §4.5); or a
    plugin's own event announced as private, or not known to be public (M12 spec §4.7).
    Only webhooks with `include_private` get such events."""
    if subject_kind in ("booking", "series"):
        states: list[Mapping[str, Any] | None] = [facts.get("before"), facts.get("after")]
        return any(state is not None and state.get("privacy") == "private" for state in states)
    if subject_kind in ("quota_allowance", "quota_grant"):
        return bool(facts.get("counts_private") or facts.get("balances_own"))
    return subject_kind not in EVENT_ACTIONS and bool(facts.get("private", True))


def delivered(webhook: Webhook, subject_kind: str, facts: Mapping[str, Any]) -> bool:
    """Whether an event of the subject may go to the webhook at all: always with `include_private`, otherwise unless
    it's about something private."""
    return webhook.include_private or not private_subject(subject_kind, facts)


def queue_deliveries(s: OSSession, rows: Sequence[Event], now: datetime) -> int:
    """Queue one delivery per event and webhook it goes to, in the write that appends the events (M3 spec §7.3), after
    one read of the tenant's active webhooks; returns how many. The events must have their ids."""
    if not rows:
        return 0
    webhooks = list(s.scalars(select(Webhook).where(Webhook.active.is_(True)).order_by(Webhook.id)))
    queued = 0
    for row in rows:
        for webhook in webhooks:
            if matches(webhook, row.type, row.workspace_id) and delivered(webhook, row.subject_kind, row.facts):
                jobs.queue(s, DELIVERY, {"webhook_id": str(webhook.id), "event_id": str(row.id)}, now=now)
                queued += 1
    return queued
