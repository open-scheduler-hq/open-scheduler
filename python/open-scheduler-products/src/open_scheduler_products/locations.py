"""Locations (M10 spec §4.3): places people work, each a calendar of the core with its holidays, week, extra days off
and time zone, listed in the plugin's own table in the order the organization keeps them."""

import uuid
from collections.abc import Mapping
from typing import Final

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.errors import NotFound, SchedulerError
from open_scheduler.plugins import CustomFieldType
from open_scheduler.schemas import (
    CalendarExceptionIn,
    CalendarExceptions,
    CalendarIn,
    CalendarOut,
    CalendarPatch,
    HolidayRegionIn,
    Name,
    ResourceTypePatch,
    TimeZoneName,
    WeekPatternIn,
    Weeks,
)
from open_scheduler.service import SchedulerSession

from .directory import directory, locked_directory, standard_week
from .leave.allowances import copy_defaults, drop_location
from .models import LocationRow
from .planning.capacity import follow_plan_day, follow_working_day, hold_quotas
from .planning.roles import move_open_roles
from .sync import CALENDAR_PREFIX, people

__all__ = [
    "LOCATION_FIELD",
    "LastLocation",
    "LocationIn",
    "LocationInUse",
    "LocationOut",
    "LocationPage",
    "LocationPatch",
    "create_location",
    "delete_location",
    "list_locations",
    "people_by_location",
    "update_location",
]


def _check_location(value: object, settings: object, read: Session) -> tuple[str, Mapping[str, object]] | None:
    """A `products.location` value: the id of one of the organization's locations (their calendars' ids)."""
    try:
        calendar_id = uuid.UUID(value) if isinstance(value, str) else None
    except ValueError:
        calendar_id = None
    if calendar_id is None:
        return ("products.location_unknown", {})
    found = read.scalars(select(LocationRow.id).where(LocationRow.calendar_id == calendar_id)).first()
    return None if found is not None else ("products.location_unknown", {})


LOCATION_FIELD: Final = CustomFieldType(name="products.location", check=_check_location, reads=True)


# --- the service (M10 spec §4.3) -----------------------------------------------------------------------------------


class LocationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    country: str | None = Field(default=None, min_length=2, max_length=8)
    region: str | None = Field(default=None, min_length=1, max_length=16)
    time_zone: TimeZoneName
    weeks: Weeks = Field(default_factory=standard_week)
    days_off: CalendarExceptions = Field(default_factory=list[CalendarExceptionIn])


class LocationPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    country: str | None = Field(default=None, min_length=2, max_length=8)
    region: str | None = Field(default=None, min_length=1, max_length=16)
    time_zone: TimeZoneName | None = None
    weeks: Weeks | None = None
    days_off: CalendarExceptions | None = None
    position: int | None = Field(default=None, ge=0)


class LocationOut(BaseModel):
    id: uuid.UUID
    name: str
    country: str | None
    region: str | None
    time_zone: str | None
    weeks: list[WeekPatternIn]
    days_off: list[CalendarExceptionIn]
    position: int
    people: int


class LocationPage(BaseModel):
    items: list[LocationOut]


class LocationInUse(SchedulerError):
    status = 409
    default_code = "products.location_in_use"


class LastLocation(SchedulerError):
    status = 409
    default_code = "products.location_last"


def _holidays(country: str | None, region: str | None) -> list[HolidayRegionIn]:
    return [HolidayRegionIn(country=country, subdivision=region)] if country else []


def _out(calendar: CalendarOut, position: int, people: int) -> LocationOut:
    holiday = calendar.holidays[0] if calendar.holidays else None
    return LocationOut(
        id=calendar.id,
        name=calendar.name,
        country=holiday.country if holiday else None,
        region=holiday.subdivision if holiday else None,
        time_zone=calendar.time_zone,
        weeks=calendar.weeks,
        days_off=calendar.exceptions,
        position=position,
        people=people,
    )


def people_by_location(session: SchedulerSession, kind: uuid.UUID) -> dict[str, int]:
    """How many people have each location, as the session may read them (`location` isn't private)."""
    counts: dict[str, int] = {}
    cursor: str | None = None
    while True:
        page = session.resources.list(resource_type_id=kind, limit=500, cursor=cursor)
        for person in page.items:
            value = person.fields.get("location")
            if isinstance(value, str):
                counts[value] = counts.get(value, 0) + 1
        cursor = page.next_cursor
        if cursor is None:
            return counts


def _rows(s: Session) -> list[LocationRow]:
    return list(s.scalars(select(LocationRow).order_by(LocationRow.position, LocationRow.created_at)))


def list_locations(session: SchedulerSession) -> LocationPage:
    """The organization's locations in their order, for every member (M10 spec §4.3). A location whose calendar was
    deleted under Advanced isn't listed (the nightly check removes its row)."""
    with session.read() as s:
        kind = directory(s).person_type_id
        rows = _rows(s)
    counts = people_by_location(session, kind)
    items: list[LocationOut] = []
    for row in rows:
        try:
            calendar = session.calendars.get(row.calendar_id)
        except NotFound:
            continue
        items.append(_out(calendar, row.position, counts.get(str(row.calendar_id), 0)))
    return LocationPage(items=items)


def _renumber(rows: list[LocationRow], moved: LocationRow | None = None, to: int | None = None) -> None:
    ordered = [row for row in rows if row is not moved]
    if moved is not None and to is not None:
        ordered.insert(min(to, len(ordered)), moved)
    for position, row in enumerate(ordered):
        row.position = position


def create_location(session: SchedulerSession, data: LocationIn) -> LocationOut:
    with session.write() as s:
        session.authorize("products.location_write")
        locked_directory(s)
        rows = _rows(s)
        with session.as_plugin():
            calendar = session.calendars.create(
                CalendarIn(
                    name=data.name,
                    time_zone=data.time_zone,
                    weeks=data.weeks,
                    holidays=_holidays(data.country, data.region),
                    exceptions=data.days_off,
                )
            )
        row = LocationRow(calendar_id=calendar.id, position=len(rows))
        s.add(row)
        s.flush()
        copy_defaults(s, calendar.id)
        return _out(calendar, row.position, 0)


def update_location(session: SchedulerSession, id: uuid.UUID, patch: LocationPatch) -> LocationOut:
    with session.write() as s:
        session.authorize("products.location_write")
        found = locked_directory(s)
        kind = found.person_type_id
        rows = _rows(s)
        row = next((r for r in rows if r.calendar_id == id), None)
        if row is None:
            raise NotFound("there's no such location")
        with session.as_plugin():
            calendar = session.calendars.get(id)
            holiday = calendar.holidays[0] if calendar.holidays else None
            sent = patch.model_fields_set
            country = patch.country if "country" in sent else (holiday.country if holiday else None)
            region = patch.region if "region" in sent else (holiday.subdivision if holiday else None)
            given: dict[str, object] = {
                key: getattr(patch, field)
                for field, key in (
                    ("name", "name"),
                    ("time_zone", "time_zone"),
                    ("weeks", "weeks"),
                    ("days_off", "exceptions"),
                )
                if field in sent
            }
            if {"country", "region"} & sent:
                given["holidays"] = _holidays(country, region)
            calendar = session.calendars.update(id, CalendarPatch.model_validate(given))
            counts = people_by_location(session, kind)
            # its working time changed (holidays and days off aren't working time): where Planning is added, its
            # people's hours a day follow and their budgets are counted again from today (spec §7.2)
            if {"weeks", "days_off", "country", "region"} & sent:
                here = [p.id for p in people(session, kind) if p.fields.get("location") == str(id)]
                first = found.first_location_id == id  # and the plan's day, which its open roles work (spec §7.1)
                hold_quotas(session, here, open_roles=first)  # all of them before any row, in id order
                follow_working_day(session, here, weeks_changed=True)
                if first:
                    follow_plan_day(session, week_changed=True)
        if patch.position is not None:
            _renumber(rows, row, patch.position)
        s.flush()
        return _out(calendar, row.position, counts.get(str(id), 0))


def _own_calendars_under(session: SchedulerSession, parent: uuid.UUID) -> list[uuid.UUID]:
    found: list[uuid.UUID] = []
    cursor: str | None = None
    while True:
        page = session.calendars.list(limit=500, cursor=cursor)
        found.extend(
            c.id for c in page.items if c.parent_id == parent and (c.external_id or "").startswith(CALENDAR_PREFIX)
        )
        cursor = page.next_cursor
        if cursor is None:
            return found


def delete_location(session: SchedulerSession, id: uuid.UUID) -> None:
    """Delete a location no person has, and its calendar; not the last one. The first location (people's default)
    moves to the next in the list, and the Person type's calendar with it, and Planning's Role type and open roles,
    which work the first location's week (spec §7.1), whose hours a day become the plan's new day."""
    with session.write() as s:
        session.authorize("products.location_write")
        found = locked_directory(s)
        rows = _rows(s)
        row = next((r for r in rows if r.calendar_id == id), None)
        if row is None:
            raise NotFound("there's no such location")
        if len(rows) == 1:
            raise LastLocation("the organization's only location can't be deleted")
        rest = [r for r in rows if r is not row]
        first = found.first_location_id if found.first_location_id != id else rest[0].calendar_id
        moved = first != found.first_location_id
        with session.as_plugin():
            if people_by_location(session, found.person_type_id).get(str(id)):
                raise LocationInUse("people work at this location")
            hold_quotas(session, [], open_roles=True)  # before the open roles' rows, as booking writes lock them
            for calendar in _own_calendars_under(session, id):  # former staff's, kept for their bookings
                session.calendars.update(calendar, CalendarPatch(parent_id=first))
            if session.resource_types.get(found.person_type_id).calendar_id == id:  # the Person type follows it
                session.resource_types.update(found.person_type_id, ResourceTypePatch(calendar_id=first))
            moved = move_open_roles(session, id, first) or moved
            session.calendars.delete(id)
        s.delete(row)
        drop_location(s, id)
        _renumber(rest)
        found.first_location_id = first
        s.flush()
        if moved:  # the open roles work another week: the plan's day follows, their budgets are counted again
            with session.as_plugin():
                follow_plan_day(session, week_changed=True)
