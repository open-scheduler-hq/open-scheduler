"""The event log (M3 spec §5): the events a write records as it goes, numbered and stored right before its commit.

The services record each changed record through `created`, `updated`, `acted` and `deleted`, with the record's API
output before and after the change, as they build it anyway. `Context.write()` calls `append_pending` as the write's
last step: the counter statement takes the tenant's counter row, the write's last lock, held until the commit, so the
tenant's next writer waits and `seq` follows commit order with no gaps (§5.1). Dry runs and failed writes roll back,
taking their events with them. `prune` deletes a tenant's old events and raises its `pruned_through` (§5.4).

The outputs in `data` are read back with the current models, by the log's reader and the streams, for as long as the
log keeps them: a property added to an output model later needs a default. An event that can't be read is logged,
left out of the log's pages and ends streams with `restart`; it never stops them.
"""

import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, cast

from pydantic import BaseModel
from sqlalchemy import CursorResult, Engine, case, delete, func, select, update
from sqlalchemy.dialects import postgresql, sqlite

from ..ids import uuid7
from ..storage.models import Event, EventCounter
from ..storage.tenant import OSSession
from . import webhook_rules

if TYPE_CHECKING:
    from ..plugins.declarations import NoticeKind
    from ..plugins.manager import ActiveHandler

__all__ = [
    "AS_PLUGIN_KEY",
    "DEFAULT_RETENTION",
    "MIN_RETENTION",
    "PendingEvent",
    "PruneResult",
    "acted",
    "announced",
    "append_pending",
    "changes",
    "created",
    "deleted",
    "pending",
    "position",
    "prune",
    "tenants_to_prune",
    "updated",
]

DEFAULT_RETENTION = timedelta(days=30)
MIN_RETENTION = timedelta(hours=1)

_PENDING = "open_scheduler.pending_events"
AS_PLUGIN_KEY: Final = "open_scheduler.as_plugin"
"""In a read's or write's session `info` while `session.as_plugin()` runs: the plugin's name (M10 spec §3.3)."""
# They change with every write, or with the clock (`overdue`), so alone they're no change.
_UNCOUNTED = frozenset({"updated_at", "version", "overdue"})


@dataclass(frozen=True, slots=True)
class PendingEvent:
    """An event the write has recorded, not yet numbered."""

    type: str
    workspace_id: uuid.UUID | None
    subject_kind: str
    subject_id: uuid.UUID
    data: dict[str, Any]
    changes: dict[str, Any] | None = None
    comment: str | None = None
    overridden: tuple[str, ...] = ()
    facts: Mapping[str, Any] = field(default_factory=dict[str, Any])
    via: str | None = None  # the plugin the write was made through for the user (M10 spec §3.3)


def pending(s: OSSession) -> list[PendingEvent]:
    """The events the write in `s` has recorded so far, in order."""
    found: list[PendingEvent] = s.info.setdefault(_PENDING, [])
    return found


def mark(s: OSSession) -> int:
    """How many events the write in `s` has recorded so far: where `rewind` goes back to."""
    return len(pending(s))


def rewind(s: OSSession, mark: int) -> None:
    """Drop the events recorded after `mark`: a savepoint rolled back made none of them."""
    del pending(s)[mark:]


def changes(before: Mapping[str, Any], after: Mapping[str, Any]) -> dict[str, Any]:
    """Each property whose value differs, with its value before, leaving out `updated_at` and `version`."""
    return {key: before.get(key) for key, value in after.items() if key not in _UNCOUNTED and before.get(key) != value}


def created(
    s: OSSession,
    kind: str,
    out: BaseModel,
    *,
    workspace_id: uuid.UUID | None,
    facts: Mapping[str, Any] | None = None,
    overridden: Iterable[str] = (),
) -> None:
    """Record `<kind>.created` with the record's API output."""
    _record(s, f"{kind}.created", kind, out, workspace_id, data=_dump(out), overridden=overridden, facts=facts)


def updated(
    s: OSSession,
    kind: str,
    before: BaseModel,
    after: BaseModel,
    *,
    workspace_id: uuid.UUID | None,
    facts: Mapping[str, Any] | None = None,
    comment: str | None = None,
    overridden: Iterable[str] = (),
    forget_before: bool = False,
) -> bool:
    """Record `<kind>.updated`, unless no property changed (§5.2). Returns whether it recorded. `forget_before`: the
    changed properties are named without their values before, for a change that removes what identifies someone
    (M10 spec §3.11)."""
    old, new = _dump(before), _dump(after)
    changed = changes(old, new)
    if not changed:
        return False
    if forget_before:
        changed = dict.fromkeys(changed)
    _record(s, f"{kind}.updated", kind, after, workspace_id, data=new, changed=changed, comment=comment,
            overridden=overridden, facts=facts)  # fmt: skip
    return True


def acted(
    s: OSSession,
    kind: str,
    action: str,
    before: BaseModel,
    after: BaseModel,
    *,
    workspace_id: uuid.UUID | None,
    facts: Mapping[str, Any] | None = None,
    comment: str | None = None,
    overridden: Iterable[str] = (),
) -> None:
    """Record a status action, `<kind>.approved`, `.declined` or `.cancelled`, with what changed."""
    old, new = _dump(before), _dump(after)
    _record(s, f"{kind}.{action}", kind, after, workspace_id, data=new, changed=changes(old, new), comment=comment,
            overridden=overridden, facts=facts)  # fmt: skip


def deleted(
    s: OSSession,
    kind: str,
    before: BaseModel,
    *,
    workspace_id: uuid.UUID | None,
    facts: Mapping[str, Any] | None = None,
) -> None:
    """Record `<kind>.deleted` with the record as it was before."""
    _record(s, f"{kind}.deleted", kind, before, workspace_id, data=_dump(before), facts=facts)


def announced(
    s: OSSession,
    type_: str,
    workspace_id: uuid.UUID,
    subject_id: uuid.UUID,
    data: dict[str, Any],
    *,
    private: bool,
) -> None:
    """Record a plugin's own event (M12 spec §4.7): its kind is the plugin's name, which no core kind has. The facts
    keep `private`, for webhooks and handlers."""
    kind = type_.partition(".")[0]
    via: str | None = s.info.get(AS_PLUGIN_KEY)
    pending(s).append(PendingEvent(type_, workspace_id, kind, subject_id, data, facts={"private": private}, via=via))


def append_pending(
    s: OSSession,
    tenant_id: str,
    actor: str,
    now: datetime,
    handlers: Sequence["ActiveHandler"] = (),
    notice_kinds: "Mapping[str, NoticeKind] | None" = None,
) -> int:
    """Number the write's recorded events and add them to the log, right before the commit, queuing the webhook
    deliveries and the jobs of the plugins' event `handlers` they make, and, with `notice_kinds` (notices are on), the
    job that makes their notices; returns the log's last seq, or 0 when the write recorded none.

    Everything else the write does is flushed first. Then one statement raises the tenant's `last_seq` by the number
    of events (`INSERT … ON CONFLICT DO UPDATE`), taking the counter's row until the commit. PostgreSQL answers the new
    value with `RETURNING`; SQLite reads it back, since RETURNING needs SQLite 3.35 and BEGIN IMMEDIATE keeps the
    transaction to itself anyway."""
    recorded: list[PendingEvent] = s.info.pop(_PENDING, [])
    if not recorded:
        return 0
    s.flush()
    last = _raise_counter(s, tenant_id, len(recorded))
    first = last - len(recorded) + 1
    write_id = uuid7()
    rows = [
        Event(
            seq=first + n,
            type=e.type,
            occurred_at=now,
            actor=actor,
            workspace_id=e.workspace_id,
            subject_kind=e.subject_kind,
            subject_id=e.subject_id,
            data=e.data,
            changes=e.changes,
            comment=e.comment,
            overridden=list(e.overridden),
            facts=dict(e.facts),
            write_id=write_id,
            via=e.via,
        )
        for n, e in enumerate(recorded)
    ]
    s.add_all(rows)
    s.flush()
    webhook_rules.queue_deliveries(s, rows, now)  # in the same transaction (M3 spec §7.3)
    if handlers:
        from .plugin_jobs import queue_handlers  # it imports the context, which imports this module

        queue_handlers(s, rows, actor, now, handlers)  # as deliveries are (M4 spec §4.2)
    if notice_kinds:
        from .notices import queue_notices  # it imports the context, which imports this module

        queue_notices(s, rows, now, notice_kinds)  # M7 spec §2.2
    return last


@dataclass(frozen=True, slots=True)
class PruneResult:
    """What `Scheduler.prune_events()` did: how many events it deleted, in how many tenants, and the time every
    deleted event was older than."""

    deleted: int
    tenants: int
    before: datetime


def position(s: OSSession, tenant_id: str) -> tuple[int, int]:
    """The tenant's last seq and how far its log is pruned: (0, 0) before its first event."""
    counter = s.get(EventCounter, tenant_id)
    return (counter.last_seq, counter.pruned_through) if counter is not None else (0, 0)


def tenants_to_prune(engine: Engine) -> list[str]:
    """The tenants whose log holds events, from the counters (a system table, read outside any tenant)."""
    with engine.connect() as connection:
        found = select(EventCounter.tenant_id).where(EventCounter.last_seq > EventCounter.pruned_through)
        return list(connection.scalars(found.order_by(EventCounter.tenant_id)))


def prune(s: OSSession, tenant_id: str, before: datetime) -> int:
    """Delete the tenant's events up to the newest one that occurred before `before`, and raise its `pruned_through`
    to that event's seq; returns how many went. The log stays one run of seqs, and nothing older than `before` stays:
    a write takes its time before it waits for the counter, so an event numbered earlier may carry a later time."""
    newest = s.scalar(select(func.max(Event.seq)).where(Event.occurred_at < before))
    if newest is None:
        return 0
    gone = cast(CursorResult[Any], s.execute(delete(Event).where(Event.seq <= newest))).rowcount
    raised = case((EventCounter.pruned_through < newest, newest), else_=EventCounter.pruned_through)
    s.execute(update(EventCounter).where(EventCounter.tenant_id == tenant_id).values(pruned_through=raised))
    return gone


def _raise_counter(s: OSSession, tenant_id: str, count: int) -> int:
    """Raise the tenant's `last_seq` by `count` and return it."""
    on_postgresql = s.get_bind().dialect.name == "postgresql"
    insert = postgresql.insert if on_postgresql else sqlite.insert
    statement = insert(EventCounter).values(tenant_id=tenant_id, last_seq=count, pruned_through=0)
    upsert = statement.on_conflict_do_update(
        index_elements=[EventCounter.tenant_id], set_={"last_seq": EventCounter.last_seq + count}
    )
    if on_postgresql:
        return s.execute(upsert.returning(EventCounter.last_seq)).scalar_one()
    s.execute(upsert)
    return s.execute(select(EventCounter.last_seq).where(EventCounter.tenant_id == tenant_id)).scalar_one()


def _record(
    s: OSSession,
    type_: str,
    kind: str,
    out: BaseModel,
    workspace_id: uuid.UUID | None,
    *,
    data: dict[str, Any],
    changed: dict[str, Any] | None = None,
    comment: str | None = None,
    overridden: Iterable[str] = (),
    facts: Mapping[str, Any] | None = None,
) -> None:
    subject = getattr(out, "id", None)
    assert isinstance(subject, uuid.UUID), f"{type_} needs a record with an id"
    via: str | None = s.info.get(AS_PLUGIN_KEY)
    pending(s).append(
        PendingEvent(
            type_, workspace_id, kind, subject, data, changed, comment, tuple(overridden), dict(facts or {}), via
        )
    )


def _dump(out: BaseModel) -> dict[str, Any]:
    return out.model_dump(mode="json")
