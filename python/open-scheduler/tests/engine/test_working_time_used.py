"""The working time a booking covers on one resource's calendar (M10 spec §3.9): the measure of a `days` and a
`working_hours` quota, for any booking."""

from datetime import datetime, timedelta
from decimal import Decimal

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.calendars import Calendar
from open_scheduler.engine.quotas import QuotaPeriod, QuotaUnit
from open_scheduler.engine.usage import WorkingTimeUse, working_time_used

from .quota_helpers import BERLIN, GERMANY, HOLIDAYS, LAB, MORNINGS, PART_TIME, booking, local, quota, usage


def used(start: datetime, end: datetime, calendar: Calendar | None) -> WorkingTimeUse:
    return working_time_used(start, end, calendar, BERLIN, HOLIDAYS)


def test_three_weekdays_are_three_days_and_twenty_four_hours() -> None:
    assert used(local(2027, 1, 11), local(2027, 1, 14), GERMANY) == WorkingTimeUse(Decimal(3), Decimal(24))


def test_a_weekend_is_no_working_time() -> None:
    assert used(local(2027, 1, 9), local(2027, 1, 11), GERMANY) == WorkingTimeUse(Decimal(0), Decimal(0))


def test_a_holiday_is_no_working_time() -> None:
    assert used(local(2027, 1, 6), local(2027, 1, 7), GERMANY) == WorkingTimeUse(Decimal(0), Decimal(0))


def test_without_a_calendar_every_day_is_working_time() -> None:
    assert used(local(2027, 1, 9), local(2027, 1, 11), None) == WorkingTimeUse(Decimal(2), Decimal(48))


def test_a_morning_without_a_calendar_is_half_a_day() -> None:
    assert used(local(2027, 1, 9), local(2027, 1, 9, 12), None) == WorkingTimeUse(Decimal("0.5"), Decimal(12))


@settings(max_examples=150, deadline=None)
@given(
    calendar=st.sampled_from([GERMANY, PART_TIME, LAB, MORNINGS, None]),
    first=st.datetimes(min_value=datetime(2026, 12, 20), max_value=datetime(2027, 2, 1)),
    minutes=st.integers(min_value=15, max_value=60 * 24 * 20),
)
def test_it_agrees_with_quota_usage(calendar: Calendar | None, first: datetime, minutes: int) -> None:
    """Where a quota counts a booking per resource, its usage is that resource's working time (M10 spec §12)."""
    start = local(first.year, first.month, first.day, first.hour, first.minute)
    end = start + timedelta(minutes=minutes)
    item = booking(start, end, "row")
    found = used(start, end, calendar)
    for unit, expected in ((QuotaUnit.DAYS, found.days), (QuotaUnit.WORKING_HOURS, found.hours)):
        counted = usage(quota(unit, period=QuotaPeriod.NONE, allowance=None), item, {"row": calendar})
        assert sum(counted.get("row", {}).values(), Decimal(0)) == expected
