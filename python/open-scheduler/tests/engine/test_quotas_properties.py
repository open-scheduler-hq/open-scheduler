"""The date-by-date bucket allocation against a brute-force maximum flow (spec §6.3, §12): on small random cases, it
leaves exactly as much over quota as the best any allocation can do."""

import random
from datetime import date, timedelta
from decimal import Decimal
from typing import Literal

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.quotas import Bucket, allocate

FIRST = date(2027, 1, 1)
RANGE = 12  # dates are FIRST … FIRST + 11
KINDS: tuple[Literal["allowance", "grant"], ...] = ("allowance", "grant")


@st.composite
def bounds(draw: st.DrawFn) -> tuple[date | None, date | None]:
    first = draw(st.none() | st.integers(0, RANGE - 1).map(lambda d: FIRST + timedelta(days=d)))
    last = draw(st.none() | st.integers(0, RANGE - 1).map(lambda d: FIRST + timedelta(days=d)))
    if first is not None and last is not None and last < first:
        first, last = last, first
    return first, last


@st.composite
def cases(draw: st.DrawFn) -> tuple[dict[date, Decimal], list[Bucket]]:
    offsets = draw(st.lists(st.integers(0, RANGE - 1), max_size=5, unique=True))
    usage = {FIRST + timedelta(days=d): Decimal(draw(st.integers(0, 3))) for d in offsets}
    found: list[Bucket] = []
    for index in range(draw(st.integers(0, 3))):
        first, last = draw(bounds())
        kind = draw(st.sampled_from(KINDS))
        found.append(Bucket(Decimal(draw(st.integers(0, 3))), first, last, kind, index))
    return usage, found


def max_flow(usage: dict[date, Decimal], found: list[Bucket]) -> int:
    """The most usage any allocation can cover: augmenting paths over unit capacities (Ford–Fulkerson)."""
    dates = sorted(usage)
    need = {day: int(usage[day]) for day in dates}
    left = [int(bucket.amount) for bucket in found]
    flow: dict[tuple[date, int], int] = {}
    total = 0

    def augment(day: date, seen: set[int]) -> bool:
        for index, bucket in enumerate(found):
            if index in seen or not bucket.valid_on(day):
                continue
            seen.add(index)
            if left[index] > 0:
                left[index] -= 1
                flow[day, index] = flow.get((day, index), 0) + 1
                return True
            # The bucket is full: move one unit of another date to another bucket, if that date can.
            for other in dates:
                if flow.get((other, index), 0) > 0 and augment(other, seen):
                    flow[other, index] -= 1
                    flow[day, index] = flow.get((day, index), 0) + 1
                    return True
        return False

    for day in dates:
        while need[day] > 0 and augment(day, set()):
            need[day] -= 1
            total += 1
    return total


@settings(max_examples=500, deadline=None)
@given(cases())
def test_the_allocation_leaves_as_little_over_quota_as_possible(case: tuple[dict[date, Decimal], list[Bucket]]) -> None:
    usage, found = case
    allocated = allocate(usage, found)
    assert sum(allocated.over.values(), Decimal(0)) == sum(usage.values(), Decimal(0)) - max_flow(usage, found)


@settings(max_examples=300, deadline=None)
@given(cases())
def test_no_bucket_gives_more_than_it_holds_or_on_dates_its_not_valid(
    case: tuple[dict[date, Decimal], list[Bucket]],
) -> None:
    usage, found = case
    allocated = allocate(usage, found)
    assert all(Decimal(0) <= left <= bucket.amount for left, bucket in zip(allocated.left, found, strict=True))
    assert all(amount > 0 for amount in allocated.over.values())
    given_out = sum((bucket.amount - left for bucket, left in zip(found, allocated.left, strict=True)), Decimal(0))
    assert given_out + sum(allocated.over.values(), Decimal(0)) == sum(usage.values(), Decimal(0))
    for day, amount in usage.items():
        if amount and not any(bucket.valid_on(day) for bucket in found):
            assert allocated.over[day] == amount


@settings(max_examples=300, deadline=None)
@given(cases(), st.randoms(use_true_random=False))
def test_the_order_buckets_come_in_doesnt_matter(
    case: tuple[dict[date, Decimal], list[Bucket]], shuffler: random.Random
) -> None:
    usage, found = case
    shuffled = list(found)
    shuffler.shuffle(shuffled)
    assert allocate(usage, shuffled).over == allocate(usage, found).over
