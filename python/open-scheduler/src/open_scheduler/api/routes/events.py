"""The event log (M3 spec §5.3) and the workspaces' streams (§6.2)."""

import json
import uuid
from collections.abc import AsyncGenerator, Mapping
from contextlib import aclosing
from datetime import datetime
from typing import Annotated, cast

from fastapi import Header, Query, Request
from fastapi.concurrency import run_in_threadpool
from starlette.responses import StreamingResponse
from starlette.types import Send

from ...hooks import CredentialsExpiry, Hooks
from ...schemas import EventPage, EventTypeOut, LiveOps
from ...service import LiveStream
from ...service.stream import StreamMessage
from ..routing import Limit, Session, hooks_of, make_router, problems

__all__ = ["events"]

events = make_router("events")

MAX_SEQ = 2**63 - 1
"""The largest seq a client may send: a 64-bit integer, which every database binds (SQLite refuses a larger one)."""

After = Annotated[
    int | None,
    Query(
        ge=0, le=MAX_SEQ, description="`last_seq` of the previous call. Left out: no events, and the log's `last_seq`."
    ),
]


@events.get("/event-types", responses=problems())
def list_event_types(s: Session) -> list[EventTypeOut]:
    """The event log's kinds, each with the actions its writes append, in the log's order: what webhooks' and
    plugins' event patterns can name (`*`, `<kind>.*`, `<kind>.<action>`). The active plugins' own kinds follow, each
    under its plugin's name. For any signed-in user: the server's vocabulary, the same for every tenant."""
    return [*s.events.types()]


@events.get("/events", responses=problems(410))
def list_events(s: Session, after: After = None, limit: Limit = 100) -> EventPage:
    """The events after `after`, in order, as the user may see each (`tenant.admin`): a booking's or a series' only if
    the user may view it after the change (before it, for a deletion), without the private fields they may not see; a
    plugin's own event only if the plugin lets them hear of it.
    Looks at up to `limit` events: fewer may come back while more follow, and `last_seq`, the last seq looked at, is
    the next call's `after`; the reader has caught up when it comes back unchanged. Without `after`, it returns no
    events and the log's `last_seq`, where a new reader starts. 410 `events.expired` when the events after `after`
    aren't all kept any more, or `after` is past the log's end: start again without `after`."""
    return s.events.list(after=after, limit=limit)


STREAM_AFTER = "The seq to go on after: the timeline's `last_seq`, or the last message's `id`. Left out: from now."
LAST_EVENT_ID = "The last message's `id`, which a reconnecting client sends: it goes before `after`."
StreamAfter = Annotated[int | None, Query(ge=0, le=MAX_SEQ, description=STREAM_AFTER)]
LastEventId = Annotated[int | None, Header(alias="Last-Event-ID", ge=0, le=MAX_SEQ, description=LAST_EVENT_ID)]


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
    'message ends the stream: `restart` (`data` `{"reason": "max_age"}`, after 15 minutes or when the credentials the '
    'stream was opened with expire; `{"reason": "expired"}`; `{"reason": "error"}`, for an event it couldn\'t look '
    'at; or `{"reason": "closing"}`, when the server shuts down: load the timeline again and reconnect after its '
    "`last_seq`), `forbidden` or `gone` (`data` `{}`)."
)


@events.get(
    "/workspaces/{workspace_id}/stream",
    response_class=EventStream,
    responses={200: {"model": LiveOps, "description": STREAM_OPS}, **problems(503)},
)
async def stream_workspace(
    request: Request,
    s: Session,
    workspace_id: uuid.UUID,
    after: StreamAfter = None,
    last_event_id: LastEventId = None,
) -> EventStream:
    """What changes in the workspace's timeline for the user, as it happens (`workspace.view`): the ops that turn the
    timeline the client holds into the one it would load now, for each event after `after`, and `reload` where the
    ops don't carry the change. While it catches up on the events before it opened, a booking comes only as it is
    now: an older version of it, one deleted since, or one the user sees otherwise now, comes as `reload`. The stream
    ends after 15 minutes, or when the caller's credentials expire if that comes first (`restart`), so that the client
    loads the timeline again; a reconnect with `Last-Event-ID` goes on where the stream stopped. 503, 404 and 403 come
    before the stream starts; 503 `service_unavailable` while the server shuts down."""
    hooks = hooks_of(request)

    def start() -> LiveStream:
        until = credentials_expire_at(hooks, request)
        return s.stream(workspace_id, after if last_event_id is None else last_event_id, until=until)

    stream = await run_in_threadpool(start)
    return EventStream(_frames(stream), headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def credentials_expire_at(hooks: Hooks, request: Request) -> datetime | None:
    """When the caller's credentials expire (M6 spec §2.8), from the hooks' optional `credentials_expire_at`; None
    without it. A failing hook, or an answer that isn't an aware datetime or None, is the host's bug: the request fails
    (500) before the stream starts, rather than open a stream that could outlive its credentials."""
    if not isinstance(hooks, CredentialsExpiry):
        return None
    try:
        answer = cast(object, hooks.credentials_expire_at(request))  # what a host gives, which may be wrong
    except Exception as error:
        raise RuntimeError("the host's credentials_expire_at() failed") from error
    if answer is None or (isinstance(answer, datetime) and answer.utcoffset() is not None):
        return answer
    raise RuntimeError(f"the host's credentials_expire_at() answered {answer!r:.100}, not an aware datetime or None")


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
