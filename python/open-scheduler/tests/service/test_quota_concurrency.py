"""Quota writes racing (M2 spec §8.3): a booking write locks its quotas' rows after its own and before its
resources', and grant writes lock their quota's row, so they take turns without deadlocks.

On SQLite these pass by construction, because one write transaction runs at a time; PostgreSQL is where the locks
are tested.
"""

from collections.abc import Iterator
from datetime import date

import pytest

from open_scheduler.schemas import QuotaGrantIn, QuotaRecomputeIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .conftest import ALICE
from .quota_build import annual_leave, balance_of, days_off, make_office
from .test_concurrency import race

JAN_4 = date(2027, 1, 4)


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, load_entry_points=False)


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


def test_one_users_last_booking_goes_to_exactly_one_of_two_resources(scheduler: Scheduler, s: SchedulerSession) -> None:
    office = make_office(s)
    annual_leave(s, office, name="One booking", per="user", unit="bookings", period="none", allowance=1)
    results = race(
        scheduler,
        [
            lambda other: days_off(other, office, office.alice, JAN_4),
            lambda other: days_off(other, office, office.bob, JAN_4),
        ],
    )
    assert results == ["RuleRejected", "ok"]  # the quota rule: a `ValidationFailed` (422) of its own class


def test_a_booking_and_a_grant_on_one_quota_both_finish(scheduler: Scheduler, s: SchedulerSession) -> None:
    office = make_office(s)
    quota = annual_leave(s, office)
    extra = QuotaGrantIn.model_validate({"subject": str(office.alice.id), "amount": 2, "valid_from": "2027-01-01"})
    results = race(
        scheduler,
        [
            lambda other: days_off(other, office, office.alice, JAN_4, date(2027, 1, 8)),
            lambda other: other.quota_grants.create(quota.id, extra),
        ],
    )
    assert results == ["ok", "ok"]
    found = balance_of(s, quota, office.alice, JAN_4)
    assert (found.used, found.remaining) == (5, 22)


def test_a_cancel_and_a_recompute_leave_no_usage_behind(scheduler: Scheduler, s: SchedulerSession) -> None:
    office = make_office(s)
    quota = annual_leave(s, office)
    booked = days_off(s, office, office.alice, JAN_4, date(2027, 1, 8))
    results = race(
        scheduler,
        [
            lambda other: other.bookings.cancel(booked.id),
            lambda other: other.quotas.recompute(quota.id, QuotaRecomputeIn()),
        ],
    )
    assert results == ["ok", "ok"]
    assert balance_of(s, quota, office.alice, JAN_4).used == 0
