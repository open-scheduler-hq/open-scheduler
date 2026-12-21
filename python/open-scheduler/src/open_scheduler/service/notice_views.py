"""What a notice's recipient may see of it now (M7 spec §2.5), for its deliveries and the inbox alike.

A notice stores ids. Each reading takes the subject as the recipient, at one of three levels: `full`, the booking or
series as its `GET` gives it to them, redacted; `private`, its private block, when they may view the workspace but not
it; `ids`, when it's gone or they may no longer view the workspace. Everything else is cut to the level: the type's
name and the kind's own values only at `full`, the comment only where the API shows comments (`Visibility.comments`),
and the workspace's and the actor's names only to those who may view the workspace.

**A deletion's notice** can't read its subject, and nobody can be asked about it any more. So what it may say is kept
per recipient when it's made (`Deleted`), for recipients who could see the booking as it was deleted: its type and its
times, or of a private type its private label and its times. Its level is `ids` all the same, and its texts say them
only to a recipient who may still view the workspace."""

import logging
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
from functools import partial
from typing import TYPE_CHECKING, Any, Literal

from sqlalchemy import select

from .. import i18n
from ..engine import ACTIVE_STATUSES
from ..hooks import SYSTEM_USER_ID, User, UserLookup, reserved_user_id
from ..plugins.declarations import RenderedTexts, notice_text_key
from ..schemas import BookingOut, PrivateBookingOut, SeriesOut
from ..storage.models import Booking, BookingSeries, BookingType, Notice, NoticeRecipient, Workspace
from ..storage.tenant import OSSession
from .context import Context, field_defs
from .convert import booking_out, series_out, workspace_out
from .users import lookup_user
from .visibility import Visibility, private_block_id

_log = logging.getLogger(__name__)
_ACTIVE = tuple(sorted(status.value for status in ACTIVE_STATUSES))

if TYPE_CHECKING:
    from . import Scheduler

__all__ = [
    "LIBRARY_NAME",
    "Deleted",
    "NoticeRef",
    "Seen",
    "deleted_subject",
    "notice_ref",
    "read_notice",
    "seen",
    "user_context",
]

_USER_VALUES = frozenset({"on_behalf_of"})
"""The core's values that hold a user id: read out by display name."""
_UNKNOWN_KIND = "notice.unknown"  # the core's texts for a kind whose plugin is gone
_WHOLE_DAYS = frozenset({"day", "half_day"})  # types whose notices show times in the workspace's zone, or whole days

LIBRARY_NAME = "Open Scheduler"
"""The actor's name when the library did it (a job, a plugin)."""

Level = Literal["full", "private", "ids"]


@dataclass(frozen=True)
class Deleted:
    """What a deletion's notice tells a recipient of what was deleted, as their row keeps it: its type's id and name (a
    private type's private label, which may be empty, never its name), its times, and whether they're written as
    days."""

    type_id: uuid.UUID
    type: str
    start: datetime
    end: datetime
    whole_days: bool

    def stored(self) -> dict[str, object]:
        return {
            "type_id": str(self.type_id),
            "type": self.type,
            "start": self.start.isoformat(),
            "end": self.end.isoformat(),
            "whole_days": self.whole_days,
        }

    @classmethod
    def read(cls, kept: Mapping[str, Any]) -> "Deleted":
        return cls(
            type_id=uuid.UUID(kept["type_id"]),
            type=kept["type"],
            start=datetime.fromisoformat(kept["start"]),
            end=datetime.fromisoformat(kept["end"]),
            whole_days=kept["whole_days"],
        )


def deleted_subject(s: OSSession, target: BookingOut | SeriesOut, known: Mapping[str, Any]) -> Deleted:
    """What the notice of `target`'s deletion keeps for those who could see it, from its event's facts then (`known`).
    Nothing else of it: no description, field, resource or person."""
    kind = s.get(BookingType, target.booking_type_id)
    return Deleted(
        type_id=target.booking_type_id,
        type=known["label"] if known["privacy"] == "private" else known["type_name"],
        start=target.start,
        end=target.end,
        whole_days=kind is not None and kind.granularity in _WHOLE_DAYS,
    )


@dataclass(frozen=True)
class NoticeRef:
    """A stored notice, read out of its session, with what its recipient's row keeps of a deleted subject."""

    id: uuid.UUID
    kind: str
    workspace_id: uuid.UUID | None
    subject_kind: str
    subject_id: uuid.UUID
    actor: str
    comment: str | None
    values: Mapping[str, str]
    created_at: datetime
    deleted: Deleted | None = None


def notice_ref(row: Notice, deleted: Mapping[str, Any] | None = None) -> NoticeRef:
    """The notice, with `deleted` as its recipient's row keeps it."""
    return NoticeRef(
        id=row.id,
        kind=row.kind,
        workspace_id=row.workspace_id,
        subject_kind=row.subject_kind,
        subject_id=row.subject_id,
        actor=row.actor,
        comment=row.comment,
        values={str(k): str(v) for k, v in (row.values or {}).items()},
        created_at=row.created_at,
        deleted=Deleted.read(deleted) if deleted else None,
    )


def read_notice(s: OSSession, id: uuid.UUID, user_id: str) -> NoticeRef | None:
    """The notice as `user_id`'s; None when it's gone, or they aren't among its recipients (any more)."""
    row = s.scalar(select(Notice).where(Notice.id == id))
    theirs = s.scalar(
        select(NoticeRecipient).where(NoticeRecipient.notice_id == id, NoticeRecipient.user_id == user_id)
    )
    return notice_ref(row, theirs.deleted) if row is not None and theirs is not None else None


@dataclass(frozen=True)
class Seen:
    """A notice as one recipient may see it now."""

    level: Level
    subject: BookingOut | SeriesOut | PrivateBookingOut | None
    workspace_id: uuid.UUID | None
    workspace_name: str | None
    actor_name: str | None
    comment: str | None
    texts: Callable[[str, str | None], RenderedTexts]


def user_context(scheduler: "Scheduler", tenant: str, user: User) -> Context:
    """A context of `user` in `tenant` with the scheduler's hooks: how a delivery reads as its recipient."""
    return Context(scheduler.db, tenant, user, scheduler.hooks, scheduler.plugins, scheduler.clock)


def seen(ctx: Context, notice: NoticeRef, names: dict[str, str] | None = None) -> Seen:
    """Read the notice's subject as the context's user, through its hooks, and cut what it holds to their level.
    `names`: the actors' names looked up so far, filled as it goes."""
    from ..notices.texts import render  # the notices package imports the plugins, which import the services

    level: Level = "ids"
    subject: BookingOut | SeriesOut | PrivateBookingOut | None = None
    type_name: str | None = None
    comment: str | None = None
    with ctx.read() as s:
        workspace = s.get(Workspace, notice.workspace_id) if notice.workspace_id is not None else None
        workspace_name = workspace.name if workspace is not None else None
        sees_workspace = workspace is not None and ctx.allowed("workspace.view", workspace_out(workspace))
        about_workspace = notice.subject_kind == "workspace"  # M10 spec §3.12: it has no subject of its own to show
        model = Booking if notice.subject_kind == "booking" else BookingSeries
        row: Any = None if about_workspace else s.get(model, notice.subject_id)
        if about_workspace and sees_workspace:
            level = "full"
        home = workspace.time_zone if workspace is not None else "UTC"
        whole_days = row is not None and row.booking_type.granularity in _WHOLE_DAYS
        if row is not None and sees_workspace:
            defs = field_defs(row.booking_type.field_defs)
            shown: BookingOut | SeriesOut = booking_out(row, defs) if model is Booking else series_out(row, defs)
            visibility = Visibility(ctx, s)
            if visibility.booking(shown):
                level, subject, type_name = "full", visibility.redacted(shown, defs), row.booking_type.name
                if notice.comment and visibility.comments(shown):
                    comment = notice.comment
            elif (block := _private_block(s, row, defs)) is not None:
                level, subject = "private", block
        when = (subject.start, subject.end) if subject is not None else None
        if row is None and sees_workspace and notice.deleted is not None:
            gone = notice.deleted
            when, whole_days = (gone.start, gone.end), gone.whole_days
            kind = s.get(BookingType, gone.type_id)  # made private since: its name is hidden from now on
            type_name = kind.private_label if kind is not None and kind.privacy == "private" else gone.type
    actor_name = None
    if sees_workspace:
        found = names if names is not None else {}
        if notice.actor not in found:
            found[notice.actor] = _actor_name(ctx.hooks, ctx.tenant_id, notice.actor)
        actor_name = found[notice.actor]
    if not sees_workspace:
        workspace_name = None
    values: dict[str, str] = dict(notice.values) if level == "full" else {}
    declared = ctx.plugins.notice_kinds.get(notice.kind)
    users = _USER_VALUES | set(declared.user_values if declared is not None else ())
    for key in users & values.keys():  # a user id the kind's texts show by name, as the actor's
        found = names if names is not None else {}
        if values[key] not in found:
            found[values[key]] = _actor_name(ctx.hooks, ctx.tenant_id, values[key])
        values[key] = found[values[key]]
    values.update(actor=actor_name or "", workspace=workspace_name or "", type=type_name or "", comment=comment or "")
    plugin = ctx.plugins.notice_kind_plugins.get(notice.kind)
    if plugin is not None:
        messages, key = ctx.plugins.messages.get(plugin, {}), notice_text_key(plugin, notice.kind)
    else:  # the kind's plugin was removed: the core's general texts (`notice.unknown.*`), not an empty title
        messages, key = {locale: i18n.messages(locale) for locale in i18n.LOCALES}, _UNKNOWN_KIND
    if sees_workspace and workspace is not None and workspace.product is not None:
        messages, key = _product_texts(ctx, workspace.product, notice.kind, messages, key)
    dates = declared.date_values if declared is not None else ()
    texts = partial(render, key, messages, values, when, home_zone=home, whole_days=whole_days, dates=dates)
    return Seen(level, subject, notice.workspace_id, workspace_name, actor_name, comment, texts)


def _product_texts(
    ctx: Context, product: str, kind: str, messages: Mapping[str, Mapping[str, str]], key: str
) -> tuple[Mapping[str, Mapping[str, str]], str]:
    """The texts of a booking's notice in a product's workspace (M10 spec §3.12): the product's for the kind, when its
    plugin is active and gives them; its title alone keeps the generic lines. Each locale the product leaves out
    takes the product's English."""
    own = ctx.plugins.product_notice_texts.get(product, {}).get(kind)
    if own is None:
        return messages, key
    theirs = ctx.plugins.messages.get(ctx.plugins.product_plugins[product], {})
    english = theirs.get("en", {})
    if f"{own}.line.1" in english:
        merged = {locale: {**english, **texts} for locale, texts in theirs.items()}
        return {**{locale: english for locale in messages}, **merged}, own
    title = f"{key}.title"
    retitled: dict[str, dict[str, str]] = {}
    for locale in {*messages, *theirs}:
        texts = dict(messages.get(locale, {}))
        texts[title] = theirs.get(locale, {}).get(f"{own}.title") or english[f"{own}.title"]
        retitled[locale] = texts
    return retitled, key


def _private_block(s: OSSession, row: Booking | BookingSeries, defs: Any) -> PrivateBookingOut | None:
    """What the timeline's `private_bookings` shows of the subject (M3 spec §4.7): an active booking's block; for a
    series, its first active occurrence's; else nothing, and the notice drops to ids."""
    booking: Booking | None
    if isinstance(row, BookingSeries):
        first = (
            select(Booking)
            .where(Booking.series_id == row.id, Booking.status.in_(_ACTIVE))
            .order_by(Booking.start_at, Booking.id)
            .limit(1)
        )
        booking = s.scalar(first)
    else:
        booking = row if row.status in _ACTIVE else None
    if booking is None:
        return None
    shown = booking_out(booking, defs)
    return PrivateBookingOut(
        id=private_block_id(shown.id),
        resources=shown.resources,
        start=shown.start,
        end=shown.end,
        label=booking.booking_type.private_label,
    )


def _actor_name(hooks: object | None, tenant: str, actor: str) -> str:
    """The actor's display name: the library's for its own ids, the host's for its users, else the id. Best effort:
    hooks without `get_user`, or a lookup that raises, name them by id (logged), since a name never fails a notice."""
    if actor == SYSTEM_USER_ID or reserved_user_id(actor):
        return LIBRARY_NAME
    if hooks is not None and not isinstance(hooks, UserLookup):
        return actor
    try:
        user = lookup_user(hooks, tenant, actor)
    except Exception:
        _log.warning("could not look up the name of user %r of tenant %r for a notice", actor, tenant, exc_info=True)
        return actor
    return (user.display_name or actor) if user is not None else actor
