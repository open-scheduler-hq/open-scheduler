"""Whose numbers of a quota show when a private type counted in it on some days only (M3 spec §4.5): a period with such
days is hidden, and so is one that holds what was left of them; the others show. Frank administers the workspace but may
not see private data, Alice may see it."""

import uuid
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import event, select

from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingIn,
    BookingTypePatch,
    CarryOverIn,
    CarryOverRunIn,
    QuotaAllowanceIn,
    QuotaGrantIn,
    QuotaGrantPatch,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import alloc, book, problems
from .privacy_build import Clinic, Users, open_clinic
from .test_decide_flows import DecideHooks

NOW = datetime(2027, 3, 10, 12, tzinfo=UTC)
Y2025, Y2026, Y2027, Y2028 = (date(year, 6, 1) for year in (2025, 2026, 2027, 2028))
NEW_YEAR = date(2027, 1, 1)
REFUSED = r"^quota\.view_private is not allowed"
SPRING = CarryOverIn(expires_after="P3M")


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    scheduler = Scheduler(db, clock=lambda: NOW, load_entry_points=False)
    with scheduler.session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def as_(db: Database) -> Iterator[Users]:
    scheduler = Scheduler(db, DecideHooks(), clock=lambda: NOW, load_entry_points=False)
    with ExitStack() as stack:
        yield lambda name: stack.enter_context(scheduler.session("acme", User(id=name)))


@pytest.fixture
def clinic(setup: SchedulerSession) -> Clinic:
    return open_clinic(setup)


def absences(s: SchedulerSession, clinic: Clinic, **kw: Any) -> QuotaOut:
    """Leave and sick leave, ten days a year for each person."""
    data: dict[str, Any] = {
        "workspace_id": clinic.ws.id,
        "name": "Absences",
        "booking_type_ids": [clinic.leave.id, clinic.sick.id],
        "unit": "days",
        "per": "user",
        "period": "year",
        "allowance": Decimal(10),
    }
    return s.quotas.create(QuotaIn(**(data | kw)))


def without_sick(s: SchedulerSession, clinic: Clinic, quota: QuotaOut, since: date | None = NEW_YEAR) -> None:
    s.quotas.update(quota.id, QuotaPatch(booking_type_ids=[clinic.leave.id]), counts_from=since)


def off(s: SchedulerSession, clinic: Clinic, first: date, days: int = 1, *, sick: bool = False) -> None:
    """Whole days, UTC, for Bob."""
    start = datetime(first.year, first.month, first.day, tzinfo=UTC)
    book(s, clinic.sick if sick else clinic.leave, start, start + timedelta(days=days), clinic.bob)


def years(s: SchedulerSession, quota: QuotaOut) -> list[int]:
    """The years whose balances of Bob the user is shown."""
    days = (Y2025, Y2026, Y2027, Y2028)
    return [d.year for d in days if [b.subject for b in s.quotas.balances(quota.id, day=d).items] == ["bob"]]


def carry(s: SchedulerSession, quota: QuotaOut, period: date) -> None:
    assert s.quotas.carry_over(quota.id, CarryOverRunIn(period=period, force=True)).created == 1


# --- balances -------------------------------------------------------------------------------------------------------


def test_only_the_periods_with_private_days_are_hidden(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    quota = absences(setup, clinic)
    off(setup, clinic, Y2027)
    assert (years(as_("frank"), quota), years(as_("alice"), quota)) == ([], [2025, 2026, 2027, 2028])
    without_sick(setup, clinic, quota)
    frank = as_("frank")
    assert years(frank, quota) == [2027, 2028]
    with pytest.raises(Forbidden, match=REFUSED):
        frank.quotas.balances(quota.id, day=Y2026, subjects=["bob"])
    assert (years(as_("alice"), quota), years(as_("bob"), quota)) == ([2025, 2026, 2027, 2028],) * 2


def test_a_private_type_that_joins_as_of_a_day_hides_what_follows(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    quota = absences(setup, clinic, booking_type_ids=[clinic.leave.id])
    off(setup, clinic, Y2027)
    both = QuotaPatch(booking_type_ids=[clinic.leave.id, clinic.sick.id])
    setup.quotas.update(quota.id, both, counts_from=NEW_YEAR)
    assert years(as_("frank"), quota) == [2025, 2026]


@pytest.mark.parametrize(("expires", "shown"), [("P3M", [2028]), ("P1Y", [2028]), ("P13M", []), (None, [])])
def test_a_year_that_holds_what_was_carried_over_from_private_days_is_hidden(
    setup: SchedulerSession, clinic: Clinic, as_: Users, expires: str | None, shown: list[int]
) -> None:
    """The rest of 2026 tells how many sick days there were."""
    quota = absences(setup, clinic, carry_over=CarryOverIn(expires_after=expires))
    off(setup, clinic, Y2026, 3, sick=True)
    off(setup, clinic, Y2027)
    without_sick(setup, clinic, quota)
    assert years(as_("frank"), quota) == [2027, 2028]  # nothing is carried over yet
    carry(setup, quota, Y2026)
    assert setup.quotas.balances(quota.id, day=Y2027, subjects=["bob"]).items[0].carried_over == 7
    assert years(as_("frank"), quota) == shown
    setup.quotas.update(quota.id, QuotaPatch(carry_over=None))  # what was carried over stays
    assert years(as_("frank"), quota) == shown


@pytest.mark.parametrize(("expires", "carried", "shown"), [("P3M", 9, [2027, 2028]), ("P1Y", 16, [2028])])
def test_a_rest_that_is_carried_on_stays_hidden_and_one_that_ran_out_does_not(
    setup: SchedulerSession, clinic: Clinic, as_: Users, expires: str, carried: int, shown: list[int]
) -> None:
    """Sick leave counted in 2025. 2027 holds the rest of 2026: with what was left of 2025, if that hadn't run out."""
    quota = absences(setup, clinic, carry_over=CarryOverIn(expires_after=expires))
    off(setup, clinic, Y2025, 3, sick=True)
    off(setup, clinic, Y2026)
    without_sick(setup, clinic, quota, date(2026, 1, 1))
    carry(setup, quota, Y2025)
    carry(setup, quota, Y2026)
    assert setup.quotas.balances(quota.id, day=Y2027, subjects=["bob"]).items[0].carried_over == carried
    assert years(as_("frank"), quota) == shown
    grants = as_("frank").quota_grants.list(quota.id).items
    assert [int(grant.amount) for grant in grants] == ([carried] if 2027 in shown else [])


def test_a_rest_stays_hidden_for_as_many_years_as_it_is_carried_on(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    quota = absences(setup, clinic, carry_over=CarryOverIn(expires_after="P1Y"))
    off(setup, clinic, date(2024, 6, 3), 3, sick=True)
    for year in (Y2025, Y2026):
        off(setup, clinic, year)
    without_sick(setup, clinic, quota, date(2025, 1, 1))
    for period in (date(2024, 6, 1), Y2025, Y2026):
        carry(setup, quota, period)
    assert setup.quotas.balances(quota.id, day=Y2027, subjects=["bob"]).items[0].carried_over == 7 + 9 + 9
    assert years(as_("frank"), quota) == [2028]


def test_a_grant_that_private_leave_could_use_hides_the_later_year_it_lasts_into(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """What is left of it in 2027 depends on the sick days of 2026. A deduction holds nothing that could be left."""
    quota = absences(setup, clinic)
    off(setup, clinic, Y2027)
    without_sick(setup, clinic, quota)
    less = QuotaGrantIn(subject="bob", amount=Decimal(-2), valid_from=Y2026)
    setup.quota_grants.create(quota.id, less)
    later = QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=NEW_YEAR)
    setup.quota_grants.create(quota.id, later)
    assert years(as_("frank"), quota) == [2027, 2028]
    bonus = QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=Y2026, valid_until=date(2027, 1, 31))
    setup.quota_grants.create(quota.id, bonus)
    assert years(as_("frank"), quota) == [2028]


def test_a_quota_without_periods_has_one_balance_that_stays_hidden(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    quota = absences(setup, clinic, period="none")
    off(setup, clinic, Y2027)
    without_sick(setup, clinic, quota)
    assert years(as_("frank"), quota) == []


def test_it_goes_by_what_is_private_now(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    quota = absences(setup, clinic)
    off(setup, clinic, Y2027)
    without_sick(setup, clinic, quota)
    setup.booking_types.update(clinic.sick.id, BookingTypePatch(privacy="public"))
    assert years(as_("frank"), quota) == [2025, 2026, 2027, 2028]
    setup.booking_types.update(clinic.leave.id, BookingTypePatch(privacy="private"))
    assert years(as_("frank"), quota) == []


def test_it_looks_at_no_booking(setup: SchedulerSession, clinic: Clinic, db: Database) -> None:
    quota = absences(setup, clinic, carry_over=SPRING)
    without_sick(setup, clinic, quota)
    ran: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        ran.append(statement)

    event.listen(db.engine, "before_cursor_execute", record)
    try:
        answers = [setup.quotas.tells_private(quota.id, day=day) for day in (Y2025, Y2026, Y2027)]
    finally:
        event.remove(db.engine, "before_cursor_execute", record)
    assert answers == [True, True, False]
    assert ran and not any("os_booking " in statement or "os_quota_usage" in statement for statement in ran), ran


def test_a_plugin_may_ask_for_a_day_or_from_it_on(setup: SchedulerSession, clinic: Clinic) -> None:
    left, joined = absences(setup, clinic), absences(setup, clinic, name="B", booking_type_ids=[clinic.leave.id])
    without_sick(setup, clinic, left)
    both = QuotaPatch(booking_type_ids=[clinic.leave.id, clinic.sick.id])
    setup.quotas.update(joined.id, both, counts_from=date(2028, 1, 1))
    tells = setup.quotas.tells_private
    assert not tells(left.id) and not tells(left.id, later=True)  # today is in 2027
    assert tells(left.id, day=Y2026) and tells(left.id, day=Y2026, later=True)
    assert not tells(joined.id) and tells(joined.id, later=True)


# --- grants, allowances and their events ----------------------------------------------------------------------------


def test_a_grant_is_hidden_when_it_holds_for_private_days(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    """A carry-over's also when the period it comes from had some."""
    quota = absences(setup, clinic, carry_over=SPRING)
    without_sick(setup, clinic, quota)

    def grant(first: date, last: date | None = None) -> QuotaGrantIn:
        return QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=first, valid_until=last)

    old = setup.quota_grants.create(quota.id, grant(Y2026, date(2026, 12, 31)))
    lasting = setup.quota_grants.create(quota.id, grant(Y2026))
    off(setup, clinic, Y2026)
    carry(setup, quota, Y2026)
    [carried] = [item for item in setup.quota_grants.list(quota.id).items if item.carried_from is not None]
    frank, alice = as_("frank"), as_("alice")
    new = frank.quota_grants.create(quota.id, grant(Y2027))
    assert frank.quota_grants.list(quota.id).items == [new]
    assert frank.quota_grants.list(quota.id, subject="bob").items == [new]
    assert frank.quota_grants.get(new.id) == new
    assert {item.id for item in alice.quota_grants.list(quota.id).items} == {old.id, lasting.id, carried.id, new.id}
    attempts: list[Callable[[], object]] = [
        lambda: frank.quota_grants.get(old.id),
        lambda: frank.quota_grants.get(carried.id),
        lambda: frank.quota_grants.create(quota.id, grant(Y2026)),
        lambda: frank.quota_grants.update(lasting.id, QuotaGrantPatch(valid_from=Y2027)),
        lambda: frank.quota_grants.update(new.id, QuotaGrantPatch(valid_from=Y2026)),
        lambda: frank.quota_grants.delete(lasting.id),
    ]
    for attempt in attempts:
        with pytest.raises(Forbidden, match=REFUSED):
            attempt()
    assert frank.quota_grants.get(new.id) == new
    frank.quota_grants.delete(new.id)


def test_an_own_allowance_shows_once_no_private_type_counts_any_more(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """It says nothing of what was used, and it may have held for years."""
    quota = absences(setup, clinic)
    own = setup.quota_allowances.create(quota.id, QuotaAllowanceIn(subject="bob", amount=Decimal(20), valid_from=Y2025))
    frank = as_("frank")
    assert frank.quota_allowances.list(quota.id).items == []
    with pytest.raises(Forbidden, match=REFUSED):
        frank.quota_allowances.list(quota.id, subject="bob")
    without_sick(setup, clinic, quota, date(2027, 2, 1))
    assert as_("frank").quota_allowances.list(quota.id).items == []  # it still counted this year
    without_sick_again = QuotaPatch(booking_type_ids=[clinic.leave.id, clinic.sick.id])
    setup.quotas.update(quota.id, without_sick_again, counts_from=date(2027, 2, 1))
    without_sick(setup, clinic, quota)
    frank = as_("frank")
    assert frank.quota_allowances.list(quota.id).items == frank.quota_allowances.list(quota.id, subject="bob").items
    assert frank.quota_allowances.get(own.id) == own


def test_an_event_knows_whether_its_grant_told_of_private_leave(
    setup: SchedulerSession, clinic: Clinic, db: Database
) -> None:
    quota = absences(setup, clinic, carry_over=SPRING)
    off(setup, clinic, Y2026, sick=True)

    def add(first: date) -> uuid.UUID:
        return setup.quota_grants.create(quota.id, QuotaGrantIn(subject="bob", amount=Decimal(1), valid_from=first)).id

    add(Y2027)
    without_sick(setup, clinic, quota)
    moved = add(Y2027)
    add(Y2026)
    setup.quota_grants.update(moved, QuotaGrantPatch(valid_from=Y2026))
    setup.quota_grants.update(moved, QuotaGrantPatch(valid_from=Y2027))
    carry(setup, quota, Y2026)
    carry(setup, quota, Y2025)
    with db.session("acme") as s:
        rows = s.scalars(select(Event).where(Event.subject_kind == "quota_grant").order_by(Event.seq))
        assert [(row.facts or {})["counts_private"] for row in rows] == [True, False, True, True, True, True, True]


# --- a booking's check, and counting again --------------------------------------------------------------------------


def test_a_finding_and_a_dry_run_tell_the_numbers_of_the_other_periods(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    quota = absences(setup, clinic, allowance=Decimal(1))
    without_sick(setup, clinic, quota)
    paula = as_("paula")

    def leave(day: date, days: int) -> BookingIn:
        start = datetime(day.year, day.month, day.day, tzinfo=UTC)
        return BookingIn(
            booking_type_id=clinic.leave.id,
            start=start,
            end=start + timedelta(days=days),
            resources=[alloc(clinic.bob)],
        )

    def finding(day: date) -> dict[str, object]:
        with pytest.raises(ValidationFailed) as error:
            paula.bookings.create(leave(day, 2))
        [(_, _, params)] = problems(error.value)
        return params

    kept = {"quota_id": str(quota.id), "name": "Absences"}
    assert finding(Y2026) == {**kept, "period_start": "2026-01-01", "period_end": "2026-12-31"}
    assert {"subject", "available", "used"} <= finding(Y2027).keys()
    assert paula.bookings.create(leave(Y2026, 1), dry_run=True).usage == []
    [line] = paula.bookings.create(leave(Y2027, 1), dry_run=True).usage or []
    assert (line.subject, line.amount) == ("bob", 1)
    across = paula.bookings.create(leave(date(2026, 12, 31), 2), dry_run=True).usage or []
    assert [(line.period_start, line.amount) for line in across] == [(NEW_YEAR, 1)]


def test_counting_someones_bookings_again_is_for_who_sees_the_days(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    quota = absences(setup, clinic)
    off(setup, clinic, Y2026, sick=True)
    off(setup, clinic, Y2027)
    without_sick(setup, clinic, quota)
    frank = as_("frank")
    for body in ({"subject": "bob"}, {"subject": "bob", "from": "2026-12-31"}):
        with pytest.raises(Forbidden, match=REFUSED):
            frank.quotas.recompute(quota.id, QuotaRecomputeIn.model_validate(body))
    since = QuotaRecomputeIn.model_validate({"subject": "bob", "from": "2027-01-01"})
    assert frank.quotas.recompute(quota.id, since).bookings == 1


def test_deleting_a_private_type_that_once_counted_needs_who_may_see_it(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Its days are forgotten with it, so what the quota kept of them would show (M3 spec §4.8)."""
    quota = absences(setup, clinic)
    without_sick(setup, clinic, quota)
    with pytest.raises(Forbidden, match=r"^workspace\.view_private is not allowed"):
        as_("frank").booking_types.delete(clinic.sick.id)
    as_("alice").booking_types.delete(clinic.sick.id)
    off(setup, clinic, Y2026)
    assert years(as_("frank"), quota) == [2025, 2026, 2027, 2028]
