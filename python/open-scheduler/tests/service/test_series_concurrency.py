"""Series writes racing other writes (M2 spec §8.3): every series write locks the series row first, then its
bookings, quotas and resources, so racing writes take turns without deadlocks.

On SQLite these pass by construction, because one write transaction runs at a time; PostgreSQL is where the locks
are tested.
"""

from collections.abc import Iterator
from datetime import timedelta

import pytest

from open_scheduler.engine import OnConflict
from open_scheduler.schemas import AllocationIn, BookingPatch, SeriesPatch
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import book, booking_type, place, resource
from .conftest import ALICE
from .series_build import Clock, Lab, make_lab, repeat, sessions, week
from .test_concurrency import race


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, load_entry_points=False, clock=Clock())


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


@pytest.fixture
def lab(s: SchedulerSession) -> Lab:
    return make_lab(s)


def test_a_series_and_a_single_booking_racing_for_one_slot_exactly_one_gets_it(
    scheduler: Scheduler, s: SchedulerSession, lab: Lab
) -> None:
    for round_ in range(4):
        start = week(1 + 3 * round_)
        results = race(
            scheduler,
            [
                lambda other, start=start: repeat(
                    other, lab.session, start, start + timedelta(hours=2), lab.microscope, rule="FREQ=WEEKLY;COUNT=2"
                ),
                lambda other, start=start: book(
                    other, lab.session, start + timedelta(hours=1), start + timedelta(hours=3), lab.microscope
                ),
            ],
        )
        assert results in (["Conflict", "ok"], ["SeriesRejected", "ok"]), results
        slot = s.bookings.list(lab.ws.id, start=start, end=start + timedelta(hours=3)).items
        assert len(slot) == 1


def test_a_single_cancel_racing_a_template_change_both_finish(
    scheduler: Scheduler, s: SchedulerSession, lab: Lab
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    second = made.bookings[1]
    results = race(
        scheduler,
        [
            lambda other: other.bookings.cancel(second.id),
            lambda other: other.series.update(made.id, SeriesPatch(description="Course 7")),
        ],
    )
    assert results == ["ok", "ok"]
    got = s.series.get(made.id)
    assert (got.version, got.excluded, got.description) == (3, [week(2)], "Course 7")
    assert s.bookings.get(second.id).status == "cancelled"


def test_a_series_delete_racing_a_single_delete_one_finds_it_gone(
    scheduler: Scheduler, s: SchedulerSession, lab: Lab
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    results = race(
        scheduler,
        [
            lambda other: other.series.delete(made.id),
            lambda other: other.bookings.delete(made.bookings[0].id),
        ],
    )
    assert results in (["NotFound", "ok"], ["ok", "ok"]), results
    assert s.series.list(lab.ws.id).items == []
    assert s.bookings.list(lab.ws.id, series_id=made.id).items == []


def test_a_series_approve_racing_a_template_change_both_finish(
    scheduler: Scheduler, s: SchedulerSession, lab: Lab
) -> None:
    training = lab.session
    made = repeat(s, training, week(1), week(1, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=3", status="requested")
    results = race(
        scheduler,
        [
            lambda other: other.series.approve(made.id),
            lambda other: other.series.update(made.id, SeriesPatch(description="Course 7")),
        ],
    )
    assert results == ["ok", "ok"]
    assert s.series.get(made.id).version == 3
    assert {b.status for b in s.bookings.list(lab.ws.id, series_id=made.id).items} == {"confirmed"}


def test_two_occurrences_lengthened_at_once_count_each_other(
    scheduler: Scheduler, s: SchedulerSession, lab: Lab
) -> None:
    """Six years each is within the limit, but not twelve together: changing an occurrence's times locks its series'
    row before reading the others, so the second write counts the first and is refused. The occurrences hold
    different rows, whose locks don't make them take turns."""
    warning = booking_type(s, lab.ws, "Warning", on_conflict=OnConflict.WARN)
    made = repeat(s, warning, week(1), week(1, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=4")
    other_row = resource(s, "Second microscope")
    place(s, lab.ws, other_row)
    first = made.bookings[0]
    second = s.bookings.update(made.bookings[1].id, BookingPatch(resources=[AllocationIn(resource_id=other_row.id)]))
    results = race(
        scheduler,
        [
            lambda other: other.bookings.update(first.id, BookingPatch(end=first.end + timedelta(days=6 * 365))),
            lambda other: other.bookings.update(second.id, BookingPatch(end=second.end + timedelta(days=6 * 365))),
        ],
    )
    assert results == ["ValidationFailed", "ok"], results
