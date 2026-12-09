"""Bookings in use (M8 spec §5.1; part D plan decisions 11–13, Review Focus 1 and 4): what a checked-out booking
refuses, what a returned one allows, series writes around checked-out occurrences, and handovers racing each other."""

import threading
from collections.abc import Iterator

import pytest
from sqlalchemy import select

from open_scheduler.errors import InvalidState, Stale
from open_scheduler.schemas import BookingOut, BookingPatch, BookingTypePatch, SeriesIn, SeriesPatch
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, BookingStatusChange

from .build import alloc
from .privacy_build import hookless
from .series_build import Clock
from .test_handover import NOW, Hooks, Lab, Users, hours, loan, sessions


@pytest.fixture
def clock() -> Clock:
    return Clock(NOW)


@pytest.fixture
def hooks() -> Hooks:
    return Hooks()


@pytest.fixture
def users(db: Database, hooks: Hooks, clock: Clock) -> Iterator[Users]:
    with sessions(db, hooks, clock) as found:
        yield found


@pytest.fixture
def lab(db: Database, users: Users) -> Lab:
    with hookless(db) as setup:
        return Lab(setup)


@pytest.fixture
def out(users: Users, lab: Lab) -> BookingOut:
    made = loan(users("mia"), lab, NOW - hours(1), NOW + hours(8))
    users("hank").handover.check_out(made.id)
    return made


def refused(error: InvalidState, reason: str | None = None) -> bool:
    return error.code == "booking.checked_out" and error.params.get("reason") == reason


# --- refusals while out (decision 11) --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "change",
    [
        {"start": NOW},
        {"end": NOW + hours(4)},  # earlier
        {"resources": "scope"},
        {"amount": 2},
        {"booking_type_id": "plain"},
        {"booked_for": "max"},
    ],
)
def test_a_checked_out_booking_refuses_changes(
    users: Users, lab: Lab, out: BookingOut, change: dict[str, object]
) -> None:
    if "resources" in change:
        patch = BookingPatch(resources=[alloc(lab.scope)])
    elif "amount" in change:
        patch = BookingPatch(resources=[alloc(lab.laptops, 2)])
    elif "booking_type_id" in change:
        patch = BookingPatch(booking_type_id=lab.plain.id)
    else:
        patch = BookingPatch.model_validate(change)
    for dry_run in (True, False):
        with pytest.raises(InvalidState) as caught:
            users("alice").bookings.update(out.id, patch, dry_run=dry_run)
        assert refused(caught.value)


@pytest.mark.parametrize("act", ["cancel", "delete"])
def test_a_checked_out_booking_cant_be_cancelled_or_deleted(users: Users, out: BookingOut, act: str) -> None:
    with pytest.raises(InvalidState) as caught:
        getattr(users("alice").bookings, act)(out.id)
    assert refused(caught.value)


def test_its_end_may_move_later_and_its_fields_change(users: Users, out: BookingOut) -> None:
    later = users("mia").bookings.update(out.id, BookingPatch(end=NOW + hours(10)))
    assert later.end == NOW + hours(10)
    noted = users("mia").bookings.update(out.id, BookingPatch(description="for the workshop"))
    assert noted.description == "for the workshop"


def test_an_extension_needing_approval_again_is_refused(users: Users, lab: Lab) -> None:
    """Decision 11: a borrower's extension of an approval type would become `requested`; while out, it can't wait."""
    users("alice").booking_types.update(lab.staffed.id, BookingTypePatch(approval="required"))
    made = loan(users("mia"), lab, NOW - hours(1), NOW + hours(8))
    users("hank").bookings.approve(made.id)
    users("hank").handover.check_out(made.id)
    with pytest.raises(InvalidState) as caught:
        users("mia").bookings.update(made.id, BookingPatch(end=NOW + hours(10)))
    assert refused(caught.value, "needs_approval")
    # Alice, who may approve, extends it and confirms it at once.
    longer = users("alice").bookings.update(made.id, BookingPatch(end=NOW + hours(10), status="confirmed"))
    assert (longer.end, longer.status) == (NOW + hours(10), "confirmed")


def test_a_returned_booking_is_ordinary(users: Users, out: BookingOut) -> None:
    users("hank").handover.return_(out.id)
    moved = users("mia").bookings.update(out.id, BookingPatch(start=NOW - hours(2)))
    assert moved.start == NOW - hours(2)
    assert users("alice").bookings.cancel(out.id).status == "cancelled"


# --- series (decision 13, Review Focus 4) ----------------------------------------------------------------------------


def daily(users: Users, lab: Lab, count: int = 4):
    return users("mia").series.create(
        SeriesIn(
            booking_type_id=lab.staffed.id,
            rule=f"FREQ=DAILY;COUNT={count}",
            time_zone="Europe/Berlin",
            start=NOW + hours(2),
            end=NOW + hours(6),
            resources=[alloc(lab.laptops, 1)],
        )
    )


def row(db: Database, booking_id: object) -> Booking:
    with db.session("acme") as session:
        found = session.get(Booking, booking_id)
        assert found is not None
        session.expunge(found)
        return found


def test_a_series_edit_leaves_a_checked_out_occurrence(users: Users, lab: Lab, db: Database) -> None:
    made = daily(users, lab)
    first = made.bookings[0]
    users("hank").handover.check_out(first.id)  # starts in 2 hours: checked out early
    before = row(db, first.id)
    users("mia").series.update(made.id, SeriesPatch(end=NOW + hours(7)))
    after = row(db, first.id)
    assert (after.end_at, after.version, after.checked_out_at) == (before.end_at, before.version, NOW)


def test_a_series_delete_detaches_a_checked_out_occurrence(users: Users, lab: Lab, db: Database) -> None:
    made = daily(users, lab)
    first = made.bookings[0]
    users("hank").handover.check_out(first.id)
    users("mia").series.delete(made.id)
    kept = row(db, first.id)
    assert (kept.series_id, kept.recurrence_id, kept.checked_out_at) == (None, None, NOW)
    with db.session("acme") as session:
        others = session.scalars(select(Booking.id).where(Booking.id != first.id)).all()
    assert others == []


def test_a_cut_series_doesnt_book_the_checked_out_date_twice(users: Users, lab: Lab, db: Database) -> None:
    """Rescheduling from the first occurrence on cuts the series there; the checked-out first one stays, and the new
    series excludes its date."""
    made = daily(users, lab)
    first = made.bookings[0]
    users("hank").handover.check_out(first.id)
    users("mia").series.update(made.id, SeriesPatch(start=NOW + hours(3), end=NOW + hours(7)))
    with db.session("acme") as session:
        starts = sorted(session.scalars(select(Booking.start_at)).all())
    day_of_first = (NOW + hours(2)).date()
    assert [s for s in starts if s.date() == day_of_first] == [NOW + hours(2)]
    assert len(starts) == len(set(s.date() for s in starts))  # one a day


# --- races (Review Focus 1) ------------------------------------------------------------------------------------------


def race(*calls: object) -> list[object]:
    barrier = threading.Barrier(len(calls))
    results: list[object] = [None] * len(calls)

    def run(index: int, call: object) -> None:
        barrier.wait()
        try:
            results[index] = call()  # pyright: ignore[reportCallIssue]
        except Exception as error:
            results[index] = error

    threads = [threading.Thread(target=run, args=(i, c)) for i, c in enumerate(calls)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return results


def history_rows(db: Database, booking_id: object, kind: str) -> int:
    with db.session("acme") as session:
        rows = session.scalars(
            select(BookingStatusChange).where(
                BookingStatusChange.booking_id == booking_id, BookingStatusChange.handover == kind
            )
        ).all()
        return len(rows)


def test_two_check_outs_at_once_make_one(db: Database, hooks: Hooks, clock: Clock, lab: Lab, users: Users) -> None:
    made = loan(users("mia"), lab, NOW + hours(1), NOW + hours(8))
    with sessions(db, hooks, clock) as first, sessions(db, hooks, clock) as second:
        results = race(
            lambda: first("hank").handover.check_out(made.id), lambda: second("alice").handover.check_out(made.id)
        )
    errors = [r for r in results if isinstance(r, Exception)]
    assert len(errors) == 1 and isinstance(errors[0], InvalidState | Stale)
    assert history_rows(db, made.id, "check_out") == 1


def test_a_return_racing_a_cancel(db: Database, hooks: Hooks, clock: Clock, lab: Lab, users: Users) -> None:
    made = loan(users("mia"), lab, NOW - hours(1), NOW + hours(8))
    users("hank").handover.check_out(made.id)
    with sessions(db, hooks, clock) as first, sessions(db, hooks, clock) as second:
        results = race(
            lambda: first("hank").handover.return_(made.id), lambda: second("alice").bookings.cancel(made.id)
        )
    stored = row(db, made.id)
    assert history_rows(db, made.id, "return") == 1
    if isinstance(results[1], Exception):  # the cancel came first and was refused while out
        assert stored.status == "confirmed"
    else:
        assert stored.status == "cancelled" and stored.returned_at is not None


def test_a_check_out_racing_a_series_write(db: Database, hooks: Hooks, clock: Clock, lab: Lab, users: Users) -> None:
    """Either the check-out locks the occurrence first, and the series write leaves it; or the series write replaces
    it first, and the check-out finds it gone (404)."""
    from open_scheduler.errors import NotFound

    made = daily(users, lab)
    first = made.bookings[0]
    with sessions(db, hooks, clock) as one, sessions(db, hooks, clock) as two:
        checked, written = race(
            lambda: one("hank").handover.check_out(first.id),
            lambda: two("mia").series.update(made.id, SeriesPatch(end=NOW + hours(7))),
        )
    assert not isinstance(written, Exception)
    with db.session("acme") as session:
        stored = session.get(Booking, first.id)
        if isinstance(checked, Exception):
            assert isinstance(checked, NotFound) and stored is None
        else:
            assert stored is not None
            assert (stored.end_at, stored.checked_out_at, stored.series_id) == (NOW + hours(6), NOW, made.id)


def test_someone_who_may_approve_extends_an_out_loan_and_it_stays_confirmed(users: Users, lab: Lab) -> None:
    """Final review I7: an extension that would need approval again stays confirmed when its writer may approve it
    (decision 11's "an approver ... can extend it"), so the form's check and a drag go through without a status."""
    users("alice").booking_types.update(lab.staffed.id, BookingTypePatch(approval="required"))
    made = loan(users("mia"), lab, NOW - hours(1), NOW + hours(8))
    users("hank").bookings.approve(made.id)
    users("hank").handover.check_out(made.id)
    checked = users("alice").bookings.update(made.id, BookingPatch(end=NOW + hours(10)), dry_run=True)
    assert checked.status == "confirmed"
    later = users("alice").bookings.update(made.id, BookingPatch(end=NOW + hours(10)))
    assert (later.status, later.end) == ("confirmed", NOW + hours(10))
