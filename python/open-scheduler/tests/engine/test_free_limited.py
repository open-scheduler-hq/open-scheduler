"""Free time honours rules limited to resources (M10 spec §3.7): each asked resource meets the rules that cover it."""

from datetime import datetime, timedelta
from decimal import Decimal

from open_scheduler.engine import Allocation, Blocks, BookingSpec, OnConflict
from open_scheduler.engine.free import FreeResult, ResourceFacts, free_slots
from open_scheduler.engine.rules import NoticeRule, OverlapRule, Scope, TypeRules, WorkingTimeRule

from .free_helpers import query
from .rule_helpers import OFFICE_CALENDAR, d, local

NOW = local(2026, 12, 14, 10)
QUICK = ResourceFacts("quick", Decimal(1), None)
SLOW = ResourceFacts("slow", Decimal(1), None)
R1 = ResourceFacts("r1", Decimal(1), OFFICE_CALENDAR)
R2 = ResourceFacts("r2", Decimal(1), None)
DAY_AHEAD = (local(2026, 12, 14, 10), local(2026, 12, 16, 0))
NIGHT = (local(2026, 12, 14, 22), local(2026, 12, 15, 2))


def first(result: FreeResult) -> datetime:
    assert result.slots
    return result.slots[0].start


def test_a_notice_rule_limited_to_a_resource_replaces_the_type_rule_there() -> None:
    rules = TypeRules(
        rules=(NoticeRule(d("P1D"), None), NoticeRule(d("PT1H"), None, resource_ids=frozenset({"quick"})))
    )
    q = query(*DAY_AHEAD, length="PT1H", rules=rules, now=NOW)
    assert first(free_slots(q, [QUICK], [], [])) == NOW + timedelta(hours=1)
    assert first(free_slots(q, [SLOW], [], [])) >= NOW + timedelta(days=1)
    assert first(free_slots(q, [QUICK, SLOW], [], [])) >= NOW + timedelta(days=1)


def test_a_working_time_rule_limited_to_one_resource_leaves_the_other_its_nights() -> None:
    rules = TypeRules(rules=(WorkingTimeRule(resource_ids=frozenset({"r1"})),))
    q = query(*NIGHT, length="PT1H", rules=rules)
    assert free_slots(q, [R2], [], []).slots
    assert not free_slots(q, [R1], [], []).slots
    assert not free_slots(q, [R1, R2], [], []).slots


def test_a_resource_no_working_time_rule_covers_gets_whole_slot_working_time() -> None:
    rules = TypeRules(rules=(WorkingTimeRule(Scope.SOME, resource_ids=frozenset({"r1"})),))
    q = query(local(2026, 12, 14, 16), local(2026, 12, 14, 16, 1), length="PT2H", rules=rules)  # 16:00-18:00
    other = ResourceFacts("r2", Decimal(1), OFFICE_CALENDAR)
    assert free_slots(q, [R1], [], []).slots  # some of it is in r1's working time, as its rule asks
    assert not free_slots(q, [other], [], []).slots  # r2 alone: as a type without a working-time rule


def test_an_overlap_rule_limited_to_one_resource_doesnt_cut_the_other() -> None:
    rules = TypeRules(rules=(OverlapRule(resource_ids=frozenset({"r1"})),))
    window = (local(2026, 12, 14, 9), local(2026, 12, 14, 10))
    taken = BookingSpec(
        id="b1",
        workspace_id="w1",
        blocks=Blocks.SHARED,
        on_conflict=OnConflict.REJECT,
        start=local(2026, 12, 14, 8),
        end=local(2026, 12, 14, 12),
        allocations=(Allocation("r1", Decimal(0)), Allocation("r2", Decimal(0))),
        booking_type_id="lab",
    )
    wide = ResourceFacts("r2", Decimal(10), None)
    room = ResourceFacts("r1", Decimal(10), None)
    assert free_slots(query(*window, rules=rules), [wide], [taken], []).slots
    assert not free_slots(query(*window, rules=rules), [room], [taken], []).slots
