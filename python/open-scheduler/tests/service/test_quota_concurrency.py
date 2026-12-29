"""Quota writes racing (M2 spec §8.3): a booking write locks its quotas' rows after its own and before its
resources', and grant writes lock their quota's row, so they take turns without deadlocks.

On SQLite these pass by construction, because one write transaction runs at a time; PostgreSQL is where the locks
are tested.
"""

import threading
from collections.abc import Callable, Iterator
from datetime import date
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.schemas import QuotaGrantIn, QuotaPatch, QuotaRecomputeIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking
from open_scheduler.storage.tenant import OSSession

from .build import alloc, at, book
from .conftest import ALICE
from .group_build import GroupHost, group_quota, make_bench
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


class Paused:
    """Holds one booking write open right after it flushed a new or deleted booking, until `resume()`, so a quota
    write can run in the middle of it."""

    def __init__(self) -> None:
        self.flushed = threading.Event()
        self.go = threading.Event()
        self.writer: int | None = None

    def __call__(self, session: Any, _context: Any) -> None:
        if threading.get_ident() != self.writer or self.flushed.is_set():
            return
        if any(isinstance(row, Booking) for row in (*session.new, *session.deleted)):
            self.flushed.set()
            self.go.wait(10)

    def resume(self) -> None:
        self.go.set()


def write_while_paused(
    scheduler: Scheduler,
    booking_write: Callable[[SchedulerSession], object],
    quota_write: Callable[[SchedulerSession], object],
) -> list[str]:
    """Run `booking_write`, hold it open after it flushed its booking, run `quota_write` meanwhile for up to a second,
    then let the booking write finish. Returns both outcomes: "ok" or the exception's class name."""
    paused = Paused()
    outcomes: dict[str, str] = {}

    def run(name: str, write: Callable[[SchedulerSession], object]) -> None:
        if name == "booking":
            paused.writer = threading.get_ident()
        try:
            with scheduler.session("acme", ALICE) as other:
                write(other)
            outcomes[name] = "ok"
        except Exception as error:
            outcomes[name] = type(error).__name__

    event.listen(OSSession, "after_flush", paused)
    try:
        booking = threading.Thread(target=run, args=("booking", booking_write))
        booking.start()
        assert paused.flushed.wait(10)
        quota = threading.Thread(target=run, args=("quota", quota_write))
        quota.start()
        quota.join(1)  # it may wait for the booking write: that's the fix
        paused.resume()
        booking.join(10)
        quota.join(10)
    finally:
        paused.resume()
        event.remove(OSSession, "after_flush", paused)
    return [outcomes.get("booking", "hung"), outcomes.get("quota", "hung")]


def test_a_quota_created_during_a_booking_write_counts_that_booking(scheduler: Scheduler, s: SchedulerSession) -> None:
    office = make_office(s)
    made: list[Any] = []
    results = write_while_paused(
        scheduler,
        lambda other: days_off(other, office, office.alice, JAN_4, date(2027, 1, 8)),
        lambda other: made.append(annual_leave(other, office)),
    )
    assert results == ["ok", "ok"]
    assert balance_of(s, made[0], office.alice, JAN_4).used == 5  # not 0 until a recompute


def test_a_quota_that_starts_counting_a_type_during_a_booking_write_counts_that_booking(
    scheduler: Scheduler, s: SchedulerSession
) -> None:
    office = make_office(s)
    quota = annual_leave(s, office, booking_type_ids=[office.training.id])
    results = write_while_paused(
        scheduler,
        lambda other: days_off(other, office, office.alice, JAN_4, date(2027, 1, 8)),
        lambda other: other.quotas.update(
            quota.id, QuotaPatch(booking_type_ids=[office.training.id, office.vacation.id])
        ),
    )
    assert results == ["ok", "ok"]
    assert balance_of(s, quota, office.alice, JAN_4).used == 5


def test_a_quota_created_during_a_booking_delete_finishes(scheduler: Scheduler, s: SchedulerSession) -> None:
    office = make_office(s)
    booked = days_off(s, office, office.alice, JAN_4, date(2027, 1, 8))
    made: list[Any] = []
    results = write_while_paused(
        scheduler,
        lambda other: other.bookings.delete(booked.id),
        lambda other: made.append(annual_leave(other, office)),
    )
    assert results == ["ok", "ok"]  # not an IntegrityError (a 500) for usage of the deleted booking
    assert balance_of(s, made[0], office.alice, JAN_4).used == 0


def test_a_quota_deleted_before_another_changes_waits_for_a_booking_write_first(
    scheduler: Scheduler, s: SchedulerSession
) -> None:
    """One write may delete a quota and make another count its type: it holds the counting before the first, or a
    booking of the type that holds the counting and waits for the deleted quota's row would deadlock with it."""
    office = make_office(s)
    quota = annual_leave(s, office)
    other_quota = annual_leave(s, office, name="Other", booking_type_ids=[office.training.id])
    deleted, booked = threading.Event(), threading.Event()
    outcomes: dict[str, str] = {}

    def both(other: SchedulerSession) -> None:
        with other.write():
            other.quotas.delete(quota.id)
            deleted.set()
            booked.wait(1)  # it waits for this write, whichever lock it asks for first
            types = [office.training.id, office.vacation.id]
            other.quotas.update(other_quota.id, QuotaPatch(booking_type_ids=types))

    def book(other: SchedulerSession) -> None:
        assert deleted.wait(10)
        if scheduler.db.dialect_name == "postgresql":  # on SQLite it couldn't start before the other ends
            days_off(other, office, office.alice, JAN_4, date(2027, 1, 8))
        booked.set()

    def run(name: str, write: Callable[[SchedulerSession], object]) -> None:
        try:
            with scheduler.session("acme", ALICE) as other:
                write(other)
            outcomes[name] = "ok"
        except Exception as error:
            outcomes[name] = type(error).__name__

    threads = [threading.Thread(target=run, args=args) for args in (("quotas", both), ("booking", book))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(20)
    assert outcomes == {"quotas": "ok", "booking": "ok"}
    if scheduler.db.dialect_name == "postgresql":
        assert balance_of(s, other_quota, office.alice, JAN_4).used == 5


def test_two_members_race_for_their_groups_last_hour(db: Database) -> None:
    """The group's balance is one: whoever comes second is refused, though each books for themself."""
    host = GroupHost()
    scheduler = Scheduler(db, host, load_entry_points=False)
    with scheduler.session("acme", host.user("alice")) as s:
        bench = make_bench(s)
        quota = group_quota(s, bench, "lab-a", "lab-b", allowance=1)

        def one_hour(who: str) -> Callable[[SchedulerSession], object]:
            return lambda other: book(other, bench.use, at(8), at(9), alloc(bench.scope, 1), booked_for=who)

        assert race(scheduler, [one_hour("ann"), one_hour("ben")]) == ["RuleRejected", "ok"]
        assert max(b.used for b in s.quotas.balances(quota.id, day=date(2026, 12, 14)).items) == 1


def test_a_group_added_during_a_booking_write_counts_that_booking(db: Database) -> None:
    """Either the booking is written first, and the new group's count finds it, or it waits and is counted itself."""
    host = GroupHost()
    scheduler = Scheduler(db, host, load_entry_points=False)
    with scheduler.session("acme", host.user("alice")) as s:
        bench = make_bench(s)
        quota = group_quota(s, bench, "lab-b")
        results = race(
            scheduler,
            [
                lambda other: book(other, bench.use, at(8), at(9), alloc(bench.scope, 1), booked_for="ann"),
                lambda other: other.quotas.update(quota.id, QuotaPatch(group_ids=["lab-a", "lab-b"])),
            ],
        )
        assert results == ["ok", "ok"]
        assert {b.subject: b.used for b in s.quotas.balances(quota.id, day=date(2026, 12, 14)).items} == {
            "lab-a": 1,
            "lab-b": 0,
        }
