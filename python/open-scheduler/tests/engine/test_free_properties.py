"""Free time's properties (M9 spec §5.1; part D plan, decision 4 and Review Focus 1).

Soundness and completeness at once: the slots `free_slots` answers are exactly the step grid's slots that draw nothing
from the engine's own checks (`free_helpers.oracle`). A coverage test keeps both from passing on empty answers."""

from dataclasses import dataclass, replace
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from functools import cache
from zoneinfo import ZoneInfo

from hypothesis import event, given, settings
from hypothesis import strategies as st

from open_scheduler.engine import Allocation, Blocks, BookingSpec, BookingStatus, OnConflict
from open_scheduler.engine.calendars import Hours, WeekPattern, resolve
from open_scheduler.engine.durations import parse_duration
from open_scheduler.engine.free import FreeQuery, ResourceFacts, default_step, free_slots
from open_scheduler.engine.localtime import to_utc, zone
from open_scheduler.engine.rules import (
    BlockedPeriodSpec,
    DurationRule,
    Granularity,
    NoticeRule,
    OnViolation,
    OverlapRule,
    Rule,
    Scope,
    TypeRules,
    WorkingTimeRule,
)

from .calendar_helpers import level
from .free_helpers import oracle
from .rule_helpers import NO_HOLIDAYS

ZONES = (
    "UTC",
    "Europe/Berlin",
    "America/New_York",
    "America/Havana",
    "Australia/Lord_Howe",
    "Asia/Kolkata",
)


@cache
def change_days(name: str) -> tuple[date, ...]:
    """The local dates in 2026–2027 on which the zone's offset changes (an ordinary date where it never does)."""
    tz = zone(name)

    def offset(day: date) -> timedelta | None:
        return to_utc(datetime.combine(day, time()), tz).astimezone(tz).utcoffset()

    days = [date(2026, 1, 1) + timedelta(days=n) for n in range(2 * 365)]
    return tuple(day for day in days if offset(day) != offset(day + timedelta(days=1))) or (date(2026, 6, 10),)


@dataclass(frozen=True)
class Scenario:
    query: FreeQuery
    resources: tuple[ResourceFacts, ...]
    existing: tuple[BookingSpec, ...]
    periods: tuple[BlockedPeriodSpec, ...]


def severity(draw: st.DrawFn) -> OnViolation:
    return draw(st.sampled_from([OnViolation.REJECT, OnViolation.WARN]))


@st.composite
def week(draw: st.DrawFn) -> WeekPattern:
    """Mostly office-like days (one span from 06:00–10:00 to 15:00–20:00), some closed."""
    days: list[tuple[Hours, ...]] = []
    for _ in range(7):
        if draw(st.integers(0, 4)) == 0:
            days.append(())
        else:
            start = draw(st.integers(24, 40)) * 15
            days.append((Hours(start, draw(st.integers(60, 80)) * 15),))
    return WeekPattern(None, tuple(days))


@st.composite
def scenarios(draw: st.DrawFn) -> Scenario:
    name = draw(st.sampled_from(ZONES))
    tz = zone(name)
    around = draw(st.sampled_from(change_days(name))) + timedelta(days=draw(st.integers(-1, 1)))
    start = to_utc(datetime.combine(around, time()) + timedelta(minutes=15 * draw(st.integers(0, 95))), tz)
    end = start + timedelta(hours=draw(st.integers(6, 72)))

    granularity = draw(
        st.sampled_from([None, Granularity.ANY, Granularity.MINUTE, Granularity.HALF_DAY, Granularity.DAY])
    )
    rules: TypeRules | None = None
    if granularity is not None:
        minute_step = draw(st.sampled_from([15, 30, 60])) if granularity is Granularity.MINUTE else 1
        found: list[Rule] = []
        if draw(st.booleans()):
            found.append(
                NoticeRule(parse_duration("PT1H"), draw(st.sampled_from([None, parse_duration("P2D")])), severity(draw))
            )
        if draw(st.booleans()):
            found.append(
                DurationRule(
                    draw(st.sampled_from([None, parse_duration("PT1H")])),
                    draw(st.sampled_from([None, parse_duration("PT3H"), parse_duration("P1D")])),
                    severity(draw),
                )
            )
        if draw(st.integers(0, 3)) == 0:
            found.append(WorkingTimeRule(draw(st.sampled_from(list(Scope))), severity(draw)))
        if draw(st.integers(0, 2)) == 0:
            found.append(OverlapRule(frozenset({"other"}), severity(draw)))
        rules = TypeRules(granularity, minute_step, tuple(found))

    if granularity is Granularity.DAY:
        length = draw(st.sampled_from(["P1D", "P2D"]))
    elif granularity is Granularity.HALF_DAY:
        length = draw(st.sampled_from(["PT12H", "P1D"]))
    else:
        length = f"PT{15 * draw(st.integers(1, 16))}M"
    step = default_step(rules) * draw(st.sampled_from([1, 1, 2]))

    resources: list[ResourceFacts] = []
    for index in range(draw(st.integers(1, 2))):
        calendar = None
        if draw(st.integers(0, 2)):
            calendar = resolve([level(f"c{index}", zone=draw(st.sampled_from([name, "UTC"])), weeks=[draw(week())])])
        resources.append(ResourceFacts(f"r{index}", Decimal(draw(st.sampled_from([1, 2, 10]))), calendar))

    amount = draw(st.sampled_from([None, Decimal(1), Decimal("0.5")]))
    existing: list[BookingSpec] = []
    for index in range(draw(st.integers(0, 5))):
        first = start + timedelta(minutes=15 * draw(st.integers(-8, (end - start).days * 96 + 8)))
        resource = draw(st.sampled_from(resources))
        existing.append(
            BookingSpec(
                id=f"b{index}",
                workspace_id=draw(st.sampled_from(["w1", "w2"])),
                blocks=draw(st.sampled_from(list(Blocks))),
                on_conflict=OnConflict.REJECT,
                start=first,
                end=first + timedelta(minutes=15 * draw(st.integers(1, 24))),
                allocations=(Allocation(resource.id, draw(st.sampled_from([None, Decimal(1), Decimal("0.5")]))),),
                booking_type_id=draw(st.sampled_from(["lab", "other"])),
                status=draw(
                    st.sampled_from([BookingStatus.CONFIRMED, BookingStatus.REQUESTED, BookingStatus.CANCELLED])
                ),
            )
        )
    periods: list[BlockedPeriodSpec] = []
    for index in range(draw(st.integers(0, 2))):
        first = start + timedelta(minutes=15 * draw(st.integers(0, (end - start).days * 96 + 4)))
        periods.append(
            BlockedPeriodSpec(
                id=f"p{index}",
                name="Closed",
                start=first,
                end=first + timedelta(minutes=15 * draw(st.integers(1, 16))),
                booking_type_ids=draw(st.sampled_from([frozenset(), frozenset({"lab"}), frozenset({"other"})])),
                resource_ids=draw(st.sampled_from([None, frozenset({"r0"})])),
                on_violation=severity(draw),
            )
        )
    query = FreeQuery(
        start=start,
        end=end,
        length=parse_duration(length),
        step_minutes=step,
        amount=amount,
        tz=tz,
        now=start - timedelta(hours=draw(st.integers(0, 72))),
        workspace_id="w1",
        booking_type_id="lab",
        blocks=draw(st.sampled_from(list(Blocks))),
        rules=rules,
        limit=10_000,
    )
    return Scenario(query, tuple(resources), tuple(existing), tuple(periods))


def answered(scenario: Scenario) -> list[tuple[datetime, datetime]]:
    result = free_slots(scenario.query, scenario.resources, scenario.existing, scenario.periods, NO_HOLIDAYS)
    return [(slot.start, slot.end) for slot in result.slots]


@settings(max_examples=150, deadline=None)
@given(scenarios())
def test_free_slots_are_exactly_the_grid_slots_the_checks_pass(scenario: Scenario) -> None:
    found = answered(scenario)
    event("has slots" if found else "no slots")
    assert found == oracle(scenario.query, scenario.resources, scenario.existing, scenario.periods, NO_HOLIDAYS)
    q = scenario.query
    assert found == sorted(found)
    assert all(q.start <= start < q.end for start, _ in found)


def test_the_strategy_mostly_finds_slots() -> None:
    """Coverage: at least 30% of a fixed run of the strategy's examples have a slot, so the property above isn't
    passing on empty answers."""
    seen: list[bool] = []

    @settings(max_examples=200, deadline=None, derandomize=True, database=None)
    @given(scenarios())
    def run(scenario: Scenario) -> None:
        seen.append(bool(answered(scenario)))

    run()
    assert len(seen) >= 150
    assert sum(seen) / len(seen) >= 0.3, f"{sum(seen)} of {len(seen)} examples have a slot"


@settings(max_examples=150, deadline=None)
@given(scenarios(), st.sampled_from([Granularity.HALF_DAY, Granularity.DAY, Granularity.MINUTE]), st.data())
def test_free_slots_mirror_the_some_scope(scenario: Scenario, granularity: Granularity, data: st.DataObject) -> None:
    """The property above, every example with a `some` rule, over windows long enough to hold whole closed days."""
    rules = TypeRules(granularity, 30, (WorkingTimeRule(Scope.SOME, data.draw(st.sampled_from(list(OnViolation)))),))
    length = data.draw(st.sampled_from(["PT30M", "P1D"] if granularity is Granularity.MINUTE else ["P1D", "P2D"]))
    if granularity is Granularity.HALF_DAY:
        length = data.draw(st.sampled_from(["PT12H", "P1D"]))
    query = replace(
        scenario.query,
        end=scenario.query.start + timedelta(days=9),
        length=parse_duration(length),
        step_minutes=default_step(rules),
        rules=rules,
    )
    scenario = replace(scenario, query=query)
    expected = oracle(query, scenario.resources, scenario.existing, scenario.periods, NO_HOLIDAYS)
    without = oracle(
        replace(query, rules=replace(rules, rules=())),
        scenario.resources,
        scenario.existing,
        scenario.periods,
        NO_HOLIDAYS,
    )
    event("the rule takes slots" if len(expected) < len(without) else "the rule takes none")
    assert answered(scenario) == expected


def test_zone_list_holds_a_midnight_gap() -> None:
    havana: ZoneInfo = zone("America/Havana")
    days = [day + timedelta(days=1) for day in change_days("America/Havana")]
    assert any(to_utc(datetime.combine(day, time()), havana).astimezone(havana).hour == 1 for day in days)
