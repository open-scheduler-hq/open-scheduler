"""Rules limited to resources replace the type's rule of their kind (M10 spec §3.7, §12): a booking's findings are the
type-wide rules' on the resources no limited rule covers, plus the limited rules' on their own resources, as if each
were checked on its part of the booking alone."""

from collections import Counter
from dataclasses import replace
from datetime import timedelta

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.durations import Duration, parse_duration
from open_scheduler.engine.rules import DurationRule, Rule, Scope, Violation, WorkingTimeRule
from open_scheduler.engine.types import BookingSpec

from .rule_helpers import OFFICE_CALENDAR, check, local, rules, spec

RESOURCES = ("r1", "r2", "r3")
CALENDARS = {"r1": OFFICE_CALENDAR, "r2": None, "r3": OFFICE_CALENDAR}
subsets = st.sets(st.sampled_from(RESOURCES), min_size=1).map(frozenset)
hours = st.integers(min_value=1, max_value=12).map(lambda h: parse_duration(f"PT{h}H"))


def _narrowed(booking: BookingSpec, keep: frozenset[str]) -> BookingSpec:
    return replace(booking, allocations=tuple(a for a in booking.allocations if a.resource_id in keep))


def _found(booking: BookingSpec, items: tuple[Rule, ...]) -> Counter[str]:
    return Counter(v.code for v in _checked(booking, items))


def _checked(booking: BookingSpec, items: tuple[Rule, ...]) -> list[Violation]:
    return check(booking, type_rules=rules(*items), calendars=CALENDARS, now=local(2027, 1, 1))


@settings(max_examples=300, deadline=None)
@given(
    booked=subsets,
    limited_to=subsets,
    start_hour=st.integers(min_value=0, max_value=20),
    minutes=st.integers(min_value=15, max_value=12 * 60),
    wide_max=hours,
    own_max=hours,
    wide_scope=st.sampled_from(list(Scope)),
    own_scope=st.sampled_from(list(Scope)),
)
def test_limited_rules_replace_the_type_rule(
    booked: frozenset[str],
    limited_to: frozenset[str],
    start_hour: int,
    minutes: int,
    wide_max: Duration,
    own_max: Duration,
    wide_scope: Scope,
    own_scope: Scope,
) -> None:
    start = local(2027, 1, 4, start_hour)
    booking = spec("b", start, start + timedelta(minutes=minutes), *sorted(booked))
    wide: tuple[Rule, ...] = (DurationRule(None, wide_max), WorkingTimeRule(wide_scope))
    own: tuple[Rule, ...] = (
        DurationRule(None, own_max, resource_ids=limited_to),
        WorkingTimeRule(own_scope, resource_ids=limited_to),
    )
    unlimited_own: tuple[Rule, ...] = (DurationRule(None, own_max), WorkingTimeRule(own_scope))
    expected: Counter[str] = Counter()
    if rest := booked - limited_to:
        expected += _found(_narrowed(booking, rest), wide)
    if mine := booked & limited_to:
        expected += _found(_narrowed(booking, mine), unlimited_own)
    assert _found(booking, (*wide, *own)) == expected
