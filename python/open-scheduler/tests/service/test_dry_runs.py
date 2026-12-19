"""Dry runs (M2 spec §8.5): every check runs and nothing is saved."""

from collections.abc import Iterator

import pytest
from sqlalchemy import func, select

from open_scheduler.errors import Conflict, Stale, ValidationFailed
from open_scheduler.schemas import BookingIn, BookingPatch, DurationRuleIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, BookingStatusChange

from .build import alloc, at, book, booking_type, issue_codes
from .conftest import ALICE
from .test_statuses import Team, make_team

VOLATILE = {"id", "created_at", "updated_at", "usage", "working_time"}  # dry runs only


@pytest.fixture
def s(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as session:
        yield session


@pytest.fixture
def team(s: SchedulerSession) -> Team:
    return make_team(s)


def counts(db: Database) -> tuple[int, int]:
    """How many bookings and history entries are stored."""
    with db.session("acme") as raw:
        return (
            raw.scalar(select(func.count()).select_from(Booking)) or 0,
            raw.scalar(select(func.count()).select_from(BookingStatusChange)) or 0,
        )


def test_a_create_dry_run_answers_like_the_real_call_and_saves_nothing(
    db: Database, s: SchedulerSession, team: Team
) -> None:
    data = BookingIn(booking_type_id=team.vacation.id, start=at(9), end=at(17), resources=[alloc(team.alice)])
    answer = s.bookings.create(data, dry_run=True)
    assert (answer.status, answer.version, answer.usage) == ("requested", 1, [])
    assert counts(db) == (0, 0)
    real = s.bookings.create(data)
    assert real.usage is None
    assert real.model_dump(exclude=VOLATILE) == answer.model_dump(exclude=VOLATILE)
    assert counts(db) == (1, 1)


def test_an_update_dry_run_changes_nothing(db: Database, s: SchedulerSession, team: Team) -> None:
    item = book(s, team.vacation, at(9), at(17), team.alice, status="confirmed")
    answer = s.bookings.update(item.id, BookingPatch(start=at(10), end=at(18)), dry_run=True)
    assert (answer.start, answer.status, answer.version, answer.usage) == (at(10), "requested", 2, [])
    stored = s.bookings.get(item.id)
    assert (stored.start, stored.status, stored.version) == (at(9), "confirmed", 1)
    assert counts(db) == (1, 1)


def test_a_dry_run_the_rules_refuse_raises_what_the_real_call_raises(s: SchedulerSession, team: Team) -> None:
    short = booking_type(s, team.ws, "Short", rules=[DurationRuleIn(kind="duration", max="PT1H")])
    data = BookingIn(booking_type_id=short.id, start=at(9), end=at(17), resources=[alloc(team.alice)])
    for dry_run in (True, False):
        with pytest.raises(ValidationFailed) as error:
            s.bookings.create(data, dry_run=dry_run)
        assert issue_codes(error.value) == [("booking.too_long", ("end",))]
    book(s, team.meeting, at(9), at(10), team.alice)
    clash = BookingIn(booking_type_id=team.meeting.id, start=at(9), end=at(10), resources=[alloc(team.alice)])
    with pytest.raises(Conflict):
        s.bookings.create(clash, dry_run=True)


def test_a_dry_run_honours_if_match(s: SchedulerSession, team: Team) -> None:
    item = book(s, team.meeting, at(9), at(10), team.alice)
    with pytest.raises(Stale):
        s.bookings.update(item.id, BookingPatch(description="x"), expected_version=2, dry_run=True)
    assert s.bookings.update(item.id, BookingPatch(description="x"), expected_version=1, dry_run=True).version == 2
    assert s.bookings.get(item.id).version == 1
