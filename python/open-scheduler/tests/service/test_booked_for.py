"""Who a booking is for (M3 spec §2.2): the default, following the row, quotas `per: user`, and what a change of
`booked_for` checks again. The session's user is Alice, who books for others in most of these."""

from datetime import date
from decimal import Decimal

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import (
    BookingPatch,
    BookingTypePatch,
    ResourceOut,
    ResourcePatch,
    ResourceTypeIn,
    SeriesPatch,
    WorkingTimeRuleIn,
)
from open_scheduler.service import SchedulerSession

from .build import alloc, book, place, problems, resource
from .quota_build import Office, annual_leave, balance_of, days_off, local, make_office
from .series_build import repeat

JAN_4, JAN_5, JAN_6, JAN_7, JAN_8 = (date(2027, 1, day) for day in range(4, 9))  # Monday to Friday
THREE_WEEKS = "FREQ=WEEKLY;COUNT=3"


@pytest.fixture
def office(s: SchedulerSession) -> Office:
    """The quota tests' Berlin office, each row linked to its user: "alice", "bob" and "chris"."""
    made = make_office(s)
    for row in made.rows():
        s.resources.update(row.id, ResourcePatch(user_id=row.name.lower()))
    return made


@pytest.fixture
def printer(s: SchedulerSession, office: Office) -> ResourceOut:
    """A row that isn't a user."""
    item = resource(s, "Printer")
    place(s, office.ws, item)
    return item


def person(s: SchedulerSession, office: Office, name: str) -> ResourceOut:
    """A colleague without an account: a row of a type that holds people, linked to no user."""
    found = [t for t in s.resource_types.list().items if t.name == "Staff"]
    staff = found[0] if found else s.resource_types.create(ResourceTypeIn(name="Staff", people=True))
    row = resource(s, name, type_=staff, calendar_id=office.germany.id)
    place(s, office.ws, row)
    return row


# --- the default ------------------------------------------------------------------------------------------------------


def test_a_booking_is_for_the_user_of_its_only_person_row(
    s: SchedulerSession, office: Office, printer: ResourceOut
) -> None:
    assert days_off(s, office, office.bob, JAN_4).booked_for == "bob"  # Alice enters Bob's vacation
    assert days_off(s, office, printer, JAN_4).booked_for == "alice"  # no person row: its creator
    assert days_off(s, office, office.bob, JAN_5, type_=office.training, booked_for="bob").created_by == "alice"
    assert days_off(s, office, office.alice, JAN_6, type_=office.training).booked_for == "alice"  # her own row
    both = book(s, office.training, local(2027, 1, 7), local(2027, 1, 8), office.bob, office.chris)
    assert both.booked_for == "alice"  # two people: its creator
    mixed = book(s, office.training, local(2027, 1, 8), local(2027, 1, 9), printer, office.chris)
    assert mixed.booked_for == "chris"  # a device and a person: the person


def test_a_booking_on_a_person_without_an_account_is_for_nobody(
    s: SchedulerSession, office: Office, printer: ResourceOut
) -> None:
    """It's that person's, whom no user is: not the leave of whoever enters it, nor counted in their quota."""
    dana, emil = person(s, office, "Dana"), person(s, office, "Emil")
    quota = annual_leave(s, office, per="user")
    assert days_off(s, office, dana, JAN_4).booked_for is None
    assert balance_of(s, quota, "alice").used == 0
    trained = book(s, office.training, local(2027, 1, 5), local(2027, 1, 6), dana, printer)
    assert trained.booked_for is None  # with a device
    two = book(s, office.training, local(2027, 1, 6), local(2027, 1, 7), dana, emil)
    assert two.booked_for is None
    both = book(s, office.training, local(2027, 1, 7), local(2027, 1, 8), dana, office.bob)
    assert both.booked_for == "bob"  # the only one who is a user, as before
    three = book(s, office.training, local(2027, 1, 11), local(2027, 1, 12), dana, office.bob, office.chris)
    assert three.booked_for == "alice"  # several users: its creator, as before
    sent = days_off(s, office, dana, JAN_8, booked_for="alice")
    assert sent.booked_for == "alice"
    weekly = repeat(s, office.training, local(2027, 2, 1, 9), local(2027, 2, 1, 11), dana, rule=THREE_WEEKS)
    assert [weekly.booked_for, *(b.booked_for for b in weekly.bookings)] == [None] * 4


def test_a_sent_booked_for_wins_and_null_is_nobody(s: SchedulerSession, office: Office) -> None:
    assert days_off(s, office, office.bob, JAN_4, booked_for="dana").booked_for == "dana"
    nobody = days_off(s, office, office.bob, JAN_5, booked_for=None)
    assert nobody.booked_for is None
    assert s.bookings.get(nobody.id).booked_for is None


# --- following the row ------------------------------------------------------------------------------------------------


def test_moving_a_booking_to_another_persons_row_makes_it_theirs(
    s: SchedulerSession, office: Office, printer: ResourceOut
) -> None:
    made = days_off(s, office, office.bob, JAN_4)
    assert s.bookings.update(made.id, BookingPatch(resources=[alloc(office.alice)])).booked_for == "alice"
    # To a row that is nobody's user (a colleague without an account): nobody's, so Alice can't read it as hers; and
    # from there to Bob's row it's Bob's.
    assert s.bookings.update(made.id, BookingPatch(resources=[alloc(printer)])).booked_for is None
    assert s.bookings.update(made.id, BookingPatch(resources=[alloc(office.bob)])).booked_for == "bob"


def test_taking_the_person_row_off_keeps_it_theirs(s: SchedulerSession, office: Office, printer: ResourceOut) -> None:
    made = book(s, office.training, local(2027, 1, 4), local(2027, 1, 5), office.bob, printer)
    assert s.bookings.update(made.id, BookingPatch(resources=[alloc(printer)])).booked_for == "bob"


def test_a_booking_its_creator_made_on_a_device_stays_theirs_when_moved(
    s: SchedulerSession, office: Office, printer: ResourceOut
) -> None:
    made = days_off(s, office, printer, JAN_4)
    assert s.bookings.update(made.id, BookingPatch(resources=[alloc(office.bob)])).booked_for == "alice"


def test_a_person_row_and_a_device_still_follow(s: SchedulerSession, office: Office, printer: ResourceOut) -> None:
    made = days_off(s, office, office.bob, JAN_4)
    moved = s.bookings.update(made.id, BookingPatch(resources=[alloc(printer), alloc(office.chris)]))
    assert moved.booked_for == "chris"


def test_two_person_rows_before_or_after_keep_it(s: SchedulerSession, office: Office) -> None:
    made = days_off(s, office, office.bob, JAN_4)
    both = s.bookings.update(made.id, BookingPatch(resources=[alloc(office.bob), alloc(office.chris)]))
    assert both.booked_for == "bob"
    assert s.bookings.update(made.id, BookingPatch(resources=[alloc(office.chris)])).booked_for == "bob"


def test_a_booking_for_someone_else_stays_theirs_when_moved(s: SchedulerSession, office: Office) -> None:
    made = days_off(s, office, office.bob, JAN_4, booked_for="dana")
    assert s.bookings.update(made.id, BookingPatch(resources=[alloc(office.alice)])).booked_for == "dana"


def test_a_sent_booked_for_wins_over_the_row_and_null_clears_it(s: SchedulerSession, office: Office) -> None:
    made = days_off(s, office, office.bob, JAN_4)
    sent = s.bookings.update(made.id, BookingPatch(resources=[alloc(office.alice)], booked_for="bob"))
    assert sent.booked_for == "bob"
    cleared = s.bookings.update(made.id, BookingPatch(booked_for=None))
    assert (cleared.booked_for, cleared.version) == (None, sent.version + 1)
    untouched = s.bookings.update(made.id, BookingPatch(description="Off"))
    assert untouched.booked_for is None


# --- quotas `per: user` -----------------------------------------------------------------------------------------------


def test_per_user_quotas_count_whom_it_is_for(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, name="Days per person", per="user", allowance=Decimal(2))
    days_off(s, office, office.bob, JAN_4, JAN_5)  # Alice enters two days for Bob
    with pytest.raises(ValidationFailed) as refused:
        days_off(s, office, office.bob, JAN_6)
    [(code, _, params)] = problems(refused.value)
    assert (code, params["subject"], params["used"]) == ("quota.exceeded", "bob", 3)
    days_off(s, office, office.alice, JAN_6, JAN_7)  # Bob's days aren't Alice's, though she created them
    days_off(s, office, office.chris, JAN_4, JAN_8, booked_for=None)  # nobody's: no user's quota counts it
    used = {subject: balance_of(s, quota, subject, JAN_4).used for subject in ("alice", "bob", "chris")}
    assert used == {"alice": 2, "bob": 2, "chris": 0}


def test_changing_booked_for_moves_the_usage(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, name="Days per person", per="user", allowance=Decimal(2))
    bobs = days_off(s, office, office.bob, JAN_4, JAN_5)
    days_off(s, office, office.alice, JAN_6, JAN_7)
    with pytest.raises(ValidationFailed) as refused:
        s.bookings.update(bobs.id, BookingPatch(booked_for="alice"))  # Alice has no days left
    [(code, _, params)] = problems(refused.value)
    assert (code, params["subject"], params["used"]) == ("quota.exceeded", "alice", 4)
    s.bookings.update(bobs.id, BookingPatch(booked_for="chris"))
    used = {subject: balance_of(s, quota, subject, JAN_4).used for subject in ("alice", "bob", "chris")}
    assert used == {"alice": 2, "bob": 0, "chris": 2}
    s.bookings.update(bobs.id, BookingPatch(booked_for=None))
    assert balance_of(s, quota, "chris", JAN_4).used == 0


# --- what a change of `booked_for` checks ---------------------------------------------------------------------------


def test_changing_booked_for_alone_runs_no_time_rule(s: SchedulerSession, office: Office) -> None:
    saturday = book(s, office.training, local(2027, 1, 9, 10), local(2027, 1, 9, 12), office.bob)
    s.booking_types.update(office.training.id, BookingTypePatch(rules=[WorkingTimeRuleIn(kind="working_time")]))
    changed = s.bookings.update(saturday.id, BookingPatch(booked_for="chris"))
    assert (changed.booked_for, changed.warnings) == ("chris", [])
    with pytest.raises(ValidationFailed) as moved:  # a move still runs it
        s.bookings.update(saturday.id, BookingPatch(start=local(2027, 1, 9, 9)))
    assert [code for code, _, _ in problems(moved.value)] == ["booking.outside_working_time"]


def test_changing_booked_for_needs_approval_again(s: SchedulerSession, office: Office) -> None:
    s.booking_types.update(office.vacation.id, BookingTypePatch(approval="required"))
    made = days_off(s, office, office.bob, JAN_4, status="confirmed")
    changed = s.bookings.update(made.id, BookingPatch(booked_for="chris"))
    assert (changed.status, changed.version) == ("requested", made.version + 1)  # approving Bob's isn't Chris's
    again = s.bookings.update(made.id, BookingPatch(booked_for="chris"))  # the stored one again: no change
    assert (again.status, again.version) == ("requested", changed.version)


# --- series -----------------------------------------------------------------------------------------------------------


def test_a_series_passes_booked_for_to_its_occurrences(
    s: SchedulerSession, office: Office, printer: ResourceOut
) -> None:
    start, end = local(2027, 1, 4, 9), local(2027, 1, 4, 11)
    bobs = repeat(s, office.training, start, end, office.bob, rule=THREE_WEEKS)
    assert [bobs.booked_for, *(b.booked_for for b in bobs.bookings)] == ["bob"] * 4
    printing = repeat(s, office.training, start, end, printer, rule=THREE_WEEKS)
    assert [printing.booked_for, *(b.booked_for for b in printing.bookings)] == ["alice"] * 4
    nobody = repeat(s, office.training, start, end, office.chris, rule=THREE_WEEKS, booked_for=None)
    assert [nobody.booked_for, *(b.booked_for for b in nobody.bookings)] == [None] * 4
    assert s.series.get(nobody.id).booked_for is None


def test_a_template_change_of_resources_follows_the_row_per_occurrence(
    s: SchedulerSession, office: Office, printer: ResourceOut
) -> None:
    made = repeat(s, office.training, local(2027, 1, 4, 9), local(2027, 1, 4, 11), office.bob, rule=THREE_WEEKS)
    s.bookings.update(made.bookings[1].id, BookingPatch(booked_for="dana"))  # the second week is Dana's
    moved = s.series.update(made.id, SeriesPatch(resources=[alloc(office.alice)]))
    assert [moved.booked_for, *(b.booked_for for b in moved.bookings)] == ["alice", "alice", "dana", "alice"]
    away = s.series.update(made.id, SeriesPatch(resources=[alloc(printer)]))  # nobody's user: nobody's, but Dana's
    assert [away.booked_for, *(b.booked_for for b in away.bookings)] == [None, None, "dana", None]
    sent = s.series.update(made.id, SeriesPatch(booked_for="chris"))
    assert [sent.booked_for, *(b.booked_for for b in sent.bookings)] == ["chris"] * 4
    restarted = s.series.update(made.id, SeriesPatch(rule="FREQ=WEEKLY;COUNT=2"))  # a new series from the cut
    assert [restarted.booked_for, *(b.booked_for for b in restarted.bookings)] == ["chris"] * 3
