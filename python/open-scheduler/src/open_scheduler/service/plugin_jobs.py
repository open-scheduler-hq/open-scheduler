"""Plugins' jobs (M4 spec §4.1) and event handlers (§4.2): their job kinds as the worker runs them; `queue()`, with
which a plugin queues a job in its own write; and `queue_handlers()`, with which the write that appends events queues
the handlers' jobs.

A plugin's kind is the M3 `Kind` with the plugin's name on it: its jobs act as `plugin:<name>`, and a lane its `lane`
function names becomes `<plugin>:<lane>`, so it never meets the core's lanes (`webhook:<id>`) or another plugin's. A
handler is a kind of its own, whose jobs carry an event's id; its lane is its name, which has no colon, so a tenant's
events reach it one at a time.
"""

import json
import uuid
from collections.abc import Callable, Iterable, Sequence
from datetime import datetime
from typing import TYPE_CHECKING, Any

from sqlalchemy.orm import Session

from ..plugins.declarations import EventHandler, Handling, JobKind
from ..schemas import event_patterns_match
from ..storage.models import Event
from . import jobs
from .context import CONTEXT_KEY, WRITE_KEY, Context
from .event_reads import event_out
from .plugin_events import await_plugin
from .webhook_rules import private_subject

if TYPE_CHECKING:
    from ..plugins.manager import ActiveHandler

__all__ = ["handler_kinds_of", "handler_runner", "kinds_of", "queue", "queue_handlers"]


def _in_lane_of(plugin: str, lane: Callable[[dict[str, Any]], str | None]) -> Callable[[dict[str, Any]], str | None]:
    def named(payload: dict[str, Any]) -> str | None:
        found = lane(payload)
        return None if found is None else f"{plugin}:{found}"

    return named


def kinds_of(declarations: Iterable[tuple[str, JobKind]]) -> dict[str, jobs.Kind]:
    """The worker's kinds for plugins' job kinds, `(plugin, declaration)` pairs, by name."""
    return {
        declared.name: jobs.Kind(
            run=declared.run,
            retries=tuple(declared.retries),
            jitter=declared.jitter,
            lane=None if declared.lane is None else _in_lane_of(plugin, declared.lane),
            plugin=plugin,
            max_running=declared.max_running,
        )
        for plugin, declared in declarations
    }


def _named(lane: str) -> Callable[[dict[str, Any]], str]:
    return lambda payload: lane


def handler_runner(declaration: EventHandler) -> Callable[[jobs.Running], None]:
    """The run of a handler's job: it reads the job's event in its tenant, complete, and hands it to the handler with
    the job's session and attempt. An event pruned from the log in the meantime fails the job (`GiveUp`) without
    running the handler; one of a plugin this process doesn't have waits for a process that does (`await_plugin`)."""

    def run(running: jobs.Running) -> None:
        event_id = uuid.UUID(running.job.payload["event_id"])
        with running.ctx.read() as s:
            row = s.get(Event, event_id)
            if row is None:
                raise jobs.GiveUp(f"event {event_id} was pruned from the log before the handler ran")
            await_plugin(running.ctx.plugins, row)
            event = event_out(row, row.data, row.changes, row.comment)
        declaration.run(Handling(event, running.session, running.job.attempt))

    return run


def handler_kinds_of(declarations: Iterable[tuple[str, EventHandler]]) -> dict[str, jobs.Kind]:
    """The worker's kinds for plugins' event handlers, `(plugin, declaration)` pairs, by name: each runs its handler for
    the event in its payload, in a lane named after the handler."""
    return {
        declared.name: jobs.Kind(
            run=handler_runner(declared),
            retries=tuple(declared.retries),
            jitter=declared.jitter,
            lane=_named(declared.name),
            plugin=plugin,
        )
        for plugin, declared in declarations
    }


def queue_handlers(
    s: Session, rows: Sequence[Event], actor: str, now: datetime, handlers: Sequence["ActiveHandler"]
) -> int:
    """Queue one job per event and handler that hears it, in the write that appends the events (M4 spec §4.2), event
    by event in the log's order; returns how many. A handler hears an event when one of its patterns names the event's
    type; when it has `include_private`, or the event isn't about something private (as for webhooks); and when the
    write's `actor` isn't its plugin, which doesn't hear its own writes, nor the events made through it for a user
    (`via`, M10 spec §3.3). The events must have their ids."""
    queued = 0
    for row in rows:
        for handler in handlers:
            if (
                actor != f"plugin:{handler.plugin}"
                and row.via != handler.plugin
                and event_patterns_match(handler.events, row.type)
                and (handler.include_private or not private_subject(row.subject_kind, row.facts))
            ):
                jobs.queue(s, handler.name, {"event_id": str(row.id)}, now=now)
                queued += 1
    return queued


def _json(payload: object) -> None:
    """Raise `TypeError` unless `payload` is a JSON object that comes back from the database as it went in."""
    if not isinstance(payload, dict):
        raise TypeError(f"a job's payload is a JSON object, not {type(payload).__name__}")
    try:
        text = json.dumps(payload, allow_nan=False)
    except (TypeError, ValueError) as error:
        raise TypeError(f"a job's payload must be JSON: {error}") from None
    if json.loads(text) != payload:  # keys that aren't strings, tuples: stored, they'd come back changed
        raise TypeError("a job's payload must be JSON: strings as keys; lists, not tuples")


def queue(s: Session, kind: str, payload: dict[str, Any], *, run_at: datetime | None = None) -> uuid.UUID:
    """Queue a job of a plugin's kind in the write `s` belongs to (`session.write()`), due at `run_at` (default: now,
    by the scheduler's clock), and return its id. It commits with the write: a write that rolls back, or a dry run,
    queues nothing (M3 spec §7.1).

    Raises `ValueError` outside a `session.write()`, for a kind that no active plugin declares (the core's included:
    only the library queues those), and for an event handler's name (the writes that append events queue those);
    `TypeError` for a payload that isn't a JSON object."""
    ctx: Context | None = s.info.get(CONTEXT_KEY)
    if ctx is None or not s.info.get(WRITE_KEY):
        raise ValueError("queue() takes the session of a session.write(), while the write runs")
    registry = ctx.plugins
    if kind in registry.handler_names:
        raise ValueError(f"{kind!r} is an event handler: the writes that append events queue its jobs")
    if kind not in registry.job_kinds:
        raise ValueError(f"unknown job kind {kind!r}: queue() takes the job kinds of the active plugins")
    _json(payload)
    return jobs.queue(s, kind, payload, now=ctx.now(), run_at=run_at).id
