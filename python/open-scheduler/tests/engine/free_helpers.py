"""Builders for free-time tests (M9 part D): a query with defaults, in Berlin, and the oracle the properties use."""

from collections.abc import Sequence
from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from open_scheduler.engine import Allocation, Blocks, BookingSpec, OnConflict, check_capacity
from open_scheduler.engine.calendars import HolidayLookup, working_time
from open_scheduler.engine.durations import parse_duration
from open_scheduler.engine.free import FreeQuery, ResourceFacts, candidate_slots, timed
from open_scheduler.engine.intervals import subtract
from open_scheduler.engine.rules import BlockedPeriodSpec, TypeRules, check_blocked, check_type_rules

from .rule_helpers import BERLIN, NO_HOLIDAYS

CANDIDATE = "candidate"


def query(
    start: datetime,
    end: datetime,
    *,
    length: str = "PT2H",
    step: int = 30,
    amount: Decimal | None = Decimal(1),
    tz: ZoneInfo = BERLIN,
    now: datetime | None = None,
    blocks: Blocks = Blocks.SHARED,
    rules: TypeRules | None = None,
    type_id: str = "lab",
    limit: int = 50,
) -> FreeQuery:
    return FreeQuery(
        start=start,
        end=end,
        length=parse_duration(length),
        step_minutes=step,
        amount=amount,
        tz=tz,
        now=now if now is not None else datetime(2000, 1, 1, tzinfo=tz),
        workspace_id="w1",
        booking_type_id=type_id,
        blocks=blocks,
        rules=rules,
        limit=limit,
    )


def candidate(q: FreeQuery, start: datetime, end: datetime, resources: Sequence[ResourceFacts]) -> BookingSpec:
    return BookingSpec(
        id=CANDIDATE,
        workspace_id=q.workspace_id,
        blocks=q.blocks,
        on_conflict=OnConflict.REJECT,
        start=start,
        end=end,
        allocations=tuple(Allocation(r.id, q.amount) for r in resources),
        booking_type_id=q.booking_type_id,
    )


def passes(
    q: FreeQuery,
    start: datetime,
    end: datetime,
    resources: Sequence[ResourceFacts],
    existing: Sequence[BookingSpec],
    periods: Sequence[BlockedPeriodSpec],
    holidays: HolidayLookup = NO_HOLIDAYS,
) -> bool:
    """The oracle: whether a booking there draws nothing from the engine's own checks (plan decision 2)."""
    spec = candidate(q, start, end, resources)
    capacities = {r.id: r.capacity for r in resources}
    if check_capacity(spec, existing, capacities):
        return False
    if check_blocked(spec, None, periods):
        return False
    if q.rules is not None:
        calendars = {r.id: r.calendar for r in resources}
        found = check_type_rules(
            spec, None, q.rules, tz=q.tz, now=q.now, calendars=calendars, existing=existing, holidays=holidays
        )
        if found:
            return False
    if timed(q):
        for r in resources:
            if r.calendar is not None and subtract([(start, end)], working_time(r.calendar, start, end, holidays)):
                return False
    return True


def oracle(
    q: FreeQuery,
    resources: Sequence[ResourceFacts],
    existing: Sequence[BookingSpec],
    periods: Sequence[BlockedPeriodSpec],
    holidays: HolidayLookup = NO_HOLIDAYS,
) -> list[tuple[datetime, datetime]]:
    return [
        (start, end)
        for start, end in candidate_slots(q)
        if passes(q, start, end, resources, existing, periods, holidays)
    ]
