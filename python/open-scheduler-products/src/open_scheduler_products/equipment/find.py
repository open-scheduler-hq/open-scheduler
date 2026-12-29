"""Find & book's list (M10 spec §6.3): Equipment's items with, for one time, how many units are left and what a booking
of it would draw, by category and then name, a page at a time. It asks the library's `availability.free_each` as the
caller, so a rule that refuses them an item says so; and it adds what the engine can't know: a loan past its end that
isn't back still holds its units (`products.not_back_yet`). Nothing says whose booking is in the way."""

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Final

from pydantic import BaseModel
from sqlalchemy import select

from open_scheduler.engine import ACTIVE_STATUSES
from open_scheduler.engine.fields import Issue
from open_scheduler.engine.localtime import zone
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import Amount, FreeIssueOut, NodeOut, NonNegativeAmount
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Booking, BookingResource, BookingType, Resource
from open_scheduler.storage.tenant import OSSession

from ..models import EquipmentCategoryRow, EquipmentItemRow
from .categories import categories, equipment_workspace_id, maintenance_type, name_order

__all__ = ["MAX_FIND_PAGE", "FoundItem", "FoundPage", "find_items"]

MAX_FIND_PAGE: Final = 50
MAX_LOOKED: Final = 500  # items looked at in one request; past them the page ends with a cursor
_CHUNK: Final = 100  # resources per `free_each`


class FoundItem(BaseModel):
    resource_id: uuid.UUID
    category_id: uuid.UUID  # its category's resource type
    name: str
    image: str | None
    path: list[str]  # the groups above it in the tree, from the top
    left: NonNegativeAmount
    capacity: Amount
    issues: list[FreeIssueOut]  # empty: it can be booked then
    qualification_required: bool  # by the item's own mark or its category's


class FoundPage(BaseModel):
    items: list[FoundItem]
    next_cursor: str | None


@dataclass(frozen=True, slots=True)
class _Candidate:
    resource: Resource
    category: EquipmentCategoryRow
    path: list[str]
    required: bool


def _invalid(name: str, reason: str) -> ValidationFailed:
    return ValidationFailed([Issue("value.invalid", (name,), {"reason": reason})])


def _offset(cursor: str | None) -> int:
    if cursor is None:
        return 0
    if not cursor.isdigit() or len(cursor) > 9:
        raise _invalid("cursor", "cursor")
    return int(cursor)


def _paths(nodes: list[NodeOut]) -> tuple[dict[uuid.UUID, list[str]], dict[uuid.UUID, list[uuid.UUID]]]:
    """Each resource's groups from the top, and each resource's chain of nodes above it."""
    by_id = {node.id: node for node in nodes}
    paths: dict[uuid.UUID, list[str]] = {}
    chains: dict[uuid.UUID, list[uuid.UUID]] = {}
    for node in nodes:
        if node.resource_id is None or node.resource_id in paths:
            continue
        chain: list[uuid.UUID] = []
        parent = node.parent_id
        while parent is not None and parent in by_id and parent not in chain:
            chain.append(parent)
            parent = by_id[parent].parent_id
        paths[node.resource_id] = [label for id in reversed(chain) if (label := by_id[id].label) is not None]
        chains[node.resource_id] = chain
    return paths, chains


def _not_back(s: OSSession, ids: list[uuid.UUID], now: datetime) -> dict[uuid.UUID, Decimal | None]:
    """Per resource, the units loans hold that were handed out, are past their end and aren't back (None: all)."""
    held: dict[uuid.UUID, Decimal | None] = {}
    rows = s.execute(
        select(BookingResource.resource_id, BookingResource.amount)
        .join(Booking, Booking.id == BookingResource.booking_id)
        .where(
            BookingResource.resource_id.in_(ids),
            Booking.checked_out_at.is_not(None),
            Booking.returned_at.is_(None),
            Booking.end_at < now,
            Booking.status.in_([status.value for status in ACTIVE_STATUSES]),
        )
    )
    for resource_id, amount in rows:
        before = held.get(resource_id, Decimal(0))
        held[resource_id] = None if amount is None or before is None else before + amount
    return held


def _out_of_service(
    s: OSSession, ids: list[uuid.UUID], maintenance: uuid.UUID | None, start: datetime, end: datetime
) -> dict[uuid.UUID, Decimal | None]:
    """Per resource, the most units out of service at any moment of `[start, end)` (None: all of them)."""
    if maintenance is None:
        return {}
    spans: dict[uuid.UUID, list[tuple[datetime, datetime, Decimal | None]]] = {}
    rows = s.execute(
        select(BookingResource.resource_id, BookingResource.amount, Booking.start_at, Booking.end_at)
        .join(Booking, Booking.id == BookingResource.booking_id)
        .where(
            BookingResource.resource_id.in_(ids),
            Booking.booking_type_id == maintenance,
            Booking.status == "confirmed",
            Booking.start_at < end,
            Booking.end_at > start,
        )
    )
    for resource_id, amount, begin, finish in rows:
        spans.setdefault(resource_id, []).append((max(begin, start), min(finish, end), amount))
    return {id: _peak(found) for id, found in spans.items()}


def _peak(spans: list[tuple[datetime, datetime, Decimal | None]]) -> Decimal | None:
    """The most the spans hold at one moment; None when one of them holds all."""
    if any(amount is None for _, _, amount in spans):
        return None
    return max(
        sum((amount or Decimal(0) for begin, finish, amount in spans if begin <= moment < finish), Decimal(0))
        for moment in {begin for begin, _, _ in spans}
    )


def find_items(
    session: SchedulerSession,
    *,
    start: datetime,
    end: datetime,
    category: uuid.UUID | None,
    site: uuid.UUID | None,
    free: bool,
    amount: Decimal | None,
    q: str | None,
    cursor: str | None,
    limit: int,
    only: Collection[uuid.UUID] | None = None,
    earliest: datetime | None = None,
) -> FoundPage:
    """The page of items from `cursor` on, of `category` and under `site` when given, and among `only`; `free`: only
    those without issues;
    `q`: only those with it in their name or their place, ignoring case and the spaces around it; `earliest`: the first
    start that is taken, now unless it's given. Reads on until `limit` items are found or `MAX_LOOKED` were looked
    at."""
    now = session.now()
    if start < (earliest or now):
        raise _invalid("start", "past")
    if end <= start:
        raise _invalid("end", "not_after_start")
    offset = _offset(cursor)
    needle = q.strip().casefold() if q else ""
    workspace_id = equipment_workspace_id(session)
    workspace = session.workspaces.get(workspace_id)
    tz = zone(workspace.time_zone)
    last_day: date = (end - timedelta(microseconds=1)).astimezone(tz).date()
    # A loan past its end is expected back any time: it holds its units today and tomorrow only.
    soon = start.astimezone(tz).date() <= now.astimezone(tz).date() + timedelta(days=1)
    nodes = session.nodes.list(workspace_id)
    maintenance = maintenance_type(session, workspace_id)
    with session.read() as s:
        rows = categories(s)
        if category is not None:
            rows = [row for row in rows if row.resource_type_id == category]
            if not rows:
                raise ValidationFailed([Issue("reference.not_found", ("category",), {"id": str(category)})])
        if site is not None and site not in {node.id for node in nodes}:
            raise ValidationFailed([Issue("reference.not_found", ("site",), {"id": str(site)})])
        # A category whose booking type is archived (or a prototype) takes no bookings: it isn't offered.
        kinds_of = {
            kind.id: kind
            for kind in s.scalars(select(BookingType).where(BookingType.id.in_([row.booking_type_id for row in rows])))
        }
        rows = [
            row
            for row in rows
            if (kind := kinds_of.get(row.booking_type_id)) is not None and not kind.archived and not kind.prototype
        ]
        paths, chains = _paths(nodes)
        in_site = {id for id, chain in chains.items() if site is None or site in chain}
        order = {row.resource_type_id: index for index, row in enumerate(rows)}
        kinds = {row.resource_type_id: row for row in rows}
        resources = list(
            s.scalars(
                select(Resource).where(Resource.resource_type_id.in_(list(kinds)), Resource.id.in_(list(in_site)))
            )
        )
        marked = set(s.scalars(select(EquipmentItemRow.resource_id)))
        candidates = sorted(
            (
                _Candidate(r, kinds[r.resource_type_id], paths[r.id], r.id in marked)
                for r in resources
                if r.user_id is None
                and (only is None or r.id in only)
                and (r.active_until is None or r.active_until >= last_day)
                and (not needle or any(needle in text.casefold() for text in (r.name, *paths[r.id])))
            ),
            key=lambda c: (order[c.category.resource_type_id], name_order(c.resource.name), str(c.resource.id)),
        )[offset:]
        looked_at = [c.resource.id for c in candidates[:MAX_LOOKED]]
        held = _not_back(s, looked_at, now) if soon else {}
        outages = _out_of_service(s, looked_at, maintenance, start, end)
    defaults = {row.booking_type_id: kinds_of[row.booking_type_id].default_amount for row in rows}
    found: list[FoundItem] = []
    looked = 0
    while looked < len(candidates) and looked < MAX_LOOKED and len(found) < limit:
        wanted = (limit - len(found)) if not free else _CHUNK
        kind = candidates[looked].category
        chunk: list[_Candidate] = []
        for candidate in candidates[looked : looked + min(wanted, _CHUNK, MAX_LOOKED - looked)]:
            if candidate.category is not kind:
                break
            chunk.append(candidate)
        answers = session.availability.free_each(
            workspace_id,
            [c.resource.id for c in chunk],
            start=start,
            end=end,
            booking_type_id=kind.booking_type_id,
            amount=amount,
        )
        for candidate, answer in zip(chunk, answers, strict=True):
            looked += 1
            wanted = amount or defaults[kind.booking_type_id]
            item = _found(candidate, answer.left, _outage_said(candidate, answer.issues, outages, wanted), held, wanted)
            if not (free and item.issues):
                found.append(item)
                if len(found) == limit:
                    break
    more = looked < len(candidates)
    return FoundPage(items=found, next_cursor=str(offset + looked) if more else None)


def _outage_said(
    candidate: _Candidate,
    issues: list[FreeIssueOut],
    outages: dict[uuid.UUID, Decimal | None],
    wanted: Decimal | None,
) -> list[FreeIssueOut]:
    """A conflict that the units out of service alone make says so: "out of service then", not "already booked"."""
    resource = candidate.resource
    if resource.id not in outages:
        return issues
    out = outages[resource.id]
    need = resource.capacity if wanted is None else wanted
    if out is not None and not resource.capacity - out < need <= resource.capacity:
        return issues
    said = FreeIssueOut(code="products.out_of_service_then", params={"resource_name": resource.name})
    shown = [issue for issue in issues if issue.code not in ("booking.conflict", "booking.over_capacity")]
    return [*shown, said] if len(shown) < len(issues) else issues


def _found(
    candidate: _Candidate,
    left: Decimal,
    issues: list[FreeIssueOut],
    held: dict[uuid.UUID, Decimal | None],
    wanted: Decimal | None,
) -> FoundItem:
    resource = candidate.resource
    shown = list(issues)
    if resource.id in held:
        out = held[resource.id]
        after = Decimal(0) if out is None else max(left - out, Decimal(0))
        if after < (resource.capacity if wanted is None else wanted) <= left:
            shown.append(FreeIssueOut(code="products.not_back_yet", params={"resource_name": resource.name}))
        left = after
    image = resource.fields.get("image")
    return FoundItem(
        resource_id=resource.id,
        category_id=resource.resource_type_id,
        name=resource.name,
        image=image if isinstance(image, str) else None,
        path=candidate.path,
        left=left,
        capacity=resource.capacity,
        issues=shown,
        qualification_required=candidate.required or candidate.category.qualification_required,
    )
