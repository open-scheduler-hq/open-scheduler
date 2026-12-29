"""A quota remembers from which day on, or until which day, it counts a booking type that joined or left it as of a day
(M2 spec §6.1): so counting again, a group added, or a booking changed or added later counts what counted before."""

import random
from collections.abc import Iterator
from datetime import date, timedelta
from decimal import Decimal

import pytest

from open_scheduler.engine import OnConflict
from open_scheduler.errors import RuleRejected
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingPatch,
    BookingTypePatch,
    BookingWrite,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    ResourcePatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import problems
from .quota_build import Office, annual_leave, balance_of, days_off, make_office, midnight

LAST_YEAR, THIS_YEAR = date(2025, 7, 1), date(2026, 7, 1)
JANUARY = date(2026, 1, 1)
DECEMBER = JANUARY - timedelta(days=1)
Days = list[tuple[str, date | None, date | None]]


@pytest.fixture
def s(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session("acme", User(id="alice")) as session:
        yield session


@pytest.fixture
def office(s: SchedulerSession) -> Office:
    return make_office(s)


def used(s: SchedulerSession, quota: QuotaOut, office: Office) -> tuple[Decimal, Decimal]:
    """Alice's days of last year and of this one."""
    last, this = (balance_of(s, quota, office.alice, day).used for day in (LAST_YEAR, THIS_YEAR))
    return last, this


def types(office: Office, *names: str) -> QuotaPatch:
    return QuotaPatch(
        booking_type_ids=[{"vacation": office.vacation, "training": office.training}[n].id for n in names]
    )


def counted_days(quota: QuotaOut, office: Office) -> Days:
    names = {office.vacation.id: "vacation", office.training.id: "training"}
    return [(names[days.booking_type_id], days.counts_from, days.counts_until) for days in quota.counted_days]


def across_new_year(s: SchedulerSession, office: Office) -> BookingWrite:
    """Three days of training last year, two this year."""
    return days_off(s, office, office.alice, date(2025, 12, 29), date(2026, 1, 2), type_=office.training)


def test_a_type_that_joined_from_a_day_on_counts_from_it_when_counted_again(
    s: SchedulerSession, office: Office
) -> None:
    quota = annual_leave(s, office)
    across_new_year(s, office)
    changed = s.quotas.update(quota.id, types(office, "vacation", "training"), counts_from=JANUARY)
    assert counted_days(changed, office) == [("training", JANUARY, None)]
    assert s.quotas.get(quota.id) == changed
    assert used(s, quota, office) == (0, 2)
    assert s.quotas.recompute(quota.id, QuotaRecomputeIn()).bookings == 1
    assert used(s, quota, office) == (0, 2)


def test_a_type_that_left_counts_until_the_day_before_when_counted_again(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, booking_type_ids=[office.vacation.id, office.training.id])
    across_new_year(s, office)
    changed = s.quotas.update(quota.id, types(office, "vacation"), counts_from=JANUARY)
    assert changed.booking_type_ids == [office.vacation.id]
    assert counted_days(changed, office) == [("training", None, DECEMBER)]
    assert used(s, quota, office) == (3, 0)
    s.resources.update(office.alice.id, ResourcePatch(calendar_id=office.part_time.id))  # Monday to Wednesday
    s.quotas.recompute(quota.id, QuotaRecomputeIn())
    assert used(s, quota, office) == (3, 0)
    days_off(s, office, office.alice, date(2026, 3, 2), type_=office.training)  # after its days: not looked at
    assert s.quotas.recompute(quota.id, QuotaRecomputeIn()).bookings == 1


def test_a_new_quota_from_a_day_on_keeps_to_it(s: SchedulerSession, office: Office) -> None:
    across_new_year(s, office)
    quota = annual_leave(s, office, booking_type_ids=[office.training.id], counts_from=JANUARY)
    assert counted_days(quota, office) == [("training", JANUARY, None)]
    s.quotas.recompute(quota.id, QuotaRecomputeIn())
    assert used(s, quota, office) == (0, 2)


def test_a_booking_changed_or_made_later_counts_on_the_days_its_type_counts(
    s: SchedulerSession, office: Office
) -> None:
    """Also one that lies before the change, or across it."""
    left = annual_leave(s, office, name="Left", booking_type_ids=[office.vacation.id, office.training.id])
    joined = annual_leave(s, office, name="Joined")
    booking = across_new_year(s, office)
    s.quotas.update(left.id, types(office, "vacation"), counts_from=JANUARY)
    s.quotas.update(joined.id, types(office, "vacation", "training"), counts_from=JANUARY)
    assert (used(s, left, office), used(s, joined, office)) == ((3, 0), (0, 2))
    s.bookings.update(booking.id, BookingPatch(start=midnight(date(2025, 12, 30))))
    assert (used(s, left, office), used(s, joined, office)) == ((2, 0), (0, 2))
    days_off(s, office, office.alice, date(2025, 12, 22), type_=office.training)
    days_off(s, office, office.alice, date(2026, 1, 5), type_=office.training)
    assert (used(s, left, office), used(s, joined, office)) == ((3, 0), (0, 3))
    s.bookings.cancel(booking.id)
    assert (used(s, left, office), used(s, joined, office)) == ((1, 0), (0, 1))


def test_the_check_goes_by_the_days_too(s: SchedulerSession, office: Office) -> None:
    """Last year still has its limit for a type that left since, and this year has none."""
    both = [office.vacation.id, office.training.id]
    quota = annual_leave(s, office, booking_type_ids=both, allowance=Decimal(3))
    s.quotas.update(quota.id, types(office, "vacation"), counts_from=JANUARY)
    with pytest.raises(RuleRejected) as refused:
        days_off(s, office, office.alice, date(2025, 12, 1), date(2025, 12, 4), type_=office.training)
    [(code, _, params)] = problems(refused.value)
    assert (code, params["period_end"], params["used"]) == ("quota.exceeded", "2025-12-31", 4)
    days_off(s, office, office.alice, date(2026, 1, 5), date(2026, 1, 9), type_=office.training)
    assert used(s, quota, office) == (0, 0)


def test_a_type_that_comes_back_counts_from_then_on_and_what_it_counted_before(
    s: SchedulerSession, office: Office
) -> None:
    quota = annual_leave(s, office, booking_type_ids=[office.vacation.id, office.training.id])
    across_new_year(s, office)
    days_off(s, office, office.alice, date(2026, 6, 1), type_=office.training)
    s.quotas.update(quota.id, types(office, "vacation"), counts_from=JANUARY)
    s.resources.update(office.alice.id, ResourcePatch(calendar_id=office.part_time.id))
    may = date(2026, 5, 1)
    back = s.quotas.update(quota.id, types(office, "vacation", "training"), counts_from=may)
    assert counted_days(back, office) == [("training", None, DECEMBER), ("training", may, None)]
    assert used(s, quota, office) == (3, 1)  # last year as it was counted then
    s.quotas.recompute(quota.id, QuotaRecomputeIn())
    assert used(s, quota, office) == (3, 1)
    again = s.quotas.update(quota.id, types(office, "vacation"), counts_from=may)
    assert counted_days(again, office) == [("training", None, DECEMBER)]
    always = s.quotas.update(quota.id, types(office, "vacation", "training"), counts_from=JANUARY)
    assert counted_days(always, office) == []  # no day is missing
    assert used(s, quota, office) == (3, 1)


def test_without_a_day_a_type_counts_always_or_never(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    across_new_year(s, office)
    s.quotas.update(quota.id, types(office, "vacation", "training"), counts_from=JANUARY)
    s.quotas.update(quota.id, types(office, "vacation"), counts_from=JANUARY + timedelta(days=1))
    assert used(s, quota, office) == (0, 1)  # New Year's Day alone
    always = s.quotas.update(quota.id, types(office, "vacation", "training"))
    assert (counted_days(always, office), used(s, quota, office)) == ([], (3, 2))
    s.quotas.update(quota.id, types(office, "vacation"), counts_from=JANUARY)
    s.quotas.update(quota.id, types(office, "vacation", "training"), counts_from=JANUARY)
    never = s.quotas.update(quota.id, types(office, "vacation"))
    assert (counted_days(never, office), used(s, quota, office)) == ([], (0, 0))
    s.quotas.recompute(quota.id, QuotaRecomputeIn())
    assert used(s, quota, office) == (0, 0)


def test_a_type_that_is_deleted_takes_its_days_with_it(s: SchedulerSession, office: Office) -> None:
    """It has no bookings any more, so they say nothing. The days of the other types stay."""
    left = annual_leave(s, office, name="Left", booking_type_ids=[office.vacation.id, office.training.id])
    left = s.quotas.update(left.id, types(office, "vacation"), counts_from=JANUARY)
    joined = annual_leave(s, office, name="Joined", counts_from=JANUARY)
    joined = s.quotas.update(joined.id, types(office, "vacation", "training"), counts_from=THIS_YEAR)
    without = annual_leave(s, office, name="Without")
    before = s.events.list().last_seq
    s.booking_types.delete(office.training.id)
    assert counted_days(s.quotas.get(left.id), office) == []
    assert counted_days(s.quotas.get(joined.id), office) == [("vacation", JANUARY, None)]
    assert {(event.type, event.subject_id) for event in s.events.list(after=before).items} == {
        ("quota.updated", left.id),
        ("quota.updated", joined.id),
        ("booking_type.deleted", office.training.id),
    }
    assert s.quotas.get(without.id) == without


def test_a_change_of_something_else_leaves_the_days(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    s.quotas.update(quota.id, types(office, "vacation", "training"), counts_from=JANUARY)
    same = s.quotas.update(quota.id, types(office, "training", "vacation"))  # neither joins nor leaves
    renamed = s.quotas.update(quota.id, QuotaPatch(name="Days off"))
    assert counted_days(same, office) == counted_days(renamed, office) == [("training", JANUARY, None)]


@pytest.mark.parametrize("seed", range(4))
def test_counting_again_never_changes_what_the_changes_made(s: SchedulerSession, office: Office, seed: int) -> None:
    """Types that join and leave, and bookings made, moved and cancelled in between, in any order: the usage kept along
    the way is what counting everything again gives."""
    dice = random.Random(seed)
    for type_ in (office.vacation, office.training):  # they may overlap
        s.booking_types.update(type_.id, BookingTypePatch(on_conflict=OnConflict.WARN))
    quota = annual_leave(s, office, on_exceed="warn")
    made: list[BookingWrite] = []
    counted = False

    def a_day() -> date:
        return date(2025, 11, 1) + timedelta(days=dice.randrange(120))

    def make() -> None:
        first, kind = a_day(), dice.choice([office.vacation, office.training])
        made.append(days_off(s, office, office.alice, first, first + timedelta(days=dice.randrange(20)), type_=kind))

    for _ in range(6):
        make()
    for step in range(1, 25):
        match dice.randrange(4):
            case 0:
                make()
            case 1:
                s.bookings.cancel(made.pop(dice.randrange(len(made))).id)
                make()
            case 2:
                first = a_day()
                moved = BookingPatch(start=midnight(first), end=midnight(first + timedelta(days=dice.randrange(1, 9))))
                s.bookings.update(dice.choice(made).id, moved)
            case _:
                names = dice.choice([["vacation"], ["training"], ["vacation", "training"]])
                since = None if dice.random() < 0.1 else a_day()
                s.quotas.update(quota.id, types(office, *names), counts_from=since)
        if step % 8 == 0:
            before = used(s, quota, office)
            s.quotas.recompute(quota.id, QuotaRecomputeIn())
            assert used(s, quota, office) == before
            counted = counted or 0 not in before
    assert counted  # in both years, or this proves little
