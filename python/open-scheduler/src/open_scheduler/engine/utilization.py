"""Utilization (M5 spec §13): how much of a resource's capacity its shared bookings use, bucket by bucket.

Plain Python, without a database: the caller gives one resource's capacity, its working time, its away loads (bookings
whose type blocks `everywhere`) and its booked loads (`shared`), and the buckets. At each moment:

- **available** is `max(0, capacity − away)`;
- the resource is **present** when it works and available is above 0. A moment it's wholly away leaves the measure, as
  a holiday does, so a month's numbers are its days' numbers added up.

Per bucket, `peak` is the most units in use at once, away or booked, in its working time (M8 spec §5.2). And
`present` is the length of the present time, and `available` and `booked` integrate available ÷ capacity
and booked ÷ capacity over it, all in hours. So they're shares of capacity over time, and resources with different
units add up. The integrals are exact (`Fraction`): a bucket split in two gives parts that add up to the whole.
"""

from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal
from enum import StrEnum
from fractions import Fraction
from zoneinfo import ZoneInfo

from .intervals import Interval, normalize
from .localtime import at, local_date

__all__ = [
    "Load",
    "Measure",
    "ResourceLoads",
    "State",
    "UtilizationStep",
    "measure",
    "utilization_buckets",
]

_HOUR = timedelta(hours=1)
_ZERO = Fraction(0)


class UtilizationStep(StrEnum):
    """A bucket's length: a day, a week or a month in the workspace's zone."""

    DAY = "day"
    WEEK = "week"
    MONTH = "month"


class State(StrEnum):
    """`off`: no working time in the bucket; `away`: working time, but never present; else `working`."""

    OFF = "off"
    AWAY = "away"
    WORKING = "working"


@dataclass(frozen=True, slots=True)
class Load:
    """A booking's load on the resource from `start` to `end` (UTC), in the resource's capacity unit. `tentative`: a
    tentative booking's (M8 spec §7.1), which `booked` counts like any other and `Measure.tentative` on its own."""

    start: datetime
    end: datetime
    amount: Decimal
    tentative: bool = False


@dataclass(frozen=True, slots=True)
class ResourceLoads:
    """One resource: its capacity, its working time (UTC intervals), and its away and booked loads."""

    capacity: Decimal
    working: Sequence[Interval]
    away: Sequence[Load]
    booked: Sequence[Load]


@dataclass(frozen=True, slots=True)
class Measure:
    """One bucket's numbers, in hours (spec §13.2). `peak` is in the resource's capacity unit: the most units in use
    at once, away or booked, in the bucket's working time; None without working time (M8 spec §5.2). `tentative`:
    the part of `booked` that tentative loads use (M8 spec §7.1)."""

    state: State
    present: Fraction
    available: Fraction
    booked: Fraction
    peak: Fraction | None = None
    tentative: Fraction = Fraction(0)

    @property
    def ratio(self) -> Fraction | None:
        """`booked ÷ available` while working; above 1 is over-allocation."""
        return self.booked / self.available if self.state is State.WORKING else None


def utilization_buckets(
    start: datetime, end: datetime, step: UtilizationStep, tz: ZoneInfo, week_start: int = 1
) -> list[Interval]:
    """The days, weeks (from `week_start`, 1 Monday to 7 Sunday) or months of `tz` that meet `[start, end)`, clipped
    to it, as UTC intervals."""
    if not 1 <= week_start <= 7:
        raise ValueError(f"week_start must be 1–7, not {week_start}")
    if end <= start:
        return []
    day = _bucket_start(local_date(start, tz), step, week_start)
    found: list[Interval] = []
    while (first := at(day, 0, tz)) < end:
        day = _next(day, step)
        last = at(day, 0, tz)
        piece = (max(first, start), min(last, end))
        if piece[0] < piece[1]:
            found.append(piece)
    return found


def measure(loads: ResourceLoads, buckets: Sequence[Interval]) -> list[Measure]:
    """Each bucket's numbers for one resource."""
    capacity = Fraction(loads.capacity)
    times, away, booked, held = _steps(loads.away, loads.booked)
    working = normalize(loads.working)
    ends = [last for _, last in working]
    found: list[Measure] = []
    for start, end in buckets:
        pieces = _inside(working, ends, start, end)
        present = available = used = maybe = _ZERO
        peak: Fraction | None = None
        for first, last in pieces:
            for begin, finish, away_now, booked_now, held_now in _segments(first, last, times, away, booked, held):
                if begin < finish:
                    peak = max(peak, away_now + booked_now) if peak is not None else away_now + booked_now
                left = capacity - away_now
                if left <= 0:
                    continue
                hours = Fraction((finish - begin) // timedelta(microseconds=1), _HOUR // timedelta(microseconds=1))
                present += hours
                available += hours * left / capacity
                used += hours * booked_now / capacity
                maybe += hours * held_now / capacity
        state = State.OFF if not pieces else State.AWAY if present == 0 else State.WORKING
        found.append(Measure(state, present, available, used, peak, maybe))
    return found


def _inside(working: list[Interval], ends: list[datetime], start: datetime, end: datetime) -> list[Interval]:
    """The parts of the sorted, disjoint `working` inside `[start, end)`; `ends` are their ends. Bisects to the first
    piece ending after `start`, so a bucket costs its own pieces, not all of them."""
    found: list[Interval] = []
    index = bisect_right(ends, start)
    while index < len(working) and working[index][0] < end:
        first, last = working[index]
        found.append((max(first, start), min(last, end)))
        index += 1
    return found


def _bucket_start(day: date, step: UtilizationStep, week_start: int) -> date:
    if step is UtilizationStep.WEEK:
        return day - timedelta(days=(day.isoweekday() - week_start) % 7)
    if step is UtilizationStep.MONTH:
        return day.replace(day=1)
    return day


def _next(day: date, step: UtilizationStep) -> date:
    if step is UtilizationStep.WEEK:
        return day + timedelta(days=7)
    if step is UtilizationStep.MONTH:
        return date(day.year + day.month // 12, day.month % 12 + 1, 1)
    return day + timedelta(days=1)


Steps = tuple[list[datetime], list[Fraction], list[Fraction], list[Fraction]]
Segment = tuple[datetime, datetime, Fraction, Fraction, Fraction]


def _steps(away: Sequence[Load], booked: Sequence[Load]) -> Steps:
    """Away, booked and its tentative part as step functions: from `times[i]` on, until the next time, they're
    `away[i]`, `booked[i]` and `tentative[i]`."""
    changes: dict[datetime, list[Fraction]] = {}
    for loads, which in ((away, 0), (booked, 1)):
        for load in loads:
            if load.start >= load.end:
                continue
            amount = Fraction(load.amount)
            for moment, sign in ((load.start, 1), (load.end, -1)):
                now = changes.setdefault(moment, [_ZERO, _ZERO, _ZERO])
                now[which] += sign * amount
                if which == 1 and load.tentative:
                    now[2] += sign * amount
    times = sorted(changes)
    steps: tuple[list[Fraction], list[Fraction], list[Fraction]] = ([], [], [])
    running = [_ZERO, _ZERO, _ZERO]
    for moment in times:
        for which in range(3):
            running[which] += changes[moment][which]
            steps[which].append(running[which])
    return times, *steps


def _segments(
    start: datetime,
    end: datetime,
    times: list[datetime],
    away: list[Fraction],
    booked: list[Fraction],
    tentative: list[Fraction],
) -> list[Segment]:
    """`[start, end)` cut where away or booked changes, each part with its away, booked and tentative."""
    index = bisect_right(times, start) - 1
    found: list[Segment] = []
    moment = start
    while moment < end:
        following = times[index + 1] if index + 1 < len(times) else end
        finish = min(following, end)
        if index >= 0:
            found.append((moment, finish, away[index], booked[index], tentative[index]))
        else:
            found.append((moment, finish, _ZERO, _ZERO, _ZERO))
        moment = finish
        index += 1
    return found
