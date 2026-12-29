"""A feed's fetch (M4 spec §12.4, §12.5): the public route that finds a feed by the secret in its address and reads it
as its owner, as the host knows them now. Its events are each workspace's bookings as the owner's timeline shows them
(`bookings` and `private_bookings`): busy/free unless the feed asks for details, and private data left home unless the
server lets it out and the owner may see it in that workspace."""

import hashlib
import logging
import sqlite3
import uuid
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request, Response
from sqlalchemy import select, update
from sqlalchemy.exc import SQLAlchemyError

from ..errors import Forbidden, NotFound
from ..hooks import User
from ..plugins import Public, Session, private_block_id, public_router
from ..schemas import AllocationOut, BookingOut, BookingTypeOut, FieldDef, ResourceOut, TimelineOut, WorkspaceOut
from ..storage import NOTE_WAIT, database_busy
from .csv_exports import field_value
from .csv_format import CsvOptions, cell_text
from .ics_feeds import FEED_ROUTE, STATUSES, FeedOut, IcsFeed, IcsSecret, IcsSettings, feed_out, hashed
from .ics_format import IcsEvent, calendar
from .ics_texts import Words, words

__all__ = ["CACHE_CONTROL", "MEDIA_TYPE", "RECORD_EVERY", "feed_events", "fetch_routes"]

MEDIA_TYPE = "text/calendar; charset=utf-8"
CACHE_CONTROL = "private, max-age=300"
RECORD_EVERY = timedelta(hours=1)  # how often a fetch writes `last_fetched_at`
WHOLE_DAYS = ("day", "half_day")  # granularities whose bookings from midnight to midnight are whole days
_NOT_FOUND = "Feed not found"
_log = logging.getLogger(__name__)
_TEXT = CsvOptions(guard=False)  # a field's value as text: labels, no formula guard
_CALENDAR: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "The feed: an iCalendar file (RFC 5545). `HEAD` answers its headers alone.",
        "content": {"text/calendar": {"schema": {"type": "string"}}},
    },
    304: {"description": "Not modified: `If-None-Match` names the feed's `ETag`."},
}


def fetch_routes(settings: IcsSettings) -> APIRouter:
    """The public route (§12.3): `GET` and `HEAD` of a feed's address."""
    public = public_router()

    @public.get(
        "/f/{secret}.ics", name=FEED_ROUTE, operation_id=FEED_ROUTE, response_class=Response, responses=_CALENDAR
    )
    @public.head(
        "/f/{secret}.ics",
        name=f"{FEED_ROUTE}_head",
        operation_id=f"{FEED_ROUTE}_head",
        response_class=Response,
        responses=_CALENDAR,
    )
    def fetch(secret: str, request: Request, scheduler: Public) -> Response:
        """A feed, by the secret in its address (§12.4), as its owner may see the timelines now; no sign-in. 404, the
        same answer, for a wrong secret, a rotated or deleted feed, and an owner the host no longer knows. A tag of
        the feed in `If-None-Match` gets 304."""
        tenant_id, feed_id, owner = _owner(scheduler, secret)
        now = scheduler.clock().astimezone(UTC)
        with scheduler.session(tenant_id, owner) as session:
            feed = _feed(session, feed_id)
            body = calendar(feed.name, feed_events(session, feed, settings, now))
            if feed.last_fetched_at is None or now - feed.last_fetched_at >= RECORD_EVERY:
                _record_fetch(session, feed.id, now)
        etag = f'"{hashlib.sha256(body).hexdigest()[:32]}"'
        headers = {"ETag": etag, "Cache-Control": CACHE_CONTROL, "X-Content-Type-Options": "nosniff"}
        if _matches(request.headers.getlist("if-none-match"), etag):
            return Response(status_code=304, headers=headers)
        return Response(body, media_type=MEDIA_TYPE, headers=headers)  # to `HEAD` too: the server sends no body

    return public


def _record_fetch(session: Session, feed_id: uuid.UUID, now: datetime) -> None:
    """Writes the feed's `last_fetched_at`. It's bookkeeping: when the database won't take it (a read-only replica),
    that is logged and the feed still served; while another write holds SQLite's one write lock for longer than a
    moment, such as a large import, a later fetch writes it."""
    try:
        with session.write(wait=NOTE_WAIT) as s:  # not a change of the feed: `updated_at` stays
            s.execute(
                update(IcsFeed).where(IcsFeed.id == feed_id).values(last_fetched_at=now, updated_at=IcsFeed.updated_at)
            )
    except (SQLAlchemyError, sqlite3.OperationalError) as error:  # the driver's own, where a write begins
        level = logging.DEBUG if database_busy(error) else logging.WARNING
        _log.log(level, "the last_fetched_at of feed %s isn't recorded: %s", feed_id, error)


def _owner(scheduler: Public, secret: str) -> tuple[str, uuid.UUID, User]:
    """The tenant and feed the secret reads, and its owner as the host knows them now; else 404."""
    with scheduler.system_read() as s:
        row = s.scalar(select(IcsSecret).where(IcsSecret.hash == hashed(secret)))
        found = None if row is None else (row.tenant_id, row.feed_id, row.owner)
    owner = None if found is None else scheduler.get_user(found[0], found[2])
    if found is None or owner is None:
        raise NotFound(_NOT_FOUND)
    return found[0], found[1], owner


def _feed(session: Session, feed_id: uuid.UUID) -> FeedOut:
    with session.read() as s:
        row = s.scalar(select(IcsFeed).where(IcsFeed.id == feed_id))
        if row is None:  # deleted since its secret was read
            raise NotFound(_NOT_FOUND)
        return feed_out(row)


def _matches(values: Iterable[str], etag: str) -> bool:
    """Whether `If-None-Match` names the tag, compared weakly (RFC 9110 §13.1.2), or is `*`."""
    tags = (part.strip() for value in values for part in value.split(","))
    return any(tag == "*" or tag.removeprefix("W/") == etag for tag in tags)


def feed_events(session: Session, feed: FeedOut, settings: IcsSettings, now: datetime) -> list[IcsEvent]:
    """The feed's events as its owner (`session`'s user) may see them at `now`: each workspace's bookings over the
    window the settings give, as the feed chooses them; at most `max_events`, those whose start is nearest to now, in
    order of start. A workspace that is gone, or no longer the owner's to view, is left out."""
    start, end = now - timedelta(days=settings.past_days), now + timedelta(days=settings.future_days)
    text = words(feed.locale)
    found: list[tuple[datetime, IcsEvent]] = []
    for workspace_id in feed.workspace_ids or list(_viewable(session)):
        try:
            timeline = session.timeline(workspace_id, start=start, end=end)
        except (NotFound, Forbidden):
            continue
        private = (
            feed.include_private
            and settings.allow_private
            and _may(session, "workspace.view_private", timeline.workspace)
        )
        found.extend(_Workspace(session, timeline, feed, private=private, text=text).events())
    nearest = sorted(found, key=lambda item: (abs(item[0] - now), item[0], item[1].uid))[: settings.max_events]
    return [event for _, event in sorted(nearest, key=lambda item: (item[0], item[1].uid))]


def _viewable(session: Session) -> Iterator[uuid.UUID]:
    """The workspaces the owner may view now."""
    cursor: str | None = None
    while True:
        page = session.workspaces.list(limit=1000, cursor=cursor)
        yield from (workspace.id for workspace in page.items)
        if page.next_cursor is None:
            return
        cursor = page.next_cursor


def _may(session: Session, action: str, workspace: WorkspaceOut) -> bool:
    try:
        session.authorize(action, workspace)
    except Forbidden:
        return False
    return True


class _Workspace:
    """One workspace's events (§12.5), from the owner's timeline of it. `private`: whether private data may leave
    in this feed: the feed asks for it, the server allows it, and the owner may see it here."""

    def __init__(self, session: Session, timeline: TimelineOut, feed: FeedOut, *, private: bool, text: Words) -> None:
        self._session = session
        self._timeline = timeline
        self._feed = feed
        self._private = private
        self._text = text
        self._zone = ZoneInfo(timeline.workspace.time_zone)
        self._types = {kind.id: kind for kind in timeline.booking_types}
        self._people = {kind.id for kind in timeline.resource_types if kind.people}
        self._resources: dict[uuid.UUID, ResourceOut | None] = {r.id: r for r in timeline.resources}

    def events(self) -> Iterator[tuple[datetime, IcsEvent]]:
        """`(start, event)` of each booking the feed chooses: by what the owner may see of it."""
        feed = self._feed
        kinds = set(feed.booking_type_ids)
        for booking in self._timeline.bookings:
            kind = self._types[booking.booking_type_id]
            if not self._theirs(booking):
                continue
            if not self._chosen(booking.resources) or (kinds and booking.booking_type_id not in kinds):
                continue
            if booking.status not in feed.statuses:
                continue
            if kind.privacy == "private" and not self._private and self._feed.details:
                # It stays home: its private block, with the stamp and version the owner may know of it. Busy only, it
                # is written as any booking the owner may view, so that nothing in it tells its type.
                block = self._block(private_block_id(booking.id), booking.start, booking.end, kind.private_label)
                yield booking.start, replace(block, stamp=booking.updated_at, sequence=booking.version)
            else:
                yield booking.start, self._booking(booking, kind)
        if kinds or set(feed.statuses) != set(STATUSES):
            return  # a block's type and status aren't the owner's to know: it matches no filter by them
        for block in self._timeline.private_bookings:
            if ((feed.mine or feed.for_me) and not self._on_rows(block.resources)) or not self._chosen(block.resources):
                continue
            yield block.start, self._block(block.id, block.start, block.end, block.label)

    def _resource(self, resource_id: uuid.UUID) -> ResourceOut | None:
        """A resource of the tree, or one a booking keeps after it left the tree (None: gone, or not the owner's to
        see)."""
        if resource_id not in self._resources:
            try:
                self._resources[resource_id] = self._session.resources.get(resource_id)
            except (NotFound, Forbidden):
                self._resources[resource_id] = None
        return self._resources[resource_id]

    def _theirs(self, booking: BookingOut) -> bool:
        """Whether the booking is as much the owner's as the feed asks: with `for_me` on their row or their own (M3
        spec §2.3: for them, and on no other person's row), with `mine` one they're involved in, else any."""
        owner = self._session.user.id
        if self._feed.for_me:
            own = booking.booked_for == owner and not any(map(self._someone, booking.resources))
            return own or self._on_rows(booking.resources)
        if self._feed.mine:
            return owner in (booking.created_by, booking.booked_for) or self._on_rows(booking.resources)
        return True

    def _someone(self, allocation: AllocationOut) -> bool:
        """Whether the resource is a person, with an account or without."""
        resource = self._resource(allocation.resource_id)
        return resource is not None and (resource.user_id is not None or resource.resource_type_id in self._people)

    def _on_rows(self, allocations: Sequence[AllocationOut]) -> bool:
        """Whether one of the resources is the owner (M3 spec §2.3: on their row)."""
        owner = self._session.user.id
        return any((r := self._resource(a.resource_id)) is not None and r.user_id == owner for a in allocations)

    def _chosen(self, allocations: Sequence[AllocationOut]) -> bool:
        wanted = self._feed.resource_ids
        return not wanted or any(a.resource_id in wanted for a in allocations)

    def _span(self, start: datetime, end: datetime, *, whole_days: bool) -> tuple[date | datetime, date | datetime]:
        """Dates (the end exclusive) when `whole_days` and both ends are midnights in the workspace's zone; else the
        times."""
        if whole_days:
            first, last = start.astimezone(self._zone), end.astimezone(self._zone)
            if first.time() == time(0) and last.time() == time(0):
                return first.date(), last.date()
        return start, end

    def _booking(self, booking: BookingOut, kind: BookingTypeOut) -> IcsEvent:
        start, end = self._span(booking.start, booking.end, whole_days=kind.granularity in WHOLE_DAYS)
        event = IcsEvent(
            uid=f"{booking.id}@open-scheduler",
            stamp=booking.updated_at,
            sequence=booking.version,
            start=start,
            end=end,
            status="TENTATIVE" if booking.status == "requested" or booking.tentative else "CONFIRMED",
            summary=self._text.busy,
        )
        if not self._feed.details:
            return event
        names = [r.name for a in booking.resources if (r := self._resource(a.resource_id)) is not None]
        lines = [booking.description] if booking.description else []
        for definition in kind.field_defs:
            value = None if definition.private and not self._private else booking.fields.get(definition.key)
            shown = self._value(value, definition)
            if shown is not None:
                lines.append(f"{definition.label}: {shown}")
        return replace(
            event,
            summary=f"{kind.name}: {', '.join(names)}" if names else kind.name,
            description="\n".join(lines) or None,
            categories=kind.name,
        )

    def _block(self, block_id: uuid.UUID, start: datetime, end: datetime, label: str) -> IcsEvent:
        """A private block (M3 spec §4.7): when, and its label with details. One the owner may not view has no
        `updated_at` or version they may know: stamped with its start and sequence 0, it tells nothing new (a booking
        of a private type they may view gets its own); whole days when both ends are midnights, its type being
        unknown."""
        first, last = self._span(start, end, whole_days=True)
        summary = (label or self._text.private) if self._feed.details else self._text.busy
        return IcsEvent(
            uid=f"{block_id}@open-scheduler",
            stamp=start,
            sequence=0,
            start=first,
            end=last,
            status=None,
            summary=summary,
        )

    def _value(self, value: Any, definition: FieldDef) -> str | None:
        """A field's value as text: a select's label, yes or no, a number with the language's decimal mark."""
        cell = field_value(value, definition, _TEXT)
        if isinstance(cell, bool):
            return self._text.yes if cell else self._text.no
        return cell_text(cell, replace(_TEXT, decimal=self._text.decimal)) or None
