"""Simultaneous requests: exactly one wins the last slot, and one of two same-version edits (spec §3.5)."""

import threading
from collections.abc import Callable
from datetime import datetime

from open_scheduler.errors import Conflict, SchedulerError, Stale
from open_scheduler.schemas import BookingPatch, BookingTypeOut, ResourceOut
from open_scheduler.service import Scheduler, SchedulerSession

from .build import at, book, booking_type, place, resource, workspace
from .conftest import ALICE


def race(scheduler: Scheduler, attempts: list[Callable[[SchedulerSession], object]]) -> list[str]:
    barrier = threading.Barrier(len(attempts))
    results: list[str] = []
    lock = threading.Lock()

    def run(attempt: Callable[[SchedulerSession], object]) -> None:
        with scheduler.session("acme", ALICE) as s:
            barrier.wait()
            try:
                attempt(s)
                outcome = "ok"
            except SchedulerError as error:
                outcome = type(error).__name__
        with lock:
            results.append(outcome)

    threads = [threading.Thread(target=run, args=(attempt,)) for attempt in attempts]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    return sorted(results)


def booking_attempt(
    type_: BookingTypeOut, start: datetime, end: datetime, item: ResourceOut
) -> Callable[[SchedulerSession], object]:
    return lambda s: book(s, type_, start, end, item)


def test_exactly_one_request_gets_the_last_slot(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        ws = workspace(s)
        scope = resource(s, "Microscope")
        place(s, ws, scope)
        type_ = booking_type(s, ws)
    for round_ in range(5):
        start, end = at(round_ * 2), at(round_ * 2 + 1)
        results = race(scheduler, [booking_attempt(type_, start, end, scope) for _ in range(3)])
        assert results == sorted(["ok", Conflict.__name__, Conflict.__name__]), results


def test_exactly_one_of_two_same_version_edits_wins(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        ws = workspace(s)
        scope = resource(s, "Microscope")
        place(s, ws, scope)
        created = book(s, booking_type(s, ws), at(9), at(10), scope)
    results = race(
        scheduler,
        [
            lambda s: s.bookings.update(created.id, BookingPatch(start=at(8)), expected_version=1),
            lambda s: s.bookings.update(created.id, BookingPatch(end=at(11)), expected_version=1),
        ],
    )
    assert results == sorted(["ok", Stale.__name__])
