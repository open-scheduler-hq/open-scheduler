"""Status actions racing on one booking (M2 spec §5.2, §8.3): the booking's row lock makes them take turns.

On SQLite these pass by construction, because one write transaction runs at a time; PostgreSQL is where the locks
are tested.
"""

from collections.abc import Iterator

import pytest
from sqlalchemy import func, select

from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import BookingStatusChange

from .build import at, book
from .conftest import ALICE
from .test_concurrency import race
from .test_statuses import make_team


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, load_entry_points=False)


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


def history_count(db: Database) -> int:
    with db.session("acme") as raw:
        return raw.scalar(select(func.count()).select_from(BookingStatusChange)) or 0


def test_approve_and_cancel_of_one_version_one_wins(db: Database, scheduler: Scheduler, s: SchedulerSession) -> None:
    team = make_team(s)
    item = book(s, team.vacation, at(9), at(17), team.alice)
    results = race(
        scheduler,
        [
            lambda other: other.bookings.approve(item.id, expected_version=1),
            lambda other: other.bookings.cancel(item.id, expected_version=1),
        ],
    )
    assert results == ["Stale", "ok"]
    assert s.bookings.get(item.id).version == 2
    assert history_count(db) == 2


def test_decline_and_cancel_one_wins_and_the_other_finds_it_closed(
    db: Database, scheduler: Scheduler, s: SchedulerSession
) -> None:
    team = make_team(s)
    item = book(s, team.vacation, at(9), at(17), team.alice)
    results = race(
        scheduler, [lambda other: other.bookings.decline(item.id), lambda other: other.bookings.cancel(item.id)]
    )
    assert results == ["InvalidState", "ok"]
    assert s.bookings.get(item.id).status in {"declined", "cancelled"}
    assert history_count(db) == 2
