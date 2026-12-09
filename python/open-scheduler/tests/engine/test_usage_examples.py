"""What a booking uses of a quota, per subject and local date (spec §6.1, §6.2)."""

from dataclasses import replace
from datetime import date, timedelta
from decimal import Decimal

import pytest

from open_scheduler.engine import BookingStatus
from open_scheduler.engine.calendars import Calendar, resolve, valued_working_time, working_time
from open_scheduler.engine.localtime import at, zone
from open_scheduler.engine.quotas import QuotaPer, QuotaPeriod, QuotaUnit, by_period, period_of
from open_scheduler.engine.types import Allocation, BookingSpec
from open_scheduler.engine.usage import booking_usage

from .calendar_helpers import level, week
from .quota_helpers import (
    BERLIN,
    GERMANY,
    HOLIDAYS,
    LAB,
    LAB_BOOKING,
    MORNINGS,
    PART_TIME,
    booking,
    local,
    n,
    quota,
    usage,
)

DAYS = quota()

# Periods


@pytest.mark.parametrize(
    ("day", "period", "start_month", "expected"),
    [
        (date(2027, 3, 15), QuotaPeriod.YEAR, 1, (date(2027, 1, 1), date(2027, 12, 31))),
        (date(2027, 3, 15), QuotaPeriod.YEAR, 4, (date(2026, 4, 1), date(2027, 3, 31))),
        (date(2027, 4, 1), QuotaPeriod.YEAR, 4, (date(2027, 4, 1), date(2028, 3, 31))),
        (date(2027, 5, 20), QuotaPeriod.QUARTER, 1, (date(2027, 4, 1), date(2027, 6, 30))),
        (date(2027, 2, 10), QuotaPeriod.QUARTER, 4, (date(2027, 1, 1), date(2027, 3, 31))),
        (date(2027, 5, 10), QuotaPeriod.QUARTER, 4, (date(2027, 4, 1), date(2027, 6, 30))),
        (date(2027, 1, 15), QuotaPeriod.QUARTER, 11, (date(2026, 11, 1), date(2027, 1, 31))),
        (date(2027, 2, 1), QuotaPeriod.QUARTER, 11, (date(2027, 2, 1), date(2027, 4, 30))),
        (date(2027, 2, 14), QuotaPeriod.MONTH, 4, (date(2027, 2, 1), date(2027, 2, 28))),
        (date(2028, 2, 14), QuotaPeriod.MONTH, 1, (date(2028, 2, 1), date(2028, 2, 29))),
        (date(2026, 12, 31), QuotaPeriod.WEEK, 1, (date(2026, 12, 28), date(2027, 1, 3))),
        (date(2027, 1, 3), QuotaPeriod.WEEK, 1, (date(2026, 12, 28), date(2027, 1, 3))),
        (date(2027, 3, 28), QuotaPeriod.WEEK, 1, (date(2027, 3, 22), date(2027, 3, 28))),
        (date(2027, 6, 9), QuotaPeriod.DAY, 1, (date(2027, 6, 9), date(2027, 6, 9))),
        (date(2027, 6, 9), QuotaPeriod.NONE, 1, None),
    ],
)
def test_periods_follow_the_quota_and_its_first_month(
    day: date, period: QuotaPeriod, start_month: int, expected: tuple[date, date] | None
) -> None:
    assert period_of(day, period, start_month) == expected


def test_a_year_must_start_in_a_month_of_the_year() -> None:
    with pytest.raises(ValueError, match="year_start_month"):
        period_of(date(2027, 1, 1), QuotaPeriod.YEAR, 13)


# Days


def test_monday_to_wednesday_noon_is_two_and_a_half_days() -> None:
    found = usage(DAYS, booking(local(2027, 1, 11), local(2027, 1, 13, 12)), {"alice-row": GERMANY})
    assert found == {"alice-row": {date(2027, 1, 11): n("1"), date(2027, 1, 12): n("1"), date(2027, 1, 13): n("0.5")}}


def test_weekends_and_public_holidays_cost_nothing() -> None:
    # Friday New Year's Day (a holiday) to the end of Monday.
    found = usage(DAYS, booking(local(2027, 1, 1), local(2027, 1, 5)), {"alice-row": GERMANY})
    assert found == {"alice-row": {date(2027, 1, 4): n("1")}}


def test_christmas_eve_is_half_a_day_and_off_for_a_part_timer_on_a_thursday() -> None:
    eve_2026 = booking(local(2026, 12, 24), local(2026, 12, 25))  # a Thursday
    eve_2025 = booking(local(2025, 12, 24), local(2025, 12, 25))  # a Wednesday
    assert usage(DAYS, eve_2026, {"alice-row": GERMANY}) == {"alice-row": {date(2026, 12, 24): n("0.5")}}
    assert usage(DAYS, eve_2026, {"alice-row": PART_TIME}) == {}
    assert usage(DAYS, eve_2025, {"alice-row": PART_TIME}) == {"alice-row": {date(2025, 12, 24): n("0.5")}}


def test_covering_all_of_a_days_working_time_is_a_whole_day() -> None:
    # 08:00–12:00 is all she works: her morning off uses a whole day.
    morning = booking(local(2027, 1, 11), local(2027, 1, 11, 12))
    assert usage(DAYS, morning, {"alice-row": MORNINGS}) == {"alice-row": {date(2027, 1, 11): n("1")}}


def test_a_half_day_is_half_whatever_its_hours() -> None:
    afternoon = booking(local(2027, 1, 11, 12), local(2027, 1, 12))  # 12–17 of 09–17
    assert usage(DAYS, afternoon, {"alice-row": GERMANY}) == {"alice-row": {date(2027, 1, 11): n("0.5")}}


def test_other_parts_of_a_day_count_their_share_of_its_working_time() -> None:
    two_of_eight = booking(local(2027, 1, 11, 9), local(2027, 1, 11, 11))
    assert usage(DAYS, two_of_eight, {"alice-row": GERMANY}) == {"alice-row": {date(2027, 1, 11): n("0.25")}}
    third = booking(local(2027, 1, 11, 9), local(2027, 1, 11, 17))  # 8 of 24 hours without a calendar
    assert usage(DAYS, third, {"alice-row": None}) == {"alice-row": {date(2027, 1, 11): n("0.3333")}}


def test_half_days_on_dst_days_split_where_the_grid_does() -> None:
    # Berlin's spring-forward Sunday has 23 hours; its morning has 11. A resource without a calendar works all of it.
    morning = booking(at(date(2027, 3, 28), 0, BERLIN), at(date(2027, 3, 28), 720, BERLIN))
    assert usage(DAYS, morning, {"alice-row": None}) == {"alice-row": {date(2027, 3, 28): n("0.5")}}
    # Santiago's 2027-09-05 has no midnight: it starts at 01:00.
    santiago = zone("America/Santiago")
    morning = booking(at(date(2027, 9, 5), 0, santiago), at(date(2027, 9, 5), 720, santiago))
    assert usage(DAYS, morning, {"alice-row": None}, santiago) == {"alice-row": {date(2027, 9, 5): n("0.5")}}


def test_half_days_on_a_dst_day_are_halves_by_a_real_calendar_too() -> None:
    # Someone who works Sundays 09:00–17:00: the morning holds 3 of the 8 hours and the afternoon 5, and on Berlin's
    # spring-forward Sunday the morning lasts 11 hours. Each half is still half a day, not its share of the hours.
    sundays = resolve([level("sundays", weeks=[week(sun="09:00-17:00")])])
    morning, afternoon = (
        booking(local(2027, 3, 28), local(2027, 3, 28, 12)),
        booking(local(2027, 3, 28, 12), local(2027, 3, 29)),
    )
    for half in (morning, afternoon):
        assert usage(DAYS, half, {"alice-row": sundays}) == {"alice-row": {date(2027, 3, 28): n("0.5")}}


# Hours, working hours, bookings


def test_hours_are_elapsed_time_per_local_date() -> None:
    hours = quota(QuotaUnit.HOURS)
    # Berlin's autumn change: Sunday 2026-10-25 has 25 hours.
    found = usage(hours, booking(local(2026, 10, 24, 22), local(2026, 10, 26, 2)), {"alice-row": GERMANY})
    assert found == {"alice-row": {date(2026, 10, 24): n("2"), date(2026, 10, 25): n("25"), date(2026, 10, 26): n("2")}}
    twenty_minutes = booking(local(2027, 1, 11, 9), local(2027, 1, 11, 9, 20))
    assert usage(hours, twenty_minutes, {"alice-row": None}) == {"alice-row": {date(2027, 1, 11): n("0.3333")}}


def test_a_week_quota_counts_the_long_dst_sunday_in_the_week_it_ends() -> None:
    weekly = quota(QuotaUnit.HOURS, period=QuotaPeriod.WEEK, allowance=Decimal(40))
    # Sunday 2026-10-25 has 25 hours and ends the week that began on Monday the 19th; Monday the 26th starts the next.
    found = usage(weekly, booking(local(2026, 10, 24, 22), local(2026, 10, 26, 2)), {"alice-row": GERMANY})
    assert by_period(found["alice-row"], weekly) == {
        (date(2026, 10, 19), date(2026, 10, 25)): n("27"),
        (date(2026, 10, 26), date(2026, 11, 1)): n("2"),
    }


def test_working_hours_are_the_booked_hours_of_working_time() -> None:
    spec = quota(QuotaUnit.WORKING_HOURS, types=(LAB_BOOKING,))
    item = booking(local(2027, 1, 11, 7), local(2027, 1, 11, 20), "microscope", type_id=LAB_BOOKING)
    assert usage(spec, item, {"microscope": LAB}) == {"microscope": {date(2027, 1, 11): n("10")}}
    assert usage(spec, item, {"microscope": None}) == {"microscope": {date(2027, 1, 11): n("13")}}


def test_a_booking_counts_once_on_the_date_it_starts() -> None:
    spec = quota(QuotaUnit.BOOKINGS)
    item = booking(local(2027, 1, 11, 22), local(2027, 1, 13, 2))
    assert usage(spec, item, {"alice-row": GERMANY}) == {"alice-row": {date(2027, 1, 11): n("1")}}


# Subjects


def test_per_user_counts_whom_it_is_for_over_the_union_of_the_resources_hours() -> None:
    spec = quota(QuotaUnit.DAYS, QuotaPer.USER, types=(LAB_BOOKING,))
    item = booking(
        local(2027, 1, 11, 8), local(2027, 1, 11, 10), "microscope", "laptop", type_id=LAB_BOOKING, booked_for="bob"
    )  # created by Alice, for Bob (M3 spec §2.2)
    # Lab 08–18 and Germany 09–17 together work 08–18: two of ten hours.
    assert usage(spec, item, {"microscope": LAB, "laptop": GERMANY}) == {"bob": {date(2027, 1, 11): n("0.2")}}
    hours = quota(QuotaUnit.WORKING_HOURS, QuotaPer.USER, types=(LAB_BOOKING,))
    assert usage(hours, item, {"microscope": LAB, "laptop": GERMANY}) == {"bob": {date(2027, 1, 11): n("2")}}
    nobody = booking(local(2027, 1, 11, 8), local(2027, 1, 11, 10), "microscope", type_id=LAB_BOOKING, booked_for=None)
    assert usage(spec, nobody, {"microscope": LAB}) == {}  # for nobody, though Alice created it


def test_per_resource_counts_each_resource_on_its_own_calendar() -> None:
    item = booking(local(2026, 12, 24), local(2026, 12, 25), "alice-row", "chris-row")
    found = usage(DAYS, item, {"alice-row": GERMANY, "chris-row": PART_TIME})
    assert found == {"alice-row": {date(2026, 12, 24): n("0.5")}}


def test_per_workspace_has_one_subject() -> None:
    spec = quota(QuotaUnit.BOOKINGS, QuotaPer.WORKSPACE)
    item = booking(local(2027, 1, 11, 9), local(2027, 1, 11, 10), "alice-row", "chris-row")
    assert usage(spec, item, {"alice-row": GERMANY, "chris-row": PART_TIME}) == {"": {date(2027, 1, 11): n("1")}}


def test_inactive_bookings_and_other_types_use_nothing() -> None:
    week = (local(2027, 1, 11), local(2027, 1, 16))
    for status in (BookingStatus.DECLINED, BookingStatus.CANCELLED):
        assert usage(DAYS, booking(*week, status=status), {"alice-row": GERMANY}) == {}
    assert usage(DAYS, booking(*week, type_id="sick-leave"), {"alice-row": GERMANY}) == {}
    requested = booking(*week, status=BookingStatus.REQUESTED)
    assert sum(usage(DAYS, requested, {"alice-row": GERMANY})["alice-row"].values()) == Decimal(5)


def test_a_vacation_over_new_year_lands_on_both_years_dates() -> None:
    item = booking(local(2026, 12, 28), local(2027, 1, 9))
    found = usage(DAYS, item, {"alice-row": GERMANY})["alice-row"]
    years = {day.year: Decimal(0) for day in found}
    for day, amount in found.items():
        years[day.year] += amount
    assert years == {2026: Decimal(4), 2027: Decimal(4)}  # Dec 28–31; Jan 4, 5, 7, 8 (Jan 1 and 6 are holidays)


# Day values


def test_working_pieces_carry_their_days_value() -> None:
    pieces = valued_working_time(GERMANY, local(2026, 12, 23), local(2026, 12, 25), HOLIDAYS)
    assert pieces == [
        (local(2026, 12, 23, 9), local(2026, 12, 23, 17), Decimal(1)),
        (local(2026, 12, 24, 9), local(2026, 12, 24, 12), Decimal("0.5")),
    ]
    plain = working_time(GERMANY, local(2026, 12, 23), local(2026, 12, 25), HOLIDAYS)
    assert [(start, end) for start, end, _ in pieces] == plain


def test_usage_is_rounded_half_up_to_four_places() -> None:
    # 11:15 of Christmas Eve's three hours, at 0.5: 0.03125 → 0.0313.
    item = booking(local(2026, 12, 24, 9), local(2026, 12, 24, 9) + timedelta(minutes=11, seconds=15))
    assert usage(DAYS, item, {"alice-row": GERMANY}) == {"alice-row": {date(2026, 12, 24): n("0.0313")}}


def test_local_dates_follow_the_workspace_zone() -> None:
    # 22:30 in Berlin on Monday is 06:30 on Tuesday in Tokyo: the same booking lands on another date there.
    item = booking(local(2027, 1, 11, 22, 30), local(2027, 1, 11, 23, 30))
    hours = quota(QuotaUnit.HOURS)
    assert usage(hours, item, {"alice-row": None}) == {"alice-row": {date(2027, 1, 11): n("1")}}
    tokyo = zone("Asia/Tokyo")
    assert usage(hours, item, {"alice-row": None}, tokyo) == {"alice-row": {date(2027, 1, 12): n("1")}}


# Weighted by share (M8 spec §4.4)


def _week_of(*allocations: tuple[str, str | None]) -> BookingSpec:
    """Mon 2027-03-01 to Sat 00:00, with each resource's amount (None: its full capacity)."""
    return replace(
        booking(local(2027, 3, 1), local(2027, 3, 6)),
        allocations=tuple(
            Allocation(resource, None if amount is None else n(amount)) for resource, amount in allocations
        ),
    )


SHARE = replace(quota(QuotaUnit.WORKING_HOURS, allowance=None), weight="share")
CAPACITY = {"ann": n("100"), "ben": n("100")}


def test_share_counts_a_resources_part_of_its_capacity() -> None:
    """Half of Ann's capacity over a week of 20 working hours (mornings) uses 10 hours."""
    found = booking_usage(SHARE, _week_of(("ann", "50")), {"ann": MORNINGS}, BERLIN, HOLIDAYS, CAPACITY)
    assert sum(found["ann"].values()) == n("10")


def test_share_per_workspace_adds_each_resources_share() -> None:
    """Time counts the week once while anyone works (20 hours); share adds a quarter of Ann's and half of Ben's."""
    week = _week_of(("ann", "25"), ("ben", "50"))
    calendars: dict[str, Calendar | None] = {"ann": MORNINGS, "ben": MORNINGS}
    time = replace(SHARE, per=QuotaPer.WORKSPACE, weight="time")
    share = replace(SHARE, per=QuotaPer.WORKSPACE)
    assert sum(booking_usage(time, week, calendars, BERLIN, HOLIDAYS, CAPACITY)[""].values()) == n("20")
    assert sum(booking_usage(share, week, calendars, BERLIN, HOLIDAYS, CAPACITY)[""].values()) == n("15")


def test_share_two_people_at_full_capacity_per_workspace() -> None:
    week = _week_of(("ann", None), ("ben", None))
    calendars: dict[str, Calendar | None] = {"ann": MORNINGS, "ben": MORNINGS}
    share = replace(SHARE, per=QuotaPer.WORKSPACE)
    assert sum(booking_usage(share, week, calendars, BERLIN, HOLIDAYS, CAPACITY)[""].values()) == n("40")


def test_share_per_user_adds_each_resource_too() -> None:
    week = replace(_week_of(("ann", "50"), ("ben", "50")), booked_for="carol")
    share = replace(SHARE, per=QuotaPer.USER)
    found = booking_usage(share, week, {"ann": MORNINGS, "ben": MORNINGS}, BERLIN, HOLIDAYS, CAPACITY)
    assert sum(found["carol"].values()) == n("20")


def test_share_of_elapsed_hours() -> None:
    hours = replace(SHARE, unit=QuotaUnit.HOURS)
    day = replace(_week_of(("ann", "50")), end=local(2027, 3, 2))
    assert booking_usage(hours, day, {"ann": None}, BERLIN, HOLIDAYS, CAPACITY) == {"ann": {date(2027, 3, 1): n("12")}}


def test_share_without_a_capacity_counts_the_whole_time() -> None:
    hours = replace(SHARE, unit=QuotaUnit.HOURS)
    day = replace(_week_of(("ann", "50")), end=local(2027, 3, 2))
    for capacities in ({}, {"ann": n("0")}, None):
        found = booking_usage(hours, day, {"ann": None}, BERLIN, HOLIDAYS, capacities)
        assert found == {"ann": {date(2027, 3, 1): n("24")}}
