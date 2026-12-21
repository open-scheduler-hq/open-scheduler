"""A plugin's reminder about a booking (M10 spec §3.12: products' extra notices are plugin notice kinds sent by plugin
schedules): `bookings.remind` emits `booking.reminded`, only for a plugin, without changing the booking; a plugin's
notice kind hears it."""

import uuid
from collections.abc import Sequence

import pytest
from sqlalchemy import select

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import User
from open_scheduler.plugins import JobKind, NoticeContext, NoticeDraft, NoticeKind, Running, hookimpl, queue
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Notice

from .privacy_build import hookless
from .series_build import Clock
from .test_handover import NOW, Hooks, Lab, hours, last_seq, loan, sessions


def _nudge(running: Running) -> None:
    running.session.bookings.remind(uuid.UUID(str(running.job.payload["booking_id"])))


def _make(context: NoticeContext) -> Sequence[NoticeDraft]:
    event = context.event
    if event.actor != "plugin:pings":
        return []
    return [NoticeDraft("booking", event.subject_id, ("people",))]


class Pings:
    OPEN_SCHEDULER_NAME = "pings"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind("pings.nudge", _nudge)]

    @hookimpl
    def notice_kinds(self) -> list[NoticeKind]:
        return [NoticeKind("pings.waiting", ("booking.reminded",), _make)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {"en": {"pings.waiting.title": "Still waiting: {type}"}}


@pytest.fixture
def clock() -> Clock:
    return Clock(NOW)


@pytest.fixture
def hooks() -> Hooks:
    return Hooks()


@pytest.fixture
def scheduler(db: Database, hooks: Hooks, clock: Clock) -> Scheduler:
    return Scheduler(db, hooks, clock=clock, plugins=[Pings()], load_entry_points=False)


@pytest.fixture
def lab(db: Database) -> Lab:
    with hookless(db) as setup:
        return Lab(setup)


def _booked(db: Database, hooks: Hooks, clock: Clock, lab: Lab) -> uuid.UUID:
    with sessions(db, hooks, clock) as users:
        return loan(users("mia"), lab, NOW + hours(1), NOW + hours(2)).id


def _nudged(scheduler: Scheduler, booking_id: uuid.UUID, tenant: str = "acme") -> None:
    with scheduler.session(tenant, User(id="mia")) as s, s.write() as w:
        queue(w, "pings.nudge", {"booking_id": str(booking_id)})
    scheduler.run_due_jobs()


def _events(db: Database, after: int, tenant: str = "acme") -> list[Event]:
    with db.session(tenant) as session:
        return list(session.scalars(select(Event).where(Event.seq > after, Event.type == "booking.reminded")))


def test_a_plugin_job_reminds_about_a_booking(
    scheduler: Scheduler, db: Database, hooks: Hooks, clock: Clock, lab: Lab
) -> None:
    booked = _booked(db, hooks, clock, lab)
    with scheduler.session("acme", User(id="mia")) as s:
        version = s.bookings.get(booked).version
    seq = last_seq(db)
    _nudged(scheduler, booked)
    found = _events(db, seq)
    assert [(e.subject_id, e.actor) for e in found] == [(booked, "plugin:pings")]
    with scheduler.session("acme", User(id="mia")) as s:
        assert s.bookings.get(booked).version == version


def test_a_user_session_may_not_remind(
    scheduler: Scheduler, db: Database, hooks: Hooks, clock: Clock, lab: Lab
) -> None:
    booked = _booked(db, hooks, clock, lab)
    with scheduler.session("acme", User(id="mia")) as s, pytest.raises(Forbidden) as refused:
        s.bookings.remind(booked)
    assert refused.value.code == "plugin.only"


def test_reminding_about_another_tenants_booking_is_not_found(
    scheduler: Scheduler, db: Database, hooks: Hooks, clock: Clock, lab: Lab
) -> None:
    booked = _booked(db, hooks, clock, lab)
    seq = last_seq(db)
    _nudged(scheduler, booked, tenant="beta")  # the job runs in beta, where the booking isn't: not found there
    assert _events(db, seq) == []
    with db.session("beta") as session:
        assert list(session.scalars(select(Event).where(Event.type == "booking.reminded"))) == []


def test_a_notice_kind_on_booking_reminded_gets_the_event(
    scheduler: Scheduler, db: Database, hooks: Hooks, clock: Clock, lab: Lab
) -> None:
    booked = _booked(db, hooks, clock, lab)
    _nudged(scheduler, booked)
    with db.session("acme") as session:
        kinds = [n.kind for n in session.scalars(select(Notice).where(Notice.subject_id == booked))]
    assert kinds.count("pings.waiting") == 1
