"""A quota that counts a booking type on some days only (M2 spec §6.1): what a booking uses of it is what it would use
of a quota that counts the type always, on those days."""

from dataclasses import replace
from datetime import date, timedelta

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.engine import Allocation, BookingSpec
from open_scheduler.engine.calendars import Calendar
from open_scheduler.engine.counted_days import Spans, cut_from, holds, with_days_from
from open_scheduler.engine.quotas import QuotaPer, QuotaSpec, QuotaUnit
from open_scheduler.engine.usage import may_use

from .quota_helpers import GERMANY, VACATION, booking, local, n, quota, usage

NEW_YEAR = date(2027, 1, 1)
UNTIL: Spans = ((None, NEW_YEAR - timedelta(days=1)),)
SINCE: Spans = ((NEW_YEAR, None),)


def on_days(spans: Spans, unit: QuotaUnit = QuotaUnit.DAYS, *, now: bool = True) -> QuotaSpec:
    """A quota that counts vacation on the days of `spans`; not `now`: one that it left since."""
    spec = replace(quota(unit), counted_days={VACATION: spans})
    return spec if now else replace(spec, booking_type_ids=frozenset())


def across() -> BookingSpec:
    return booking(local(2026, 12, 30), local(2027, 1, 6))  # Wednesday to Tuesday, New Year's Day a holiday


def test_a_booking_across_the_day_uses_its_part() -> None:
    before = {date(2026, 12, 30): n("1"), date(2026, 12, 31): n("1")}
    later = {date(2027, 1, 4): n("1"), date(2027, 1, 5): n("1")}
    rows: dict[str, Calendar | None] = {"alice-row": GERMANY}
    assert usage(on_days(SINCE), across(), rows) == {"alice-row": later}
    assert usage(on_days(UNTIL, now=False), across(), rows) == {"alice-row": before}  # it left, and its days stay
    assert usage(on_days((*UNTIL, (date(2027, 1, 5), None))), across(), rows) == {
        "alice-row": before | {date(2027, 1, 5): n("1")}
    }


def test_a_booking_beside_the_days_uses_nothing_of_the_quota() -> None:
    december = booking(local(2026, 12, 28), local(2026, 12, 30))
    assert usage(on_days(SINCE), december, {"alice-row": GERMANY}) == {}
    assert usage(replace(on_days(UNTIL), booking_type_ids=frozenset(), counted_days={}), december, {}) == {}


def test_bookings_count_on_the_day_they_start() -> None:
    whole = quota(QuotaUnit.BOOKINGS, QuotaPer.WORKSPACE)
    assert usage(replace(whole, counted_days={VACATION: SINCE}), across(), {}) == {}
    assert usage(replace(whole, counted_days={VACATION: UNTIL}), across(), {}) == {"": {date(2026, 12, 30): n("1")}}


@pytest.mark.parametrize("weight", ["time", "share"])
@given(
    st.sampled_from([QuotaUnit.DAYS, QuotaUnit.HOURS, QuotaUnit.WORKING_HOURS, QuotaUnit.BOOKINGS]),
    st.lists(st.tuples(st.booleans(), st.integers(0, 16)), max_size=5),
    st.integers(0, 12),
    st.integers(1, 96),
)
def test_it_uses_what_a_quota_that_always_counts_has_on_those_days(
    weight: str, unit: QuotaUnit, changes: list[tuple[bool, int]], first: int, length: int
) -> None:
    spans: Spans = ()
    for joins, day in changes:
        since = NEW_YEAR + timedelta(days=day)
        spans = with_days_from(spans, since) if joins else cut_from(spans, since)
    start = local(2027, 1, 1) + timedelta(days=first)
    item = booking(start, start + timedelta(hours=length))
    item = replace(item, allocations=(Allocation("alice-row", n("0.5")),))
    share = weight == "share" and unit in (QuotaUnit.HOURS, QuotaUnit.WORKING_HOURS)
    some = replace(on_days(spans, unit), weight="share" if share else "time")
    always = usage(replace(some, counted_days={}), item, {"alice-row": GERMANY})
    kept = {who: {day: used for day, used in days.items() if holds(spans, day)} for who, days in always.items()}
    assert usage(some, item, {"alice-row": GERMANY}) == {who: days for who, days in kept.items() if days}


def test_it_asks_for_a_persons_groups_only_where_the_type_may_count() -> None:
    """Beside its days, by more than the day a zone can make, nobody's groups are needed; else a caller that didn't look
    them up is told so."""
    spec = replace(quota(QuotaUnit.HOURS, QuotaPer.GROUP), group_ids=frozenset({"lab"}), counted_days={VACATION: SINCE})
    for day, needed in ((29, False), (31, True)):
        item = booking(local(2026, 12, day, 9), local(2026, 12, day, 10))
        assert may_use(spec, item) == needed
    assert usage(spec, booking(local(2026, 12, 29, 9), local(2026, 12, 29, 10)), {}) == {}
    with pytest.raises(ValueError, match="groups of the booking's person are missing"):
        usage(spec, across(), {})
