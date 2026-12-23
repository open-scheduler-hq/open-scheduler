"""The quota check allocates only the dates a change can reach (spec §6.4): usage on a date competes only with usage
on the dates that share a bucket with it, so the dates no bucket joins to the changed ones take the same amounts before
and after the change, and their periods can't be raised. On random cases the check answers what the check over every
date answers (`reference_check`, the check as it was before), and the faster `by_period` and `buckets` answer what
they did."""

from collections.abc import Iterable, Mapping, Sequence
from datetime import date, timedelta
from decimal import Decimal
from typing import Literal

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine import quotas as engine
from open_scheduler.engine.prorate import Employment
from open_scheduler.engine.quotas import (
    AllowanceSpec,
    Bucket,
    GrantSpec,
    Period,
    QuotaCheck,
    QuotaPer,
    QuotaPeriod,
    QuotaSpec,
    QuotaUnit,
    QuotaViolation,
    SubjectUsage,
    allocate,
    allowance_for,
    buckets,
    by_period,
    check_quota,
    combined,
    deductions,
    period_of,
)
from open_scheduler.engine.rules import OnViolation

FIRST = date(2026, 11, 1)
SPAN = 1200  # days: a little over three years, so every kind of period has several
PERIODS = list(QuotaPeriod)


def quota(period: QuotaPeriod = QuotaPeriod.YEAR, allowance: Decimal | None = Decimal(25), **kw: object) -> QuotaSpec:
    return QuotaSpec(
        id="q1",
        name="Annual leave",
        booking_type_ids=frozenset({"vacation"}),
        unit=QuotaUnit.DAYS,
        per=QuotaPer.RESOURCE,
        period=period,
        allowance=allowance,
        **kw,  # pyright: ignore[reportArgumentType]
    )


def daily(first: date, last: date, amount: Decimal = Decimal(1)) -> dict[date, Decimal]:
    return {first + timedelta(days=n): amount for n in range((last - first).days + 1)}


def subject_usage(
    spec: QuotaSpec,
    others: Mapping[date, Decimal],
    stored: Mapping[date, Decimal],
    candidate: Mapping[date, Decimal],
    grants: Sequence[GrantSpec] = (),
    allowances: Sequence[AllowanceSpec] = (),
    extra: Sequence[Bucket] = (),
) -> SubjectUsage:
    """As the service makes it (`quota_usage.quota_checks`), with `extra` buckets after its own."""
    theirs = combined(others, deductions(grants))
    days = {*theirs, *stored, *candidate}
    found = reference_buckets(spec, allowances, grants, days)
    return SubjectUsage("alice-row", theirs, stored, candidate, (*found, *extra))


# --- the reach ------------------------------------------------------------------------------------------------------


def test_the_check_allocates_only_the_dates_the_change_can_reach(monkeypatch: pytest.MonkeyPatch) -> None:
    allocated: list[date] = []

    def spy(usage: Mapping[date, Decimal], found: Sequence[Bucket]) -> engine.Allocation:
        allocated.extend(usage)
        return allocate(usage, found)

    monkeypatch.setattr(engine, "allocate", spy)
    spec = quota(allowance=Decimal(400))
    others = daily(date(2026, 1, 1), date(2028, 12, 31))  # three years, a day each date
    used = subject_usage(spec, others, {}, {date(2028, 3, 1): Decimal(1)})
    assert check_quota(QuotaCheck(spec, (used,))) == []
    assert allocated and {day.year for day in allocated} == {2028}  # 2028's allowance joins its dates, no more


def test_a_grant_joins_the_periods_it_spans(monkeypatch: pytest.MonkeyPatch) -> None:
    allocated: list[date] = []

    def spy(usage: Mapping[date, Decimal], found: Sequence[Bucket]) -> engine.Allocation:
        allocated.extend(usage)
        return allocate(usage, found)

    monkeypatch.setattr(engine, "allocate", spy)
    spec = quota(allowance=Decimal(300))
    others = daily(date(2026, 1, 1), date(2028, 12, 31))
    carried = GrantSpec(Decimal(3), date(2027, 12, 1), date(2028, 3, 31), carried=True)  # 2027's left over
    used = subject_usage(spec, others, {}, {date(2028, 3, 1): Decimal(1)}, grants=[carried])
    check = QuotaCheck(spec, (used,))
    assert check_quota(check) == reference_check(check)
    assert {day.year for day in allocated} == {2027, 2028}


def test_without_an_end_a_grant_reaches_every_later_date(monkeypatch: pytest.MonkeyPatch) -> None:
    allocated: list[date] = []

    def spy(usage: Mapping[date, Decimal], found: Sequence[Bucket]) -> engine.Allocation:
        allocated.extend(usage)
        return allocate(usage, found)

    monkeypatch.setattr(engine, "allocate", spy)
    spec = quota(period=QuotaPeriod.MONTH, allowance=Decimal(2))
    others = daily(date(2027, 1, 1), date(2027, 6, 30))
    extra = GrantSpec(Decimal(5), date(2027, 3, 15))
    used = subject_usage(spec, others, {}, {date(2027, 4, 2): Decimal(1)}, grants=[extra])
    check = QuotaCheck(spec, (used,))
    assert check_quota(check) == reference_check(check)
    assert min(allocated) == date(2027, 3, 1) and max(allocated) == date(2027, 6, 30)


def test_a_date_far_out_doesnt_break_the_reach() -> None:
    spec = quota(period=QuotaPeriod.MONTH, allowance=Decimal(1))
    forever = GrantSpec(Decimal(1), date(1, 1, 1), date(9999, 12, 31))
    used = subject_usage(spec, {date(2027, 1, 4): Decimal(1)}, {}, {date(2027, 1, 5): Decimal(1)}, grants=[forever])
    check = QuotaCheck(spec, (used,))
    assert check_quota(check) == reference_check(check)


# --- the same answers -----------------------------------------------------------------------------------------------


def day_offsets(max_size: int) -> st.SearchStrategy[dict[date, Decimal]]:
    days = st.integers(0, SPAN).map(lambda n: FIRST + timedelta(days=n))
    amounts = st.integers(-1, 4).map(Decimal) | st.sampled_from([Decimal("0.5"), Decimal("1.25")])
    return st.dictionaries(days, amounts, max_size=max_size)


@st.composite
def grant_specs(draw: st.DrawFn) -> GrantSpec:
    first = FIRST + timedelta(days=draw(st.integers(-40, SPAN)))
    length = draw(st.none() | st.integers(0, 400))
    amount = Decimal(draw(st.integers(-3, 6)))
    return GrantSpec(amount, first, None if length is None else first + timedelta(days=length))


@st.composite
def loose_buckets(draw: st.DrawFn) -> Bucket:
    """Any bucket at all, as a plugin's own test may make one."""
    first = draw(st.none() | st.integers(0, SPAN).map(lambda n: FIRST + timedelta(days=n)))
    last = draw(st.none() | st.integers(0, SPAN).map(lambda n: FIRST + timedelta(days=n)))
    kinds: list[Literal["allowance", "grant"]] = ["allowance", "grant"]
    kind = draw(st.sampled_from(kinds))
    return Bucket(Decimal(draw(st.integers(0, 5))), first, last, kind, draw(st.integers(0, 3)))


@st.composite
def checks(draw: st.DrawFn) -> QuotaCheck:
    spec = quota(
        period=draw(st.sampled_from(PERIODS)),
        allowance=draw(st.none() | st.integers(0, 6).map(Decimal)),
        year_start_month=draw(st.integers(1, 12)),
        on_exceed=draw(st.sampled_from(list(OnViolation))),
    )
    found: list[SubjectUsage] = []
    for _ in range(draw(st.integers(1, 2))):
        others = draw(day_offsets(14))
        stored = draw(day_offsets(4))
        candidate = draw(day_offsets(4))
        grants = draw(st.lists(grant_specs(), max_size=3))
        own = [AllowanceSpec(Decimal(draw(st.integers(0, 4))), FIRST + timedelta(days=draw(st.integers(0, SPAN))))]
        allowances = draw(st.sampled_from([[], own]))
        extra = draw(st.lists(loose_buckets(), max_size=2))
        found.append(subject_usage(spec, others, stored, candidate, grants, allowances, extra))
    return QuotaCheck(spec, tuple(found))


@settings(max_examples=1500, deadline=None)
@given(checks())
def test_the_check_answers_what_the_check_over_every_date_answers(check: QuotaCheck) -> None:
    assert check_quota(check) == reference_check(check)


@st.composite
def dense_checks(draw: st.DrawFn) -> QuotaCheck:
    """Usage on most dates of a year, near the allowance, so periods go over and buckets run out."""
    spec = quota(period=draw(st.sampled_from(PERIODS)), allowance=Decimal(draw(st.integers(0, 30))))
    start = date(2027, 1, 1) + timedelta(days=draw(st.integers(0, 365)))
    others = {start + timedelta(days=n): Decimal(draw(st.integers(0, 1))) for n in range(0, 60, 2)}
    stored = {start + timedelta(days=n): Decimal(1) for n in range(draw(st.integers(0, 5)))}
    candidate = {start + timedelta(days=n + draw(st.integers(0, 40))): Decimal(1) for n in range(3)}
    grants = draw(st.lists(grant_specs(), max_size=2))
    return QuotaCheck(spec, (subject_usage(spec, others, stored, candidate, grants),))


@settings(max_examples=500, deadline=None)
@given(dense_checks())
def test_on_crowded_dates_too(check: QuotaCheck) -> None:
    assert check_quota(check) == reference_check(check)


@settings(max_examples=500, deadline=None)
@given(day_offsets(40), st.sampled_from(PERIODS), st.integers(1, 12))
def test_by_period_answers_what_it_did(amounts: dict[date, Decimal], period: QuotaPeriod, month: int) -> None:
    spec = quota(period=period, year_start_month=month)
    assert by_period(amounts, spec) == reference_by_period(amounts, spec)
    assert list(by_period(amounts, spec)) == list(reference_by_period(amounts, spec))  # in the same order
    ordered = dict(sorted(amounts.items()))
    assert list(by_period(ordered, spec)) == list(reference_by_period(ordered, spec))


@settings(max_examples=500, deadline=None)
@given(day_offsets(40), st.sampled_from(PERIODS), st.integers(1, 12), st.lists(grant_specs(), max_size=3))
def test_buckets_answer_what_they_did(
    amounts: dict[date, Decimal], period: QuotaPeriod, month: int, grants: list[GrantSpec]
) -> None:
    spec = quota(period=period, year_start_month=month)
    own = [AllowanceSpec(Decimal(3), date(2027, 5, 1))]
    for allowances in ([], own):
        assert buckets(spec, allowances, grants, amounts) == reference_buckets(spec, allowances, grants, amounts)
        assert buckets(spec, allowances, grants, list(amounts)) == reference_buckets(spec, allowances, grants, amounts)


# --- the check as it was: every date, every bucket ------------------------------------------------------------------


def reference_by_period(amounts: Mapping[date, Decimal], spec: QuotaSpec) -> dict[Period | None, Decimal]:
    total: dict[Period | None, Decimal] = {}
    for day, amount in amounts.items():
        period = period_of(day, spec.period, spec.year_start_month)
        total[period] = total.get(period, Decimal(0)) + amount
    return total


def reference_buckets(
    spec: QuotaSpec,
    allowances: Sequence[AllowanceSpec],
    grants: Sequence[GrantSpec],
    days: Iterable[date],
    employment: Employment | None = None,
) -> list[Bucket]:
    periods = sorted(
        {period_of(day, spec.period, spec.year_start_month) for day in days},
        key=lambda period: date.min if period is None else period[0],
    )
    found: list[Bucket] = []
    for period in periods:
        amount = allowance_for(spec, allowances, period, employment)
        if amount is not None and amount > 0:
            first, last = (None, None) if period is None else period
            found.append(Bucket(amount, first, last, "allowance"))
    found.extend(
        Bucket(grant.amount, grant.valid_from, grant.valid_until, "grant", index)
        for index, grant in enumerate(grants)
        if grant.amount > 0
    )
    return found


def reference_check(check: QuotaCheck) -> list[QuotaViolation]:
    spec = check.quota
    found: list[QuotaViolation] = []
    for subject in check.subjects:
        after = combined(subject.others, subject.candidate)
        over_before = reference_by_period(
            allocate(combined(subject.others, subject.stored), subject.buckets).over, spec
        )
        over_after = reference_by_period(allocate(after, subject.buckets).over, spec)
        raised = [period for period, amount in over_after.items() if amount > over_before.get(period, Decimal(0))]
        if not raised:
            continue
        period = min(raised, key=lambda item: date.min if item is None else item[0])
        params: dict[str, object] = {
            "quota_id": spec.id,
            "name": spec.name,
            "subject": subject.subject,
            "unit": spec.unit.value,
            "period_start": None if period is None else period[0],
            "period_end": None if period is None else period[1],
            "available": sum((b.amount for b in subject.buckets if b.overlaps(period)), Decimal(0)),
            "used": sum(
                (amount for day, amount in after.items() if period is None or period[0] <= day <= period[1]),
                Decimal(0),
            ),
        }
        found.append(QuotaViolation(subject.subject, spec.on_exceed is OnViolation.REJECT, params))
    return found
