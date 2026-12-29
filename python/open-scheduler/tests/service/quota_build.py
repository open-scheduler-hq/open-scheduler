"""An office for quota tests: a Berlin workspace whose people work Monday to Friday, 09:00–17:00, one of them part
time (Monday to Wednesday), with "Vacation" and "Training" types and the "Annual leave" quota."""

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from open_scheduler.engine import Blocks
from open_scheduler.schemas import (
    BalanceOut,
    BookingTypeOut,
    BookingWrite,
    CalendarOut,
    QuotaIn,
    QuotaOut,
    ResourceOut,
    WorkspaceOut,
)
from open_scheduler.service import SchedulerSession

from .build import OFFICE, book, booking_type, calendar, place, resource, week, workspace

BERLIN = ZoneInfo("Europe/Berlin")
MON_TO_WED = week(**dict.fromkeys(("mon", "tue", "wed"), "09:00-17:00"))


def local(year: int, month: int, day: int, hour: int = 0) -> datetime:
    """A Berlin wall-clock time, as UTC."""
    return datetime(year, month, day, hour, tzinfo=BERLIN).astimezone(UTC)


def midnight(day: date) -> datetime:
    return local(day.year, day.month, day.day)


@dataclass
class Office:
    ws: WorkspaceOut
    alice: ResourceOut
    bob: ResourceOut
    chris: ResourceOut  # part time: Monday to Wednesday
    germany: CalendarOut
    part_time: CalendarOut
    vacation: BookingTypeOut
    training: BookingTypeOut

    def rows(self) -> list[ResourceOut]:
        return [self.alice, self.bob, self.chris]


def make_office(s: SchedulerSession) -> Office:
    ws = workspace(s, "Team", time_zone="Europe/Berlin")
    germany = calendar(s, "Germany", weeks=[OFFICE])
    part_time = calendar(s, "Part time", parent=germany, weeks=[MON_TO_WED])
    alice, bob = (resource(s, name, calendar_id=germany.id) for name in ("Alice", "Bob"))
    chris = resource(s, "Chris", calendar_id=part_time.id)
    for row in (alice, bob, chris):
        place(s, ws, row)
    vacation = booking_type(s, ws, "Vacation", blocks=Blocks.EVERYWHERE)
    training = booking_type(s, ws, "Training", blocks=Blocks.EVERYWHERE)
    return Office(ws, alice, bob, chris, germany, part_time, vacation, training)


def annual_leave(s: SchedulerSession, office: Office, *, counts_from: date | None = None, **kw: Any) -> QuotaOut:
    """25 vacation days a year per resource, unless `kw` says otherwise."""
    data: dict[str, Any] = {
        "workspace_id": office.ws.id,
        "name": "Annual leave",
        "booking_type_ids": [office.vacation.id],
        "unit": "days",
        "per": "resource",
        "period": "year",
        "allowance": Decimal(25),
    }
    return s.quotas.create(QuotaIn(**(data | kw)), counts_from=counts_from)


def days_off(
    s: SchedulerSession,
    office: Office,
    row: ResourceOut,
    first: date,
    last: date | None = None,
    *,
    type_: BookingTypeOut | None = None,
    **kw: Any,
) -> BookingWrite:
    """A vacation from the start of `first` to the end of `last` (default: `first`), Berlin time."""
    end = (last or first) + timedelta(days=1)
    return book(s, type_ or office.vacation, midnight(first), midnight(end), row, **kw)


def balance_of(s: SchedulerSession, quota: QuotaOut, row: ResourceOut | str, day: date | None = None) -> BalanceOut:
    subject = row if isinstance(row, str) else str(row.id)
    [found] = s.quotas.balances(quota.id, subjects=[subject], day=day).items
    return found
