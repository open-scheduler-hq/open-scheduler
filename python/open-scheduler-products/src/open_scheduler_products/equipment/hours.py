"""Opening hours (M10 spec §6.2): the product's calendar, and a category's or an item's own, a calendar under it, so
the public holidays and closed days of the product's still apply: the engine takes holidays from every level of the
chain, and a parent's closed day closes the child's day too (an exception above the level the weeks come from only
takes hours away)."""

import uuid
from typing import Annotated, Final

from pydantic import BaseModel, ConfigDict, Field

from open_scheduler.errors import SchedulerError
from open_scheduler.schemas import (
    CalendarExceptionIn,
    CalendarIn,
    CalendarOut,
    CalendarPatch,
    HolidayRegionIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypeOut,
    ResourceTypePatch,
    WeekPatternIn,
)
from open_scheduler.service import SchedulerSession

__all__ = [
    "HOURS_ID",
    "HoursIn",
    "HoursOut",
    "NotReady",
    "OwnHoursOut",
    "ProductHoursIn",
    "ProductHoursOut",
    "clear_own_hours",
    "delete_own_calendar",
    "followed_hours",
    "hours_calendar",
    "own_calendar",
    "product_hours",
    "set_own_hours",
    "set_product_hours",
]

HOURS_ID: Final = "products.equipment_hours"
"""The opening hours' calendar: the product's own, never the Advanced template's, which other workspaces may use."""


class NotReady(SchedulerError):
    status = 409
    default_code = "products.equipment_not_active"


class HoursIn(BaseModel):
    """The weeks as a calendar has them; a week without days is closed."""

    model_config = ConfigDict(extra="forbid")

    weeks: Annotated[list[WeekPatternIn], Field(min_length=1, max_length=50)]


class HoursOut(BaseModel):
    calendar_id: uuid.UUID
    weeks: list[WeekPatternIn]


class ProductHoursIn(HoursIn):
    """The product's opening hours with its public holidays and closed days; `null` (or left out) keeps those."""

    holidays: Annotated[list[HolidayRegionIn], Field(max_length=10)] | None = None
    exceptions: Annotated[list[CalendarExceptionIn], Field(max_length=2000)] | None = None


class ProductHoursOut(HoursOut):
    """The product's opening hours, public holidays and closed days (`hours: []`) or shorter days, as a calendar has
    them."""

    holidays: list[HolidayRegionIn]
    exceptions: list[CalendarExceptionIn]


class OwnHoursOut(BaseModel):
    """A category's or an item's opening hours: `own`, a calendar of its own (or one chosen in Advanced); else the
    hours it follows, its category's or the product's. `weeks`: those in force, a parent's when the calendar has
    none."""

    own: bool
    calendar_id: uuid.UUID
    weeks: list[WeekPatternIn]


def hours_calendar(session: SchedulerSession) -> CalendarOut:
    found = session.calendars.list(external_id=HOURS_ID, limit=1).items
    if not found:
        raise NotReady("Equipment's opening hours are gone")
    return found[0]


def product_hours(calendar: CalendarOut) -> ProductHoursOut:
    return ProductHoursOut(
        calendar_id=calendar.id, weeks=calendar.weeks, holidays=calendar.holidays, exceptions=calendar.exceptions
    )


def set_product_hours(session: SchedulerSession, body: ProductHoursIn) -> ProductHoursOut:
    """Change the product's opening hours, in the write that is running."""
    given = body.model_dump(include={"weeks", "holidays", "exceptions"}, exclude_none=True, by_alias=True)
    patch = CalendarPatch.model_validate(given)
    return product_hours(session.calendars.update(hours_calendar(session).id, patch))


def _weeks(session: SchedulerSession, calendar: CalendarOut) -> list[WeekPatternIn]:
    """The weeks in force: the calendar's, else the nearest parent's that has some (as the engine resolves them)."""
    seen = {calendar.id}
    while not calendar.weeks and calendar.parent_id is not None and calendar.parent_id not in seen:
        calendar = session.calendars.get(calendar.parent_id)
        seen.add(calendar.id)
    return calendar.weeks


def followed_hours(session: SchedulerSession, of: ResourceOut | ResourceTypeOut) -> OwnHoursOut:
    """The hours an item or a category keeps: an item without a calendar of its own follows its category's, a
    category without one the product's."""
    product = hours_calendar(session).id
    if isinstance(of, ResourceOut):
        kind = session.resource_types.get(of.resource_type_id)
        own, calendar_id = of.calendar_id is not None, of.calendar_id or kind.calendar_id or product
    else:
        own, calendar_id = of.calendar_id not in (None, product), of.calendar_id or product
    calendar = session.calendars.get(calendar_id)
    return OwnHoursOut(own=own, calendar_id=calendar.id, weeks=_weeks(session, calendar))


def own_calendar(session: SchedulerSession, id: uuid.UUID) -> CalendarOut | None:
    """The calendar the plugin made for an item's or a category's own hours, if any."""
    return _own(session, id)


def _own(session: SchedulerSession, id: uuid.UUID) -> CalendarOut | None:
    found = session.calendars.list(external_id=f"{HOURS_ID}.{id}", limit=1).items
    return found[0] if found else None


def _use(session: SchedulerSession, of: ResourceOut | ResourceTypeOut, calendar_id: uuid.UUID | None) -> None:
    if of.calendar_id == calendar_id:
        return
    if isinstance(of, ResourceOut):
        session.resources.update(of.id, ResourcePatch(calendar_id=calendar_id))
    else:
        session.resource_types.update(of.id, ResourceTypePatch(calendar_id=calendar_id))


def set_own_hours(
    session: SchedulerSession, of: ResourceOut | ResourceTypeOut, weeks: list[WeekPatternIn]
) -> CalendarOut:
    """Give an item or a category opening hours of its own, in the write that is running."""
    calendar = _own(session, of.id)
    if calendar is None:
        parent = hours_calendar(session).id
        made = CalendarIn(name=of.name, parent_id=parent, weeks=weeks, external_id=f"{HOURS_ID}.{of.id}")
        calendar = session.calendars.create(made)
    else:
        calendar = session.calendars.update(calendar.id, CalendarPatch(weeks=weeks))
    _use(session, of, calendar.id)
    return calendar


def clear_own_hours(session: SchedulerSession, of: ResourceOut | ResourceTypeOut) -> None:
    """Back to the category's hours, or the product's; also from a calendar chosen in Advanced."""
    _use(session, of, None if isinstance(of, ResourceOut) else hours_calendar(session).id)
    delete_own_calendar(session, of.id)


def delete_own_calendar(session: SchedulerSession, id: uuid.UUID) -> None:
    calendar = _own(session, id)
    if calendar is not None:
        session.calendars.delete(calendar.id)
