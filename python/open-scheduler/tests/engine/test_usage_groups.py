"""Quotas per group (M8 spec §14.9): a booking counts in the balance of every group its person is in that the quota
covers, whatever the groups' order, and it's refused as soon as one of those balances is full. So one group more never
gives anyone more."""

from collections.abc import Collection
from dataclasses import replace
from datetime import date
from decimal import Decimal

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine import Allocation, BookingSpec, BookingStatus
from open_scheduler.engine.calendars import Calendar
from open_scheduler.engine.quotas import (
    QuotaCheck,
    QuotaPer,
    QuotaPeriod,
    QuotaSpec,
    QuotaUnit,
    SubjectUsage,
    buckets,
    check_quota,
)
from open_scheduler.engine.usage import booking_usage

from .quota_helpers import BERLIN, HOLIDAYS, MORNINGS, booking, local, n, quota

GROUPS = ["lab-a", "lab-b", "students", "staff"]
MONDAY = date(2027, 1, 11)


def per_group(*covered: str, unit: QuotaUnit = QuotaUnit.HOURS, allowance: Decimal | None = Decimal(10)) -> QuotaSpec:
    spec = quota(unit, QuotaPer.GROUP, QuotaPeriod.WEEK, allowance=allowance)
    return replace(spec, group_ids=frozenset(covered))


def used(
    spec: QuotaSpec, item: BookingSpec, groups: Collection[str] | None, calendar: Calendar | None = None
) -> dict[str, dict[date, Decimal]]:
    resources = [allocation.resource_id for allocation in item.allocations]
    return booking_usage(spec, item, dict.fromkeys(resources, calendar), BERLIN, HOLIDAYS, groups=groups)


def two_hours(**changes: object) -> BookingSpec:
    return replace(booking(local(2027, 1, 11, 9), local(2027, 1, 11, 11)), **changes)  # pyright: ignore[reportArgumentType]


def test_it_counts_whole_in_every_covered_group_of_the_person() -> None:
    found = used(per_group("lab-a", "students"), two_hours(), ["students", "staff", "lab-a"])
    assert found == {"lab-a": {MONDAY: n("2")}, "students": {MONDAY: n("2")}}


def test_a_person_in_none_of_the_groups_uses_nothing() -> None:
    assert used(per_group("lab-a"), two_hours(), ["lab-b", "staff"]) == {}
    assert used(per_group("lab-a"), two_hours(), []) == {}


def test_a_quota_left_without_groups_counts_nobody() -> None:
    assert used(per_group(), two_hours(), ["lab-a"]) == {}
    assert used(per_group(), two_hours(), None) == {}  # so nobody's groups need looking up either


def test_a_booking_for_nobody_or_not_active_uses_nothing() -> None:
    assert used(per_group("lab-a"), two_hours(booked_for=None), None) == {}
    assert used(per_group("lab-a"), two_hours(status=BookingStatus.CANCELLED), ["lab-a"]) == {}


def test_groups_nobody_looked_up_are_a_mistake_not_an_empty_answer() -> None:
    """A caller that forgets them must not let the booking past its limit."""
    with pytest.raises(ValueError, match="groups"):
        used(per_group("lab-a"), two_hours(), None)
    assert used(quota(QuotaUnit.HOURS, QuotaPer.USER), two_hours(), None) == {"alice": {MONDAY: n("2")}}


def test_two_resources_count_the_time_once_and_by_share_each() -> None:
    item = two_hours(allocations=(Allocation("r1", n("50")), Allocation("r2")))
    assert used(per_group("lab-a"), item, ["lab-a"]) == {"lab-a": {MONDAY: n("2")}}
    share = replace(per_group("lab-a"), weight="share")
    found = booking_usage(
        share, item, {"r1": None, "r2": None}, BERLIN, HOLIDAYS, {"r1": n("100"), "r2": n("100")}, groups=["lab-a"]
    )
    assert found == {"lab-a": {MONDAY: n("3")}}  # half of r1 and all of r2


def test_working_time_is_the_resources() -> None:
    item = replace(two_hours(), end=local(2027, 1, 11, 15))
    spec = per_group("lab-a", unit=QuotaUnit.WORKING_HOURS)
    assert used(spec, item, ["lab-a"], MORNINGS) == {"lab-a": {MONDAY: n("3")}}  # 9 to 12 of 9 to 15


members = st.lists(st.sampled_from(GROUPS), unique=True)


@settings(max_examples=200, deadline=None)
@given(covered=st.sets(st.sampled_from(GROUPS)), mine=members, data=st.data())
def test_the_order_of_groups_changes_nothing(covered: set[str], mine: list[str], data: st.DataObject) -> None:
    spec = per_group(*covered)
    found = used(spec, two_hours(), mine)
    assert found == used(spec, two_hours(), data.draw(st.permutations(mine)))
    assert set(found) == covered & set(mine)
    assert all(days == {MONDAY: n("2")} for days in found.values())


@settings(max_examples=400, deadline=None)
@given(
    covered=st.sets(st.sampled_from(GROUPS), min_size=1),
    before=members,
    joined=members,
    taken=st.dictionaries(st.sampled_from(GROUPS), st.integers(0, 12).map(Decimal)),
)
def test_one_group_more_never_gives_more(
    covered: set[str], before: list[str], joined: list[str], taken: dict[str, Decimal]
) -> None:
    spec = per_group(*covered)

    def full(groups: list[str]) -> set[str]:
        """The groups that refuse a booking of two hours."""
        subjects: list[SubjectUsage] = []
        for group, days in used(spec, two_hours(), groups).items():
            others = {MONDAY: taken.get(group, Decimal(0))}
            subjects.append(SubjectUsage(group, others, {}, days, tuple(buckets(spec, [], [], [*others, *days]))))
        return {violation.subject for violation in check_quota(QuotaCheck(spec, tuple(subjects)))}

    assert full(before) <= full([*before, *(group for group in joined if group not in before)])
    assert full(before) == {group for group in covered & set(before) if taken.get(group, Decimal(0)) > 8}
