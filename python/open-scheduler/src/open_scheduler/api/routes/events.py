"""The event log (M3 spec §5.3) and the workspaces' streams (§6.2)."""

import json
import uuid
from collections.abc import AsyncGenerator, Mapping
from contextlib import aclosing
from typing import Annotated

from fastapi import Header, Query
from fastapi.concurrency import run_in_threadpool
from starlette.responses import StreamingResponse
from starlette.types import Send

from ...schemas import EventPage, LiveOps
from ...service import LiveStream
from ...service.stream import StreamMessage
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


STREAM_AFTER = "The seq to go on after: the timeline's `last_seq`, or the last message's `id`. Left out: from now."
LAST_EVENT_ID = "The last message's `id`, which a reconnecting client sends: it goes before `after`."
StreamAfter = Annotated[int | None, Query(ge=0, description=STREAM_AFTER)]
LastEventId = Annotated[int | None, Header(alias="Last-Event-ID", ge=0, description=LAST_EVENT_ID)]


class EventStream(StreamingResponse):
    """A `text/event-stream` answer that closes its stream when the client goes away or the answer ends: Starlette
    stops iterating, but leaves the closing to the garbage collector."""

    media_type = "text/event-stream"

    def __init__(
        self, frames: AsyncGenerator[str], status_code: int = 200, headers: Mapping[str, str] | None = None
    ) -> None:  # FastAPI documents the default `status_code`
        super().__init__(frames, status_code, headers)
        self._frames = frames

    async def stream_response(self, send: Send) -> None:
        try:
            await super().stream_response(send)
        finally:
            await self._frames.aclose()


STREAM_OPS = (
    "Server-Sent Events. Each message's `data` is the `LiveOps` an event of the log brings for the user, and its `id` "
    "the event's seq. A `ping` message (`data` `{}`) comes every 15 seconds, its `id` the last seq looked at. The last "
    'message ends the stream: `restart` with `data` `{"reason": "max_age"}` (reconnect at once with `Last-Event-ID`) '
    'or `{"reason": "expired"}` (the log no longer reaches back: load the timeline again and reconnect after its '
    "`last_seq`); `forbidden` or `gone` (`data` `{}`)."
)


@events.get(
    "/workspaces/{workspace_id}/stream",
    response_class=EventStream,
    responses={200: {"model": LiveOps, "description": STREAM_OPS}, **problems()},
)
async def stream_workspace(
    s: Session, workspace_id: uuid.UUID, after: StreamAfter = None, last_event_id: LastEventId = None
) -> EventStream:
    """What changes in the workspace's timeline for the user, as it happens (`workspace.view`): the ops that turn the
    timeline the client holds into the one it would load now, for each event after `after`, and `reload` where the
    ops don't carry the change. The stream ends after 15 minutes (`restart`), so that the client loads the timeline
    again; a reconnect with `Last-Event-ID` goes on where the stream stopped. 404 and 403 come before the stream
    starts."""
    stream = await run_in_threadpool(s.stream, workspace_id, after if last_event_id is None else last_event_id)
    return EventStream(_frames(stream), headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


async def _frames(stream: LiveStream) -> AsyncGenerator[str]:
    async with aclosing(stream.messages()) as messages:
        async for message in messages:
            yield _frame(message)


def _frame(message: StreamMessage) -> str:
    """One message as Server-Sent Events: `id` and the ops; `event: ping` with its `id`; or the ending's `event`."""
    if message.kind == "ops":
        return f"id: {message.seq}\ndata: {LiveOps(ops=list(message.ops)).model_dump_json()}\n\n"
    if message.kind == "ping":
        return f"event: ping\nid: {message.seq}\ndata: {{}}\n\n"
    data = json.dumps({"reason": message.reason}, separators=(",", ":")) if message.reason else "{}"
    return f"event: {message.kind}\ndata: {data}\n\n"
