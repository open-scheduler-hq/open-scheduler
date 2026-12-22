"""Qualifications (M10 spec §6.2): who may book an item, or every item of a category, until when. The rule kind
`products.qualified`, on every category's booking type, refuses a booking of an item that needs one by a person without
a valid one; its marks (`refused_resources`) answer the same for a booking that ends today."""

import base64
import binascii
import json
import uuid
from collections.abc import Collection, Iterable, Mapping, Sequence
from datetime import date, datetime, timedelta
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import NotFound, SchedulerError, ValidationFailed
from open_scheduler.plugins import RefusalCheck, RuleCheck, RuleViolation
from open_scheduler.schemas import LocalDate
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Booking, BookingResource, Resource

from ..models import EquipmentCategoryRow, EquipmentItemRow, QualificationRow
from .categories import category_row, item_of

__all__ = [
    "MAX_PAGE",
    "QualificationChanged",
    "QualificationIn",
    "QualificationOut",
    "QualificationPage",
    "QualificationPatch",
    "QualificationsLeft",
    "change_qualification",
    "check_qualified",
    "give_qualification",
    "list_qualifications",
    "my_qualifications",
    "refused_unqualified",
    "remove_qualification",
    "today_in",
    "valid_for",
]

MAX_PAGE = 500
TargetKind = Literal["category", "item"]


class QualificationExists(SchedulerError):
    status = 409
    default_code = "products.qualification_exists"


class NotAQualification(NotFound):
    default_code = "products.not_a_qualification"


class QualificationIn(BaseModel):
    """`target_id`: a category's resource type, or an item. `valid_until`: its last day, included; null: for good."""

    model_config = ConfigDict(extra="forbid")

    user_id: Annotated[str, Field(min_length=1, max_length=255)]
    target_kind: TargetKind
    target_id: uuid.UUID
    valid_until: LocalDate | None = None


class QualificationPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    valid_until: LocalDate | None


class QualificationOut(BaseModel):
    id: uuid.UUID
    user_id: str
    target_kind: TargetKind
    target_id: uuid.UUID
    valid_until: date | None


class QualificationsLeft(BaseModel):
    """`future_bookings`: how many of the person's bookings still ahead now lack a valid qualification. They stay."""

    future_bookings: int


class QualificationChanged(QualificationOut, QualificationsLeft):
    pass


class QualificationPage(BaseModel):
    items: list[QualificationOut]
    next_cursor: str | None = None


# --- the rule ---------------------------------------------------------------------------------------------------------


def valid_for(until: date | None, end: datetime, zone: ZoneInfo) -> bool:
    """Whether a qualification valid through `until`, in `zone`, covers a booking that ends at `end`."""
    return until is None or (end - timedelta(microseconds=1)).astimezone(zone).date() <= until


def today_in(now: datetime, zone: ZoneInfo) -> date:
    return now.astimezone(zone).date()


def _needing(s: Session, kinds: Mapping[uuid.UUID, uuid.UUID]) -> set[uuid.UUID]:
    """Of the resources (each with its type), those that need a qualification: marked, or of a marked category."""
    if not kinds:
        return set()
    items = select(EquipmentItemRow.resource_id).where(EquipmentItemRow.resource_id.in_(kinds))
    marked = select(EquipmentCategoryRow.resource_type_id).where(EquipmentCategoryRow.qualification_required.is_(True))
    needing, of = set(s.scalars(items)), set(s.scalars(marked))
    return needing | {id for id, kind in kinds.items() if kind in of}


def _held(s: Session, user_id: str) -> dict[uuid.UUID, date | None]:
    """The person's qualifications: each target's last day, None for good. Ids are unique across both kinds."""
    rows = select(QualificationRow.target_id, QualificationRow.valid_until).where(QualificationRow.user_id == user_id)
    return {target: until for target, until in s.execute(rows)}


def _lasting(held: Mapping[uuid.UUID, date | None], item: uuid.UUID, kind: uuid.UUID) -> tuple[bool, date | None]:
    """Whether the person has a qualification for the item, its own or its category's, and the longest's last day."""
    found = [held[target] for target in (item, kind) if target in held]
    if not found:
        return False, None
    return True, None if None in found else max(until for until in found if until is not None)


def _kinds(resources: Iterable[object]) -> dict[uuid.UUID, uuid.UUID]:
    return {uuid.UUID(r.id): uuid.UUID(r.resource_type_id) for r in resources}  # type: ignore[attr-defined]


def check_qualified(check: RuleCheck) -> Sequence[RuleViolation]:
    """Each covered item of the booking its person isn't qualified for until the booking ends. A change that neither
    names another person, type or item nor leaves the time the booking had isn't checked again, so an expired
    qualification doesn't stop someone from shortening or describing a booking they already have."""
    booking = check.booking
    candidate, stored = booking.candidate, booking.stored
    if check.tables is None or check.read is None:
        return []  # outside the service there are no tables to ask
    person = candidate.booked_for or candidate.created_by
    if stored is not None and (
        stored.booking_type_id == candidate.booking_type_id
        and (stored.booked_for or stored.created_by) == person
        and {a.resource_id for a in candidate.allocations} <= {a.resource_id for a in stored.allocations}
        and stored.start <= candidate.start
        and candidate.end <= stored.end
    ):
        return []
    kinds = _kinds(check.read.resources(sorted(check.resource_ids)).values())
    needing = _needing(check.tables, kinds)
    if not needing:
        return []
    held = _held(check.tables, person) if person is not None else {}
    own = booking.user is not None and booking.user.id == person
    zone = ZoneInfo(booking.time_zone)
    found: list[RuleViolation] = []
    for position, allocation in enumerate(candidate.allocations):
        item = uuid.UUID(allocation.resource_id)
        if item not in needing:
            continue
        has, until = _lasting(held, item, kinds[item])
        if has and valid_for(until, candidate.end, zone):
            continue
        params: dict[str, object] = {"resource_id": allocation.resource_id}
        if has and until is not None and own:  # the date is between the person and the admins
            params["valid_until"] = until.isoformat()
        code = "products.qualification_expired" if has else "products.not_qualified"
        found.append(RuleViolation(code, params, ("resources", position)))
    return found


def refused_unqualified(check: RefusalCheck) -> Collection[str]:
    """The covered items the person couldn't book for today."""
    kinds = _kinds(check.read.resources(sorted(check.resource_ids)).values())
    held = _held(check.tables, check.user_id)
    today = today_in(check.now, ZoneInfo(check.time_zone))
    refused: list[str] = []
    for item in _needing(check.tables, kinds):
        has, until = _lasting(held, item, kinds[item])
        if not has or (until is not None and until < today):
            refused.append(str(item))
    return refused


# --- the records ------------------------------------------------------------------------------------------------------


def _out(row: QualificationRow) -> QualificationOut:
    return QualificationOut(
        id=row.id,
        user_id=row.user_id,
        target_kind=row.target_kind,  # pyright: ignore[reportArgumentType]
        target_id=row.target_id,
        valid_until=row.valid_until,
    )


def _row(s: Session, id: uuid.UUID) -> QualificationRow:
    row = s.scalars(select(QualificationRow).where(QualificationRow.id == id)).first()
    if row is None:
        raise NotAQualification("there's no such qualification")
    return row


def give_qualification(session: SchedulerSession, data: QualificationIn) -> QualificationOut:
    """Record it, in the write that is running; the caller has checked the account."""
    with session.write() as s:
        try:
            if data.target_kind == "category":
                category_row(s, data.target_id)
            else:
                item_of(session, data.target_id)
        except NotFound:
            missing = Issue("reference.not_found", ("target_id",), {"id": str(data.target_id)})
            raise ValidationFailed([missing]) from None
        row = QualificationRow(**data.model_dump())
        try:
            with session.savepoint() as part:
                part.add(row)
                part.flush()
        except IntegrityError:
            raise QualificationExists("this person already has this qualification: change it instead") from None
        return _out(row)


def change_qualification(
    session: SchedulerSession, workspace_id: uuid.UUID, id: uuid.UUID, valid_until: date | None
) -> QualificationChanged:
    with session.write() as s:
        row = _row(s, id)
        row.valid_until = valid_until
        s.flush()
        left = _bookings_left(session, s, workspace_id, row.user_id, row.target_id)
        return QualificationChanged(**_out(row).model_dump(), future_bookings=left)


def remove_qualification(session: SchedulerSession, workspace_id: uuid.UUID, id: uuid.UUID) -> QualificationsLeft:
    with session.write() as s:
        row = _row(s, id)
        user_id, target = row.user_id, row.target_id
        s.delete(row)
        s.flush()
        return QualificationsLeft(future_bookings=_bookings_left(session, s, workspace_id, user_id, target))


def _bookings_left(
    session: SchedulerSession, s: Session, workspace_id: uuid.UUID, user_id: str, target: uuid.UUID
) -> int:
    """The person's active bookings still ahead, of the target's items, that they aren't qualified for now."""
    zone = ZoneInfo(session.workspaces.get(workspace_id).time_zone)
    rows = s.execute(
        select(Booking.id, Booking.end_at, Resource.id, Resource.resource_type_id)
        .join(BookingResource, BookingResource.booking_id == Booking.id)
        .join(Resource, Resource.id == BookingResource.resource_id)
        .where(
            Booking.workspace_id == workspace_id,
            Booking.booking_type_id.in_(select(EquipmentCategoryRow.booking_type_id)),
            Booking.status.in_(("requested", "confirmed")),
            Booking.end_at > session.now(),
            func.coalesce(Booking.booked_for, Booking.created_by) == user_id,
            or_(Resource.id == target, Resource.resource_type_id == target),
        )
    ).all()
    needing = _needing(s, {item: kind for _, _, item, kind in rows})
    held = _held(s, user_id)
    left: set[uuid.UUID] = set()
    for booking, end, item, kind in rows:
        has, until = _lasting(held, item, kind)
        if item in needing and not (has and valid_for(until, end, zone)):
            left.add(booking)
    return len(left)


# --- reading them -----------------------------------------------------------------------------------------------------


_FOREVER = date.max  # sorts those without a last day last, on both databases


def _after(cursor: str) -> tuple[date, uuid.UUID]:
    try:
        until, id = json.loads(base64.urlsafe_b64decode(cursor.encode()))
        return date.fromisoformat(until), uuid.UUID(id)
    except (ValueError, TypeError, AttributeError, binascii.Error):
        raise ValidationFailed([Issue("value.invalid", ("cursor",), {"reason": "cursor"})]) from None


def _cursor(row: QualificationRow) -> str:
    at = [(row.valid_until or _FOREVER).isoformat(), str(row.id)]
    return base64.urlsafe_b64encode(json.dumps(at).encode()).decode()


def list_qualifications(
    session: SchedulerSession,
    workspace_id: uuid.UUID,
    *,
    user_id: str | None = None,
    target_id: uuid.UUID | None = None,
    expiring_days: int | None = None,
    current: bool = False,
    limit: int = 100,
    cursor: str | None = None,
) -> QualificationPage:
    """Soonest to end first, those for good last; with `expiring_days`, only those ending from today to that many days
    ahead; `current`, without those whose last day is before today."""
    sorted_until = func.coalesce(QualificationRow.valid_until, _FOREVER)
    wanted = select(QualificationRow)
    if user_id is not None:
        wanted = wanted.where(QualificationRow.user_id == user_id)
    if target_id is not None:
        wanted = wanted.where(QualificationRow.target_id == target_id)
    if expiring_days is not None or current:
        today = today_in(session.now(), ZoneInfo(session.workspaces.get(workspace_id).time_zone))
        if expiring_days is not None:
            wanted = wanted.where(QualificationRow.valid_until.between(today, today + timedelta(days=expiring_days)))
        if current:
            wanted = wanted.where(or_(QualificationRow.valid_until.is_(None), QualificationRow.valid_until >= today))
    if cursor is not None:
        until, id = _after(cursor)
        wanted = wanted.where(or_(sorted_until > until, (sorted_until == until) & (QualificationRow.id > id)))
    with session.read() as s:
        rows = list(s.scalars(wanted.order_by(sorted_until, QualificationRow.id).limit(limit + 1)))
    page = rows[:limit]
    more = _cursor(page[-1]) if len(rows) > limit else None
    return QualificationPage(items=[_out(row) for row in page], next_cursor=more)


def my_qualifications(session: SchedulerSession) -> QualificationPage:
    """The caller's own, soonest to end first."""
    with session.read() as s:
        rows = s.scalars(select(QualificationRow).where(QualificationRow.user_id == session.user.id))
        found = sorted(rows, key=lambda row: (row.valid_until or _FOREVER, row.id))
        return QualificationPage(items=[_out(row) for row in found])
