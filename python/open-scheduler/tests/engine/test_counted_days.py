"""The days on which a quota counts a booking type (M2 spec §6.1): a type that joins or leaves from a day on. Each
function is compared with the same thing done to a set of days."""

from datetime import date, timedelta
from itertools import pairwise

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.engine.counted_days import ALWAYS, Spans, cut_from, holds, overlap, union, with_days_from, within

START = date(2027, 1, 1)
DAYS = [START + timedelta(days=n) for n in range(24)]
CHANGES = st.lists(st.tuples(st.booleans(), st.sampled_from(DAYS)), max_size=8)  # joins (True) or leaves, from a day on


def after(changes: list[tuple[bool, date]]) -> tuple[Spans, set[date]]:
    """The spans after these changes, and the days they should have."""
    spans: Spans = ()
    days: set[date] = set()
    for joins, since in changes:
        later = {day for day in DAYS if day >= since}
        spans = with_days_from(spans, since) if joins else cut_from(spans, since)
        days = days | later if joins else days - later
    return spans, days


@given(CHANGES)
def test_spans_hold_the_days_of_the_changes(changes: list[tuple[bool, date]]) -> None:
    spans, days = after(changes)
    assert {day for day in DAYS if holds(spans, day)} == days


@given(CHANGES)
def test_spans_are_in_order_and_apart(changes: list[tuple[bool, date]]) -> None:
    """So the same days are always stored the same way, and "always" is seen as such."""
    spans, _ = after(changes)
    for first, last in spans:
        assert first is None or last is None or first <= last
    for (_, last), (first, _) in pairwise(spans):
        assert last is not None and first is not None
        assert first > last + timedelta(days=1)


@given(CHANGES, st.sampled_from(DAYS), st.sampled_from(DAYS))
def test_overlap_is_having_a_day_in_common(changes: list[tuple[bool, date]], one: date, other: date) -> None:
    spans, days = after(changes)
    first, last = min(one, other), max(one, other)
    assert overlap(spans, (first, last)) == bool(days & {day for day in DAYS if first <= day <= last})


@given(CHANGES, CHANGES, CHANGES)
def test_the_days_of_several_types_together(
    one: list[tuple[bool, date]], other: list[tuple[bool, date]], third: list[tuple[bool, date]]
) -> None:
    (a, days_a), (b, days_b), (c, days_c) = after(one), after(other), after(third)
    both = union([*a, *b])
    assert {day for day in DAYS if holds(both, day)} == days_a | days_b
    assert within(a, both) and within(b, both)
    # A type that counts on the last day counts on, so these days tell of the later ones too.
    assert within(c, both) == (days_c <= days_a | days_b)
    always = union([*a, *cut_from(ALWAYS, START), *b])  # with a type that counted before all of these days
    assert holds(always, date.min) and {day for day in DAYS if holds(always, day)} == days_a | days_b


def test_one_type_takes_over_from_another() -> None:
    before, since = cut_from(ALWAYS, START), with_days_from((), START)
    assert union([*since, *before]) == ALWAYS and within(ALWAYS, union([*before, *since]))
    assert not within(ALWAYS, union([*before, *with_days_from((), START + timedelta(days=1))]))
    assert union([]) == () and within((), ()) and within((), before) and not within(before, ())


def test_a_type_that_comes_back_on_the_day_it_left_counts_always_again() -> None:
    left = cut_from(ALWAYS, START)
    assert left == ((None, START - timedelta(days=1)),)
    assert with_days_from(left, START) == ALWAYS
    assert with_days_from(left, START - timedelta(days=9)) == ALWAYS
    later = START + timedelta(days=1)
    assert with_days_from(left, later) == ((None, START - timedelta(days=1)), (later, None))


def test_without_a_day_a_type_counts_always_or_never() -> None:
    some = with_days_from((), START)
    assert with_days_from(some, None) == ALWAYS
    assert cut_from(some, None) == ()


@pytest.mark.parametrize("day", [date.min, date.max])
def test_the_calendars_ends(day: date) -> None:
    assert holds(with_days_from((), day), date.max)
    assert not holds(cut_from(ALWAYS, day), day)
    assert with_days_from(cut_from(ALWAYS, day), day) == ALWAYS


def test_open_ends_overlap() -> None:
    until, since = ((None, START),), ((START, None),)
    assert overlap(until, (START, None)) and overlap(since, (None, START)) and overlap(ALWAYS, (None, None))
    assert not overlap(until, (START + timedelta(days=1), None))
    assert not overlap(since, (None, START - timedelta(days=1)))
    assert not overlap((), (None, None))
