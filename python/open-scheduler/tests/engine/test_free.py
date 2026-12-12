"""Free time in the engine (M9 spec §5.1; part D plan, decisions 2–4): examples."""

from datetime import date, datetime, timedelta
from decimal import Decimal

from open_scheduler.engine import Allocation, Blocks, BookingSpec, BookingStatus, OnConflict
from open_scheduler.engine.calendars import CalendarException, resolve
from open_scheduler.engine.free import FreeResult, ResourceFacts, candidate_slots, default_step, free_slots
from open_scheduler.engine.localtime import to_utc, zone
from open_scheduler.engine.rules import (
    BlockedPeriodSpec,
    DurationRule,
    Granularity,
    NoticeRule,
    OnViolation,
    OverlapRule,
    Scope,
    TypeRules,
    WorkingTimeRule,
)

from .calendar_helpers import OFFICE, level, week
from .free_helpers import oracle, query
from .rule_helpers import BERLIN, NO_HOLIDAYS, OFFICE_CALENDAR, d, local

MICROSCOPE = ResourceFacts("scope", Decimal(1), OFFICE_CALENDAR)
HAVANA = zone("America/Havana")


def booking(
    id: str,
    start: datetime,
    end: datetime,
    *allocations: tuple[str, Decimal | None],
    type_id: str = "lab",
    workspace: str = "w1",
    blocks: Blocks = Blocks.SHARED,
    status: BookingStatus = BookingStatus.CONFIRMED,
) -> BookingSpec:
    return BookingSpec(
        id=id,
        workspace_id=workspace,
        blocks=blocks,
        on_conflict=OnConflict.REJECT,
        start=start,
        end=end,
        allocations=tuple(Allocation(r, a) for r, a in allocations),
        booking_type_id=type_id,
        status=status,
    )


def period(
    start: datetime, end: datetime, *, types: frozenset[str] = frozenset(), warn: bool = False
) -> BlockedPeriodSpec:
    return BlockedPeriodSpec(
        id="p1",
        name="Closed",
        start=start,
        end=end,
        booking_type_ids=types,
        resource_ids=None,
        on_violation=OnViolation.WARN if warn else OnViolation.REJECT,
    )


def starts(result: FreeResult) -> list[datetime]:
    return [slot.start for slot in result.slots]


def day_starts(day: int, first: int, last: int) -> list[datetime]:
    """Half-hourly local starts on 14+day December 2026 from hour `first` to `last` (inclusive)."""
    found: list[datetime] = []
    moment = local(2026, 12, 14 + day, first)
    while moment <= local(2026, 12, 14 + day, last):
        found.append(moment)
        moment += timedelta(minutes=30)
    return found


WEEK = (local(2026, 12, 14), local(2026, 12, 17))  # Monday to Thursday 00:00


def test_a_microscope_is_free_around_a_booking_inside_opening_hours() -> None:
    taken = booking("b1", local(2026, 12, 15, 9), local(2026, 12, 15, 11), ("scope", None))
    result = free_slots(query(*WEEK), [MICROSCOPE], [taken], [])
    assert starts(result) == day_starts(0, 9, 15) + day_starts(1, 11, 15) + day_starts(2, 9, 15)
    assert all(slot.end - slot.start == timedelta(hours=2) for slot in result.slots)
    assert not result.cut


def test_a_blocked_period_removes_the_slots_touching_it_whether_it_rejects_or_warns() -> None:
    closed = period(local(2026, 12, 16, 12), local(2026, 12, 16, 14), warn=True)
    found = starts(free_slots(query(*WEEK), [MICROSCOPE], [], [closed]))
    wednesday = [s for s in found if s >= local(2026, 12, 16)]
    assert wednesday == day_starts(2, 9, 10) + day_starts(2, 14, 15)
    other = period(local(2026, 12, 16, 12), local(2026, 12, 16, 14), types=frozenset({"desk"}))
    assert len(free_slots(query(*WEEK), [MICROSCOPE], [], [other]).slots) == 39


def test_notice_rules_cut_both_ends_even_when_they_only_warn() -> None:
    rules = TypeRules(rules=(NoticeRule(d("P1D"), d("P2D"), OnViolation.WARN),))
    result = free_slots(query(*WEEK, rules=rules, now=local(2026, 12, 14, 10)), [MICROSCOPE], [], [])
    assert starts(result) == day_starts(1, 10, 15) + day_starts(2, 9, 10)


def test_capacity_counts_amounts_and_the_pools_the_booking_would_count_in() -> None:
    room = ResourceFacts("room", Decimal(10), None)
    window = (local(2026, 12, 14, 9), local(2026, 12, 14, 10))
    seven = booking("b1", local(2026, 12, 14, 8), local(2026, 12, 14, 12), ("room", Decimal(7)))
    assert free_slots(query(*window, amount=Decimal(3)), [room], [seven], []).slots
    assert not free_slots(query(*window, amount=Decimal(4)), [room], [seven], []).slots
    other_shared = booking("b2", local(2026, 12, 14, 8), local(2026, 12, 14, 12), ("room", Decimal(9)), workspace="w2")
    other_own = booking(
        "b3",
        local(2026, 12, 14, 8),
        local(2026, 12, 14, 12),
        ("room", Decimal(9)),
        workspace="w2",
        blocks=Blocks.WORKSPACE,
    )
    assert not free_slots(query(*window, amount=Decimal(3)), [room], [other_shared], []).slots
    assert free_slots(query(*window, amount=Decimal(3)), [room], [other_own], []).slots


def test_a_whole_capacity_amount_needs_the_room_empty() -> None:
    room = ResourceFacts("room", Decimal(10), None)
    window = (local(2026, 12, 14, 9), local(2026, 12, 14, 10))
    one = booking("b1", local(2026, 12, 14, 8), local(2026, 12, 14, 12), ("room", Decimal(1)))
    assert not free_slots(query(*window, amount=None), [room], [one], []).slots
    assert free_slots(query(*window, amount=None), [room], [], []).slots


def test_an_overlap_rule_finds_the_other_types_booking_and_a_declined_one_holds_nothing() -> None:
    room = ResourceFacts("room", Decimal(10), None)
    window = (local(2026, 12, 14, 9), local(2026, 12, 14, 10))
    rules = TypeRules(rules=(OverlapRule(frozenset({"maintenance"})),))
    service = booking(
        "b1", local(2026, 12, 14, 8), local(2026, 12, 14, 12), ("room", Decimal(1)), type_id="maintenance"
    )
    assert not free_slots(query(*window, rules=rules), [room], [service], []).slots
    declined = booking(
        "b2",
        local(2026, 12, 14, 8),
        local(2026, 12, 14, 12),
        ("room", None),
        type_id="maintenance",
        status=BookingStatus.DECLINED,
    )
    assert free_slots(query(*window, rules=rules), [room], [declined], []).slots


def test_a_day_type_offers_local_days_across_a_dst_change() -> None:
    person = ResourceFacts("anna", Decimal(1), None)
    rules = TypeRules(Granularity.DAY, 1440)
    window = (local(2026, 3, 28), local(2026, 3, 31))
    result = free_slots(query(*window, length="P1D", step=1440, rules=rules), [person], [], [])
    assert [(s.start, s.end) for s in result.slots] == [
        (local(2026, 3, 28), local(2026, 3, 29)),
        (local(2026, 3, 29), local(2026, 3, 30)),
        (local(2026, 3, 30), local(2026, 3, 31)),
    ]
    assert result.slots[1].end - result.slots[1].start == timedelta(hours=23)


def test_a_day_type_ignores_whole_slot_working_time_but_keeps_its_own_rule() -> None:
    """The plan review's C1: a working week of 09:00–17:00 doesn't make every day of leave 'busy'."""
    person = ResourceFacts("anna", Decimal(1), OFFICE_CALENDAR)
    window = (local(2026, 12, 14), local(2026, 12, 21))  # Monday to the next Monday
    plain = TypeRules(Granularity.DAY, 1440)
    assert len(free_slots(query(*window, length="P1D", step=1440, rules=plain), [person], [], []).slots) == 7
    ends = TypeRules(Granularity.DAY, 1440, (WorkingTimeRule(Scope.ENDPOINTS),))
    found = free_slots(query(*window, length="P1D", step=1440, rules=ends), [person], [], [])
    assert all(slot.start.astimezone(BERLIN).weekday() < 5 for slot in found.slots)


def test_a_day_slot_on_a_midnight_gap_day_starts_when_the_clocks_jump_and_lasts_the_local_day() -> None:
    """America/Havana skips 00:00–01:00 on 8 March 2026: the day starts at 01:00 and still ends at the next midnight."""
    person = ResourceFacts("anna", Decimal(1), None)
    rules = TypeRules(Granularity.DAY, 1440)
    start = to_utc(datetime(2026, 3, 7), HAVANA)
    end = to_utc(datetime(2026, 3, 10), HAVANA)
    result = free_slots(query(start, end, length="P1D", step=1440, rules=rules, tz=HAVANA), [person], [], [])
    day = next(s for s in result.slots if s.start.astimezone(HAVANA).date() == date(2026, 3, 8))
    assert day.start.astimezone(HAVANA).hour == 1
    assert day.end == to_utc(datetime(2026, 3, 9), HAVANA)


def test_the_step_grid_rounds_up_and_moves_skipped_times_forward_by_the_gap() -> None:
    q = query(local(2026, 12, 14, 7, 10), local(2026, 12, 14, 9))
    assert [s for s, _ in candidate_slots(q)][:2] == [local(2026, 12, 14, 7, 30), local(2026, 12, 14, 8)]
    spring = query(local(2026, 3, 29, 1), local(2026, 3, 29, 5))
    walls = [s.astimezone(BERLIN).strftime("%H:%M") for s, _ in candidate_slots(spring)]
    assert walls == ["01:00", "01:30", "03:00", "03:30", "04:00", "04:30"]
    autumn = query(local(2026, 10, 25, 1), to_utc(datetime(2026, 10, 25, 4), BERLIN))
    found = [s for s, _ in candidate_slots(autumn)]
    assert len(found) == len(set(found))
    assert [s.astimezone(BERLIN).strftime("%H:%M") for s in found] == [
        "01:00",
        "01:30",
        "02:00",
        "02:30",
        "03:00",
        "03:30",
    ]


def test_the_default_step_is_on_the_types_grid() -> None:
    assert default_step(None) == 30
    assert default_step(TypeRules(Granularity.MINUTE, 15)) == 30
    assert default_step(TypeRules(Granularity.MINUTE, 60)) == 60
    assert default_step(TypeRules(Granularity.MINUTE, 45)) == 45
    assert default_step(TypeRules(Granularity.MINUTE, 20)) == 40
    assert default_step(TypeRules(Granularity.HALF_DAY, 1)) == 720
    assert default_step(TypeRules(Granularity.DAY, 1)) == 1440
    assert default_step(TypeRules(Granularity.ANY, 1)) == 30


def test_a_booking_that_starts_before_the_window_is_counted() -> None:
    early = booking("b1", local(2026, 12, 14, 8), local(2026, 12, 14, 10), ("scope", None))
    result = free_slots(query(local(2026, 12, 14, 9), local(2026, 12, 14, 11)), [MICROSCOPE], [early], [])
    assert starts(result) == [local(2026, 12, 14, 10), local(2026, 12, 14, 10, 30)]


def test_two_resources_are_free_together_only() -> None:
    other = ResourceFacts("other", Decimal(1), None)
    taken = booking("b1", local(2026, 12, 14, 9), local(2026, 12, 14, 12), ("other", None))
    found = starts(free_slots(query(local(2026, 12, 14), local(2026, 12, 15)), [MICROSCOPE, other], [taken], []))
    assert found == day_starts(0, 12, 15)


def test_the_answer_is_cut_at_its_limit() -> None:
    free = ResourceFacts("free", Decimal(1), None)
    result = free_slots(query(local(2026, 12, 14), local(2026, 12, 16)), [free], [], [])
    assert len(result.slots) == 50
    assert result.cut


def test_without_a_calendar_any_time_is_working_time_and_the_oracle_agrees() -> None:
    free = ResourceFacts("free", Decimal(1), None)
    q = query(local(2026, 12, 14, 22), local(2026, 12, 15, 2), limit=500)
    result = free_slots(q, [free], [], [])
    assert starts(result)[0] == local(2026, 12, 14, 22)
    assert [(s.start, s.end) for s in result.slots] == oracle(q, [free], [], [], NO_HOLIDAYS)


def test_a_calendar_with_another_zone_counts_in_its_own_zone() -> None:
    """The resource's calendar is in New York; the workspace is in Berlin."""
    new_york = resolve([level("ny", zone="America/New_York", weeks=[OFFICE])])
    remote = ResourceFacts("remote", Decimal(1), new_york)
    found = starts(free_slots(query(local(2026, 12, 14), local(2026, 12, 15)), [remote], [], []))
    assert found[0] == local(2026, 12, 14, 15)  # 09:00 in New York


def test_a_timed_type_with_its_own_working_time_rule_offers_what_the_rule_lets_a_booking_take() -> None:
    """Review M9D I3: a day-long loan with an `endpoints` rule starts and ends in opening hours, across the night; the
    oracle (the booking check) agrees. Without a rule of its own, a timed type keeps whole-slot working time."""
    window = (local(2026, 12, 14), local(2026, 12, 17))
    ends = TypeRules(Granularity.MINUTE, 30, (WorkingTimeRule(Scope.ENDPOINTS),))
    loan = query(*window, length="P1D", rules=ends)
    found = free_slots(loan, [MICROSCOPE], [], [])
    assert starts(found)[0] == local(2026, 12, 14, 9) and len(found.slots) > 0
    assert [(s.start, s.end) for s in found.slots] == oracle(loan, [MICROSCOPE], [], [])[:50]
    whole = TypeRules(Granularity.MINUTE, 30, (WorkingTimeRule(Scope.ENTIRE),))
    assert free_slots(query(*window, length="P1D", rules=whole), [MICROSCOPE], [], []).slots == ()
    plain = TypeRules(Granularity.MINUTE, 30)
    assert free_slots(query(*window, length="P1D", rules=plain), [MICROSCOPE], [], []).slots == ()


def test_a_half_day_type_with_the_some_scope_leaves_out_the_halves_nobody_works() -> None:
    """The vacation pack's rule: no day of leave on a weekend or a holiday alone, while Friday to Monday is offered."""
    holiday = CalendarException(date(2026, 12, 16), date(2026, 12, 16), ())
    closed = resolve([level("office", weeks=[OFFICE], exceptions=[holiday])])
    anna = ResourceFacts("anna", Decimal(1), closed)
    window = (local(2026, 12, 14), local(2026, 12, 21))  # Monday to the next Monday
    some = TypeRules(Granularity.HALF_DAY, 1, (WorkingTimeRule(Scope.SOME),))
    days = free_slots(query(*window, length="P1D", step=1440, rules=some), [anna], [], [])
    assert starts(days) == [local(2026, 12, day) for day in (14, 15, 17, 18)]
    long = free_slots(query(*window, length="P4D", step=1440, rules=some), [anna], [], [])
    assert starts(long) == [local(2026, 12, day) for day in range(14, 21)]


def test_a_some_rule_on_a_one_minute_grid_answers_quickly() -> None:
    """20 resources that share no working time, over 62 days: each start is judged from working time computed once."""
    import time

    nobody = resolve([level("never", weeks=[week()])])
    everyone = [ResourceFacts(f"r{n}", Decimal(1), OFFICE_CALENDAR) for n in range(19)]
    start = local(2027, 1, 4)
    rules = TypeRules(Granularity.MINUTE, 1, (WorkingTimeRule(Scope.SOME),))
    many = query(start, start + timedelta(days=62), step=1, rules=rules)
    began = time.perf_counter()
    assert free_slots(many, [*everyone, ResourceFacts("r19", Decimal(1), nobody)], [], []).slots == ()
    assert time.perf_counter() - began < 3


def test_a_window_the_notice_rule_refuses_answers_quickly() -> None:
    """Review M9D I5: 62 days on a one-minute grid, 20 resources, an `endpoints` rule, and a notice that refuses every
    start: the notice bounds clip the starts before any rule is checked."""
    import time

    everyone = [ResourceFacts(f"r{n}", Decimal(1), OFFICE_CALENDAR) for n in range(20)]
    start = local(2027, 1, 4)
    for scope in (Scope.ENDPOINTS, Scope.ENTIRE):
        rules = TypeRules(Granularity.MINUTE, 1, (NoticeRule(None, d("P1D")), WorkingTimeRule(scope)))
        far = query(start, start + timedelta(days=62), step=1, rules=rules, now=start - timedelta(days=400))
        began = time.perf_counter()
        assert free_slots(far, everyone, [], []).slots == ()
        assert time.perf_counter() - began < 3, scope


def test_an_endpoints_rule_on_a_one_minute_grid_answers_quickly() -> None:
    """Review M9D I5: with every start allowed by the notice, the endpoints are pre-checked against working time
    computed once per resource, and only the slots that pass meet the booking check."""
    import time

    everyone = [ResourceFacts(f"r{n}", Decimal(1), OFFICE_CALENDAR) for n in range(20)]
    start = local(2027, 1, 4)
    rules = TypeRules(Granularity.MINUTE, 1, (WorkingTimeRule(Scope.ENDPOINTS),))
    many = query(start, start + timedelta(days=62), length="PT20H", step=1, rules=rules, limit=50)
    began = time.perf_counter()
    found = free_slots(many, everyone, [], [])
    assert time.perf_counter() - began < 3
    assert found.slots == () or all(s.start.astimezone(BERLIN).hour >= 9 for s in found.slots)


def test_a_duration_rule_that_refuses_every_slot_answers_quickly() -> None:
    """Review M9D I5: the cheap rules (duration, notice) are checked before working time, so a length the type never
    allows doesn't walk each resource's calendar for every start."""
    import time

    everyone = [ResourceFacts(f"r{n}", Decimal(1), OFFICE_CALENDAR) for n in range(20)]
    start = local(2027, 1, 4)
    for scope in (Scope.ENDPOINTS, Scope.ENTIRE):
        rules = TypeRules(Granularity.MINUTE, 1, (DurationRule(None, d("PT1H")), WorkingTimeRule(scope)))
        long = query(start, start + timedelta(days=62), step=1, rules=rules, now=start - timedelta(days=1))
        began = time.perf_counter()
        assert free_slots(long, everyone, [], []).slots == ()
        assert time.perf_counter() - began < 3, scope
