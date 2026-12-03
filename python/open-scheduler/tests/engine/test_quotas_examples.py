"""Allowances, grants, buckets, the date-by-date allocation, the quota check and balances (spec §6.3–6.5)."""

import time
from datetime import date, timedelta
from decimal import Decimal

from open_scheduler.engine.quotas import (
    AllowanceSpec,
    Bucket,
    GrantSpec,
    QuotaCheck,
    QuotaPeriod,
    QuotaSpec,
    QuotaUnit,
    SubjectUsage,
    allocate,
    allowance_for,
    balance,
    buckets,
    by_period,
    check_quota,
    deductions,
)
from open_scheduler.engine.rules import OnViolation

from .quota_helpers import n, quota

ANNUAL = quota()  # 25 days a year per resource
YEAR_2027 = (date(2027, 1, 1), date(2027, 12, 31))
CARRY_OVER = GrantSpec(Decimal(3), date(2027, 1, 1), date(2027, 3, 31))


def days(first: date, count: int, amount: str = "1") -> dict[date, Decimal]:
    """`count` dates from `first`, each using `amount`."""
    return {first + timedelta(days=offset): n(amount) for offset in range(count)}


# Allowances and buckets


def test_an_allowance_row_applies_from_the_period_that_contains_its_date() -> None:
    rows = [AllowanceSpec(Decimal(30), date(2027, 7, 1)), AllowanceSpec(Decimal(20), date(2029, 3, 1))]
    assert allowance_for(ANNUAL, rows, (date(2026, 1, 1), date(2026, 12, 31))) == Decimal(25)
    assert allowance_for(ANNUAL, rows, YEAR_2027) == Decimal(30)
    assert allowance_for(ANNUAL, rows, (date(2028, 1, 1), date(2028, 12, 31))) == Decimal(30)
    assert allowance_for(ANNUAL, rows, (date(2029, 1, 1), date(2029, 12, 31))) == Decimal(20)
    only_grants = quota(allowance=None)
    assert allowance_for(only_grants, [], YEAR_2027) is None
    forever = quota(period=QuotaPeriod.NONE, allowance=Decimal(10))
    assert allowance_for(forever, rows, None) == Decimal(20)


def test_buckets_are_one_allowance_per_period_used_and_each_positive_grant() -> None:
    grants = [CARRY_OVER, GrantSpec(Decimal(-2), date(2027, 2, 1)), GrantSpec(Decimal(0), date(2027, 2, 1))]
    found = buckets(ANNUAL, [], grants, [date(2026, 12, 30), date(2027, 1, 4), date(2027, 6, 1)])
    assert found == [
        Bucket(Decimal(25), date(2026, 1, 1), date(2026, 12, 31), "allowance"),
        Bucket(Decimal(25), date(2027, 1, 1), date(2027, 12, 31), "allowance"),
        Bucket(Decimal(3), date(2027, 1, 1), date(2027, 3, 31), "grant", 0),
    ]
    assert deductions(grants) == {date(2027, 2, 1): Decimal(2)}
    assert buckets(quota(allowance=None), [], [], [date(2027, 1, 4)]) == []


# Allocation


def test_carried_over_days_are_used_before_they_expire() -> None:
    found = buckets(ANNUAL, [], [CARRY_OVER], [date(2027, 2, 1)])
    allocated = allocate(days(date(2027, 2, 1), 4), found)
    assert allocated.over == {}
    assert allocated.left == (Decimal(24), Decimal(0))  # the grant first: 3 from it, 1 from the year


def test_ties_go_to_the_allowance_then_to_older_grants() -> None:
    same_as_year = GrantSpec(Decimal(5), date(2027, 1, 1), date(2027, 12, 31))
    older, newer = GrantSpec(Decimal(2), date(2027, 1, 1), date(2027, 3, 31)), CARRY_OVER
    found = buckets(ANNUAL, [], [same_as_year], [date(2027, 2, 1)])
    assert allocate(days(date(2027, 2, 1), 1), found).left == (Decimal(24), Decimal(5))
    found = buckets(quota(allowance=None), [], [older, newer], [date(2027, 2, 1)])
    assert allocate(days(date(2027, 2, 1), 1), found).left == (Decimal(1), Decimal(3))


def test_one_dates_usage_may_come_from_several_buckets() -> None:
    one_day = Bucket(Decimal(1), date(2027, 2, 1), date(2027, 2, 1), "grant")
    year = Bucket(Decimal(25), *YEAR_2027, "allowance")
    allocated = allocate({date(2027, 2, 1): n("1.5")}, [year, one_day])
    assert allocated.left == (n("24.5"), Decimal(0))
    assert allocated.over == {}


def test_what_no_bucket_can_take_is_over_quota_on_its_date() -> None:
    year = Bucket(Decimal(2), *YEAR_2027, "allowance")
    allocated = allocate({date(2027, 2, 1): n("1.5"), date(2027, 2, 2): n("1"), date(2028, 1, 3): n("1")}, [year])
    assert allocated.over == {date(2027, 2, 2): n("0.5"), date(2028, 1, 3): n("1")}
    assert by_period(allocated.over, ANNUAL) == {YEAR_2027: n("0.5"), (date(2028, 1, 1), date(2028, 12, 31)): n("1")}


def test_a_grant_added_later_covers_earlier_dates() -> None:
    usage = days(date(2027, 2, 1), 27)
    assert sum(allocate(usage, buckets(ANNUAL, [], [], usage)).over.values()) == Decimal(2)
    late = GrantSpec(Decimal(2), date(2027, 1, 1), date(2027, 12, 31))
    assert allocate(usage, buckets(ANNUAL, [], [late], usage)).over == {}


def test_a_deduction_uses_its_amount_on_its_date() -> None:
    joiner = [GrantSpec(n("-12.5"), date(2027, 1, 1))]
    usage = dict(deductions(joiner)) | days(date(2027, 2, 1), 13)
    assert sum(allocate(usage, buckets(ANNUAL, [], joiner, usage)).over.values()) == n("0.5")


# The check


def _check(
    others: dict[date, Decimal],
    stored: dict[date, Decimal],
    candidate: dict[date, Decimal],
    spec: QuotaSpec = ANNUAL,
    grants: tuple[GrantSpec, ...] = (),
) -> QuotaCheck:
    found = buckets(spec, [], list(grants), set(others) | set(stored) | set(candidate))
    return QuotaCheck(spec, (SubjectUsage("alice-row", others, stored, candidate, tuple(found)),))


def test_a_booking_that_raises_usage_over_quota_breaks_it() -> None:
    found = check_quota(_check(days(date(2027, 1, 4), 20), {}, days(date(2027, 6, 7), 6)))
    assert len(found) == 1
    assert found[0].subject == "alice-row"
    assert found[0].reject
    assert found[0].params == {
        "quota_id": "q1",
        "name": "Annual leave",
        "subject": "alice-row",
        "unit": "days",
        "period_start": date(2027, 1, 1),
        "period_end": date(2027, 12, 31),
        "available": Decimal(25),
        "used": Decimal(26),
    }
    assert check_quota(_check(days(date(2027, 1, 4), 20), {}, days(date(2027, 6, 7), 5))) == []


def test_a_warning_quota_lets_it_through() -> None:
    warn = quota(on_exceed=OnViolation.WARN)
    found = check_quota(_check(days(date(2027, 1, 4), 25), {}, days(date(2027, 6, 7), 1), warn))
    assert [v.reject for v in found] == [False]


def test_moving_usage_inside_a_period_thats_already_over_doesnt_break_it() -> None:
    others = days(date(2027, 1, 4), 26)  # one day over already
    assert check_quota(_check(others, days(date(2027, 3, 1), 2), days(date(2027, 5, 3), 2))) == []
    # Growing it does.
    assert len(check_quota(_check(others, days(date(2027, 3, 1), 2), days(date(2027, 5, 3), 3)))) == 1


def test_moving_a_day_out_of_a_full_year_into_another_full_year_breaks_the_second() -> None:
    others = days(date(2026, 1, 5), 25) | days(date(2027, 1, 4), 25)
    found = check_quota(_check(others, {date(2026, 12, 21): n("1")}, {date(2027, 12, 20): n("1")}))
    assert [(v.params["period_start"], v.params["used"]) for v in found] == [(date(2027, 1, 1), Decimal(26))]


def test_the_message_counts_grants_valid_in_the_period_and_deductions_as_used() -> None:
    grants = (CARRY_OVER, GrantSpec(Decimal(-2), date(2027, 1, 2)))
    others = dict(deductions(grants)) | days(date(2027, 2, 1), 20)
    found = check_quota(_check(others, {}, days(date(2027, 6, 7), 7), grants=grants))
    assert (found[0].params["available"], found[0].params["used"]) == (Decimal(28), Decimal(29))


def test_a_quota_without_periods_has_no_dates_in_its_findings() -> None:
    forever = quota(QuotaUnit.BOOKINGS, period=QuotaPeriod.NONE, allowance=Decimal(10))
    found = check_quota(_check(days(date(2027, 1, 4), 10), {}, {date(2031, 5, 5): n("1")}, forever))
    assert (found[0].params["period_start"], found[0].params["period_end"], found[0].params["used"]) == (
        None,
        None,
        Decimal(11),
    )


# Balances


def test_a_balance_shows_what_is_left_and_what_runs_out_when() -> None:
    four = days(date(2027, 2, 1), 4)
    found = balance(ANNUAL, date(2027, 2, 15), four, {}, [], [CARRY_OVER])
    assert (found.period, found.allowance, found.granted, found.used) == (
        YEAR_2027,
        Decimal(25),
        Decimal(3),
        Decimal(4),
    )
    assert (found.remaining, found.expiring) == (Decimal(24), ())
    one = days(date(2027, 2, 1), 1)
    found = balance(ANNUAL, date(2027, 2, 15), one, one, [], [CARRY_OVER])
    assert (found.remaining, found.expiring, found.requested) == (
        Decimal(27),
        ((Decimal(2), date(2027, 3, 31)),),
        Decimal(1),
    )
    # After March, the carried-over days are gone.
    assert balance(ANNUAL, date(2027, 4, 15), one, {}, [], [CARRY_OVER]).remaining == Decimal(25)


def test_a_balance_counts_the_whole_period_and_goes_below_zero_when_over() -> None:
    usage = days(date(2027, 2, 1), 20) | days(date(2027, 11, 1), 7)
    found = balance(ANNUAL, date(2027, 3, 1), usage, {}, [], [GrantSpec(n("-1"), date(2027, 1, 1))])
    assert (found.used, found.deducted, found.remaining) == (Decimal(27), Decimal(1), Decimal(-3))


def test_ten_years_of_daily_usage_allocate_quickly() -> None:
    daily = quota(QuotaUnit.BOOKINGS, period=QuotaPeriod.DAY, allowance=Decimal(1))
    usage = days(date(2020, 1, 1), 3650, "2")
    started = time.perf_counter()
    allocated = allocate(usage, buckets(daily, [], [], usage))
    assert time.perf_counter() - started < 1.0
    assert sum(allocated.over.values()) == Decimal(3650)
