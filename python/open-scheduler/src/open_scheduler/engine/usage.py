"""What a booking uses of a quota (spec §6.2): per subject and per local date in the workspace's zone.

The service stores the result as usage rows when it writes a booking, so a later change of a calendar doesn't change
the past.
"""

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from .calendars import Calendar, HolidayLookup, valued_working_time
from .counted_days import ALWAYS, holds, overlap
from .holidays import holiday_names
from .intervals import Interval, intersect, normalize, subtract
from .localtime import MINUTES_PER_DAY, at, local_date
from .quotas import QUANTUM, QuotaPer, QuotaSpec, QuotaUnit
from .types import BookingSpec

__all__ = ["WorkingTimeUse", "booking_usage", "may_use", "working_time_used"]

_DAY = timedelta(days=1)
_INSTANT = timedelta(microseconds=1)
_HOUR = Decimal(3_600_000_000)  # microseconds
_NOON = MINUTES_PER_DAY // 2
ValuedPiece = tuple[datetime, datetime, Decimal]


def may_use(quota: QuotaSpec, booking: BookingSpec) -> bool:
    """Whether the booking may use anything of the quota, told without its people's groups, calendars or zone: it's
    active and lies on a day its type counts, give or take the day a zone can make."""
    days = quota.days_of(booking.booking_type_id)
    return booking.active and overlap(days, (booking.start.date() - _DAY, booking.end.date() + _DAY))


def booking_usage(
    quota: QuotaSpec,
    booking: BookingSpec,
    calendars: Mapping[str, Calendar | None],
    tz: ZoneInfo,
    holidays: HolidayLookup = holiday_names,
    capacities: Mapping[str, Decimal] | None = None,
    groups: Collection[str] | None = None,
) -> dict[str, dict[date, Decimal]]:
    """What `booking` uses of `quota`, per subject and local date in `tz`; dates that use nothing are left out.

    Only active bookings of the quota's types use it, on the days their type counts (`QuotaSpec.days_of`). Subjects:
    each resource, on its own calendar (`per: resource`); the user it's for (`per: user`, none for nobody), each of that
    user's `groups` the quota covers (`per: group`: the booking counts whole in every one) or `""` (`per: workspace`),
    working when any of the booking's resources works. A resource without a calendar, or missing from `calendars`, works
    all the time.

    `groups`: the groups of the user it's for. Only a quota `per: group` reads them, and it raises without them: a
    caller that didn't look them up must not let a booking past its limit.

    With `weight: "share"` on an hours unit (M8 spec §4.4), each resource's time counts times the booking's amount on
    it over its capacity (`capacities`, by resource id; a missing or non-positive capacity, or no amount, counts
    whole), and the user's, a group's or the workspace's usage adds up each resource's share instead of counting the
    time once.
    """
    if not may_use(quota, booking):
        return {}
    counts_on = quota.days_of(booking.booking_type_id)
    resources = list(dict.fromkeys(allocation.resource_id for allocation in booking.allocations))
    counted: dict[str, list[Calendar | None]]
    match quota.per:
        case QuotaPer.RESOURCE:
            counted = {resource: [calendars.get(resource)] for resource in resources}
        case QuotaPer.USER:
            if booking.booked_for is None:
                return {}
            counted = {booking.booked_for: [calendars.get(resource) for resource in resources]}
        case QuotaPer.GROUP:
            if booking.booked_for is None or not quota.group_ids:
                return {}
            if groups is None:
                raise ValueError(f"quota {quota.id} counts per group: the groups of the booking's person are missing")
            everyones = [calendars.get(resource) for resource in resources]
            counted = {group: everyones for group in sorted(quota.group_ids.intersection(groups))}
        case QuotaPer.WORKSPACE:
            counted = {"": [calendars.get(resource) for resource in resources]}
    result: dict[str, dict[date, Decimal]] = {}
    measured: dict[tuple[int, ...], dict[date, Decimal]] = {}

    def measure(group: Sequence[Calendar | None]) -> dict[date, Decimal]:
        """The walk over the booking's days for `group`, once per set of calendars: resources that share a calendar
        count alike, and a calendar listed twice counts as once."""
        distinct = list({id(calendar): calendar for calendar in group}.values())
        key = tuple(id(calendar) for calendar in distinct)
        if key not in measured:
            days = _measure(quota.unit, booking.start, booking.end, distinct, tz, holidays)
            if counts_on != ALWAYS:
                days = {day: amount for day, amount in days.items() if holds(counts_on, day)}
            measured[key] = days
        return measured[key]

    if quota.weight == "share" and quota.unit in (QuotaUnit.HOURS, QuotaUnit.WORKING_HOURS):
        shares = _shares(booking, capacities or {})
        for subject in counted:
            members = [subject] if quota.per is QuotaPer.RESOURCE else resources
            parts = [
                {day: amount * shares[resource] for day, amount in measure([calendars.get(resource)]).items()}
                for resource in members
            ]
            total: dict[date, Decimal] = {}
            for part in parts:
                for day, amount in part.items():
                    total[day] = total.get(day, Decimal(0)) + amount
            if amounts := {
                day: rounded for day, amount in total.items() if (rounded := amount.quantize(QUANTUM, ROUND_HALF_UP))
            }:
                result[subject] = amounts
        return result
    for subject, group in counted.items():
        if amounts := measure(group):
            result[subject] = dict(amounts)
    return result


@dataclass(frozen=True, slots=True)
class WorkingTimeUse:
    """The working days and hours a booking covers on one calendar (M10 spec §3.9)."""

    days: Decimal
    hours: Decimal


def working_time_used(
    start: datetime, end: datetime, calendar: Calendar | None, tz: ZoneInfo, holidays: HolidayLookup = holiday_names
) -> WorkingTimeUse:
    """What a `days` and a `working_hours` quota would count of `[start, end)` on `calendar` (None: always working),
    day by day in `tz`; a booking that counts against no quota is measured the same way."""
    found = _measure_units((QuotaUnit.DAYS, QuotaUnit.WORKING_HOURS), start, end, [calendar], tz, holidays)
    days, hours = found[QuotaUnit.DAYS], found[QuotaUnit.WORKING_HOURS]
    return WorkingTimeUse(sum(days.values(), Decimal(0)), sum(hours.values(), Decimal(0)))


def _shares(booking: BookingSpec, capacities: Mapping[str, Decimal]) -> dict[str, Decimal]:
    """Each resource's part of its capacity: the booking's amounts on it over its capacity; 1 without an amount or a
    positive capacity."""
    shares: dict[str, Decimal] = {}
    for allocation in booking.allocations:
        capacity = capacities.get(allocation.resource_id)
        if allocation.amount is None or capacity is None or capacity <= 0:
            share = Decimal(1)
        else:
            share = allocation.amount / capacity
        shares[allocation.resource_id] = shares.get(allocation.resource_id, Decimal(0)) + share
    return shares


def _measure(
    unit: QuotaUnit,
    start: datetime,
    end: datetime,
    calendars: Sequence[Calendar | None],
    tz: ZoneInfo,
    holidays: HolidayLookup,
) -> dict[date, Decimal]:
    return _measure_units((unit,), start, end, calendars, tz, holidays)[unit]


def _measure_units(
    units: Sequence[QuotaUnit],
    start: datetime,
    end: datetime,
    calendars: Sequence[Calendar | None],
    tz: ZoneInfo,
    holidays: HolidayLookup,
) -> dict[QuotaUnit, dict[date, Decimal]]:
    """What `[start, end)` counts in each of `units`, per local date in `tz`, in one walk over its days: each day's
    working time is read once for all of them."""
    first, last = local_date(start, tz), local_date(end - _INSTANT, tz)
    results: dict[QuotaUnit, dict[date, Decimal]] = {unit: {} for unit in units}
    if QuotaUnit.BOOKINGS in results:
        results[QuotaUnit.BOOKINGS] = {first: Decimal(1)}
    walking = [unit for unit in results if unit is not QuotaUnit.BOOKINGS]
    day = first
    while walking and day <= last:
        span = (at(day, 0, tz), at(day + _DAY, 0, tz))
        mine = intersect([(start, end)], [span])
        if mine:
            read: tuple[list[ValuedPiece], list[Interval]] | None = None
            for unit in walking:
                if unit is QuotaUnit.HOURS:
                    amount = _hours(mine)
                else:
                    if read is None:
                        pieces = _pieces(calendars, span, holidays)
                        read = pieces, normalize((first_, until) for first_, until, _ in pieces)
                    pieces, works = read
                    if unit is QuotaUnit.WORKING_HOURS:
                        amount = _hours(intersect(works, mine))
                    else:
                        amount = _days(day, mine, works, pieces, tz)
                amount = amount.quantize(QUANTUM, rounding=ROUND_HALF_UP)
                if amount:
                    results[unit][day] = amount
        day += _DAY
    return results


def _pieces(calendars: Sequence[Calendar | None], span: Interval, holidays: HolidayLookup) -> list[ValuedPiece]:
    pieces: list[ValuedPiece] = []
    for calendar in calendars:
        if calendar is None:
            pieces.append((span[0], span[1], Decimal(1)))
        else:
            pieces.extend(valued_working_time(calendar, span[0], span[1], holidays))
    return pieces


def _days(day: date, mine: list[Interval], works: list[Interval], pieces: list[ValuedPiece], tz: ZoneInfo) -> Decimal:
    """One date's days (spec §6.2): none without working time; its value when the booking covers all of it; half
    its value for exactly a morning or an afternoon that has working time; otherwise its value times the share."""
    if not works:
        return Decimal(0)
    value = max(piece_value for _, _, piece_value in pieces)
    if not subtract(works, mine):
        return value
    halves = ((at(day, 0, tz), at(day, _NOON, tz)), (at(day, _NOON, tz), at(day + _DAY, 0, tz)))
    if any(mine == [half] and intersect(works, [half]) for half in halves):
        return value / 2
    return value * _length(intersect(works, mine)) / _length(works)


def _length(intervals: list[Interval]) -> Decimal:
    return Decimal(sum((end - start) // _INSTANT for start, end in intervals))


def _hours(intervals: list[Interval]) -> Decimal:
    return _length(intervals) / _HOUR
