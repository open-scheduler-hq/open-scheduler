"""Items out of service (M10 spec §6.2): a confirmed booking of the type Maintenance, saved over the bookings it
overlaps, which stay for the desk to sort out. Without an end it lasts ten years: until reopened."""

import base64
import binascii
import json
import uuid
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from itertools import pairwise
from typing import Annotated, Final

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import NotFound, SchedulerError, ValidationFailed
from open_scheduler.plugins import RefusalCheck, RuleCheck, RuleViolation
from open_scheduler.schemas import AllocationIn, BookingIn, BookingOut, BookingPatch, UtcDateTime
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Booking, BookingResource

from .categories import item_of, maintenance_type

__all__ = [
    "MAX_OUTAGES",
    "OutageIn",
    "OutageOut",
    "OutagePage",
    "check_desk_only",
    "list_outages",
    "refused_desk_only",
    "reopen",
    "take_out",
]

UNTIL_REOPENED: Final = timedelta(days=3653)
"""Ten years: how long an item without an end stays out."""
SHOWN: Final = 20  # overlapped bookings listed per item; the rest are counted
MAX_OUTAGES: Final = 50  # outages a page


class AlreadyOut(SchedulerError):
    status = 409
    default_code = "products.already_out_of_service"


class MaintenanceGone(SchedulerError):
    status = 409
    default_code = "products.maintenance_gone"


class OutageOver(SchedulerError):
    status = 409
    default_code = "products.outage_over"


class NotAnOutage(NotFound):
    default_code = "products.not_an_outage"


class OutageIn(BaseModel):
    """`amount`: how many of an item with several pieces, default all that aren't out already; `start`: default now;
    `end`: default until reopened."""

    model_config = ConfigDict(extra="forbid")

    note: Annotated[str, Field(max_length=2000)] | None = None
    amount: Annotated[Decimal, Field(gt=0)] | None = None
    start: UtcDateTime | None = None
    end: UtcDateTime | None = None


class OutageOut(BaseModel):
    """`overlapping`: the bookings that can't take place as booked, the first 20 by start, as the caller sees them."""

    booking: BookingOut
    until_reopened: bool
    overlapping: list[BookingOut]
    overlapping_count: int


class OutagePage(BaseModel):
    items: list[OutageOut]
    next_cursor: str | None = None


# --- the rule ---------------------------------------------------------------------------------------------------------


def check_desk_only(check: RuleCheck) -> Sequence[RuleViolation]:
    """Maintenance is made and moved by the desk's own routes, which book over the rules; others only describe it."""
    candidate, stored = check.booking.candidate, check.booking.stored
    if stored is not None and (
        (stored.start, stored.end) == (candidate.start, candidate.end)
        and stored.booking_type_id == candidate.booking_type_id
        and {(a.resource_id, a.amount) for a in stored.allocations}
        == {(a.resource_id, a.amount) for a in candidate.allocations}
    ):
        return []
    return [RuleViolation("products.maintenance_by_desk")]


def refused_desk_only(check: RefusalCheck) -> Collection[str]:
    return check.resource_ids


# --- how much is in use -----------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Use:
    booking_id: uuid.UUID
    outage: bool
    start: datetime
    end: datetime
    amount: Decimal


def _uses(
    s: Session,
    workspace_id: uuid.UUID,
    maintenance: uuid.UUID,
    item: uuid.UUID,
    capacity: Decimal,
    start: datetime,
    end: datetime,
) -> list[_Use]:
    """What uses the item in the time, outages included, by start: active bookings that aren't returned."""
    return _uses_of(s, workspace_id, maintenance, {item: capacity}, start, end)[item]


def _uses_of(
    s: Session,
    workspace_id: uuid.UUID,
    maintenance: uuid.UUID,
    capacities: Mapping[uuid.UUID, Decimal],
    start: datetime,
    end: datetime,
) -> dict[uuid.UUID, list[_Use]]:
    """`_uses` of each of the items, by their capacities, in one query."""
    found: dict[uuid.UUID, list[_Use]] = {item: [] for item in capacities}
    if not found:
        return found
    rows = s.execute(
        select(
            BookingResource.resource_id,
            Booking.id,
            Booking.booking_type_id,
            Booking.start_at,
            Booking.end_at,
            BookingResource.amount,
        )
        .join(BookingResource, BookingResource.booking_id == Booking.id)
        .where(
            Booking.workspace_id == workspace_id,
            BookingResource.resource_id.in_(list(capacities)),
            Booking.status.in_(("requested", "confirmed")),
            Booking.returned_at.is_(None),
            Booking.start_at < end,
            Booking.end_at > start,
        )
        .order_by(Booking.start_at, Booking.id)
    )
    for item, id, kind, a, b, n in rows:
        found[item].append(_Use(id, kind == maintenance, a, b, capacities[item] if n is None else n))
    return found


def _levels(uses: Iterable[_Use], start: datetime, end: datetime) -> list[tuple[datetime, datetime, Decimal]]:
    """The amount in use over `[start, end)`, piece by piece."""
    held = [u for u in uses if u.start < end and u.end > start]
    steps: dict[datetime, Decimal] = {start: Decimal(0), end: Decimal(0)}
    for use in held:
        begins, ends = max(use.start, start), min(use.end, end)
        steps[begins] = steps.get(begins, Decimal(0)) + use.amount
        steps[ends] = steps.get(ends, Decimal(0)) - use.amount
    times = sorted(steps)
    level, found = Decimal(0), list[tuple[datetime, datetime, Decimal]]()
    for at, until in pairwise(times):
        level += steps[at]
        found.append((at, until, level))
    return found


# --- the desk's operations --------------------------------------------------------------------------------------------


def _minute(at: datetime) -> datetime:
    return at.replace(second=0, microsecond=0)


def _maintenance(session: SchedulerSession, workspace_id: uuid.UUID) -> uuid.UUID:
    found = maintenance_type(session, workspace_id)
    if found is None:
        raise MaintenanceGone("the Maintenance booking type was deleted")
    return found


def take_out(session: SchedulerSession, workspace_id: uuid.UUID, resource_id: uuid.UUID, data: OutageIn) -> uuid.UUID:
    """Take the item, or some of it, out of service, in the write that is running, as the plugin: the booking's id."""
    item, _ = item_of(session, resource_id)
    maintenance = _maintenance(session, workspace_id)
    start = data.start or _minute(session.now())
    end = data.end or start + UNTIL_REOPENED
    if end <= start:
        raise ValidationFailed([Issue("value.invalid", ("end",), {"reason": "not_after_start"})])
    capacity = Decimal(item.capacity)

    def left(s: Session, but: uuid.UUID | None = None) -> Decimal:
        uses = _uses(s, workspace_id, maintenance, item.id, capacity, start, end)
        out = [u for u in uses if u.outage and u.booking_id != but]
        return capacity - max(level for _, _, level in _levels(out, start, end))

    with session.write() as s:
        available = left(s)
        amount = data.amount or available
        if available <= 0 or amount > available:
            raise _already(available)
        made = session.bookings.create(
            BookingIn(
                booking_type_id=maintenance,
                start=start,
                end=end,
                resources=[AllocationIn(resource_id=item.id, amount=amount)],
                description=data.note or None,
                booked_for=None,
                override_rules=True,
            )
        )
        available = left(s, made.id)  # again, now that the booking holds the item's lock: two desks at once
        if amount > available:
            raise _already(available)
        return made.id


def _already(left: Decimal) -> AlreadyOut:
    number = int(left) if left == left.to_integral_value() else float(left)
    return AlreadyOut("the item is out of service already in that time", params={"left": number})


def reopen(session: SchedulerSession, workspace_id: uuid.UUID, booking_id: uuid.UUID) -> None:
    """End the outage now, or call off one that hasn't begun, in the write that is running, as the plugin."""
    try:
        booking = session.bookings.get(booking_id)
    except NotFound:
        raise NotAnOutage("no item is out of service by this id") from None
    if booking.workspace_id != workspace_id or booking.booking_type_id != _maintenance(session, workspace_id):
        raise NotAnOutage("no item is out of service by this id")
    now = _minute(session.now())
    if booking.status != "confirmed" or booking.end <= now:
        raise OutageOver("the item is back in service already")
    if booking.start >= now:
        session.bookings.cancel(booking.id)
    else:
        session.bookings.update(booking.id, BookingPatch(end=now, override_rules=True))


def _after(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        at, id = json.loads(base64.urlsafe_b64decode(cursor.encode()))
        found = datetime.fromisoformat(at)
        if found.tzinfo is None:
            raise ValueError("no offset")
        return found, uuid.UUID(id)
    except (ValueError, TypeError, AttributeError, binascii.Error):
        raise ValidationFailed([Issue("value.invalid", ("cursor",), {"reason": "cursor"})]) from None


def _cursor(at: datetime, id: uuid.UUID) -> str:
    return base64.urlsafe_b64encode(json.dumps([at.isoformat(), str(id)]).encode()).decode()


def list_outages(
    session: SchedulerSession, workspace_id: uuid.UUID, *, limit: int = MAX_OUTAGES, cursor: str | None = None
) -> OutagePage:
    """What is out of service now or will be, by start, `limit` a page after `cursor`, with the bookings that can't take
    place as booked: those in a time when more is booked than the item has left. A page's items, what uses them and
    the bookings are each read together, however many outages it has."""
    maintenance = _maintenance(session, workspace_id)
    now = session.now()
    wanted = select(Booking.id, Booking.start_at).where(
        Booking.workspace_id == workspace_id,
        Booking.booking_type_id == maintenance,
        Booking.status == "confirmed",
        Booking.end_at > now,
    )
    if cursor is not None:
        at, after = _after(cursor)
        wanted = wanted.where(or_(Booking.start_at > at, and_(Booking.start_at == at, Booking.id > after)))
    with session.read() as s:
        rows = list(s.execute(wanted.order_by(Booking.start_at, Booking.id).limit(limit + 1)))
        page = rows[:limit]
        stored = session.bookings.get_many(id for id, _ in page)
        outages = [stored[id] for id, _ in page if id in stored]
        items = session.resources.get_many({a.resource_id for outage in outages for a in outage.resources})
        capacities = {id: Decimal(item.capacity) for id, item in items.items()}
        until = max((outage.end for outage in outages), default=now)
        uses = _uses_of(s, workspace_id, maintenance, capacities, now, until)
        in_the_way: list[dict[uuid.UUID, datetime]] = []
        for outage in outages:
            found: dict[uuid.UUID, datetime] = {}
            for resource_id in {a.resource_id for a in outage.resources} & capacities.keys():
                start, end, capacity = max(outage.start, now), outage.end, capacities[resource_id]
                held = [use for use in uses[resource_id] if use.start < end and use.end > start]
                over = [(a, b) for a, b, level in _levels(held, start, end) if level > capacity]
                for use in held:
                    if not use.outage and any(use.start < b and use.end > a for a, b in over):
                        found[use.booking_id] = use.start
            in_the_way.append(found)
        shown = [sorted(found, key=lambda each: (found[each], each))[:SHOWN] for found in in_the_way]
        seen = session.bookings.get_many(id for ids in shown for id in ids)  # a private type's: counted, not shown
    more = _cursor(page[-1][1], page[-1][0]) if len(rows) > limit else None
    return OutagePage(
        items=[
            OutageOut(
                booking=outage,
                until_reopened=outage.end - outage.start >= UNTIL_REOPENED,
                overlapping=[seen[id] for id in ids if id in seen],
                overlapping_count=len(found),
            )
            for outage, ids, found in zip(outages, shown, in_the_way, strict=True)
        ],
        next_cursor=more,
    )
