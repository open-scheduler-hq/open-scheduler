"""Whose numbers of a quota show when a private type counted in it on some days only (M3 spec §4.5): a period with such
days is hidden, and with carry-over every later one too, since what is left goes on from each to the next; without it
the later ones show. Frank administers the workspace but may not see private data, Alice may see it."""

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
    BalanceOut,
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
    ResourceOut,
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


def off(
    s: SchedulerSession,
    clinic: Clinic,
    first: date,
    days: int = 1,
    *,
    sick: bool = False,
    who: ResourceOut | None = None,
) -> None:
    """Whole days, UTC, for Bob unless `who` says otherwise."""
    start = datetime(first.year, first.month, first.day, tzinfo=UTC)
    book(s, clinic.sick if sick else clinic.leave, start, start + timedelta(days=days), who or clinic.bob)


def shown(s: SchedulerSession, quota: QuotaOut, day: date) -> dict[str, BalanceOut]:
    """The balances the user is shown for the year of `day`, by subject."""
    return {balance.subject: balance for balance in s.quotas.balances(quota.id, day=day).items}


def years(s: SchedulerSession, quota: QuotaOut, subject: str = "bob") -> list[int]:
    """The years whose balances of the subject the user is shown."""
    return [day.year for day in (Y2025, Y2026, Y2027, Y2028) if subject in shown(s, quota, day)]


def stop_carrying(s: SchedulerSession, quota: QuotaOut) -> None:
    """What was carried over stays."""
    s.quotas.update(quota.id, QuotaPatch(carry_over=None))


def carry(s: SchedulerSession, quota: QuotaOut, period: date) -> None:
    assert s.quotas.carry_over(quota.id, CarryOverRunIn(period=period, force=True)).created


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


def test_with_carry_over_every_later_year_is_hidden_too(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    """Its numbers hold what was left of the year before, and that depends on the private leave. A year before the
    private leave holds nothing of it."""
    quota = absences(setup, clinic, booking_type_ids=[clinic.leave.id], carry_over=SPRING)
    off(setup, clinic, Y2028)
    both = QuotaPatch(booking_type_ids=[clinic.leave.id, clinic.sick.id])
    setup.quotas.update(quota.id, both, counts_from=date(2026, 1, 1))
    without_sick(setup, clinic, quota)
    frank = as_("frank")
    assert (years(frank, quota), years(as_("alice"), quota)) == ([2025], [2025, 2026, 2027, 2028])
    with pytest.raises(Forbidden, match=REFUSED):
        frank.quotas.balances(quota.id, day=Y2028, subjects=["bob"])


@pytest.mark.parametrize(("expires", "later"), [("P3M", [2028]), ("P1Y", [2028]), ("P13M", []), (None, [])])
def test_what_was_carried_over_hides_its_years_also_once_the_quota_carries_nothing_over_any_more(
    setup: SchedulerSession, clinic: Clinic, as_: Users, expires: str | None, later: list[int]
) -> None:
    """The rest of 2026 tells how many sick days there were."""
    quota = absences(setup, clinic, carry_over=CarryOverIn(expires_after=expires))
    off(setup, clinic, Y2026, 3, sick=True)
    off(setup, clinic, Y2027)
    without_sick(setup, clinic, quota)
    carry(setup, quota, Y2026)
    assert shown(setup, quota, Y2027)["bob"].carried_over == 7
    assert years(as_("frank"), quota) == []
    stop_carrying(setup, quota)
    assert years(as_("frank"), quota) == later
    assert as_("frank").quota_grants.list(quota.id).items == []


def test_what_is_carried_on_tells_of_the_private_leave_of_years_before(
    setup: SchedulerSession, clinic: Clinic, as_: Users, db: Database
) -> None:
    """Bob and Chris took the same leave, but Bob was ill in 2025. The rest of 2025 is used before the days of 2026, so
    more of these is left where that rest was larger, though it ran out long before the year did."""
    quota = absences(setup, clinic, carry_over=SPRING)
    people = (clinic.bob, clinic.chris)
    for who in people:
        off(setup, clinic, date(2025, 3, 3), who=who)
    off(setup, clinic, Y2025, 3, sick=True)
    without_sick(setup, clinic, quota, date(2026, 1, 1))
    carry(setup, quota, Y2025)
    for who in people:
        off(setup, clinic, date(2026, 2, 2), 8, who=who)
    carry(setup, quota, Y2026)
    rests = {name: int(balance.carried_over) for name, balance in shown(as_("alice"), quota, Y2027).items()}
    assert (rests["bob"], rests["chris"]) == (8, 10)
    for later in ([], [2028]):
        frank = as_("frank")
        assert (years(frank, quota), years(frank, quota, "chris")) == (later, later)
        assert frank.quota_grants.list(quota.id).items == []
        stop_carrying(setup, quota)
    with db.session("acme") as s:
        rows = s.scalars(select(Event).where(Event.subject_kind == "quota_grant"))
        assert {(row.facts or {})["counts_private"] for row in rows} == {True}


def test_a_year_nothing_was_carried_into_does_not_show_that_nothing_was_left(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Six of the ten days were sick days. If the next year showed, it would say that all ten were used."""
    quota = absences(setup, clinic, per="workspace", carry_over=SPRING)
    off(setup, clinic, Y2026, 4)
    off(setup, clinic, date(2026, 7, 1), 6, sick=True)
    without_sick(setup, clinic, quota)
    assert setup.quotas.carry_over(quota.id, CarryOverRunIn(period=Y2026)).created == 0
    assert (years(as_("frank"), quota, ""), years(as_("alice"), quota, "")) == ([], [2025, 2026, 2027, 2028])


def test_a_grant_that_private_leave_could_use_hides_the_later_years_it_lasts_into(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """What is left of it in 2027 depends on the sick days of 2026, and what is then left of a grant that lasts from
    2027 into 2028 depends on that. A deduction holds nothing that could be left."""
    quota = absences(setup, clinic)
    off(setup, clinic, Y2027)
    without_sick(setup, clinic, quota)

    def enter(amount: int, first: date, last: date | None = None) -> None:
        grant = QuotaGrantIn(subject="bob", amount=Decimal(amount), valid_from=first, valid_until=last)
        setup.quota_grants.create(quota.id, grant)

    enter(-2, Y2026)
    enter(2, Y2026, date(2026, 12, 31))
    enter(2, NEW_YEAR)
    assert years(as_("frank"), quota) == [2027, 2028]
    enter(2, Y2026, date(2027, 1, 31))
    assert years(as_("frank"), quota) == []


def test_a_grant_later_in_the_year_of_private_leave_hides_the_next_one_too(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Sick days counted in January only. The more of them there were, the more later leave took from the grant."""
    quota = absences(setup, clinic)
    off(setup, clinic, Y2028)
    without_sick(setup, clinic, quota, date(2027, 2, 1))
    assert years(as_("frank"), quota) == [2028]
    grant = QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=Y2027, valid_until=date(2028, 3, 31))
    setup.quota_grants.create(quota.id, grant)
    assert years(as_("frank"), quota) == []


def test_a_grant_hides_no_year_after_it_has_run_out(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    quota = absences(setup, clinic)
    off(setup, clinic, Y2028)
    without_sick(setup, clinic, quota, date(2026, 1, 1))
    grant = QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=Y2025, valid_until=date(2027, 1, 31))
    setup.quota_grants.create(quota.id, grant)
    assert years(as_("frank"), quota) == [2028]


def test_a_grant_hides_the_later_years_of_whom_it_was_entered_for_only(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Of a grant that lasts from 2025 into 2026 something may be left there, of one from 2026 into 2027 then too, and
    Bob has nothing of either."""
    quota = absences(setup, clinic)
    for day in (Y2025, Y2026, Y2027, Y2028):
        for who in (clinic.bob, clinic.chris):
            off(setup, clinic, day, who=who)
    without_sick(setup, clinic, quota, date(2026, 1, 1))
    assert years(as_("frank"), quota, "chris") == [2026, 2027, 2028]
    for first, last in ((Y2025, date(2026, 3, 31)), (date(2026, 2, 1), date(2027, 2, 28))):
        grant = QuotaGrantIn(subject="chris", amount=Decimal(1), valid_from=first, valid_until=last)
        setup.quota_grants.create(quota.id, grant)
    frank, alice = as_("frank"), as_("alice")
    assert (years(frank, quota), years(frank, quota, "chris")) == ([2026, 2027, 2028], [2028])
    assert years(alice, quota, "chris") == years(as_("chris"), quota, "chris") == [2025, 2026, 2027, 2028]
    with pytest.raises(Forbidden, match=REFUSED):
        frank.quotas.balances(quota.id, day=Y2027, subjects=["bob", "chris"])
    both = BookingIn(
        booking_type_id=clinic.leave.id,
        start=datetime(2027, 8, 2, tzinfo=UTC),
        end=datetime(2027, 8, 3, tzinfo=UTC),
        resources=[alloc(clinic.bob)],
    )
    lines = {
        name: frank.bookings.create(both.model_copy(update={"booked_for": name}), dry_run=True).usage or []
        for name in ("bob", "chris")
    }
    assert {name: [line.subject for line in found] for name, found in lines.items()} == {"bob": ["bob"], "chris": []}
    tells = setup.quotas.tells_private
    assert not tells(quota.id, day=Y2027, subject="bob")
    assert tells(quota.id, day=Y2027, subject="chris") and tells(quota.id, day=Y2027)


def test_what_is_carried_over_hides_the_year_for_everyone_in_the_quota(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Whether something is carried over for someone depends on what they booked: if Chris's year showed and Bob's
    didn't, that would say that Chris had nothing left."""
    quota = absences(setup, clinic, carry_over=SPRING)
    off(setup, clinic, Y2026, 3, sick=True)
    off(setup, clinic, Y2026, 10, who=clinic.chris)
    without_sick(setup, clinic, quota)
    carry(setup, quota, Y2026)
    stop_carrying(setup, quota)
    assert "chris" not in {grant.subject for grant in setup.quota_grants.list(quota.id).items}
    frank = as_("frank")
    assert (years(frank, quota), years(frank, quota, "chris")) == ([2028], [2028])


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
    quota = absences(setup, clinic)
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
    theirs = setup.quota_grants.list(quota.id, subject="bob").items
    [carried] = [item for item in theirs if item.carried_from is not None]
    frank, alice = as_("frank"), as_("alice")
    new = frank.quota_grants.create(quota.id, grant(Y2027))
    assert frank.quota_grants.list(quota.id).items == [new]
    assert frank.quota_grants.list(quota.id, subject="bob").items == [new]
    assert frank.quota_grants.get(new.id) == new
    seen = alice.quota_grants.list(quota.id, subject="bob").items
    assert {item.id for item in seen} == {old.id, lasting.id, carried.id, new.id}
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
        told = [(row.facts or {})["counts_private"] for row in rows]
    by_hand, carried = told[:5], told[5:]
    assert by_hand == [True, False, True, True, True]
    assert carried == [True] * 8  # what each of the four people had left of both years


def test_a_run_does_not_count_for_whom_the_years_are_hidden_from(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """How many grants changed tells who had something left. The run itself does its work."""
    quota = absences(setup, clinic, carry_over=SPRING, booking_type_ids=[clinic.leave.id])
    both = QuotaPatch(booking_type_ids=[clinic.leave.id, clinic.sick.id])
    setup.quotas.update(quota.id, both, counts_from=date(2025, 7, 1))
    without_sick(setup, clinic, quota, date(2026, 1, 1))
    frank, alice = as_("frank"), as_("alice")

    def run(s: SchedulerSession, year: int) -> tuple[int | None, int | None, int | None]:
        done = s.quotas.carry_over(quota.id, CarryOverRunIn(period=date(year, 12, 1), force=True))
        return done.created, done.updated, done.unchanged

    assert run(frank, 2024) == (4, 0, 0)
    assert run(frank, 2025) == run(frank, 2026) == (None, None, None)
    assert (run(alice, 2025), run(alice, 2026)) == ((0, 0, 4), (0, 0, 4))
    assert {grant.carried_from for grant in frank.quota_grants.list(quota.id).items} == {date(2024, 1, 1)}


def test_turning_carry_over_off_publishes_the_years_it_hid(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    """A year that then shows says that nobody carried anything into it. The refusal goes by the settings alone: that
    it's refused doesn't say so either."""
    off_ = QuotaPatch(carry_over=None)
    quota = absences(setup, clinic, carry_over=SPRING)
    without_sick(setup, clinic, quota)
    lasting = absences(setup, clinic, name="Lasting", carry_over=CarryOverIn())
    without_sick(setup, clinic, lasting)
    carry(setup, lasting, Y2026)
    frank = as_("frank")
    for hidden in (quota, lasting):
        with pytest.raises(Forbidden, match=r"^workspace\.view_private is not allowed"):
            frank.quotas.update(hidden.id, off_)
        assert frank.quotas.update(hidden.id, QuotaPatch(carry_over=CarryOverIn(max=Decimal(2)))).carry_over
    assert as_("alice").quotas.update(quota.id, off_).carry_over is None
    # Nothing shows that didn't before: no private type counts, or one counts from its first day on.
    public = absences(setup, clinic, name="Leave", carry_over=SPRING, booking_type_ids=[clinic.leave.id])
    still = absences(setup, clinic, name="Still", carry_over=SPRING)
    for other in (public, still):
        assert frank.quotas.update(other.id, off_).carry_over is None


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
