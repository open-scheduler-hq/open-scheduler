"""Carry-over (M8 spec §4.2): what's left of the buckets that end with a period, capped."""

from datetime import date, timedelta
from decimal import Decimal

import pytest

from open_scheduler.engine.carry import CarryOver, carried, carry_valid_until, check_expiry
from open_scheduler.engine.quotas import AllowanceSpec, GrantSpec, QuotaPer, QuotaPeriod, QuotaSpec, QuotaUnit

YEAR_2027 = (date(2027, 1, 1), date(2027, 12, 31))


def quota(allowance: str | None = "30", *, max_: str | None = "5", expires: str | None = "P3M") -> QuotaSpec:
    return QuotaSpec(
        id="q",
        name="Leave",
        booking_type_ids=frozenset({"t"}),
        unit=QuotaUnit.DAYS,
        per=QuotaPer.RESOURCE,
        period=QuotaPeriod.YEAR,
        allowance=None if allowance is None else Decimal(allowance),
        carry_over=CarryOver(None if max_ is None else Decimal(max_), expires),
    )


def days(first: date, count: int, amount: str = "1") -> dict[date, Decimal]:
    return {first + timedelta(days=offset): Decimal(amount) for offset in range(count)}


def test_done_when_4_bob_used_26_of_30() -> None:
    assert carried(quota(), [], [], days(date(2027, 3, 1), 26), YEAR_2027) == Decimal(4)


def test_capped_at_max() -> None:
    assert carried(quota(), [], [], days(date(2027, 3, 1), 10), YEAR_2027) == Decimal(5)
    assert carried(quota(max_=None), [], [], days(date(2027, 3, 1), 10), YEAR_2027) == Decimal(20)


def test_nothing_used_carries_the_allowance_capped() -> None:
    assert carried(quota(max_="40"), [], [], {}, YEAR_2027) == Decimal(30)


def test_a_subjects_own_allowance_counts() -> None:
    own = [AllowanceSpec(Decimal(20), date(2027, 1, 1))]
    assert carried(quota(max_=None), own, [], days(date(2027, 3, 1), 5), YEAR_2027) == Decimal(15)


def test_a_grant_ending_with_the_period_is_carried_one_lasting_beyond_it_isnt() -> None:
    ending = GrantSpec(Decimal(3), date(2027, 6, 1), date(2027, 12, 31))
    beyond = GrantSpec(Decimal(7), date(2027, 6, 1), date(2028, 6, 30))
    open_ended = GrantSpec(Decimal(2), date(2027, 6, 1), None)
    grants = [ending, beyond, open_ended]
    assert carried(quota(max_=None), [], grants, days(date(2027, 3, 1), 30), YEAR_2027) == Decimal(3)


def test_usage_takes_first_from_what_runs_out_first() -> None:
    """Last year's carry-over (until March 31) is used before the allowance: 4 carried in, 10 used in February,
    so the allowance keeps 24, capped at 5."""
    carried_in = GrantSpec(Decimal(4), date(2027, 1, 1), date(2027, 3, 31))
    assert carried(quota(), [], [carried_in], days(date(2027, 2, 1), 10), YEAR_2027) == Decimal(5)
    assert carried(quota(max_=None), [], [carried_in], days(date(2027, 2, 1), 10), YEAR_2027) == Decimal(24)


def test_a_carry_over_ending_at_the_period_end_is_carried_again_capped() -> None:
    """A grant valid all year (expires after P1Y) ends with the period, so what's left of it is carried too."""
    carried_in = GrantSpec(Decimal(5), date(2027, 1, 1), date(2027, 12, 31))
    assert carried(quota(max_=None), [], [carried_in], days(date(2027, 2, 1), 30), YEAR_2027) == Decimal(5)
    assert carried(quota(max_="5"), [], [carried_in], {}, YEAR_2027) == Decimal(5)


def test_deductions_and_usage_after_the_period_dont_count() -> None:
    deduction = GrantSpec(Decimal(-6), date(2027, 1, 1), None)
    later = days(date(2028, 1, 2), 20)
    assert carried(quota(max_=None), [], [deduction], later, YEAR_2027) == Decimal(24)


def test_over_quota_never_carries_below_zero() -> None:
    assert carried(quota(), [], [], days(date(2027, 3, 1), 40), YEAR_2027) == Decimal(0)


def test_no_allowance_and_no_grants_carry_nothing() -> None:
    assert carried(quota(None), [], [], {}, YEAR_2027) == Decimal(0)


@pytest.mark.parametrize(
    ("period", "expires", "until"),
    [
        (YEAR_2027, "P3M", date(2028, 3, 31)),
        (YEAR_2027, "P1Y", date(2028, 12, 31)),
        (YEAR_2027, "P2W", date(2028, 1, 14)),
        (YEAR_2027, None, None),
        ((date(2027, 1, 1), date(2027, 1, 31)), "P3M", date(2027, 4, 30)),
    ],
)
def test_valid_until(period: tuple[date, date], expires: str | None, until: date | None) -> None:
    assert carry_valid_until(period, expires) == until


@pytest.mark.parametrize("text", ["P0D", "PT5H", "P1DT1H", "P", "3M", "P11Y"])
def test_an_expiry_has_date_parts_and_at_least_a_day(text: str) -> None:
    with pytest.raises(ValueError):
        check_expiry(text)


@pytest.mark.parametrize("text", ["P1D", "P2W", "P3M", "P1Y", "P1Y6M"])
def test_expiries_that_pass(text: str) -> None:
    check_expiry(text)
