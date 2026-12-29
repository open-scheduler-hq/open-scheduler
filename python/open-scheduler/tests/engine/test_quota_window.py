"""The usage a quota's check and balances need, no more (`dates_in_play`): for a group of many people, reading every
date it ever used costs too much on each booking. On random cases, with carried grants, corrections and own allowances
in play, the usage of those dates alone gives the answers all of it gives."""

from collections.abc import Mapping, Sequence
from dataclasses import replace
from datetime import date, timedelta
from decimal import Decimal

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.quotas import (
    AllowanceSpec,
    GrantSpec,
    Period,
    QuotaCheck,
    QuotaPeriod,
    QuotaSpec,
    SubjectUsage,
    balance,
    buckets,
    check_quota,
    combined,
    dates_in_play,
    deductions,
    period_of,
)
from open_scheduler.engine.rules import OnViolation

from .test_quota_check_reach import FIRST, SPAN, day_offsets, quota

DAYS = st.integers(0, SPAN).map(lambda n: FIRST + timedelta(days=n))


def within(amounts: Mapping[date, Decimal], ranges: Sequence[Period] | None) -> dict[date, Decimal]:
    """What a read bounded to `ranges` finds."""
    return {
        day: amount
        for day, amount in amounts.items()
        if ranges is None or any(first <= day <= last for first, last in ranges)
    }


@st.composite
def specs(draw: st.DrawFn) -> QuotaSpec:
    return quota(
        period=draw(st.sampled_from(list(QuotaPeriod))),
        allowance=draw(st.none() | st.integers(0, 6).map(Decimal)),
        year_start_month=draw(st.integers(1, 12)),
        on_exceed=draw(st.sampled_from(list(OnViolation))),
    )


@st.composite
def grants_of(draw: st.DrawFn, spec: QuotaSpec) -> list[GrantSpec]:
    """Added days, corrections, and rests carried from period to period, each valid from its period's first day for a
    while, or without an end."""
    found: list[GrantSpec] = []
    for _ in range(draw(st.integers(0, 3))):
        first = FIRST + timedelta(days=draw(st.integers(-40, SPAN)))
        length = draw(st.none() | st.integers(0, 90))
        until = None if length is None else first + timedelta(days=length)
        found.append(GrantSpec(Decimal(draw(st.integers(-3, 6))), first, until))
    period = period_of(draw(DAYS), spec.period, spec.year_start_month)
    keeps = draw(st.none() | st.integers(0, 120))  # how long a carried rest is good for
    for _ in range(draw(st.integers(0, 5)) if period else 0):
        assert period is not None
        first = period[1] + timedelta(days=1)
        until = None if keeps is None else first + timedelta(days=keeps)
        found.append(GrantSpec(Decimal(draw(st.integers(1, 4))), first, until, carried=True))
        period = period_of(first, spec.period, spec.year_start_month)
    return found


@st.composite
def allowances_of(draw: st.DrawFn) -> list[AllowanceSpec]:
    amounts = st.integers(0, 5).map(Decimal)
    return draw(st.lists(st.builds(AllowanceSpec, amounts, DAYS), max_size=2, unique_by=lambda row: row.valid_from))


def subject(
    spec: QuotaSpec,
    others: Mapping[date, Decimal],
    stored: Mapping[date, Decimal],
    candidate: Mapping[date, Decimal],
    grants: Sequence[GrantSpec],
    allowances: Sequence[AllowanceSpec],
) -> SubjectUsage:
    """As the service makes it of the usage it read (`quota_usage._subject_usage`)."""
    theirs = combined(others, deductions(grants))
    found = buckets(spec, allowances, grants, {*theirs, *stored, *candidate})
    return SubjectUsage("lab-a", theirs, stored, candidate, tuple(found))


@settings(max_examples=2000, deadline=None)
@given(st.data())
def test_the_check_answers_from_the_dates_in_play_what_it_answers_from_all(data: st.DataObject) -> None:
    spec = data.draw(specs())
    grants, allowances = data.draw(grants_of(spec)), data.draw(allowances_of())
    others, stored, candidate = data.draw(day_offsets(20)), data.draw(day_offsets(3)), data.draw(day_offsets(3))
    ranges = dates_in_play(spec, grants, [*stored, *candidate])
    whole = subject(spec, others, stored, candidate, grants, allowances)
    bounded = subject(spec, within(others, ranges), stored, candidate, grants, allowances)
    assert check_quota(QuotaCheck(spec, (bounded,))) == check_quota(QuotaCheck(spec, (whole,)))


@settings(max_examples=1000, deadline=None)
@given(st.data())
def test_reading_more_than_the_dates_in_play_changes_nothing(data: st.DataObject) -> None:
    """A series reads ahead: any dates more give the same answer."""
    spec = data.draw(specs())
    grants, allowances = data.draw(grants_of(spec)), data.draw(allowances_of())
    others, candidate = data.draw(day_offsets(20)), data.draw(day_offsets(3))
    ranges = dates_in_play(spec, grants, list(candidate))
    more = data.draw(st.sets(st.sampled_from(sorted(others) or [FIRST])))
    some = {day: amount for day, amount in others.items() if day in within(others, ranges) or day in more}
    whole = subject(spec, others, {}, candidate, grants, allowances)
    bounded = subject(spec, some, {}, candidate, grants, allowances)
    assert check_quota(QuotaCheck(spec, (bounded,))) == check_quota(QuotaCheck(spec, (whole,)))


@settings(max_examples=2000, deadline=None)
@given(st.data())
def test_a_balance_from_the_dates_in_play_is_the_balance_from_all(data: st.DataObject) -> None:
    spec = data.draw(specs())
    grants, allowances = data.draw(grants_of(spec)), data.draw(allowances_of())
    day, booked = data.draw(DAYS), data.draw(day_offsets(20))
    waiting = {when: amount for when, amount in booked.items() if data.draw(st.booleans())}
    ended = {when: amount for when, amount in booked.items() if when not in waiting and data.draw(st.booleans())}
    ranges = dates_in_play(spec, grants, [day])
    whole = balance(spec, day, booked, waiting, allowances, grants, ended=ended)
    parts = [within(part, ranges) for part in (booked, waiting, ended)]
    assert balance(spec, day, parts[0], parts[1], allowances, grants, ended=parts[2]) == whole


# --- how much it is -------------------------------------------------------------------------------------------------


def test_a_week_with_nothing_else_is_one_week() -> None:
    spec = quota(period=QuotaPeriod.WEEK)
    day = date(2026, 12, 16)
    monday, sunday = date(2026, 12, 14), date(2026, 12, 20)
    assert dates_in_play(spec, [], [day]) == ((monday, sunday),)
    assert dates_in_play(spec, [], [day, date(2027, 2, 1)]) == ((monday, sunday), (date(2027, 2, 1), date(2027, 2, 7)))
    correction = GrantSpec(Decimal(-2), date(2026, 1, 1))  # used up on its first day: it joins nothing
    assert dates_in_play(spec, [correction], [day]) == ((monday, sunday),)


def test_a_grant_joins_the_whole_periods_it_touches_and_those_their_grants() -> None:
    spec = quota(period=QuotaPeriod.MONTH)
    first = GrantSpec(Decimal(1), date(2026, 10, 30), date(2026, 11, 2))
    second = GrantSpec(Decimal(1), date(2026, 11, 28), date(2026, 12, 3))
    apart = GrantSpec(Decimal(1), date(2027, 3, 1), date(2027, 3, 5))
    ranges = dates_in_play(spec, [first, second, apart], [date(2026, 12, 20)])
    assert ranges == ((date(2026, 10, 1), date(2026, 12, 31)),)


@pytest.mark.parametrize("period", list(QuotaPeriod))
def test_without_an_end_it_goes_on_to_the_last_date(period: QuotaPeriod) -> None:
    spec = quota(period=period)
    ranges = dates_in_play(spec, [GrantSpec(Decimal(1), date(2026, 12, 1))], [date(2026, 12, 14)])
    if period is QuotaPeriod.NONE:
        assert ranges is None  # one balance for all time: every date
    else:
        assert ranges is not None and len(ranges) == 1 and ranges[0][1] == date.max


def test_nothing_changed_needs_nothing_and_the_calendars_ends_hold() -> None:
    spec = quota(period=QuotaPeriod.WEEK)
    assert dates_in_play(spec, [], []) == ()
    assert dates_in_play(spec, [GrantSpec(Decimal(1), date.min, date.max)], [date(2026, 12, 14)]) == (
        (date.min, date.max),
    )
    for day in (date.min, date.max):
        ranges = dates_in_play(replace(spec, period=QuotaPeriod.YEAR), [], [day])
        assert ranges is not None and any(first <= day <= last for first, last in ranges)
