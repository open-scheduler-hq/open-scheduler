"""Overdue loans (M8 spec §5.1): reads say `overdue` from the clock;
the `bookings.overdue` schedule announces each loan once, with a `booking.overdue` event and a notice to its people
and its handlers; extending a loan lets it be announced again."""

import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta

import pytest
from sqlalchemy import select

from open_scheduler.schemas import BookingOut, BookingPatch
from open_scheduler.service import Scheduler, overdue
from open_scheduler.service.notice_views import notice_ref
from open_scheduler.service.schedules import CORE_SCHEDULES
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, Event, Notice, NoticeRecipient

from .privacy_build import hookless
from .series_build import Clock
from .test_handover import NOW, Hooks, Lab, Users, hours, last_seq, loan, sessions


@pytest.fixture
def clock() -> Clock:
    return Clock(NOW)


@pytest.fixture
def hooks() -> Hooks:
    return Hooks()


@pytest.fixture
def scheduler(db: Database, hooks: Hooks, clock: Clock) -> Scheduler:
    return Scheduler(db, hooks, clock=clock, load_entry_points=False)


@pytest.fixture
def users(db: Database, hooks: Hooks, clock: Clock) -> Iterator[Users]:
    with sessions(db, hooks, clock) as found:
        yield found


@pytest.fixture
def lab(db: Database, users: Users) -> Lab:
    with hookless(db) as setup:
        return Lab(setup)


def announced(db: Database, after: int) -> list[uuid.UUID]:
    with db.session("acme") as session:
        rows = session.scalars(select(Event).where(Event.seq > after, Event.type == "booking.overdue"))
        return [row.subject_id for row in rows]


def out_until(users: Users, lab: Lab, end: datetime) -> BookingOut:
    made = loan(users("mia"), lab, min(NOW - hours(2), end - hours(1)), end)
    users("hank").handover.check_out(made.id, at=min(NOW - hours(2), end - hours(1)))
    return made


def test_reads_say_overdue_from_the_clock(users: Users, lab: Lab, clock: Clock) -> None:
    made = out_until(users, lab, NOW + hours(1))
    assert users("hank").bookings.get(made.id).overdue is False
    clock.now = NOW + hours(1)
    assert users("hank").bookings.get(made.id).overdue is True


def test_the_schedule_announces_a_loan_once(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database, clock: Clock
) -> None:
    made = out_until(users, lab, NOW - timedelta(days=10))
    seq = last_seq(db)
    scheduler.run_due_jobs()
    assert announced(db, seq) == [made.id]
    clock.now = NOW + timedelta(minutes=10)
    scheduler.run_due_jobs()
    assert announced(db, seq) == [made.id]
    with db.session("acme") as session:
        stored = session.get(Booking, made.id)
        assert stored is not None
        assert (stored.overdue_at, stored.version) == (NOW, made.version + 1)  # the check-out's bump only
        [event] = session.scalars(select(Event).where(Event.seq > seq)).all()
        assert (event.actor, event.data["overdue"], event.changes) == ("open-scheduler", True, {})


def test_a_loan_not_yet_due_or_returned_isnt_announced(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database
) -> None:
    out_until(users, lab, NOW + hours(1))
    back = out_until(users, lab, NOW - hours(1))
    users("hank").handover.return_(back.id)
    seq = last_seq(db)
    scheduler.run_due_jobs()
    assert announced(db, seq) == []


def test_extending_lets_it_be_announced_again(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database, clock: Clock
) -> None:
    made = out_until(users, lab, NOW - hours(1))
    scheduler.run_due_jobs()
    users("mia").bookings.update(made.id, BookingPatch(end=NOW + hours(1)))
    with db.session("acme") as session:
        assert session.scalar(select(Booking.overdue_at).where(Booking.id == made.id)) is None
    seq = last_seq(db)
    clock.now = NOW + hours(2)
    scheduler.run_due_jobs()
    assert announced(db, seq) == [made.id]


def test_a_write_answers_overdue_as_a_read_does(users: Users, lab: Lab, clock: Clock) -> None:
    """Deferred finding 332: after any edit to an overdue loan, the answer said `overdue: false`, and the timeline
    dropped the mark until the next read."""
    made = out_until(users, lab, NOW - hours(1))
    assert users("mia").bookings.update(made.id, BookingPatch(description="Charger missing")).overdue is True
    assert users("mia").bookings.update(made.id, BookingPatch(end=NOW + hours(1))).overdue is False


def test_extending_to_a_time_already_past_isnt_announced_again(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database, clock: Clock
) -> None:
    """Deferred finding 333: the loan is still overdue, so its people and handlers aren't told (and emailed) again."""
    made = out_until(users, lab, NOW - hours(2))
    scheduler.run_due_jobs()
    users("mia").bookings.update(made.id, BookingPatch(end=NOW - hours(1)))
    seq = last_seq(db)
    clock.now = NOW + timedelta(minutes=10)
    scheduler.run_due_jobs()
    assert announced(db, seq) == []


def test_the_schedule_queues_only_tenants_with_a_loan_unannounced(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database
) -> None:
    assert overdue.tenants_with_overdue(db.engine) == []
    out_until(users, lab, NOW - hours(1))
    assert overdue.tenants_with_overdue(db.engine) == ["acme"]
    scheduler.run_due_jobs()
    assert overdue.tenants_with_overdue(db.engine) == []  # announced: no job until another loan is out
    assert CORE_SCHEDULES[overdue.OVERDUE].every == "PT5M"


def test_a_run_takes_a_batch_and_the_next_slot_the_rest(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(overdue, "BATCH", 2)
    made = [out_until(users, lab, NOW - hours(n)) for n in (1, 3, 2)]
    seq = last_seq(db)
    scheduler.run_due_jobs()
    assert announced(db, seq) == [made[1].id, made[2].id]  # the oldest ends first
    clock.now = NOW + timedelta(minutes=5)
    scheduler.run_due_jobs()
    assert announced(db, seq) == [made[1].id, made[2].id, made[0].id]


def test_the_notice_goes_to_the_people_and_the_handlers(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database
) -> None:
    made = out_until(users, lab, NOW - hours(1))
    scheduler.run_due_jobs()
    scheduler.run_due_jobs()  # the notices' job, queued by the event's write
    with db.session("acme") as session:
        [notice] = session.scalars(select(Notice).where(Notice.kind == "booking.overdue")).all()
        told = sorted(session.scalars(select(NoticeRecipient.user_id).where(NoticeRecipient.notice_id == notice.id)))
    assert notice.subject_id == made.id and notice_ref(notice).values == {"resource": "Laptops"}
    assert "mia" in told and "hank" in told and "max" not in told
    for locale, title in (("en", "Overdue: Laptops, due"), ("de", "Überfällig: Laptops, fällig")):
        page = users("mia").notices.list(locale=locale)
        assert page.items[0].title.startswith(title)


# --- exactly once -----------------------------------------------------------------------------------------------------


def system_run(db: Database, scheduler: Scheduler) -> object:
    """What the job's run function gets, as the worker builds it: a context of the tenant acting as the system."""
    from types import SimpleNamespace

    from open_scheduler.service.context import Context
    from open_scheduler.service.jobs import SYSTEM_USER

    ctx = Context(db, "acme", SYSTEM_USER, None, scheduler.plugins, scheduler.clock, notices=scheduler.notices)
    return SimpleNamespace(ctx=ctx)


def test_two_workers_at_once_announce_it_once(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading

    made = out_until(users, lab, NOW - hours(1))
    barrier = threading.Barrier(2)
    found = overdue._due  # pyright: ignore[reportPrivateUsage]

    def together(running: object) -> list[uuid.UUID]:
        due = found(running)  # pyright: ignore[reportArgumentType]
        barrier.wait()  # both have read the loan as due before either marks it
        return due

    monkeypatch.setattr(overdue, "_due", together)
    seq = last_seq(db)
    runs = [threading.Thread(target=overdue._run, args=(system_run(db, scheduler),)) for _ in range(2)]  # pyright: ignore[reportPrivateUsage]
    for run in runs:
        run.start()
    for run in runs:
        run.join()
    assert announced(db, seq) == [made.id]


def test_a_return_between_the_query_and_the_update_announces_nothing(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = out_until(users, lab, NOW - hours(1))
    found = overdue._due  # pyright: ignore[reportPrivateUsage]

    def then_returned(running: object) -> list[uuid.UUID]:
        due = found(running)  # pyright: ignore[reportArgumentType]
        users("hank").handover.return_(made.id)
        return due

    monkeypatch.setattr(overdue, "_due", then_returned)
    seq = last_seq(db)
    overdue._run(system_run(db, scheduler))  # pyright: ignore[reportPrivateUsage, reportArgumentType]
    assert announced(db, seq) == []


def test_six_hundred_loans_take_two_runs(
    scheduler: Scheduler, users: Users, lab: Lab, db: Database, clock: Clock
) -> None:
    """Made in the database directly: 600 bookings through the service would take long. Each is out and due."""
    from open_scheduler.storage.models import BookingResource

    with db.session("acme") as session:
        for n in range(600):
            booking = Booking(
                workspace_id=lab.ws.id,
                booking_type_id=lab.staffed.id,
                start_at=NOW - timedelta(days=2),
                end_at=NOW - timedelta(minutes=n + 1),
                status="confirmed",
                fields={},
                created_by="mia",
                booked_for="mia",
                checked_out_at=NOW - timedelta(days=2),
                checked_out_by="hank",
            )
            session.add(booking)
            session.flush()
            session.add(BookingResource(booking_id=booking.id, resource_id=lab.scope.id, amount=None))
        session.commit()
    seq = last_seq(db)
    scheduler.run_due_jobs()
    assert len(announced(db, seq)) == overdue.BATCH == 500
    clock.now = NOW + timedelta(minutes=5)
    scheduler.run_due_jobs()
    assert len(set(announced(db, seq))) == len(announced(db, seq)) == 600
