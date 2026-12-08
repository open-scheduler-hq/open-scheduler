"""Housekeeping (part C plan, decision 12): every ten minutes it finishes a start the database wasn't ready for,
and once an hour it removes ended sessions, codes used or ended more than a day ago, and throttle rows that count
nothing."""

from datetime import timedelta
from pathlib import Path

from sqlalchemy import func, select

from open_scheduler.storage import Database
from open_scheduler_app import create_app, read_app_settings
from open_scheduler_app.app import app_state, migrate_app
from open_scheduler_app.codes import consume, issue
from open_scheduler_app.housekeeping import housekeeping
from open_scheduler_app.sessions import SessionStarted, start_session
from open_scheduler_app.storage import EmailRow, OneTimeCodeRow, SessionRow, ThrottleRow, reading, writing
from open_scheduler_app.throttle import account_keys

from .conftest import FakeClock
from .helpers import app_environ, make_user


def count(database: Database, table: type) -> int:
    with reading(database) as s:
        return s.scalar(select(func.count()).select_from(table)) or 0


def test_it_removes_what_counts_nothing_any_more_once_an_hour(
    database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    settings = read_app_settings(app_environ(database, tmp_path / "data", SESSION_IDLE="1h", SESSION_MAX="1d"))[0]
    state = app_state(create_app(settings, clock=clock))
    alice = make_user(database, clock, "alice@x.example")

    def sign_in() -> SessionStarted:
        with writing(database) as s:
            started = start_session(
                s,
                alice.id,
                how="password",
                organization_id=None,
                address=None,
                user_agent=None,
                settings=settings,
                clock=clock,
            )
        assert isinstance(started, SessionStarted)
        return started

    sign_in()
    with writing(database) as s:
        issue(s, "reset_password", user_id=alice.id, lifetime=timedelta(hours=1), clock=clock)
        used = issue(s, "verify_email", user_id=alice.id, lifetime=timedelta(days=1), clock=clock)
    with writing(database) as s:
        assert consume(s, "verify_email", used, clock=clock) is not None
    state.throttle.attempt(account_keys("alice@x.example", "192.0.2.7"))
    clock.advance(timedelta(hours=25))
    kept = sign_in()
    with writing(database) as s:
        issue(s, "reset_password", user_id=alice.id, lifetime=timedelta(hours=1), clock=clock)
    clock.advance(timedelta(minutes=1))
    assert (count(database, SessionRow), count(database, OneTimeCodeRow), count(database, ThrottleRow)) == (2, 3, 3)

    assert housekeeping(state) is True
    with reading(database) as s:
        assert list(s.scalars(select(SessionRow.id))) == [kept.row_id]
    assert (count(database, OneTimeCodeRow), count(database, ThrottleRow)) == (1, 0)

    clock.advance(timedelta(minutes=30))
    assert housekeeping(state) is False  # the last clean-up was under an hour ago
    clock.advance(timedelta(hours=2))  # every session has ended now
    assert housekeeping(state) is True
    assert count(database, SessionRow) == 0


def test_it_deletes_queued_emails_after_seven_days(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    """A message the worker never sent or gave up on doesn't stay sealed in the database (part E plan, decision 3)."""
    settings = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    state = app_state(create_app(settings, clock=clock))
    with writing(database) as s:
        s.add(EmailRow(kind="verify_email", message="v1.old", created_at=clock.now()))
    clock.advance(timedelta(days=1))
    with writing(database) as s:
        s.add(EmailRow(kind="reset_password", message="v1.new", created_at=clock.now()))
    clock.advance(timedelta(days=6, minutes=1))
    assert housekeeping(state) is True
    with reading(database) as s:
        assert list(s.scalars(select(EmailRow.kind))) == ["reset_password"]


def test_it_finishes_a_start_the_database_wasnt_ready_for(
    empty_database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    settings = read_app_settings(app_environ(empty_database, tmp_path / "data"))[0]
    state = app_state(create_app(settings, clock=clock))
    assert housekeeping(state) is False  # nothing to clean in tables that don't exist yet, and no error
    assert not state.ready
    migrate_app(settings)
    housekeeping(state)
    assert state.ready
