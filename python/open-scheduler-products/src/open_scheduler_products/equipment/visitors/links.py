"""Booking links as an Equipment admin keeps them (M10 spec §6.5): one per item or category at most. A link belongs to
the organization, not to who made it, and its limits only narrow the category's rules."""

import uuid
from datetime import date, datetime
from typing import Annotated, Any, Final, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from pydantic_core import PydanticCustomError
from sqlalchemy import ColumnElement, delete, func, select
from sqlalchemy.orm import Session

from open_scheduler.engine import BookingStatus
from open_scheduler.engine.localtime import zone
from open_scheduler.errors import NotFound, SchedulerError, Unsupported
from open_scheduler.hooks import VisitorHost
from open_scheduler.secrets import SecretStore
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key
from open_scheduler.storage.models import Booking, BookingType, Resource, ResourceType

from ...models import BookingLinkRow, EquipmentCategoryRow, EquipmentItemRow, LinkCodeRow, VisitRow
from ..categories import category_row, equipment_workspace_id, item_of
from .codes import address, drop_codes, give_code, read_code, wipe

__all__ = [
    "BookingLinkIn",
    "BookingLinkOut",
    "BookingLinkPatch",
    "BookingLinks",
    "change_link",
    "delete_link",
    "drop_all",
    "drop_links",
    "drop_links_of",
    "list_links",
    "lock_links",
    "lock_visits",
    "make_link",
    "new_address",
    "takes_visitors",
    "waiting_of",
]

MAX_LINKS: Final = 500  # an organization's
MAX_MINUTES: Final = 366 * 24 * 60
MAX_DAYS: Final = 3650

Kind = Literal["item", "category"]
Closed = Literal["archived", "prototype"]
Ended = Literal["link", "item"]


class LinkExists(SchedulerError):
    status = 409
    default_code = "products.link_exists"


class LinksFull(SchedulerError):
    status = 409
    default_code = "products.links_full"


class LinkNeedsQualification(SchedulerError):
    """A visitor holds no qualification, so a link to an item that needs one would let nobody book."""

    status = 409
    default_code = "products.link_qualified"


class NotALink(NotFound):
    default_code = "products.not_a_link"


def _web_address(value: str | None) -> str | None:
    """A link to somebody's page on the web, and nothing a browser would run."""
    if value is None or not value.strip():
        return None
    found = value.strip()
    if not found.lower().startswith(("https://", "http://")) or any(c.isspace() or c in '<>"' for c in found):
        raise PydanticCustomError("value.invalid", "not a web address", {"reason": "not_a_web_address"})
    return found


PrivacyUrl = Annotated[str, StringConstraints(max_length=500)]


class BookingLinkIn(BaseModel):
    """`target_id`: the item's id, or the category's resource type's. `needs_approval`: a visitor asks and an approver
    decides, also where the category's own bookings need none; where they need it, or the host sends no email, visitors'
    do whatever this says. `max_minutes`: the longest booking; `max_days_ahead`: how far ahead one may start;
    `last_day`: the link's last, in Equipment's zone; `privacy_url`: the organization's privacy notice, which the page
    links to."""

    model_config = ConfigDict(extra="forbid")

    kind: Kind
    target_id: uuid.UUID
    needs_approval: bool = True
    max_minutes: Annotated[int | None, Field(ge=1, le=MAX_MINUTES)] = None
    max_days_ahead: Annotated[int | None, Field(ge=1, le=MAX_DAYS)] = None
    last_day: date | None = None
    privacy_url: PrivacyUrl | None = None

    _address = field_validator("privacy_url")(_web_address)


class BookingLinkPatch(BaseModel):
    """Only what is sent changes; null takes a limit away. `active`: off, nobody can book through the link; the
    bookings made through it stay."""

    model_config = ConfigDict(extra="forbid")

    active: bool = True
    needs_approval: bool = True
    max_minutes: Annotated[int | None, Field(ge=1, le=MAX_MINUTES)] = None
    max_days_ahead: Annotated[int | None, Field(ge=1, le=MAX_DAYS)] = None
    last_day: date | None = None
    privacy_url: PrivacyUrl | None = None

    _address = field_validator("privacy_url")(_web_address)

    def changes(self) -> dict[str, Any]:
        return {name: getattr(self, name) for name in self.model_fields_set}


class BookingLinkOut(BaseModel):
    id: uuid.UUID
    kind: Kind
    target_id: uuid.UUID
    name: str  # the item's, or the category's
    url: str | None  # null: the host's key no longer opens it; a new address can be made
    active: bool
    ended: Ended | None  # whose last day is over: its own, or its item's, which another day of its own can't undo
    closed: Closed | None  # why its category takes no bookings, as long as it doesn't
    needs_approval: bool
    category_needs_approval: bool  # then its visitors' bookings do, whatever `needs_approval` says
    qualification_required: bool  # since the link was made: nobody can book through it
    max_minutes: int | None
    max_days_ahead: int | None
    last_day: date | None
    privacy_url: str | None
    waiting: int  # visitors' requests that wait for an approver
    created_by: str
    created_at: datetime


class BookingLinks(BaseModel):
    """`offered`: whether links can be made here at all: a host must take visitors (M10 spec §6.5). `email_ready`:
    whether it sends email; without, a visitor's address isn't confirmed and every booking needs approval."""

    offered: bool
    email_ready: bool
    items: list[BookingLinkOut]


def takes_visitors(session: SchedulerSession) -> tuple[VisitorHost, SecretStore]:
    """The host and its store of secrets; 501 `products.visitors_unsupported` without either."""
    host, store = session.visitor_host, session.secrets
    if host is None or store is None:
        raise Unsupported("this server takes no bookings from visitors", code="products.visitors_unsupported")
    return host, store


def lock_links(s: Session) -> None:
    """Whoever asks or confirms takes their turn here, so that two at once can't both pass a limit.

    Every writer takes its rows in one order, or two could wait for each other: the links by their ids, the visits by
    theirs, then the engine's."""
    s.scalars(select(BookingLinkRow.id).order_by(BookingLinkRow.id).with_for_update()).all()


def lock_visits(s: Session, *which: ColumnElement[bool]) -> None:
    s.scalars(select(VisitRow.id).where(*which).order_by(VisitRow.id).with_for_update()).all()


def waiting_of(s: Session, link_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """Per link, the requests made through it that wait for an approver."""
    rows = s.execute(
        select(VisitRow.link_id, func.count())
        .join(Booking, Booking.id == VisitRow.booking_id)
        .where(VisitRow.link_id.in_(link_ids), Booking.status == BookingStatus.REQUESTED.value)
        .group_by(VisitRow.link_id)
    )
    return {link_id: count for link_id, count in rows}


def _closed(booking_type: BookingType | None) -> Closed | None:
    """As `usable_link` refuses it. Both can be taken back, so the link hasn't ended."""
    if booking_type is None:
        return None
    return "archived" if booking_type.archived else "prototype" if booking_type.prototype else None


def _ended(own: date | None, items: date | None, today: date) -> Ended | None:
    if items is not None and items < today:
        return "item"
    return "link" if own is not None and own < today else None


def _shown(session: SchedulerSession, rows: list[BookingLinkRow], host: VisitorHost) -> list[BookingLinkOut]:
    """By name. A link whose item or category is gone since is left out: the clean-up deletes it."""
    today = session.now().astimezone(zone(session.workspaces.get(equipment_workspace_id(session)).time_zone)).date()
    with session.read() as s:
        items = {
            id: (name, kind, last)
            for id, name, kind, last in s.execute(
                select(Resource.id, Resource.name, Resource.resource_type_id, Resource.active_until).where(
                    Resource.id.in_([row.target_id for row in rows if row.kind == "item"]), Resource.user_id.is_(None)
                )
            )
        }
        names = {id: name for id, name in s.execute(select(ResourceType.id, ResourceType.name))}
        kinds = {row.resource_type_id: row for row in s.scalars(select(EquipmentCategoryRow))}
        types = [row.booking_type_id for row in kinds.values()]
        booking_types = {row.id: row for row in s.scalars(select(BookingType).where(BookingType.id.in_(types)))}
        marked = set(s.scalars(select(EquipmentItemRow.resource_id)))
        waiting = waiting_of(s, [row.id for row in rows])
        found: list[BookingLinkOut] = []
        for row in rows:
            name, kind_id, last = "", row.target_id, None
            if row.kind == "item":
                name, kind_id, last = items.get(row.target_id, ("", None, None))
            category = kinds.get(kind_id) if kind_id is not None else None
            if category is None:
                continue
            code = read_code(session.secrets, row)
            booking_type = booking_types.get(category.booking_type_id)
            found.append(
                BookingLinkOut(
                    id=row.id,
                    kind="item" if row.kind == "item" else "category",
                    target_id=row.target_id,
                    name=name if row.kind == "item" else names.get(category.resource_type_id, ""),
                    url=host.visitor_url(address("link", code)) if code is not None else None,
                    active=row.active,
                    ended=_ended(row.last_day, last, today),
                    closed=_closed(booking_type),
                    needs_approval=row.needs_approval,
                    category_needs_approval=booking_type is None or booking_type.approval != "none",
                    qualification_required=category.qualification_required
                    or (row.kind == "item" and row.target_id in marked),
                    max_minutes=row.max_minutes,
                    max_days_ahead=row.max_days_ahead,
                    last_day=row.last_day,
                    privacy_url=row.privacy_url,
                    waiting=waiting.get(row.id, 0),
                    created_by=row.created_by,
                    created_at=row.created_at,
                )
            )
    return sorted(found, key=lambda link: (name_key(link.name), str(link.id)))


def list_links(session: SchedulerSession, *, email_ready: bool) -> BookingLinks:
    host = session.visitor_host
    if host is None or session.secrets is None:
        return BookingLinks(offered=False, email_ready=False, items=[])
    with session.read() as s:
        rows = list(s.scalars(select(BookingLinkRow).order_by(BookingLinkRow.id)))
        return BookingLinks(offered=True, email_ready=email_ready, items=_shown(session, rows, host))


def _link(s: Session, link_id: uuid.UUID) -> BookingLinkRow:
    row = s.scalars(select(BookingLinkRow).where(BookingLinkRow.id == link_id).with_for_update()).first()
    if row is None:
        raise NotALink("no booking link has this id")
    return row


def _one(session: SchedulerSession, row: BookingLinkRow, host: VisitorHost) -> BookingLinkOut:
    found = _shown(session, [row], host)
    if not found:
        raise NotALink("the link's item or category is gone")
    return found[0]


def make_link(session: SchedulerSession, data: BookingLinkIn, *, by: str) -> BookingLinkOut:
    """In the write that is running. 404 `products.not_an_item` or `products.not_a_category`; 409 when it has a link, or
    needs a qualification."""
    host, store = takes_visitors(session)
    with session.write() as s:
        lock_links(s)
        if data.kind == "item":
            item, category = item_of(session, data.target_id)
            marked = s.scalars(select(EquipmentItemRow.id).where(EquipmentItemRow.resource_id == item.id)).first()
        else:
            category, marked = category_row(s, data.target_id), None
        if marked is not None or category.qualification_required:
            raise LinkNeedsQualification("only qualified people can book this, and a visitor has no qualification")
        same = BookingLinkRow.kind == data.kind, BookingLinkRow.target_id == data.target_id
        if s.scalars(select(BookingLinkRow.id).where(*same)).first() is not None:
            raise LinkExists("there is a booking link for this already")
        if (s.scalar(select(func.count()).select_from(BookingLinkRow)) or 0) >= MAX_LINKS:
            raise LinksFull("the organization has as many booking links as it may", params={"max": MAX_LINKS})
        row = BookingLinkRow(id=uuid.uuid4(), code_sealed="", created_by=by, active=True, **data.model_dump())
        give_code(s, store, session.tenant_id, row)
        s.add(row)
        s.flush()
        return _one(session, row, host)


def change_link(session: SchedulerSession, link_id: uuid.UUID, patch: BookingLinkPatch) -> BookingLinkOut:
    host, _ = takes_visitors(session)
    with session.write() as s:
        row = _link(s, link_id)
        for name, value in patch.changes().items():
            setattr(row, name, value)
        s.flush()
        return _one(session, row, host)


def new_address(session: SchedulerSession, link_id: uuid.UUID) -> BookingLinkOut:
    """A new code: whoever has the old address, on a poster too, can't use it any more, nor confirm what they asked for
    through it. What was booked stays its visitor's."""
    host, store = takes_visitors(session)
    with session.write() as s:
        row = _link(s, link_id)
        _end_asks(s, session.tenant_id, [link_id])
        give_code(s, store, session.tenant_id, row)
        s.flush()
        return _one(session, row, host)


def delete_link(session: SchedulerSession, link_id: uuid.UUID) -> None:
    """The bookings made through it stay, and their visitors' pages."""
    with session.write() as s:
        row = _link(s, link_id)
        _end_asks(s, session.tenant_id, [link_id])
        s.delete(row)
        drop_codes(s, session.tenant_id, [link_id])


def _end_asks(s: Session, tenant_id: str, link_ids: list[uuid.UUID]) -> None:
    """What was asked through the links and not confirmed: nobody can confirm it any more, so nothing of it is kept. The
    links are locked, so nobody asks or confirms meanwhile."""
    asked = select(VisitRow).where(VisitRow.link_id.in_(link_ids), VisitRow.booking_id.is_(None))
    kept = asked.where(VisitRow.name.is_not(None)).order_by(VisitRow.id).with_for_update()
    wipe(s, tenant_id, list(s.scalars(kept)))


def drop_links(session: SchedulerSession, which: ColumnElement[bool]) -> None:
    """The links of items and categories that are gone, with what was asked through them and not confirmed."""
    with session.write() as s:
        held = select(BookingLinkRow.id).where(which).order_by(BookingLinkRow.id).with_for_update()
        ids = list(s.scalars(held))
        if ids:
            _end_asks(s, session.tenant_id, ids)
            s.execute(delete(BookingLinkRow).where(BookingLinkRow.id.in_(ids)))
            drop_codes(s, session.tenant_id, ids)


def drop_links_of(session: SchedulerSession, target_id: uuid.UUID) -> None:
    drop_links(session, BookingLinkRow.target_id == target_id)


def drop_all(session: SchedulerSession) -> None:
    """Every link and all that is kept of visitors, before Equipment goes."""
    with session.write() as s:
        lock_links(s)
        lock_visits(s)
        s.execute(delete(VisitRow))
        s.execute(delete(BookingLinkRow))
        s.execute(delete(LinkCodeRow).where(LinkCodeRow.tenant_id == session.tenant_id))  # outside the tenant filter
