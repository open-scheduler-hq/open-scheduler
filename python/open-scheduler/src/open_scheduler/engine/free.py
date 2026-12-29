"""Free time (M9 spec §5.1): the slots of a window in which a booking would draw nothing
from the engine's own checks. Plain values in, plain values out; no database.

A slot is free when, for every resource:
- for a timed query (no type, or an `any`/`minute` type without a working-time rule of its own), it lies inside the
  resource's working time, when it has a calendar; a type's own working-time rule decides as it would for a booking
  (a day-long loan starts and ends in opening hours), and day and half-day types keep only their own
  rule (a day of leave is never inside 09:00–17:00);
- no blocked period applies to it, whether it rejects or warns;
- the amount fits under the capacity at every moment, in each pool the booking would count in;
- no booking an overlap rule of the type names is there;
and, with a type, its grid, duration, notice and working-time rules find nothing (rejecting or warning).

Concurrent rules, plugins' rules, quotas and approval aren't checked here: a booking's dry run reports them.

`free_at` asks the other way round, for one time and each resource on its own (M10 spec §6.3): the findings a booking
of that time would draw from the same checks, and the units left."""

import bisect
import itertools
import math
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from .calendars import Calendar, HolidayLookup, working_time
from .capacity import beyond_capacity, check_capacity, counts_in, pools
from .durations import Duration, add_duration
from .holidays import holiday_names
from .intervals import Interval, normalize, subtract
from .localtime import MINUTES_PER_DAY, local_date, to_utc
from .rules import (
    BlockedPeriodSpec,
    DurationRule,
    Granularity,
    NoticeRule,
    OverlapRule,
    Scope,
    TypeRules,
    Violation,
    WorkingTimeRule,
    _plus,  # pyright: ignore[reportPrivateUsage]: the notice rule's own bound, so the clip matches it
    applicable,
    check_blocked,
    check_type_rules,
)
from .types import Allocation, Blocks, BookingSpec, OnConflict

__all__ = [
    "FreeAt",
    "FreeQuery",
    "FreeResult",
    "FreeSlot",
    "ResourceFacts",
    "candidate_slots",
    "default_step",
    "free_at",
    "free_slots",
    "timed",
]

_PAD = timedelta(hours=3)  # more than any DST shift: adding a calendar length isn't monotone across a fold
_DAY = timedelta(days=1)
_CANDIDATE = "free-time"
_INSTANT = timedelta(microseconds=1)


@dataclass(frozen=True, slots=True)
class ResourceFacts:
    """A resource as free time sees it: its capacity and its calendar (None: always working)."""

    id: str
    capacity: Decimal
    calendar: Calendar | None


@dataclass(frozen=True, slots=True)
class FreeQuery:
    """`[start, end)`: where slots may start. `amount`: what the booking would take of each resource, None for the
    whole capacity. `rules`: the booking type's grid and rules, None for a query without a type. `blocks` and
    `booking_type_id`: the type's (or `everywhere` without one, the strictest). At most `limit` slots."""

    start: datetime
    end: datetime
    length: Duration
    step_minutes: int
    amount: Decimal | None
    tz: ZoneInfo
    now: datetime
    workspace_id: str
    booking_type_id: str = ""
    blocks: Blocks = Blocks.EVERYWHERE
    rules: TypeRules | None = None
    limit: int = 50


@dataclass(frozen=True, slots=True)
class FreeSlot:
    start: datetime
    end: datetime


@dataclass(frozen=True, slots=True)
class FreeResult:
    """The slots in time order; `cut` when there were more than the limit."""

    slots: tuple[FreeSlot, ...]
    cut: bool


def timed(query: FreeQuery, resource_id: str | None = None) -> bool:
    """Whether whole-slot working time applies (to `resource_id`, or to every resource): a query without a type, or for
    an `any` or `minute` type without a working-time rule covering the resource (which then decides, as for a
    booking; M10 spec §3.7)."""
    if query.rules is None:
        return True
    items = query.rules.rules
    covered = applicable(items, [] if resource_id is None else [resource_id])
    own = any(
        isinstance(rule, WorkingTimeRule) and (resource_id is None or reach)
        for rule, reach in zip(items, covered, strict=True)
    )
    return query.rules.granularity in (Granularity.ANY, Granularity.MINUTE) and not own


def default_step(rules: TypeRules | None) -> int:
    """The step, in minutes, when none is asked (decision 3): a day for day types, twelve hours for half-day types,
    else the smallest multiple of the type's minute step that is at least 30 minutes."""
    if rules is None:
        return 30
    match rules.granularity:
        case Granularity.DAY:
            return MINUTES_PER_DAY
        case Granularity.HALF_DAY:
            return MINUTES_PER_DAY // 2
        case Granularity.MINUTE:
            return rules.minute_step * max(1, math.ceil(30 / rules.minute_step))
        case Granularity.ANY:
            return 30


def candidate_slots(query: FreeQuery) -> Iterator[tuple[datetime, datetime]]:
    """Every slot of the step grid in the window, in time order: starts on the workspace's wall clock at minutes since
    local midnight that are multiples of the step; a time the clocks skip moves forward by the gap, a repeated one
    counts at its first pass, and a start already given isn't given again. Each end is the start plus the length in
    the workspace's zone, its calendar part added from the skipped wall time where a gap moved the start."""
    tz, step = query.tz, query.step_minutes
    day: date = local_date(query.start, tz) - _DAY
    last: date = local_date(query.end, tz)
    given: datetime | None = None
    while day <= last:
        found: list[tuple[datetime, datetime | None]] = []
        for minute in range(0, MINUTES_PER_DAY, step):
            wall = datetime.combine(day, time()) + timedelta(minutes=minute)
            moment = to_utc(wall, tz)
            moved = moment.astimezone(tz).replace(tzinfo=None) != wall
            found.append((moment, wall if moved else None))
        found.sort(key=lambda item: item[0])  # stable: a gap-moved time comes before the wall time it lands on
        for moment, reading in found:
            if moment < query.start or moment >= query.end or (given is not None and moment <= given):
                continue
            given = moment
            try:
                end = add_duration(moment, query.length, tz, reading=reading)
            except OverflowError:
                return
            yield moment, end
        day += _DAY


def free_slots(
    query: FreeQuery,
    resources: Sequence[ResourceFacts],
    existing: Sequence[BookingSpec],
    periods: Sequence[BlockedPeriodSpec],
    holidays: HolidayLookup = holiday_names,
) -> FreeResult:
    """The free slots of the query (module docstring). `existing`: the bookings that may touch the window, of every
    workspace (inactive ones hold nothing); `periods`: the workspace's blocked periods there."""
    if not resources:
        return FreeResult((), False)
    low = query.start - _PAD
    try:
        high = add_duration(query.end, query.length, query.tz) + _PAD
    except OverflowError:
        high = datetime.max.replace(tzinfo=query.start.tzinfo)
    room = {r.id: _Room(_free_intervals(query, r, existing, periods, low, high, holidays)) for r in resources}
    checked = _checked_rules(query.rules)
    calendars = {r.id: r.calendar for r in resources}
    working = _working_filter(query, resources, low - _DAY, high + _DAY, holidays)
    found: list[FreeSlot] = []
    for start, end in candidate_slots(_within_notice(query, [r.id for r in resources])):
        if end <= start or not all(room[r.id].holds(start, end) for r in resources):
            continue
        if working is not None and not working(start, end):
            continue
        if checked is not None:
            candidate = BookingSpec(
                id=_CANDIDATE,
                workspace_id=query.workspace_id,
                blocks=query.blocks,
                on_conflict=OnConflict.REJECT,
                start=start,
                end=end,
                allocations=tuple(Allocation(r.id, query.amount) for r in resources),
                booking_type_id=query.booking_type_id,
            )
            if any(
                check_type_rules(
                    candidate,
                    None,
                    part,
                    tz=query.tz,
                    now=query.now,
                    calendars=calendars,
                    existing=(),
                    holidays=holidays,
                )
                for part in checked
            ):
                continue
        found.append(FreeSlot(start, end))
        if len(found) > query.limit:
            return FreeResult(tuple(found[: query.limit]), True)
    return FreeResult(tuple(found), False)


@dataclass(frozen=True, slots=True)
class FreeAt:
    """One resource at one time: the units nobody uses at any moment of it, and what a booking of it would draw."""

    resource_id: str
    left: Decimal
    findings: tuple[Violation, ...]


_CHECKED_HERE = (DurationRule, NoticeRule, WorkingTimeRule, OverlapRule)


def free_at(
    candidate: BookingSpec,
    rules: TypeRules,
    *,
    resources: Sequence[ResourceFacts],
    existing: Sequence[BookingSpec],
    periods: Sequence[BlockedPeriodSpec],
    tz: ZoneInfo,
    now: datetime,
    holidays: HolidayLookup = holiday_names,
) -> list[FreeAt]:
    """For each resource, a booking like `candidate` (whose one allocation's amount it takes; None, the whole capacity)
    on that resource alone: the findings of the type's grid and of its duration, notice, working-time and overlap
    rules, in the type's order, then the blocked periods, then capacity; and the units left. Rules the dry run checks
    and this doesn't: concurrent ones, those that read the workspace or a plugin's, quotas."""
    kept = TypeRules(
        rules.granularity, rules.minute_step, tuple(r for r in rules.rules if isinstance(r, _CHECKED_HERE))
    )
    amount = candidate.allocations[0].amount if candidate.allocations else None
    active = [b for b in existing if b.active]
    found: list[FreeAt] = []
    for resource in resources:
        alone = replace(candidate, allocations=(Allocation(resource.id, amount),))
        findings = check_type_rules(
            alone,
            None,
            kept,
            tz=tz,
            now=now,
            calendars={resource.id: resource.calendar},
            existing=active,
            holidays=holidays,
        )
        findings += check_blocked(alone, None, periods)
        findings += [
            Violation(
                "booking.conflict" if overflow.reject else "booking.over_capacity",
                overflow.reject,
                {
                    "resource_id": resource.id,
                    "start": overflow.start,
                    "end": overflow.end,
                    "capacity": overflow.capacity,
                    **beyond_capacity(alone, overflow),
                },
                ("resources", 0),
            )
            for overflow in check_capacity(alone, active, {resource.id: resource.capacity})
        ]
        peak = max(
            (_peak(alone, resource, active, pool) for pool in pools(alone.blocks, alone.workspace_id)),
            default=Decimal(0),
        )
        found.append(FreeAt(resource.id, max(resource.capacity - peak, Decimal(0)), tuple(findings)))
    return found


def _peak(candidate: BookingSpec, resource: ResourceFacts, active: Sequence[BookingSpec], pool: str) -> Decimal:
    """The highest load the others put on the resource in `pool` during the candidate's time."""
    loads = _loads(resource, active, pool, candidate.start, candidate.end)
    return max((load for _, _, load in loads), default=Decimal(0))


def _loads(
    resource: ResourceFacts, active: Sequence[BookingSpec], pool: str, low: datetime, high: datetime
) -> list[tuple[datetime, datetime, Decimal]]:
    """The load the bookings put on the resource in `pool` between each two of their ends within `[low, high)`."""
    capacity = resource.capacity
    counted = [
        b
        for b in active
        if counts_in(b, pool) and b.start < high and b.end > low and b.amount_on(resource.id, capacity) > 0
    ]
    points = sorted({max(b.start, low) for b in counted} | {min(b.end, high) for b in counted})
    return [
        (
            first,
            second,
            sum(
                (b.amount_on(resource.id, capacity) for b in counted if b.start <= first and b.end >= second),
                Decimal(0),
            ),
        )
        for first, second in itertools.pairwise(points)
    ]


def _within_notice(query: FreeQuery, ids: Sequence[str]) -> FreeQuery:
    """The query with its starts clipped to what the type's notice rules covering an asked resource allow (M10 spec
    §3.7): a start before `now + min` or after `now + max` is refused whether the rule rejects or warns, so it isn't
    walked at all."""
    if query.rules is None:
        return query
    start, end = query.start, query.end
    for rule, reach in zip(query.rules.rules, applicable(query.rules.rules, ids), strict=True):
        if not isinstance(rule, NoticeRule) or not reach:
            continue
        if rule.min is not None and (bound := _plus(query.now, rule.min, query.tz)) is not None:
            start = max(start, bound)
        if rule.max is not None and (bound := _plus(query.now, rule.max, query.tz)) is not None:
            end = min(end, bound + _INSTANT)
    if start == query.start and end == query.end:
        return query
    return replace(query, start=start, end=max(start, end))


def _working_filter(
    query: FreeQuery, resources: Sequence[ResourceFacts], low: datetime, high: datetime, holidays: HolidayLookup
) -> Callable[[datetime, datetime], bool] | None:
    """A quick test the type's working-time rules need to pass, from each resource's working time
    computed once: `entire`, the slot inside it; `endpoints`, the start inside it and the end inside or at its edge;
    `some`, some of it in the slot. The booking check still decides; this only keeps it from slots that can't pass."""
    if query.rules is None:
        return None
    items = query.rules.rules
    reach = applicable(items, [r.id for r in resources])
    rooms: list[tuple[_Room, set[Scope]]] = []
    for r in resources:
        scopes = {
            rule.scope
            for rule, ids in zip(items, reach, strict=True)
            if isinstance(rule, WorkingTimeRule) and r.id in ids
        }
        if scopes and r.calendar is not None:  # only the rules covering the resource (M10 spec §3.7)
            rooms.append((_Room(normalize(working_time(r.calendar, low, high, holidays))), scopes))
    if not rooms:
        return None

    def passes(start: datetime, end: datetime) -> bool:
        for room, scopes in rooms:
            if Scope.ENTIRE in scopes and not room.holds(start, end):
                return False
            if Scope.ENDPOINTS in scopes and not (room.contains(start) and room.touches(end)):
                return False
            if Scope.SOME in scopes and not room.meets(start, end):
                return False
        return True

    return passes


class _Room:
    """Normalized intervals, asked whether one of them holds `[start, end)`."""

    def __init__(self, intervals: list[Interval]) -> None:
        self._starts = [a for a, _ in intervals]
        self._ends = [b for _, b in intervals]

    def holds(self, start: datetime, end: datetime) -> bool:
        index = bisect.bisect_right(self._starts, start) - 1
        return index >= 0 and self._ends[index] >= end

    def meets(self, start: datetime, end: datetime) -> bool:
        """Whether any interval has time in `[start, end)`."""
        index = bisect.bisect_left(self._starts, end) - 1
        return index >= 0 and self._ends[index] > start

    def contains(self, moment: datetime) -> bool:
        """`moment` inside an interval, its end left out."""
        index = bisect.bisect_right(self._starts, moment) - 1
        return index >= 0 and moment < self._ends[index]

    def touches(self, moment: datetime) -> bool:
        """`moment` inside an interval or at either of its edges."""
        index = bisect.bisect_right(self._starts, moment) - 1
        return index >= 0 and moment <= self._ends[index]


def _checked_rules(rules: TypeRules | None) -> tuple[TypeRules, ...] | None:
    """The type's grid with the rules checked slot by slot, in two parts: the cheap ones (the grid, duration, notice)
    first, then working time, which reads each resource's calendar, only for a slot the first part lets through. Overlap
    rules are cut out of the intervals instead."""
    if rules is None:
        return None
    cheap = tuple(r for r in rules.rules if isinstance(r, DurationRule | NoticeRule))
    costly = tuple(r for r in rules.rules if isinstance(r, WorkingTimeRule))
    parts = [TypeRules(rules.granularity, rules.minute_step, cheap)]
    if costly:
        parts.append(TypeRules(rules.granularity, rules.minute_step, costly))
    return tuple(parts)


def _free_intervals(
    query: FreeQuery,
    resource: ResourceFacts,
    existing: Sequence[BookingSpec],
    periods: Sequence[BlockedPeriodSpec],
    low: datetime,
    high: datetime,
    holidays: HolidayLookup,
) -> list[Interval]:
    """Where a slot on this resource may lie: working time (timed queries), minus blocked periods, minus the type's
    overlap rules' bookings, minus where the amount doesn't fit."""
    if timed(query, resource.id) and resource.calendar is not None:
        base = working_time(resource.calendar, low, high, holidays)
    else:
        base = [(low, high)]
    cuts: list[Interval] = []
    for period in periods:
        if period.booking_type_ids and query.booking_type_id not in period.booking_type_ids:
            continue
        if period.resource_ids is not None and resource.id not in period.resource_ids:
            continue
        cuts.append((period.start, period.end))
    active = [b for b in existing if b.active]
    if query.rules is not None:
        items = query.rules.rules
        for rule, reach in zip(items, applicable(items, [resource.id]), strict=True):
            if isinstance(rule, OverlapRule) and reach:  # the overlap rules covering it (M10 spec §3.7)
                types = rule.booking_type_ids or frozenset({query.booking_type_id})
                cuts.extend(
                    (b.start, b.end)
                    for b in active
                    if b.booking_type_id in types and any(a.resource_id == resource.id for a in b.allocations)
                )
    cuts.extend(_full(query, resource, active, low, high))
    return normalize(subtract(base, cuts))


def _full(
    query: FreeQuery, resource: ResourceFacts, active: Sequence[BookingSpec], low: datetime, high: datetime
) -> list[Interval]:
    """Where the amount doesn't fit under the capacity in one of the pools the booking would count in, as
    `check_capacity` counts (a booking's amount on the resource, None its whole capacity)."""
    capacity = resource.capacity
    amount = capacity if query.amount is None else query.amount
    if amount > capacity:
        return [(low, high)]
    return [
        (first, second)
        for pool in pools(query.blocks, query.workspace_id)
        for first, second, load in _loads(resource, active, pool, low, high)
        if load + amount > capacity
    ]
