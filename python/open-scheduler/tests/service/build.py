"""Builders for service tests: short calls for the records a scenario needs."""

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.engine.fields import FieldDef
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingTypeIn,
    BookingTypeOut,
    BookingWrite,
    CalendarExceptionIn,
    CalendarIn,
    CalendarOut,
    HoursIn,
    NodeIn,
    NodeOut,
    ResourceIn,
    ResourceOut,
    ResourceTypeIn,
    ResourceTypeOut,
    WeekPatternIn,
    WorkspaceIn,
    WorkspaceOut,
)
from open_scheduler.service import SchedulerSession

BASE = datetime(2026, 12, 14, tzinfo=UTC)
FULL = None  # explicit null amount: the resource's full capacity


def at(hour: float, day: int = 0) -> datetime:
    """Hours after 2026-12-14 00:00 UTC (plus whole days)."""
    return BASE + timedelta(days=day, hours=hour)


def workspace(s: SchedulerSession, name: str = "Lab", **kw: Any) -> WorkspaceOut:
    return s.workspaces.create(WorkspaceIn(name=name, **kw))


def resource_type(
    s: SchedulerSession, name: str = "Device", *, capacity: float | int = 1, field_defs: list[FieldDef] | None = None
) -> ResourceTypeOut:
    return s.resource_types.create(
        ResourceTypeIn(name=name, default_capacity=Decimal(str(capacity)), field_defs=field_defs or [])
    )


def resource(
    s: SchedulerSession,
    name: str,
    *,
    capacity: float | int = 1,
    type_: ResourceTypeOut | None = None,
    fields: dict[str, Any] | None = None,
    **kw: Any,
) -> ResourceOut:
    type_ = type_ or resource_type(s)
    return s.resources.create(
        ResourceIn(resource_type_id=type_.id, name=name, capacity=Decimal(str(capacity)), fields=fields or {}, **kw)
    )


def place(
    s: SchedulerSession,
    ws: WorkspaceOut,
    item: ResourceOut | str,
    *,
    parent: NodeOut | None = None,
    position: int | None = None,
) -> NodeOut:
    """Put a resource (or a group label) into a workspace tree."""
    node = (
        NodeIn(label=item, parent_id=parent.id if parent else None, position=position)
        if isinstance(item, str)
        else NodeIn(resource_id=item.id, parent_id=parent.id if parent else None, position=position)
    )
    return s.nodes.create(ws.id, node)


def booking_type(
    s: SchedulerSession,
    ws: WorkspaceOut,
    name: str = "Booking",
    *,
    blocks: Blocks = Blocks.SHARED,
    on_conflict: OnConflict = OnConflict.REJECT,
    default_amount: float | int | None = None,
    field_defs: list[FieldDef] | None = None,
    **kw: Any,
) -> BookingTypeOut:
    """`kw`: more `BookingTypeIn` fields, such as `granularity`, `minute_step` and `rules`."""
    return s.booking_types.create(
        BookingTypeIn(
            workspace_id=ws.id,
            name=name,
            blocks=blocks,
            on_conflict=on_conflict,
            default_amount=None if default_amount is None else Decimal(str(default_amount)),
            field_defs=field_defs or [],
            **kw,
        )
    )


def alloc(item: ResourceOut | uuid.UUID, amount: Decimal | float | int | None = FULL) -> AllocationIn:
    resource_id = item if isinstance(item, uuid.UUID) else item.id
    return AllocationIn(resource_id=resource_id, amount=None if amount is None else Decimal(str(amount)))


def book(
    s: SchedulerSession,
    type_: BookingTypeOut,
    start: datetime,
    end: datetime,
    *items: ResourceOut | AllocationIn,
    **kw: Any,
) -> BookingWrite:
    """Book resources: a ResourceOut means full capacity, an AllocationIn is used as given."""
    allocations = [item if isinstance(item, AllocationIn) else alloc(item) for item in items]
    return s.bookings.create(BookingIn(booking_type_id=type_.id, start=start, end=end, resources=allocations, **kw))


def issue_codes(error: ValidationFailed) -> list[tuple[str, tuple[str | int, ...]]]:
    return [(issue.code, tuple(issue.path)) for issue in error.issues]


def problems(error: ValidationFailed) -> list[tuple[str, tuple[str | int, ...], dict[str, object]]]:
    """Each item's code, path and params."""
    return [(issue.code, tuple(issue.path), dict(issue.params)) for issue in error.issues]


def utc(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=UTC)


def hours(text: str) -> list[HoursIn]:
    """`"09:00-12:00,13:00-17:00"` → two intervals; `""` → none."""
    return [HoursIn(start=start, end=end) for start, end in (part.split("-") for part in text.split(",") if part)]


def week(valid_from: str | None = None, **days: str) -> WeekPatternIn:
    """A week pattern: `week(mon="09:00-17:00")`, in force from `valid_from` (None: the base pattern)."""
    return WeekPatternIn.model_validate(
        {"from": valid_from, "days": {day: [h.model_dump() for h in hours(text)] for day, text in days.items()}}
    )


OFFICE = week(**dict.fromkeys(("mon", "tue", "wed", "thu", "fri"), "09:00-17:00"))


def exception(start: str, end: str | None = None, *, hours_text: str = "", **kw: Any) -> CalendarExceptionIn:
    return CalendarExceptionIn.model_validate(
        {"start_date": start, "end_date": end or start, "hours": [h.model_dump() for h in hours(hours_text)], **kw}
    )


def calendar(s: SchedulerSession, name: str = "Office", *, parent: CalendarOut | None = None, **kw: Any) -> CalendarOut:
    """A calendar; one without a parent gets the zone Europe/Berlin unless `time_zone` says otherwise."""
    if parent is None:
        kw.setdefault("time_zone", "Europe/Berlin")
    return s.calendars.create(CalendarIn(name=name, parent_id=parent.id if parent else None, **kw))
