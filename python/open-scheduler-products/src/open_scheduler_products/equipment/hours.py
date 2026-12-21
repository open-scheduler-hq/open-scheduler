"""Opening hours (M10 spec §6.2): the product's calendar, and a category's or an item's own, a calendar under it, so
the public holidays and closed days of the product's still apply."""

import uuid
from typing import Annotated, Final

from pydantic import BaseModel, ConfigDict, Field

from open_scheduler.errors import SchedulerError
from open_scheduler.schemas import (
    CalendarIn,
    CalendarOut,
    CalendarPatch,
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
    "clear_own_hours",
    "delete_own_calendar",
    "hours_calendar",
    "set_own_hours",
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


def hours_calendar(session: SchedulerSession) -> CalendarOut:
    found = session.calendars.list(external_id=HOURS_ID, limit=1).items
    if not found:
        raise NotReady("Equipment's opening hours are gone")
    return found[0]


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
