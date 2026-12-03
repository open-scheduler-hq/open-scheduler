"""The event log (M3 spec §5.3)."""

from typing import Annotated

from fastapi import Query

from ...schemas import EventPage
from ..routing import Limit, Session, make_router, problems

__all__ = ["events"]

events = make_router("events")

After = Annotated[
    int | None,
    Query(ge=0, description="`last_seq` of the previous call. Left out: no events, and the log's `last_seq`."),
]


@events.get("/events", responses=problems(410))
def list_events(s: Session, after: After = None, limit: Limit = 100) -> EventPage:
    """The events after `after`, in order, as the user may see each (`tenant.admin`): a booking's or a series' only if
    the user may view it after the change (before it, for a deletion), without the private fields they may not see.
    Looks at up to `limit` events: fewer may come back while more follow, and `last_seq`, the last seq looked at, is
    the next call's `after`; the reader has caught up when it comes back unchanged. Without `after`, it returns no
    events and the log's `last_seq`, where a new reader starts. 410 `events.expired` when the events after `after`
    aren't all kept any more, or `after` is past the log's end: start again without `after`."""
    return s.events.list(after=after, limit=limit)
