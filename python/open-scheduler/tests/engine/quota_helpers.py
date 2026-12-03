"""Builders for quota tests: the demo's calendars (Germany, a Monday-to-Wednesday part-timer, the lab), Berlin local
times, bookings and quotas."""

from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from open_scheduler.engine import Allocation, Blocks, BookingSpec, BookingStatus, OnConflict
from open_scheduler.engine.calendars import Calendar, CalendarException, HolidayRegion, resolve
from open_scheduler.engine.localtime import to_utc, zone
from open_scheduler.engine.quotas import QuotaPer, QuotaPeriod, QuotaSpec, QuotaUnit
from open_scheduler.engine.rules import OnViolation
from open_scheduler.engine.usage import booking_usage

from .calendar_helpers import DAYS, OFFICE, FakeHolidays, hours, level, week

BERLIN = zone("Europe/Berlin")
VACATION, LAB_BOOKING = "vacation", "lab-booking"
BAVARIA = HolidayRegion("DE", "BY")
HOLIDAYS = FakeHolidays(
    {
        "DE": {
            date(2025, 12, 25): "Christmas Day",
            date(2025, 12, 26): "Second Day of Christmas",
            date(2026, 12, 25): "Christmas Day",
            date(2026, 12, 26): "Second Day of Christmas",
            date(2027, 1, 1): "New Year's Day",
            date(2027, 1, 6): "Epiphany",
        }
    }
)


def christmas_eve(year: int) -> CalendarException:
    return CalendarException(
        date(year, 12, 24), date(year, 12, 24), hours("09:00-12:00"), "Christmas Eve", Decimal("0.5")
    )


_GERMANY = level("germany", weeks=[OFFICE], holidays=[BAVARIA], exceptions=[christmas_eve(2025), christmas_eve(2026)])
GERMANY: Calendar = resolve([_GERMANY])
PART_TIME: Calendar = resolve(
    [level("part-time", "germany", None, weeks=[week(**dict.fromkeys(DAYS[:3], "09:00-17:00"))]), _GERMANY]
)
LAB: Calendar = resolve(
    [level("lab", "germany", None, weeks=[week(**dict.fromkeys(DAYS[:5], "08:00-18:00"))]), _GERMANY]
)
MORNINGS: Calendar = resolve([level("mornings", weeks=[week(**dict.fromkeys(DAYS[:5], "08:00-12:00"))])])


def local(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> datetime:
    """A Berlin wall-clock time, as UTC."""
    return to_utc(datetime(year, month, day, hour, minute), BERLIN)


def booking(
    start: datetime,
    end: datetime,
    *resources: str,
    type_id: str = VACATION,
    created_by: str | None = "alice",
    booked_for: str | None = "alice",
    status: BookingStatus = BookingStatus.CONFIRMED,
    id: str = "b1",
) -> BookingSpec:
    return BookingSpec(
        id=id,
        workspace_id="w1",
        blocks=Blocks.EVERYWHERE,
        on_conflict=OnConflict.REJECT,
        start=start,
        end=end,
        allocations=tuple(Allocation(resource) for resource in resources or ("alice-row",)),
        booking_type_id=type_id,
        created_by=created_by,
        booked_for=booked_for,
        status=status,
    )


def quota(
    unit: QuotaUnit = QuotaUnit.DAYS,
    per: QuotaPer = QuotaPer.RESOURCE,
    period: QuotaPeriod = QuotaPeriod.YEAR,
    *,
    allowance: Decimal | None = Decimal(25),
    start_month: int = 1,
    types: tuple[str, ...] = (VACATION,),
    on_exceed: OnViolation = OnViolation.REJECT,
) -> QuotaSpec:
    return QuotaSpec(
        id="q1",
        name="Annual leave",
        booking_type_ids=frozenset(types),
        unit=unit,
        per=per,
        period=period,
        year_start_month=start_month,
        allowance=allowance,
        on_exceed=on_exceed,
    )


def usage(
    spec: QuotaSpec,
    item: BookingSpec,
    calendars: dict[str, Calendar | None],
    tz: ZoneInfo = BERLIN,
) -> dict[str, dict[date, Decimal]]:
    return booking_usage(spec, item, calendars, tz, HOLIDAYS)


def n(text: str) -> Decimal:
    return Decimal(text)
