"""What a booking link shows whoever opens it (M10 spec §6.5): the item, or the category and its items that are free at
a time, and the free times of a day. Never whose bookings are in the way, why an item is closed, the desk's note, who is
responsible, or an item's other fields: every answer here is a model of its own, filled value by value."""

import math
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Annotated, Any, Final, Literal

from pydantic import AfterValidator, AwareDatetime, BaseModel
from pydantic_core import PydanticCustomError
from sqlalchemy import select

from open_scheduler.engine.durations import not_longer, parse_duration
from open_scheduler.engine.fields import Issue
from open_scheduler.engine.localtime import to_utc, zone
from open_scheduler.engine.rules import DurationRule, NoticeRule, OnViolation, applicable
from open_scheduler.errors import NotFound, ValidationFailed
from open_scheduler.schemas import (
    EARLIEST_DATE,
    LATEST_DATE,
    Amount,
    BookingTypeOut,
    FreeIssueOut,
    NonNegativeAmount,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.service.booking_types import type_rules
from open_scheduler.storage.models import BookingType, Resource, WorkspaceNode
from open_scheduler.storage.tenant import OSSession

from ...models import BookingLinkRow, EquipmentCategoryRow, EquipmentItemRow
from ..categories import EQUIPMENT
from ..find import FoundItem, FoundPage, find_items
from .codes import LinkGone, Opened

__all__ = [
    "PLUGIN",
    "TAKEN",
    "FreeItem",
    "FreeItems",
    "FreeSpan",
    "FreeSpans",
    "LinkShown",
    "Usable",
    "VisitDay",
    "VisitTime",
    "check_times",
    "free_items",
    "free_spans",
    "item_picture",
    "places",
    "plain_issue",
    "problems",
    "show_link",
    "usable_link",
]

PLUGIN: Final = "products"
MOST_ITEMS: Final = 20  # a page of a category's free items
_READS: Final = 12  # how often one day's free times are read on: the library gives 50 slots at a time
TAKEN: Final = frozenset(
    {
        "booking.conflict",
        "booking.over_capacity",
        "booking.overlap",
        "booking.blocked",
        "booking.concurrent_limit",
        "products.out_of_service_then",
        "products.not_back_yet",
    }
)
"""The codes that say an item isn't free then, whatever is in the way: a visitor reads them all as one."""
_PARAMS: Final[dict[str, tuple[str, ...]]] = {
    "booking.too_short": ("min",),
    "booking.too_long": ("max",),
    "booking.too_soon": ("min",),
    "booking.too_far_ahead": ("max",),
    "booking.amount_exceeds_capacity": ("capacity",),
    "products.link_last_day": ("last_day",),
    "value.invalid": ("reason",),
}
_NOT_FREE: Final = "products.visit_taken"
_NOT_BOOKABLE: Final = "products.visit_not_bookable"
_KEPT: Final = frozenset({*_PARAMS, "booking.outside_working_time", "booking.misaligned", "quota.exceeded"})


# --- what is asked ----------------------------------------------------------------------------------------------------


def _in_a_calendar(value: date) -> date:
    """Calendars are read a day past each end, which the years 1 and 9999 can't hold in every zone."""
    if not EARLIEST_DATE.year <= value.year <= LATEST_DATE.year:
        raise PydanticCustomError(
            "value.invalid", "the date is outside the years 2 to 9998", {"reason": "out_of_range"}
        )
    return value


VisitTime = Annotated[AwareDatetime, AfterValidator(_in_a_calendar)]
VisitDay = Annotated[date, AfterValidator(_in_a_calendar)]


# --- the answers ------------------------------------------------------------------------------------------------------


class LinkShown(BaseModel):
    """`kind`: `item`, whose id is `item_id`, or `category`, whose free items `POST /visitors/items` lists. `shortest`,
    `longest`, `soonest` and `farthest`: the category's rules as ISO 8601 durations, `farthest` and `longest` narrowed
    by the link's; an item of a category may have others of its own. `by_email`: the visitor confirms their address
    before anything is booked. `needs_approval`: an approver decides."""

    organization: str
    kind: Literal["item", "category"]
    name: str
    category: str
    item_id: uuid.UUID | None
    description: str | None
    place: list[str]
    picture: bool
    capacity: Amount | None
    time_zone: str
    today: date
    last_day: date | None
    shortest: str | None
    longest: str | None
    soonest: str | None
    farthest: str | None
    minute_step: int
    whole_days: bool
    needs_approval: bool
    by_email: bool
    privacy_url: str | None


class FreeSpan(BaseModel):
    """A stretch of the day in which every booking that is long enough can be made."""

    start: datetime
    end: datetime


class FreeSpans(BaseModel):
    spans: list[FreeSpan]


class FreeItem(BaseModel):
    item_id: uuid.UUID
    name: str
    description: str | None
    place: list[str]
    picture: bool
    left: NonNegativeAmount
    capacity: Amount


class FreeItems(BaseModel):
    """`items`: those a booking of that time could be of. `issues`: why the link's one item, or the time itself, isn't
    bookable then: codes with their limits, never what is in the way."""

    items: list[FreeItem]
    issues: list[FreeIssueOut]
    next_cursor: str | None


# --- the link ---------------------------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Usable:
    """A link somebody can book through now, with its category and what books it."""

    link: BookingLinkRow
    category: EquipmentCategoryRow
    booking_type: BookingTypeOut
    category_name: str
    workspace_id: uuid.UUID
    time_zone: str
    today: date

    @property
    def whole_days(self) -> bool:
        return self.booking_type.granularity in ("day", "half_day")

    def earliest(self, now: datetime) -> datetime:
        """The first start that can still be asked for: now, or by the day today, though its midnight is over."""
        return datetime.combine(self.today, time.min, zone(self.time_zone)) if self.whole_days else now

    @property
    def needs_approval(self) -> bool:
        return self.link.needs_approval or self.booking_type.approval != "none"


def _retired(item: Resource, day: date) -> bool:
    return item.active_until is not None and item.active_until < day


def usable_link(session: SchedulerSession, link_id: uuid.UUID) -> Usable:
    """404 `products.link_gone`, whatever keeps it from being used."""
    workspace_id = session.products.workspace_ids().get(EQUIPMENT)
    if workspace_id is None:
        raise LinkGone
    time_zone = session.workspaces.get(workspace_id).time_zone
    today = session.now().astimezone(zone(time_zone)).date()
    with session.read() as s:
        link = s.scalars(select(BookingLinkRow).where(BookingLinkRow.id == link_id)).first()
        if link is None or not link.active or (link.last_day is not None and link.last_day < today):
            raise LinkGone
        kind = link.target_id
        if link.kind == "item":
            item = s.get(Resource, link.target_id)
            if item is None or item.user_id is not None or _retired(item, today):
                raise LinkGone
            kind = item.resource_type_id
            marked = select(EquipmentItemRow.id).where(EquipmentItemRow.resource_id == link.target_id)
            if s.scalars(marked).first() is not None:
                raise LinkGone
        category = s.scalars(select(EquipmentCategoryRow).where(EquipmentCategoryRow.resource_type_id == kind)).first()
        if category is None or category.qualification_required:
            raise LinkGone
        try:
            booking_type = session.booking_types.get(category.booking_type_id)
            name = session.resource_types.get(kind).name
        except NotFound:
            raise LinkGone from None
        if booking_type.archived or booking_type.prototype:
            raise LinkGone
        return Usable(link, category, booking_type, name, workspace_id, time_zone, today)


def _days(text: str | None, days: int | None) -> str | None:
    """The shorter of a rule's duration and the link's days."""
    own = f"P{days}D" if days is not None else None
    if text is None or own is None:
        return text or own
    return own if not_longer(parse_duration(own), parse_duration(text)) else text


def _bounds(
    session: SchedulerSession, usable: Usable, item_id: uuid.UUID | None
) -> tuple[str | None, str | None, str | None, str | None]:
    """The shortest and longest booking, and the soonest and farthest start: the item's rules, else the category's,
    narrowed by the link's."""
    with session.read() as s:
        stored = s.get(BookingType, usable.booking_type.id)
        assert stored is not None  # `usable_link` read it
        rules = type_rules(stored).rules
    about = str(item_id) if item_id is not None else ""
    shortest = longest = soonest = farthest = None
    for rule, covered in zip(rules, applicable(rules, [about]), strict=True):
        if not covered or not isinstance(rule, DurationRule | NoticeRule) or rule.on_violation != OnViolation.REJECT:
            continue
        least, most = (d.text if d is not None else None for d in (rule.min, rule.max))
        if isinstance(rule, DurationRule):
            shortest, longest = shortest or least, longest or most
        else:
            soonest, farthest = soonest or least, farthest or most
    minutes = usable.link.max_minutes
    if minutes is not None:
        own = f"PT{minutes}M"
        longest = own if longest is None or not_longer(parse_duration(own), parse_duration(longest)) else longest
    return shortest, longest, soonest, _days(farthest, usable.link.max_days_ahead)


def _image(fields: dict[str, Any]) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(fields.get("image")))
    except ValueError:
        return None


def places(session: SchedulerSession, workspace_id: uuid.UUID, item_id: uuid.UUID) -> list[str]:
    nodes = {node.id: node for node in session.nodes.list(workspace_id)}
    node = next((n for n in nodes.values() if n.resource_id == item_id), None)
    found: list[str] = []
    seen: set[uuid.UUID] = set()
    while node is not None and node.parent_id is not None and node.parent_id not in seen:
        seen.add(node.parent_id)
        node = nodes.get(node.parent_id)
        if node is not None and node.label is not None:
            found.append(node.label)
    return found[::-1]


def show_link(session: SchedulerSession, opened: Opened, *, by_email: bool) -> LinkShown:
    usable = usable_link(session, opened.row_id)
    link, booking_type = usable.link, usable.booking_type
    shortest, longest, soonest, farthest = _bounds(session, usable, link.target_id if link.kind == "item" else None)
    item = session.resources.get(link.target_id) if link.kind == "item" else None
    return LinkShown(
        organization=opened.organization,
        kind="item" if item is not None else "category",
        name=item.name if item is not None else usable.category_name,
        category=usable.category_name,
        item_id=item.id if item is not None else None,
        description=item.description if item is not None else None,
        place=places(session, usable.workspace_id, item.id) if item is not None else [],
        picture=item is not None and _image(item.fields) is not None,
        capacity=item.capacity if item is not None else None,
        time_zone=usable.time_zone,
        today=usable.today,
        last_day=link.last_day,
        shortest=shortest,
        longest=longest,
        soonest=soonest,
        farthest=farthest,
        minute_step=booking_type.minute_step or 1,
        whole_days=usable.whole_days,
        needs_approval=usable.needs_approval or not by_email,
        by_email=by_email,
        privacy_url=link.privacy_url,
    )


# --- free items and times ---------------------------------------------------------------------------------------------


def plain_issue(code: str, params: dict[str, Any]) -> FreeIssueOut:
    """What a visitor reads of a refusal: its code and its own limits. That something is in the way is one code,
    whatever it is; a rule of the organization's own, one that names people or a missing field is another."""
    if code in TAKEN:
        return FreeIssueOut(code=_NOT_FREE, params={})
    if code not in _KEPT:
        return FreeIssueOut(code=_NOT_BOOKABLE, params={})
    return FreeIssueOut(code=code, params={name: params[name] for name in _PARAMS.get(code, ()) if name in params})


def _own_limits(usable: Usable, start: datetime, end: datetime, now: datetime) -> list[FreeIssueOut]:
    """What the link itself refuses, in the words of the rules it narrows."""
    link, tz = usable.link, zone(usable.time_zone)
    found: list[FreeIssueOut] = []
    if link.max_minutes is not None and end - start > timedelta(minutes=link.max_minutes):
        found.append(FreeIssueOut(code="booking.too_long", params={"max": f"PT{link.max_minutes}M"}))
    if link.max_days_ahead is not None:
        farthest = now.astimezone(tz).date() + timedelta(days=link.max_days_ahead)
        if start.astimezone(tz).date() > farthest:
            found.append(FreeIssueOut(code="booking.too_far_ahead", params={"max": f"P{link.max_days_ahead}D"}))
    if link.last_day is not None and start.astimezone(tz).date() > link.last_day:
        found.append(FreeIssueOut(code="products.link_last_day", params={"last_day": link.last_day.isoformat()}))
    return found


def _once(issues: Sequence[FreeIssueOut]) -> list[FreeIssueOut]:
    found: dict[str, FreeIssueOut] = {}
    for issue in issues:
        found.setdefault(issue.code, issue)
    return list(found.values())


def _leads_to(s: OSSession, usable: Usable, item_id: uuid.UUID) -> Resource:
    """The item, when the link leads to it: the link's own, or one of its category's that is in Equipment's tree, still
    in use and needs no qualification; else 404 `products.link_gone`."""
    item = s.get(Resource, item_id)
    if item is None or item.user_id is not None or item.resource_type_id != usable.category.resource_type_id:
        raise LinkGone
    if _retired(item, usable.today):
        raise LinkGone
    if usable.link.kind == "item" and item.id != usable.link.target_id:
        raise LinkGone
    if s.scalars(select(EquipmentItemRow.id).where(EquipmentItemRow.resource_id == item.id)).first() is not None:
        raise LinkGone
    placed = WorkspaceNode.workspace_id == usable.workspace_id, WorkspaceNode.resource_id == item.id
    if s.scalars(select(WorkspaceNode.id).where(*placed)).first() is None:
        raise LinkGone
    return item


def problems(
    session: SchedulerSession,
    usable: Usable,
    item_id: uuid.UUID,
    start: datetime,
    end: datetime,
    amount: Decimal | None,
) -> tuple[FoundItem | None, list[FreeIssueOut]]:
    """The item at that time, with everything that keeps it from being booked then through the link; empty: it can be.
    None after the item's last day. 404 `products.link_gone` for an item the link doesn't lead to."""
    with session.read() as s:
        _leads_to(s, usable, item_id)
        found = _find(session, usable, start, end, amount, only=item_id)
    if not found.items:
        return None, [FreeIssueOut(code=_NOT_FREE, params={})]
    [item] = found.items
    shown = [plain_issue(issue.code, issue.params) for issue in item.issues]
    return item, _once([*_own_limits(usable, start, end, session.now()), *shown])


def _find(
    session: SchedulerSession,
    usable: Usable,
    start: datetime,
    end: datetime,
    amount: Decimal | None,
    *,
    only: uuid.UUID | None = None,
    cursor: str | None = None,
) -> FoundPage:
    return find_items(
        session,
        start=start,
        end=end,
        category=usable.category.resource_type_id,
        site=None,
        free=only is None,
        amount=amount,
        q=None,
        cursor=cursor,
        limit=MOST_ITEMS,
        only=[only] if only is not None else None,
        earliest=usable.earliest(session.now()),
    )


def check_times(usable: Usable, start: datetime, end: datetime, now: datetime) -> None:
    """422 at the field for times no link takes: over, turned round, or longer than anything is booked."""
    if start < usable.earliest(now):
        raise ValidationFailed([Issue("value.invalid", ("start",), {"reason": "past"})])
    if end <= start:
        raise ValidationFailed([Issue("value.invalid", ("end",), {"reason": "not_after_start"})])
    if end - start > timedelta(days=366):
        raise ValidationFailed([Issue("value.invalid", ("end",), {"reason": "too_long"})])


def free_items(
    session: SchedulerSession,
    link_id: uuid.UUID,
    start: datetime,
    end: datetime,
    amount: Decimal | None,
    cursor: str | None,
) -> FreeItems:
    usable = usable_link(session, link_id)
    now = session.now()
    check_times(usable, start, end, now)
    issues: list[FreeIssueOut]
    if usable.link.kind == "item":
        one, issues = problems(session, usable, usable.link.target_id, start, end, amount)
        listed, more = [one] if one is not None else [], None
    else:
        issues = _own_limits(usable, start, end, now)
        page = (
            _find(session, usable, start, end, amount, cursor=cursor)
            if not issues
            else FoundPage(items=[], next_cursor=None)
        )
        listed, more = page.items, page.next_cursor
    texts = {id: item.description for id, item in session.resources.get_many(i.resource_id for i in listed).items()}
    return FreeItems(
        items=[
            FreeItem(
                item_id=item.resource_id,
                name=item.name,
                description=texts.get(item.resource_id),
                place=item.path,
                picture=_image({"image": item.image}) is not None,
                left=item.left,
                capacity=item.capacity,
            )
            for item in listed
            if not issues and not item.qualification_required
        ],
        issues=issues,
        next_cursor=more,
    )


def _slots(booking_type: BookingTypeOut, shortest: str | None) -> tuple[str, str]:
    """The length of the slots to look at, the shortest booking's, and the step between them: never longer than the
    slots, so that those of a free stretch touch."""
    if booking_type.granularity == "day":
        return shortest or "P1D", "PT1440M"
    if booking_type.granularity == "half_day":
        return shortest or "PT12H", "PT720M"
    grid = booking_type.minute_step or 1
    step = f"PT{grid * max(1, math.ceil(15 / grid))}M"
    return shortest if shortest and not_longer(parse_duration(step), parse_duration(shortest)) else step, step


def free_spans(
    session: SchedulerSession, link_id: uuid.UUID, item_id: uuid.UUID, day: date, amount: Decimal | None
) -> FreeSpans:
    """The item's free times on `day`, in Equipment's zone: the slots of the shortest booking the rules allow, joined
    where one follows another."""
    usable = usable_link(session, link_id)
    tz, now = zone(usable.time_zone), session.now()
    last = usable.link.last_day
    farthest = usable.today + timedelta(days=usable.link.max_days_ahead) if usable.link.max_days_ahead else None
    if day < usable.today or (last is not None and day > last) or (farthest is not None and day > farthest):
        return FreeSpans(spans=[])
    midnight = to_utc(datetime.combine(day, time(0)), tz)
    end = to_utc(datetime.combine(day + timedelta(days=1), time(0)), tz)
    with session.read() as s:
        if _retired(_leads_to(s, usable, item_id), day):
            return FreeSpans(spans=[])
    length, step = _slots(usable.booking_type, _bounds(session, usable, item_id)[0])
    spans: list[FreeSpan] = []
    start = max(midnight, now)
    for _ in range(_READS):
        if start >= end:
            break
        found = session.availability.free(
            usable.workspace_id,
            [item_id],
            start=start,
            end=end,
            length=length,
            booking_type_id=usable.booking_type.id,
            amount=amount,
            step=step,
        )
        for slot in found.slots:
            if spans and slot.start <= spans[-1].end:
                spans[-1].end = max(spans[-1].end, slot.end)
            else:
                spans.append(FreeSpan(start=slot.start, end=slot.end))
        if not found.cut:
            break
        start = found.slots[-1].start + timedelta(minutes=1)
    return FreeSpans(spans=spans)


def item_picture(session: SchedulerSession, link_id: uuid.UUID, item_id: uuid.UUID) -> tuple[bytes, str]:
    """The picture of an item the link leads to, with its media type; 404 `products.link_gone` for any other."""
    usable = usable_link(session, link_id)
    with session.read() as s:
        image = _image(_leads_to(s, usable, item_id).fields)
    if image is None:
        raise LinkGone
    try:
        made = session.files.get(image)
        return session.files.content(made), made.content_type
    except NotFound:
        raise LinkGone from None
