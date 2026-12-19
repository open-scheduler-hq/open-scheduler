"""A fuller balance (M10 spec §3.10): what came in from the period before, and the confirmed use split into what has
ended and what hasn't."""

from datetime import date
from decimal import Decimal

from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.engine.quotas import GrantSpec, balance

from .quota_helpers import quota

ANNUAL = quota()  # 25 days a year per resource
DAYS_2027 = st.dates(min_value=date(2027, 1, 1), max_value=date(2027, 12, 31))
AMOUNTS = st.integers(min_value=1, max_value=3).map(Decimal)


def test_carried_over_is_the_carried_part_of_granted() -> None:
    grants = [GrantSpec(Decimal(3), date(2027, 1, 1), carried=True), GrantSpec(Decimal(2), date(2027, 2, 1))]
    found = balance(ANNUAL, date(2027, 6, 1), {}, {}, [], grants)
    assert (found.granted, found.carried_over) == (Decimal(5), Decimal(3))


def test_a_carry_into_another_period_isnt_carried_over_in_this_one() -> None:
    grants = [GrantSpec(Decimal(3), date(2026, 1, 1), carried=True)]
    assert balance(ANNUAL, date(2027, 6, 1), {}, {}, [], grants).carried_over == 0


def test_confirmed_use_splits_into_past_and_future() -> None:
    booked = {date(2027, 3, 1): Decimal(1), date(2027, 9, 1): Decimal(2), date(2027, 10, 1): Decimal(1)}
    requested = {date(2027, 10, 1): Decimal(1)}
    ended = {date(2027, 3, 1): Decimal(1)}
    found = balance(ANNUAL, date(2027, 6, 1), booked, requested, [], [], ended=ended)
    assert (found.used, found.requested, found.used_past, found.used_future) == (4, 1, 1, 2)


def test_without_ended_use_everything_confirmed_is_future() -> None:
    found = balance(ANNUAL, date(2027, 6, 1), {date(2027, 3, 1): Decimal(2)}, {}, [], [])
    assert (found.used_past, found.used_future) == (0, 2)


@given(
    confirmed=st.dictionaries(DAYS_2027, st.tuples(AMOUNTS, st.booleans()), max_size=8),
    requested=st.dictionaries(st.dates(min_value=date(2026, 12, 1), max_value=date(2028, 1, 31)), AMOUNTS, max_size=8),
)
def test_the_parts_add_up_to_used(confirmed: dict[date, tuple[Decimal, bool]], requested: dict[date, Decimal]) -> None:
    booked = {day: amount for day, (amount, _) in confirmed.items()}
    for day, amount in requested.items():
        booked[day] = booked.get(day, Decimal(0)) + amount
    ended = {day: amount for day, (amount, done) in confirmed.items() if done}
    found = balance(ANNUAL, date(2027, 6, 1), booked, requested, [], [], ended=ended)
    assert found.used_past + found.used_future + found.requested == found.used
    assert found.used_past >= 0 and found.used_future >= 0
