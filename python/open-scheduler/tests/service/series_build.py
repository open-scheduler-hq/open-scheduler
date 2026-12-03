"""Builders for series tests: a Berlin lab with a microscope and a "Session" type, a clock that can move, and series."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from open_scheduler.schemas import AllocationIn, BookingTypeOut, ResourceOut, SeriesIn, SeriesWrite, WorkspaceOut
from open_scheduler.service import SchedulerSession

from .build import alloc, booking_type, place, resource, workspace

BERLIN = ZoneInfo("Europe/Berlin")
NEW_YORK = ZoneInfo("America/New_York")
NOW = datetime(2026, 12, 1, tzinfo=UTC)
WEEKLY_10 = "FREQ=WEEKLY;COUNT=10"


@dataclass
class Clock:
    """The scheduler's clock in tests: set `now` to move it."""

    now: datetime = NOW

    def __call__(self) -> datetime:
        return self.now


def local(year: int, month: int, day: int, hour: int = 0, minute: int = 0, *, tz: ZoneInfo = BERLIN) -> datetime:
    """A wall-clock time in `tz` (default Berlin), as UTC."""
    return datetime(year, month, day, hour, minute, tzinfo=tz).astimezone(UTC)


def week(n: int, hour: int = 9) -> datetime:
    """The n-th Monday from 2027-01-04 (n = 1), at `hour` Berlin time. Berlin keeps winter time until 28 March."""
    return local(2027, 1, 4, hour) + timedelta(weeks=n - 1)


@dataclass
class Lab:
    ws: WorkspaceOut  # Europe/Berlin
    microscope: ResourceOut  # capacity 1
    session: BookingTypeOut  # rejects conflicts, no approval


def make_lab(s: SchedulerSession) -> Lab:
    ws = workspace(s, "Lab", time_zone="Europe/Berlin")
    microscope = resource(s, "Microscope")
    place(s, ws, microscope)
    return Lab(ws, microscope, booking_type(s, ws, "Session"))


def series_in(
    type_: BookingTypeOut,
    start: datetime,
    end: datetime,
    *items: ResourceOut | AllocationIn,
    rule: str = WEEKLY_10,
    **kw: Any,
) -> SeriesIn:
    """A ResourceOut means full capacity, an AllocationIn is used as given; `kw`: more `SeriesIn` fields."""
    allocations = [item if isinstance(item, AllocationIn) else alloc(item) for item in items]
    return SeriesIn(booking_type_id=type_.id, start=start, end=end, resources=allocations, rule=rule, **kw)


def repeat(
    s: SchedulerSession,
    type_: BookingTypeOut,
    start: datetime,
    end: datetime,
    *items: ResourceOut | AllocationIn,
    rule: str = WEEKLY_10,
    **kw: Any,
) -> SeriesWrite:
    return s.series.create(series_in(type_, start, end, *items, rule=rule, **kw))


def sessions(s: SchedulerSession, lab: Lab, *, rule: str = WEEKLY_10, **kw: Any) -> SeriesWrite:
    """Monday sessions on the microscope, 09:00–11:00 Berlin time, from 2027-01-04 (ten of them by default)."""
    return repeat(s, lab.session, week(1), week(1, 11), lab.microscope, rule=rule, **kw)
