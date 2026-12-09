"""Pro-rating (M8 spec §4.3): the employed share, the part-time share and the rounding, against a table."""

from datetime import date
from decimal import Decimal
from fractions import Fraction as F

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.engine.calendars import Hours, WeekPattern
from open_scheduler.engine.prorate import Employment, ProRate, employed_share, part_time_share, pro_rated

YEAR_2027 = (date(2027, 1, 1), date(2027, 12, 31))
DAY = (Hours(8 * 60, 16 * 60),)
OFF: tuple[Hours, ...] = ()
FULL_TIME = WeekPattern(None, (DAY, DAY, DAY, DAY, DAY, OFF, OFF))
THREE_DAYS = WeekPattern(None, (DAY, DAY, DAY, OFF, OFF, OFF, OFF))
BURLG = ProRate("joined", "left", "full_months", 5, "half_or_more_up")


def employment(start: date | None = None, end: date | None = None, *weeks: WeekPattern) -> Employment:
    return Employment(start, end, weeks or (FULL_TIME,))


def test_done_when_4_carol_joins_on_the_first_and_works_three_days() -> None:
    """30 × 6/12 × 3/5 = 9 days for 2027."""
    carol = employment(date(2027, 7, 1), None, THREE_DAYS)
    assert pro_rated(Decimal(30), YEAR_2027, carol, BURLG) == Decimal(9)


def test_done_when_4_dave_joins_on_the_second() -> None:
    """30 × 5/12 = 12.5, rounded up to 13 ("half or more up")."""
    dave = employment(date(2027, 7, 2))
    assert pro_rated(Decimal(30), YEAR_2027, dave, BURLG) == Decimal(13)


@pytest.mark.parametrize(
    ("joined", "full_months", "months_15"),
    [
        (date(2027, 7, 1), 6, 6),
        (date(2027, 7, 2), 5, 6),
        (date(2027, 7, 15), 5, 6),
        (date(2027, 7, 16), 5, 5),
    ],
)
def test_joiners_on_the_1st_2nd_15th_and_16th(joined: date, full_months: int, months_15: int) -> None:
    assert employed_share(YEAR_2027, employment(joined), "full_months") == F(full_months, 12)
    assert employed_share(YEAR_2027, employment(joined), "months_15") == F(months_15, 12)


@pytest.mark.parametrize(
    ("left", "full_months", "months_15"),
    [
        (date(2027, 3, 14), 2, 2),
        (date(2027, 3, 15), 2, 3),
        (date(2027, 3, 31), 3, 3),
    ],
)
def test_leavers(left: date, full_months: int, months_15: int) -> None:
    assert employed_share(YEAR_2027, employment(None, left), "full_months") == F(full_months, 12)
    assert employed_share(YEAR_2027, employment(None, left), "months_15") == F(months_15, 12)


def test_joining_and_leaving_in_one_year() -> None:
    """April to September, whole months: 6 of 12."""
    both = employment(date(2027, 4, 1), date(2027, 9, 30))
    assert employed_share(YEAR_2027, both, "full_months") == F(6, 12)


def test_days_counts_the_days_employed() -> None:
    assert employed_share(YEAR_2027, employment(date(2027, 12, 2)), "days") == F(30, 365)


def test_a_monthly_period() -> None:
    june = (date(2027, 6, 1), date(2027, 6, 30))
    assert employed_share(june, employment(date(2027, 6, 16)), "full_months") == 0
    assert employed_share(june, employment(date(2027, 6, 15)), "months_15") == 1
    assert employed_share(june, employment(date(2027, 6, 16)), "days") == F(15, 30)


def test_a_weekly_period_counts_days() -> None:
    week = (date(2027, 6, 7), date(2027, 6, 13))
    assert employed_share(week, employment(date(2027, 6, 10)), "days") == F(4, 7)


def test_the_part_time_week_is_the_one_current_when_employment_starts() -> None:
    """Full time until June, three days from June: someone joining in July is a three-day part-timer."""
    weeks = (FULL_TIME, WeekPattern(date(2027, 6, 1), THREE_DAYS.days))
    assert part_time_share(YEAR_2027, employment(date(2027, 7, 1), None, *weeks), 5) == F(3, 5)
    assert part_time_share(YEAR_2027, employment(None, None, *weeks), 5) == 1


def test_the_part_time_share_is_at_most_one_and_one_without_a_pattern() -> None:
    assert part_time_share(YEAR_2027, employment(None, None, FULL_TIME), 4) == 1
    assert part_time_share(YEAR_2027, Employment(None, None, ()), 5) == 1
    no_days = WeekPattern(None, (OFF,) * 7)
    assert part_time_share(YEAR_2027, employment(None, None, no_days), 5) == 1


@pytest.mark.parametrize(
    ("rule", "expected"),
    [
        ("none", ["2.25", "2.5", "2.75"]),
        ("up_half_day", ["2.5", "2.5", "3"]),
        ("half_up_half_day", ["2.5", "2.5", "3"]),
        ("half_or_more_up", ["2.25", "3", "3"]),
        ("up_day", ["3", "3", "3"]),
    ],
)
def test_each_rounding(rule: str, expected: list[str]) -> None:
    """9 × 3/12 = 2.25, 10 × 3/12 = 2.5, 11 × 3/12 = 2.75 (October to December)."""
    autumn = employment(date(2027, 10, 1))
    found = [
        pro_rated(Decimal(amount), YEAR_2027, autumn, ProRate("joined", None, "full_months", None, rule))  # type: ignore[arg-type]
        for amount in (9, 10, 11)
    ]
    assert found == [Decimal(value) for value in expected]


def test_a_whole_share_returns_the_amount_untouched() -> None:
    """12.5 days for someone employed all year, full time, with `up_day`, stays 12.5 (never above the full amount)."""
    rule = ProRate("joined", "left", "full_months", 5, "up_day")
    assert pro_rated(Decimal("12.5"), YEAR_2027, employment(), rule) == Decimal("12.5")


def test_odd_data_never_raises() -> None:
    """An end before the start, a start after the period, a leaver on the first day: employed for none of it, or one
    day of it."""
    assert employed_share(YEAR_2027, employment(date(2027, 9, 1), date(2027, 3, 1)), "days") == 0
    assert employed_share(YEAR_2027, employment(date(2028, 2, 1)), "full_months") == 0
    assert employed_share(YEAR_2027, employment(None, date(2027, 1, 1)), "days") == F(1, 365)
    assert pro_rated(Decimal(30), YEAR_2027, employment(date(2028, 2, 1)), BURLG) == 0


_dates = st.one_of(st.none(), st.dates(date(2026, 6, 1), date(2028, 6, 30)))
_pattern = st.lists(st.booleans(), min_size=7, max_size=7).map(
    lambda days: WeekPattern(None, tuple(DAY if works else OFF for works in days))
)


@given(
    start=_dates,
    end=_dates,
    pattern=_pattern,
    amount=st.decimals(0, 400, places=2),
    by=st.sampled_from(["full_months", "months_15", "days"]),
    round_=st.sampled_from(["none", "up_half_day", "half_up_half_day", "half_or_more_up", "up_day"]),
    days=st.one_of(st.none(), st.integers(1, 7)),
)
def test_never_more_than_the_full_amount(
    start: date | None, end: date | None, pattern: WeekPattern, amount: Decimal, by: str, round_: str, days: int | None
) -> None:
    rule = ProRate("joined", "left", by, days, round_)  # type: ignore[arg-type]
    found = pro_rated(amount, YEAR_2027, Employment(start, end, (pattern,)), rule)
    assert Decimal(0) <= found <= amount
