"""What a viewer gets (M3 spec §6.3): the changes of one user's timeline of one workspace, event by event.

For each event, the stream works out how its subject looked to the user before the change and after it, from the
event's data, changes and facts and the host's hook, never from a booking query, and sends the ops that turn the first
into the second. Nothing when they look the same: a viewer learns that a block moved, not that a sick leave was
approved or its note edited. What the ops don't carry, the client loads again (`reload`); `forbidden` and `gone` end
the stream. An event it can't look at (the host's hook raised, or an older release wrote data the models can't read
any more) is logged and ends the stream with `restart`: the client loads the timeline again and goes on after it,
past that event.

The stream's idea of the workspace's tree is read when it opens, and again after each change of the tree's nodes or
of the resources on it, when the client loads the timeline again too.

What the log doesn't tell, such as who is in a group (the host's), or a rule of the host's own, `recheck` asks again:
whether the user may still view the workspace, in the groups they opened it with that the host's `get_user` still
lists. The stream asks it about every minute (`Hub.recheck_every`).

An event's facts are what was true when it happened. While the stream catches up on the log (`Live.changes`), whose
events may be older than what the user may see now, each op that shows a booking goes out only when the booking as
it is now gives the user the same op: of the same version, with the same fields, and another workspace's named as
now; otherwise `reload`. So a booking deleted before the user could view it, one of a type made private since, a field
made private since, an older version of one, or a type's or workspace's name changed since, never comes back from the
log. The events the hub's feed reads as they happen (`Live.look_at`) are
told as they are.
"""

import logging
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from functools import partial
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from ..errors import EventsExpired
from ..hooks import BookingFacts, UserLookup
from ..schemas import (
    BookingOut,
    LiveBookingOp,
    LiveBookingRemovedOp,
    LiveOp,
    LiveOtherOp,
    LiveOtherRemovedOp,
    LivePluginOp,
    LivePrivateOp,
    LivePrivateRemovedOp,
    LiveReloadOp,
    OtherBookingTypeOut,
    OtherWorkspaceOut,
    UserOut,
    WorkspaceOut,
)
from ..storage.models import Booking, Event, Workspace, WorkspaceNode
from ..storage.tenant import OSSession
from . import access, events
from .context import Context, get_or_404
from .convert import booking_out, workspace_out
from .event_facts import asked, of_booking
from .plugin_events import Audience, of_plugin
from .timeline import Place, booking_actions, place
from .users import lookup_user, name_users, people_of
from .visibility import Visibility, private_block, private_block_id

__all__ = ["MAX_BEHIND", "Change", "Ending", "Live", "LiveBatch", "ViewerState"]

Ending = Literal["restart", "forbidden", "gone"]  # `restart`: an event the stream couldn't look at
Change = list[LiveOp] | Ending

_log = logging.getLogger(__name__)

# How many events behind the log's end a viewer may catch up from: one further behind (a laptop waking after hours)
# loads the timeline again, which costs the server less than reading and looking at every event since.
MAX_BEHIND = 1000

_RELOAD_ANYWHERE = frozenset({"booking_type", "calendar", "resource_type"})  # another workspace's types name `others`
_ROLES = frozenset({"role", "role_assignment"})
_QUOTAS = frozenset({"quota", "quota_grant", "quota_allowance"})
_SHOWING = (LiveBookingOp, LivePrivateOp, LiveOtherOp)  # the ops that show a booking, not only its id


@dataclass
class ViewerState:
    """What one user's stream of one workspace knows besides the log: the workspace as last seen; the resources of its
    tree, read when the stream opens and again when the tree changes; the user's role assignments, read when it
    opens and again after an event that changes roles or assignments; whether the users they stand in for were
    looked up, when it opens and again after a change of their substitutions; and the people it has asked the host for
    since its last `recheck`, each once: None for one the host didn't name."""

    workspace: WorkspaceOut
    tree: frozenset[uuid.UUID]
    assignments: access.Assignments | None = None
    stages_prepared: bool = False  # whom the user stands in for was looked up (`Context.prepare_stages`) since a change
    names: dict[str, UserOut | None] = field(default_factory=dict[str, UserOut | None])


@dataclass(frozen=True)
class LiveBatch:
    """What the events a call looked at change for the user: each event that changes something, with its seq and its
    ops, or the ending that stops the stream (then the last item); `last_seq`, the last seq looked at."""

    items: list[tuple[int, Change]]
    last_seq: int


class Live:
    """The changes a workspace's stream sends one user (M3 spec §6): `open` it, then ask for the `changes` after a seq,
    again and again. A host with a transport of its own (a WebSocket, say) can use it as the stream does; the stream
    itself (`SchedulerSession.stream`) also looks at the events its hub's feed read (`look_at`)."""

    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def open(self, workspace_id: uuid.UUID) -> ViewerState:
        """404 for a workspace that doesn't exist; `workspace.view`."""
        self._ctx.prepare_stages()
        with self._ctx.read() as s:
            workspace = workspace_out(get_or_404(s, Workspace, workspace_id))
            self._ctx.authorize("workspace.view", workspace)
            return ViewerState(workspace, _tree(s, workspace_id), self._ctx.known_assignments(s), stages_prepared=True)

    def _prepare(self, viewer: ViewerState) -> None:
        """Look up whom the user stands in for again after a change of their substitutions, before the read: a
        substitute's `approve` on a request asks as the user they stand in for (`Context.prepare_stages`)."""
        if not viewer.stages_prepared:
            self._ctx.prepare_stages()
            viewer.stages_prepared = True

    def changes(self, viewer: ViewerState, after: int, *, limit: int = 100) -> LiveBatch:
        """Looks at up to `limit` events after `after`, in order, and returns what each changes for the user, up to the
        first ending. 410 `events.expired` for an `after` below what pruning kept, past the log's last seq, or more
        than `MAX_BEHIND` events before it."""
        self._prepare(viewer)
        with self._ctx.read() as s:
            rows = list(s.scalars(select(Event).where(Event.seq > after).order_by(Event.seq).limit(limit)))
            last, pruned = events.position(s, self._ctx.tenant_id)  # after the rows, as the log's reader does
            if after < pruned or after > last:
                raise EventsExpired(
                    f"the log holds the events after {pruned} up to {last}: start again from now",
                    params={"after": after},
                )
            if last - after > MAX_BEHIND:
                raise EventsExpired(
                    f"{last - after} events behind, more than {MAX_BEHIND}: start again from now",
                    params={"after": after},
                )
            batch = _look(self._ctx, s, viewer, rows, after, catching_up=True)
        return self._named(viewer, batch)

    def look_at(self, viewer: ViewerState, rows: Sequence[Event], after: int) -> LiveBatch:
        """What events read elsewhere change for the user, as `changes` (the hub's feed read them, once for all its
        streams): `rows` are the events after `after`, in order."""
        self._prepare(viewer)
        with self._ctx.read() as s:
            batch = _look(self._ctx, s, viewer, rows, after)
        return self._named(viewer, batch)

    def _named(self, viewer: ViewerState, batch: LiveBatch) -> LiveBatch:
        """`batch` with the names of the people of the bookings it shows: the client's timeline names only those it was
        read with (M5 spec §12.5). Looked up after the read has given its connection back, as the timeline's are."""
        people = {
            id
            for _, ops in batch.items
            if not isinstance(ops, str)
            for id in people_of(op.booking for op in ops if isinstance(op, LiveBookingOp))
        }
        if not people:
            return batch
        new = people - viewer.names.keys()
        found = name_users(self._ctx.hooks, self._ctx.tenant_id, new)
        viewer.names.update(dict.fromkeys(new))  # who isn't found too, or each of their events would ask again
        viewer.names.update((user.id, user) for user in found)

        def named(op: LiveOp) -> LiveOp:
            if not isinstance(op, LiveBookingOp):
                return op
            users = [user for id in sorted(people_of([op.booking])) if (user := viewer.names.get(id)) is not None]
            return op.model_copy(update={"users": users})

        items: list[tuple[int, Change]] = [
            (seq, ops if isinstance(ops, str) else [named(op) for op in ops]) for seq, ops in batch.items
        ]
        return LiveBatch(items, batch.last_seq)

    def recheck(self, viewer: ViewerState) -> Change | None:
        """Whether the user may still view the workspace, asked again (M3 spec §6.5), with their role assignments read
        again. A check only narrows: of the groups the stream was opened with, it keeps those the host's `get_user`
        still lists, where it has it, and never adds one (a group added, or a newer token's, waits for a reconnect).
        None while they may as before, and `reload` (`group`) when they may with fewer groups, as a role event sends:
        the client loads what it holds again, as the narrower user, and the changes after it look as that user.
        `forbidden` when they may not, or the host no longer knows them; `restart` when `authorize` raised (logged). A
        `get_user` that raises denies nothing: it's logged, and asked again at the next check. For what the log
        doesn't tell, such as a group's members: the stream asks every `Hub.recheck_every` seconds, and a transport of
        a host's own should ask as often. The names are forgotten too, so whoever was renamed, or removed because they
        asked for it, isn't named as before for longer than that."""
        viewer.names.clear()
        ctx = self._ctx
        narrowed = False
        if isinstance(ctx.hooks, UserLookup):
            try:
                found = lookup_user(ctx.hooks, ctx.tenant_id, ctx.user.id)
            except Exception:
                _log.exception("a stream can't look %r up again: it asks again at its next check", ctx.user.id)
                found = ctx.user
            if found is None:
                return "forbidden"
            kept = tuple(group for group in ctx.user.groups if group in found.groups)
            if kept != ctx.user.groups:  # another user to the checks: whom they stand in for is asked again
                ctx = self._ctx = replace(ctx, user=ctx.user.model_copy(update={"groups": kept}))
                viewer.stages_prepared = False
                narrowed = True
        try:
            with ctx.read() as s:
                allowed = ctx.allowed("workspace.view", viewer.workspace)
                viewer.assignments = ctx.known_assignments(s)
        except SQLAlchemyError:
            raise  # the database, not the user: the stream breaks, and the client comes back to the same place
        except Exception:
            _log.exception("a stream can't ask again whether %r may view its workspace: it restarts", ctx.user.id)
            return "restart"
        if not allowed:
            return "forbidden"
        return [LiveReloadOp(op="reload", reason="group")] if narrowed else None

    def last_seq(self) -> int:
        """The log's last seq: a stream opened without `after` goes on from it."""
        with self._ctx.read() as s:
            return events.position(s, self._ctx.tenant_id)[0]


def _look(
    ctx: Context, s: OSSession, viewer: ViewerState, rows: Sequence[Event], after: int, *, catching_up: bool = False
) -> LiveBatch:
    """What each event changes for the user, up to the first ending; `last_seq`: the last seq looked at.
    `catching_up`: the rows come from the log, and a booking shows only as it is now."""
    if viewer.assignments is not None:
        ctx.use_assignments(s, viewer.assignments)  # role events among the rows make it read them again
    current: dict[uuid.UUID, Booking] | None = None
    if catching_up:
        ids = {row.subject_id for row in rows if row.subject_kind == "booking"}
        current = {b.id: b for b in s.scalars(select(Booking).where(Booking.id.in_(ids)))} if ids else {}
    looking = _Looking(ctx, s, viewer, current)
    items: list[tuple[int, Change]] = []
    looked = after
    for row in rows:
        looked = row.seq
        try:
            found = looking.change(row)
        except SQLAlchemyError:
            raise  # the database, not the event: the stream breaks, and the client comes back to the same place
        except Exception:
            _log.exception(
                "a stream can't look at event %d (%s) of tenant %r: its client loads the timeline again",
                row.seq,
                row.type,
                ctx.tenant_id,
            )
            found = "restart"
        if found:
            items.append((row.seq, found))
            if isinstance(found, str):
                break
    viewer.assignments = ctx.known_assignments(s)
    return LiveBatch(items, looked)


class _Looking:
    """One call's look at the events, in one read."""

    def __init__(
        self, ctx: Context, s: OSSession, viewer: ViewerState, current: Mapping[uuid.UUID, Booking] | None = None
    ) -> None:
        self._ctx = ctx
        self._s = s
        self._viewer = viewer
        self._visibility = Visibility(ctx, s)
        self._audience = Audience(ctx, s)
        self._current = current  # while catching up: the events' bookings that still exist, as they are now

    def change(self, row: Event) -> Change | None:
        """What the event changes for the user: ops, an ending, or nothing."""
        kind, viewer = row.subject_kind, self._viewer
        ours = row.workspace_id == viewer.workspace.id
        if kind == "booking":
            return self._booking(row)
        if kind == "workspace":
            return self._workspace(row)
        if kind == "node":
            return self._reload(kind, tree=True) if ours else None
        if kind == "blocked_period":
            return self._reload(kind) if ours else None
        if kind in _QUOTAS:  # what balances read; the reason names no quota or subject
            return self._reload("quota") if ours else None
        if kind in _RELOAD_ANYWHERE:
            return self._reload(kind)
        if kind == "resource" and row.subject_id in viewer.tree:
            return self._reload(kind, tree=row.type == "resource.deleted")  # its nodes went with it
        if kind == "resource" and "user_id" in (row.changes or {}):
            return self._reload(kind)  # whose resource it is changes who's in its bookings
        if kind == "approval_substitute":  # who may approve what changed for its two people (decision 15)
            people = {(row.data or {}).get("user_id"), (row.data or {}).get("substitute_id")}
            if self._ctx.user.id not in people:
                return None
            self._viewer.stages_prepared = False  # looked up again before the next look
            return self._reload(kind)
        if kind in _ROLES:
            self._ctx.forget_assignments(self._s)
            if not self._ctx.allowed("workspace.view", viewer.workspace):
                return "forbidden"
            return self._reload(kind)
        if of_plugin(row):
            return self._plugin(row) if ours else None
        return None  # series (their occurrences' events carry them), other workspaces' trees and quotas, …

    def _plugin(self, row: Event) -> list[LiveOp]:
        """A plugin's own event (M12 spec §4.7), if its kind's check lets the user hear of it. It's asked now, even
        while catching up, so an event from before they lost sight of its subject doesn't show either."""
        if not self._audience.hears(row):
            return []
        return [LivePluginOp(op="plugin", type=row.type, subject_id=row.subject_id, data=row.data)]

    def _workspace(self, row: Event) -> Change | None:
        viewer = self._viewer
        if row.type == "workspace.reminded":
            return None  # a plugin's reminder changes nothing
        if row.subject_id == viewer.workspace.id:
            if row.type == "workspace.deleted":
                return "gone"
            viewer.workspace = WorkspaceOut.model_validate(row.data)
            return self._reload("workspace")
        if row.type == "workspace.deleted" or "name" in (row.changes or {}):
            return self._reload("workspace")  # its bookings went with it, without events; or `others` name it
        return None

    def _reload(self, reason: str, *, tree: bool = False) -> list[LiveOp]:
        """The client loads the timeline again; when `tree` changed, the stream reads it again too."""
        if tree:
            self._viewer.tree = _tree(self._s, self._viewer.workspace.id)
        return [LiveReloadOp(op="reload", reason=reason)]

    def _booking(self, row: Event) -> list[LiveOp]:
        """The ops that move the booking from where the user saw it before the change to where they see it after:
        the list it left, then the list it joined (M3 spec §6.3)."""
        known_before: Mapping[str, Any] | None = row.facts.get("before")
        known_after: Mapping[str, Any] | None = row.facts.get("after")
        before = after = None
        if row.type == "booking.deleted":
            before = BookingOut.model_validate(row.data)
        else:
            after = BookingOut.model_validate(row.data)
            if row.type != "booking.created":
                before = BookingOut.model_validate({**row.data, **(row.changes or {})})
        was, now = self._place(before, known_before), self._place(after, known_after)
        ops: list[LiveOp] = []
        if was == "bookings" and now != "bookings":
            ops.append(LiveBookingRemovedOp(op="booking_removed", id=row.subject_id))
        if was == "private_bookings" and now != "private_bookings":
            ops.append(LivePrivateRemovedOp(op="private_removed", id=private_block_id(row.subject_id)))
        if was == "others" and now != "others":
            ops.append(LiveOtherRemovedOp(op="other_removed", id=row.subject_id))
        if after is not None and known_after is not None and (shown := self._shown(after, known_after, now)):
            unchanged = (
                isinstance(shown, LivePrivateOp)
                and was == "private_bookings"
                and before is not None
                and known_before is not None
                and shown.block == private_block(before, known_before["label"])
            )
            if not unchanged:
                ops.append(shown)
        if self._share(before, was) != self._share(after, now):
            ops.append(LiveReloadOp(op="reload", reason="busy"))  # the tree's busy load changed: the client sums it
        if self._current is not None:
            return self._as_now(row.subject_id, ops)
        return ops

    def _shown(self, booking: BookingOut, known: Mapping[str, Any], placed: Place | None) -> LiveOp | None:
        """The op that puts the booking where the user sees it (`placed`), with the event's facts (`known`); None
        where it isn't shown."""
        facts = asked(self._ctx.user.id, booking, known, self._ctx.user.groups)
        if placed == "bookings":
            keys: list[str] = known["private_keys"]
            sees = self._visibility.private_fields(booking, keys, facts=facts)
            shown = self._redacted(booking, known, facts, sees=sees)
            allowed = booking_actions(self._ctx, shown, facts=facts, view_private=bool(keys) and sees, substitute=True)
            return LiveBookingOp(op="booking", booking=shown, allowed=allowed)
        if placed == "private_bookings":
            return LivePrivateOp(op="private", block=private_block(booking, known["label"]))
        if placed == "others":
            return self._other(booking, known, facts)
        return None

    def _as_now(self, id: uuid.UUID, ops: list[LiveOp]) -> list[LiveOp]:
        """While catching up: `ops` with each op that shows the booking kept only when it still holds (`_holds`) for
        the booking as it is now, with its facts now; otherwise the client loads the timeline again."""
        if not any(isinstance(op, _SHOWING) for op in ops):
            return ops
        stored = self._current.get(id) if self._current is not None else None
        now: LiveOp | None = None
        if stored is not None:
            booking, known = booking_out(stored), of_booking(self._s, stored)
            now = self._shown(booking, known, self._place(booking, known))
        kept = [op for op in ops if not isinstance(op, _SHOWING) or _holds(op, now)]
        if len(kept) < len(ops):
            kept.append(LiveReloadOp(op="reload", reason="booking"))
        return kept

    def _place(self, booking: BookingOut | None, known: Mapping[str, Any] | None) -> Place | None:
        """Where the user saw (or sees) the booking, with the event's facts."""
        if booking is None or known is None:
            return None
        facts = asked(self._ctx.user.id, booking, known, self._ctx.user.groups)
        viewable = partial(self._visibility.booking, booking, facts=facts)
        return place(self._viewer.workspace.id, self._viewer.tree, booking, known["blocks"], viewable)

    def _redacted(
        self, booking: BookingOut, known: Mapping[str, Any], facts: BookingFacts, *, sees: bool | None = None
    ) -> BookingOut:
        """The booking without the private fields the user may not see (M3 spec §4.6); `sees`, when the caller has
        asked already."""
        keys: list[str] = known["private_keys"]
        if sees if sees is not None else self._visibility.private_fields(booking, keys, facts=facts):
            return booking
        return booking.model_copy(update={"fields": {k: v for k, v in booking.fields.items() if k not in keys}})

    def _other(self, booking: BookingOut, known: Mapping[str, Any], facts: BookingFacts) -> LiveOtherOp:
        """Another workspace's booking, with its type and workspace as the timeline names them."""
        return LiveOtherOp(
            op="other",
            booking=self._redacted(booking, known, facts),
            booking_type=OtherBookingTypeOut(
                id=booking.booking_type_id,
                workspace_id=booking.workspace_id,
                name=known["type_name"],
                color=known["type_color"],
            ),
            workspace=OtherWorkspaceOut(id=booking.workspace_id, name=known["workspace_name"]),
        )

    def _share(self, booking: BookingOut | None, placed: Place | None) -> object:
        """Another workspace's booking's load on the tree, as `busy` sums it: its times and what it takes of each
        resource of the tree; None when it isn't part of `busy`."""
        if booking is None or placed != "busy":
            return None
        tree = self._viewer.tree
        taken = sorted(((a.resource_id, a.amount) for a in booking.resources if a.resource_id in tree), key=_first)
        return (booking.start, booking.end, taken)


def _holds(op: LiveOp, now: LiveOp | None) -> bool:
    """Whether an op built from an event shows nothing the booking as it is now (`now`, the op it gives the user)
    doesn't: the same list, the same version of the booking, the same fields after redaction, the same private block;
    for another workspace's booking, its type and workspace named as they are now (a name changed since isn't the
    booking's version). Properties a later release added, which an older event reads with their defaults, and what
    the user may do with it, don't count: they tell nothing a timeline read now wouldn't."""
    if isinstance(op, LivePrivateOp):
        return isinstance(now, LivePrivateOp) and op.block == now.block
    if isinstance(op, LiveBookingOp) and isinstance(now, LiveBookingOp):
        return (op.booking.version, op.booking.fields) == (now.booking.version, now.booking.fields)
    if isinstance(op, LiveOtherOp) and isinstance(now, LiveOtherOp):
        shown = (op.booking.version, op.booking.fields, op.booking_type, op.workspace)
        return shown == (now.booking.version, now.booking.fields, now.booking_type, now.workspace)
    return False


def _first(pair: tuple[uuid.UUID, object]) -> uuid.UUID:
    return pair[0]


def _tree(s: OSSession, workspace_id: uuid.UUID) -> frozenset[uuid.UUID]:
    """The resources of the workspace's tree."""
    found = select(WorkspaceNode.resource_id).where(WorkspaceNode.workspace_id == workspace_id)
    return frozenset(id for id in s.scalars(found) if id is not None)
