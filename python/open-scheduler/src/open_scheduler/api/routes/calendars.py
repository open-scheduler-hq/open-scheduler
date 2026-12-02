"""Calendars (M2 spec §3.6). Writing takes `tenant.admin`; reading takes a signed-in user, as with resources."""

import uuid

from fastapi import Response

from ...schemas import CalendarIn, CalendarOut, CalendarPatch, Page, WorkingTimeOut
from ..routing import (
    Cursor,
    ExternalIdFilter,
    Limit,
    Locale,
    Session,
    TimeFrom,
    TimeTo,
    make_router,
    no_content,
    problems,
)

__all__ = ["calendars"]

calendars = make_router("calendars")


@calendars.get("/calendars", responses=problems())
def list_calendars(
    s: Session, limit: Limit = 100, cursor: Cursor = None, external_id: ExternalIdFilter = None
) -> Page[CalendarOut]:
    return s.calendars.list(limit=limit, cursor=cursor, external_id=external_id)


@calendars.post("/calendars", status_code=201, responses=problems(409, 415))
def create_calendar(s: Session, body: CalendarIn) -> CalendarOut:
    """A calendar without a `parent_id` needs a `time_zone`; one with a parent inherits what it leaves out: its zone,
    its weeks, its holidays, and the exceptions it adds to."""
    return s.calendars.create(body)


@calendars.get("/calendars/{calendar_id}", responses=problems())
def get_calendar(s: Session, calendar_id: uuid.UUID) -> CalendarOut:
    return s.calendars.get(calendar_id)


@calendars.patch("/calendars/{calendar_id}", responses=problems(409, 415))
def update_calendar(s: Session, calendar_id: uuid.UUID, body: CalendarPatch) -> CalendarOut:
    """Changes only the properties sent; `weeks`, `holidays`, `exceptions` and `metadata` are replaced as a whole."""
    return s.calendars.update(calendar_id, body)


@calendars.delete("/calendars/{calendar_id}", status_code=204, response_class=Response, responses=problems(409))
def delete_calendar(s: Session, calendar_id: uuid.UUID) -> Response:
    """409 `calendar.in_use` while a resource, a resource type or another calendar uses it."""
    s.calendars.delete(calendar_id)
    return no_content()


@calendars.get("/calendars/{calendar_id}/working-time", responses=problems())
def get_working_time(
    s: Session, calendar_id: uuid.UUID, start: TimeFrom, end: TimeTo, locale: Locale = "en"
) -> WorkingTimeOut:
    """The calendar's working and non-working time in `[from, to)`, resolved with its ancestors. The window is at
    most 400 days long and lies within the years 2 to 9998."""
    return s.calendars.working_time(calendar_id, start=start, end=end, locale=locale)
