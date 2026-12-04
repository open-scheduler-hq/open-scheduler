"""Plugins' jobs (M4 spec §4.1): their job kinds as the worker runs them, and `queue()`, with which a plugin queues one
of them in its own write.

A plugin's kind is the M3 `Kind` with the plugin's name on it: its jobs act as `plugin:<name>`, and a lane its `lane`
function names becomes `<plugin>:<lane>`, so it never meets the core's lanes (`webhook:<id>`) or another plugin's.
"""

import json
import uuid
from collections.abc import Callable, Iterable
from datetime import datetime
from typing import Any

from sqlalchemy.orm import Session

from ..plugins.declarations import JobKind
from . import jobs
from .context import CONTEXT_KEY, WRITE_KEY, Context

__all__ = ["kinds_of", "queue"]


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
        )
        for plugin, declared in declarations
    }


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
