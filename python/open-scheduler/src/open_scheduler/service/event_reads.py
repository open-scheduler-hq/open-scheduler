"""Reading the event log (M3 spec §5.3): the events after a seq, each as the reader may see it.

Booking and series events are filtered by what the user was to the subject when the event happened, from the event's
facts, never from the rows as they are now; their private fields leave `data` and `changes` as a read of the record
would leave them out. Each event is decided on its own: what the reader may not see is skipped once, and `last_seq`
says how far the call looked. An event the reader can't show (the host's hook raised, or an older release wrote data
the models can't read any more) is logged and left out the same way. A plugin's own event shows only where the plugin's
check says so (`plugin_events.Audience`).
"""

import logging
from collections.abc import Collection, Mapping, Sequence
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from ..errors import EventsExpired
from ..schemas import BookingOut, EventOut, EventPage, EventTypeOut, QuotaOut, ResourceOut, SeriesOut
from ..storage.models import Event
from . import events
from .context import Context
from .event_facts import asked
from .plugin_events import Audience, of_plugin
from .visibility import Visibility

__all__ = ["Events", "changed_fields", "event_out", "without_active_until", "without_fields"]

_BOOKINGS: dict[str, type[BookingOut] | type[SeriesOut]] = {"booking": BookingOut, "series": SeriesOut}
_SUBJECTS = frozenset({"quota_allowance", "quota_grant"})

Shown = tuple[dict[str, Any], dict[str, Any] | None, str | None]  # data, changes, comment

_log = logging.getLogger(__name__)


class Events:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def types(self) -> Sequence[EventTypeOut]:
        """The log's kinds with their actions, the core's and then the active plugins' (M12 spec §4.7), for any
        signed-in user."""
        return [
            EventTypeOut(kind=kind, actions=[*actions]) for kind, actions in self._ctx.plugins.event_actions.items()
        ]

    def list(self, *, after: int | None = None, limit: int = 100) -> EventPage:
        """`tenant.admin`. Looks at up to `limit` events after `after`, in order, and returns those the user may see,
        as they may see them, with `last_seq`: the last seq it looked at, which the next call passes as `after`. Without
        `after`: no events, and the log's last seq, where a new reader starts. 410 `events.expired` for an `after` below
        what pruning kept, or past the log's last seq (a restored database)."""
        with self._ctx.read() as s:
            self._ctx.authorize("tenant.admin", None)
            if after is None:
                return EventPage(items=[], last_seq=events.position(s, self._ctx.tenant_id)[0])
            rows = list(s.scalars(select(Event).where(Event.seq > after).order_by(Event.seq).limit(limit)))
            # The counter after the events: a prune that commits between the two reads shows in it, so the reader
            # starts again instead of skipping what the prune took (each read sees the latest commits on PostgreSQL).
            last, pruned = events.position(s, self._ctx.tenant_id)
            if after < pruned or after > last:
                raise EventsExpired(
                    f"the log holds the events after {pruned} up to {last}: start again from now",
                    params={"after": after},
                )
            reader = _Reader(self._ctx, Visibility(self._ctx, s), Audience(self._ctx, s))
            items: list[EventOut] = []
            for row in rows:
                try:
                    shown = reader.shown(row)
                except SQLAlchemyError:
                    raise  # the database, not the event: the reader asks again
                except Exception:
                    _log.exception(
                        "the log can't show event %d (%s) of tenant %r: left out",
                        row.seq,
                        row.type,
                        self._ctx.tenant_id,
                    )
                    continue
                if shown is not None:
                    items.append(shown)
            return EventPage(items=items, last_seq=rows[-1].seq if rows else after)


class _Reader:
    def __init__(self, ctx: Context, visibility: Visibility, audience: Audience) -> None:
        self._user_id = ctx.user.id
        self._groups = ctx.user.groups
        self._visibility = visibility
        self._audience = audience

    def shown(self, row: Event) -> EventOut | None:
        """The event as the user may see it, or None."""
        kind = row.subject_kind
        found: Shown | None = (row.data, row.changes, row.comment)
        if kind in _BOOKINGS:
            found = self._booking(row, _BOOKINGS[kind])
        elif kind == "resource":
            found = self._resource(row)
        elif (kind in _SUBJECTS and not self._quota_subject(row)) or (of_plugin(row) and not self._audience.hears(row)):
            found = None
        if found is None:
            return None
        data, changes, comment = found
        if row.type.endswith(".updated") and changes == {}:
            return None  # all that changed is hidden from the reader
        return event_out(row, data, changes, comment)

    def _booking(self, row: Event, model: type[BookingOut] | type[SeriesOut]) -> Shown | None:
        """Shown only if the user may view the subject after the change (before it, for `deleted`); its `changes`
        only if they may view it as it was too. Private fields leave both without `booking.view_private` on each
        state that has some; the comment shows as history comments do."""
        before_facts: Mapping[str, Any] | None = row.facts.get("before")
        after_facts: Mapping[str, Any] | None = row.facts.get("after")
        known = after_facts if after_facts is not None else before_facts
        assert known is not None, f"event {row.seq} has no facts"
        target = model.model_validate(row.data)
        facts = asked(self._user_id, target, known, self._groups)
        visibility = self._visibility
        if not visibility.booking(target, facts=facts):
            return None
        keys_now: list[str] = known["private_keys"]
        hidden: set[str] = set() if visibility.private_fields(target, keys_now, facts=facts) else set(keys_now)
        data = without_fields(row.data, hidden)
        changes = row.changes
        if changes and before_facts is not None and after_facts is not None:
            before = model.model_validate({**row.data, **changes})
            then = asked(self._user_id, before, before_facts, self._groups)
            if not visibility.booking(before, facts=then):
                changes = None  # the reader may not see the subject as it was
            else:
                keys_then: list[str] = before_facts["private_keys"]
                if not visibility.private_fields(before, keys_then, facts=then):
                    hidden = hidden | set(keys_then)
                changes = changed_fields(changes, data, hidden)
        comment = row.comment if row.comment is None or visibility.comments(target, facts=facts) else None
        return data, changes, comment

    def _resource(self, row: Event) -> Shown:
        """Private fields (of the type before and after the change), and a person's `active_until` (of a type that
        holds people), leave `data` and `changes` without `resource.view_private`, asked with the resource as the
        event holds it."""
        keys: list[str] = row.facts.get("private_keys", [])
        people = bool(row.facts.get("people"))
        if (not keys and not people) or self._visibility.resource_fields(
            ResourceOut.model_validate(row.data), keys or ["active_until"]
        ):
            return row.data, row.changes, row.comment
        data = without_fields(row.data, set(keys))
        changes = None if row.changes is None else changed_fields(row.changes, data, set(keys))
        if people:
            data, changes = without_active_until(data, changes)
        return data, changes, row.comment

    def _quota_subject(self, row: Event) -> bool:
        """An allowance's or a grant's event shows only with `quota.view_private` when it told about a private type's
        bookings, else with `quota.view_balance` when its quota kept balances to their own, asked with the quota and the
        user its subject was (M3 spec §4.5, M8 spec §4.5)."""
        known = row.facts
        counted_private, balances_own = bool(known.get("counts_private")), bool(known.get("balances_own"))
        if not (counted_private or balances_own):
            return True
        quota = QuotaOut.model_validate(known["quota"])
        subject: str = row.data["subject"]
        return self._visibility.quota_subject_then(
            quota, subject, known.get("user_id"), counted_private=counted_private, balances_own=balances_own
        )


def event_out(row: Event, data: dict[str, Any], changes: dict[str, Any] | None, comment: str | None) -> EventOut:
    """The event as shown, with what of its `data`, `changes` and `comment` is shown."""
    return EventOut(
        id=row.id,
        seq=row.seq,
        type=row.type,
        occurred_at=row.occurred_at,
        actor=row.actor,
        workspace_id=row.workspace_id,
        subject_kind=row.subject_kind,
        subject_id=row.subject_id,
        data=data,
        changes=changes,
        comment=comment,
        overridden=list(row.overridden),
        write=row.write_id,
        via=row.via,
    )


def without_fields(data: Mapping[str, Any], hidden: Collection[str]) -> dict[str, Any]:
    """`data` without the values of the `hidden` fields."""
    if not hidden or "fields" not in data:
        return dict(data)
    return {**data, "fields": {key: value for key, value in data["fields"].items() if key not in hidden}}


def without_active_until(
    data: dict[str, Any], changes: dict[str, Any] | None
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """A person's resource event without their last day (`active_until`): null in `data`, gone from `changes`."""
    data = {**data, "active_until": None} if "active_until" in data else data
    if changes is not None and "active_until" in changes:
        changes = {key: value for key, value in changes.items() if key != "active_until"}
    return data, changes


def changed_fields(changes: Mapping[str, Any], data: Mapping[str, Any], hidden: Collection[str]) -> dict[str, Any]:
    """`changes` without the `hidden` fields' previous values; `fields` goes when the fields the reader may see didn't
    change."""
    if "fields" not in changes:
        return dict(changes)
    fields = {key: value for key, value in changes["fields"].items() if key not in hidden}
    now = {key: value for key, value in data.get("fields", {}).items() if key not in hidden}
    rest = {key: value for key, value in changes.items() if key != "fields"}
    return rest if fields == now else {**rest, "fields": fields}
