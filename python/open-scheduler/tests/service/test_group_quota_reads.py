"""A quota per group reads the usage its answer can depend on, not all its people ever used (M8 spec §14.9): with
grants, corrections, carried rests and own allowances in play, its checks, a series' and its balances say what they
say from everything. The engine's proof is `tests/engine/test_quota_window.py`; this is the reading."""

import random
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.schemas import (
    BookingIn,
    BookingPatch,
    CarryOverIn,
    CarryOverRunIn,
    QuotaAllowanceIn,
    QuotaGrantIn,
    QuotaOut,
    QuotaPatch,
)
from open_scheduler.service import SchedulerSession, quota_usage
from open_scheduler.storage import Database

from .build import alloc, at
from .group_build import Bench, GroupHost, group_quota, make_bench, signed_in
from .series_build import series_in

DAY = date(2026, 12, 14)  # a Monday, the day of `at()`
WHO = ("ann", "ben", "cem", "dee")


@pytest.fixture
def s(db: Database) -> Iterator[SchedulerSession]:
    with signed_in(db, GroupHost()) as as_:
        yield as_("alice")


@pytest.fixture
def bench(s: SchedulerSession) -> Bench:
    return make_bench(s)


@contextmanager
def reads(db: Database) -> Generator[list[str]]:
    """The SELECTs of the usage table's dates run meanwhile."""
    found: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        if statement.lstrip().upper().startswith("SELECT OS_QUOTA_USAGE.SUBJECT"):
            found.append(statement)

    event.listen(db.engine, "before_cursor_execute", record)
    try:
        yield found
    finally:
        event.remove(db.engine, "before_cursor_execute", record)


def booking(bench: Bench, who: str, day: int, hours: int, *, other: bool = False) -> BookingIn:
    return BookingIn(
        booking_type_id=(bench.other if other else bench.use).id,
        start=at(8, day),
        end=at(8 + hours, day),
        resources=[alloc(bench.scope, 1)],
        booked_for=who,
    )


def busy_years(s: SchedulerSession, bench: Bench, quota: QuotaOut, dice: random.Random) -> None:
    """Bookings of two types over more than two years, one of which left the quota as of a day and came back on another,
    and what changes a balance besides them."""
    for number in range(45):
        day, hours = dice.randrange(-400, 400), dice.randrange(1, 9)
        s.bookings.create(booking(bench, dice.choice(WHO), day, hours, other=number % 3 == 0))
    first, use = DAY + timedelta(days=dice.randrange(-300, 0)), [bench.use.id]
    s.quotas.update(quota.id, QuotaPatch(booking_type_ids=[*use, bench.other.id]))
    s.quotas.update(quota.id, QuotaPatch(booking_type_ids=use), counts_from=first)
    back = first + timedelta(days=dice.randrange(1, 300))
    s.quotas.update(quota.id, QuotaPatch(booking_type_ids=[*use, bench.other.id]), counts_from=back)
    for group in quota.group_ids:
        for _ in range(3):
            first = DAY + timedelta(days=dice.randrange(-400, 400))
            until = dice.choice([None, first + timedelta(days=dice.randrange(0, 60))])
            amount = Decimal(dice.choice([-6, -2, 3, 8]))
            grant = QuotaGrantIn(
                subject=group, amount=amount, valid_from=first, valid_until=until if amount > 0 else None
            )
            s.quota_grants.create(quota.id, grant)
    own = QuotaAllowanceIn(subject="lab-b", amount=Decimal(3), valid_from=DAY + timedelta(days=dice.randrange(-90, 90)))
    s.quota_allowances.create(quota.id, own)


@pytest.mark.parametrize("seed", range(4))
@pytest.mark.parametrize("period", ["week", "month", "year", "none"])
def test_what_it_reads_answers_like_everything(
    s: SchedulerSession, bench: Bench, monkeypatch: pytest.MonkeyPatch, period: str, seed: int
) -> None:
    dice = random.Random(f"{period}{seed}")
    carry = None if period == "none" else CarryOverIn(max=Decimal(6), expires_after=dice.choice([None, "P10D"]))
    allowance = Decimal({"week": 6, "month": 12, "year": 60, "none": 90}[period])
    quota = group_quota(
        s, bench, "lab-a", "lab-b", period=period, allowance=allowance, on_exceed="warn", carry_over=carry
    )
    busy_years(s, bench, quota, dice)
    if carry is not None:
        over = {
            "week": [date(2026, 11, 16), date(2026, 11, 23)],
            "month": [date(2026, 11, 1)],
            "year": [date(2025, 1, 1)],
        }
        for first in over[period]:
            s.quotas.carry_over(quota.id, CarryOverRunIn(period=first, force=True))
    days = [DAY + timedelta(days=dice.randrange(-420, 420)) for _ in range(12)]
    tries = [
        booking(bench, dice.choice(WHO), dice.randrange(-400, 400), dice.randrange(1, 9), other=number % 2 == 0)
        for number in range(12)
    ]
    stored = s.bookings.create(booking(bench, "ben", 3, 5))
    moves = [BookingPatch(start=at(8, day), end=at(12, day)) for day in (4, 40, -300)]
    rule = f"FREQ=WEEKLY;INTERVAL={dice.randrange(1, 20)};COUNT=8"  # up to 2.5 years on: the ledger reads again
    series = series_in(bench.use, at(8, 1), at(13, 1), alloc(bench.scope, 1), rule=rule, booked_for="ben")

    def answers() -> list[object]:
        found: list[object] = [s.quotas.balances(quota.id, day=day).items for day in days]
        for made in (
            *(s.bookings.create(data, dry_run=True) for data in tries),
            *(s.bookings.update(stored.id, move, dry_run=True) for move in moves),
            *s.series.create(series, dry_run=True).bookings,
        ):
            found += [made.warnings, made.usage]
        return found

    bounded = answers()
    monkeypatch.setattr(quota_usage, "_needed", lambda quota, grants, changed: quota_usage._ALL)  # pyright: ignore
    everything = answers()
    assert bounded == everything
    assert any(warnings for warnings in everything[len(days) :: 2])  # some were over, or this proves little


def test_only_a_quota_per_group_reads_less(s: SchedulerSession, bench: Bench, db: Database) -> None:
    group = group_quota(s, bench, "lab-a", "lab-b")
    with reads(db) as found:
        s.bookings.create(booking(bench, "ben", 0, 1))
        s.quotas.balances(group.id, day=DAY)
    assert len(found) == 2  # one read each, for both groups
    assert all("os_quota_usage.date >=" in statement for statement in found), found
    s.quotas.delete(group.id)
    for per in ("user", "resource", "workspace"):
        group_quota(s, bench, per=per, name=per)
    with reads(db) as found:
        s.bookings.create(booking(bench, "ben", 0, 1))
        for quota in s.quotas.list(bench.ws.id).items:
            s.quotas.balances(quota.id, day=DAY)
    assert len(found) >= 6 and not any("os_quota_usage.date >=" in statement for statement in found), found


def test_a_series_reads_a_groups_usage_once_for_a_year(s: SchedulerSession, bench: Bench, db: Database) -> None:
    group_quota(s, bench, "lab-a", "lab-b")
    s.bookings.create(booking(bench, "ann", 0, 6))

    def made(rule: str) -> tuple[int, int, int]:
        data = series_in(
            bench.use, at(8), at(13), alloc(bench.scope, 1), rule=rule, booked_for="ben", on_conflict="skip"
        )
        with reads(db) as found:
            series = s.series.create(data)
        return len(found), len(series.bookings), len(series.skipped)

    # Ann's six hours leave no room for five in the first week; in each other week two of five hours fit.
    assert made("FREQ=WEEKLY;BYDAY=MO,WE;COUNT=20") == (1, 18, 2)
    # Those ten weeks are full now; the ninety after them go past the first read, which reaches 400 days ahead.
    assert made("FREQ=WEEKLY;BYDAY=MO;COUNT=100") == (2, 90, 10)
