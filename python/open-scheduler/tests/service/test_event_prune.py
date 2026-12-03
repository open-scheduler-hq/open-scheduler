"""Keeping events (M3 spec §5.4): events are kept `event_retention`, 30 days by default and at least an hour.
`Scheduler.prune_events()` deletes older ones in every tenant and raises each tenant's `pruned_through`, so a reader
whose position is gone is told to start again; until something prunes, events stay."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import ORMExecuteState

from open_scheduler.errors import EventsExpired
from open_scheduler.hooks import User
from open_scheduler.service import PruneResult, Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, EventCounter
from open_scheduler.storage.tenant import OSSession

from .build import workspace

T0 = datetime(2026, 11, 1, 9, tzinfo=UTC)


class Clock:
    def __init__(self) -> None:
        self.now = T0

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def scheduler(db: Database, clock: Clock) -> Scheduler:
    return Scheduler(db, load_entry_points=False, clock=clock)


def make(scheduler: Scheduler, tenant: str, *names: str) -> None:
    with scheduler.session(tenant, User(id="setup")) as s:
        for name in names:
            workspace(s, name)


def log(db: Database, tenant: str) -> tuple[list[int], int, int]:
    """The tenant's seqs, its last seq and how far it's pruned."""
    with db.session(tenant) as s:
        seqs = list(s.scalars(select(Event.seq).order_by(Event.seq)))
        counter = s.get(EventCounter, tenant)
        assert counter is not None
        return seqs, counter.last_seq, counter.pruned_through


def test_events_are_kept_thirty_days_by_default(db: Database, scheduler: Scheduler, clock: Clock) -> None:
    assert scheduler.event_retention == timedelta(days=30)
    with scheduler.session("acme", User(id="setup")) as s:
        team = workspace(s, "Team")
        s.workspaces.delete(team.id)  # its events stay until something prunes them
    clock.now = T0 + timedelta(days=10)
    make(scheduler, "acme", "Lab")
    clock.now = T0 + timedelta(days=30)
    assert scheduler.prune_events() == PruneResult(deleted=0, tenants=0, before=T0)
    assert log(db, "acme") == ([1, 2, 3], 3, 0)
    clock.now = T0 + timedelta(days=30, seconds=1)
    assert scheduler.prune_events() == PruneResult(deleted=2, tenants=1, before=T0 + timedelta(seconds=1))
    assert log(db, "acme") == ([3], 3, 2)
    assert scheduler.prune_events().deleted == 0  # nothing more is that old


def test_a_reader_whose_position_is_gone_starts_again(db: Database, scheduler: Scheduler, clock: Clock) -> None:
    make(scheduler, "acme", "Team", "Lab", "Garage")
    clock.now = T0 + timedelta(days=5)
    make(scheduler, "acme", "Shed")
    clock.now = T0 + timedelta(days=5, hours=1)
    short = Scheduler(db, load_entry_points=False, clock=clock, event_retention=timedelta(hours=1))
    assert short.prune_events().deleted == 3
    with scheduler.session("acme", User(id="audrey")) as reader:
        with pytest.raises(EventsExpired):
            reader.events.list(after=2)
        assert [e.seq for e in reader.events.list(after=3).items] == [4]


def test_each_tenant_is_pruned_on_its_own(db: Database, scheduler: Scheduler, clock: Clock) -> None:
    make(scheduler, "acme", "Team", "Lab")
    make(scheduler, "globex", "Depot")
    clock.now = T0 + timedelta(days=20)
    make(scheduler, "globex", "Yard")
    make(scheduler, "initech", "Office")
    clock.now = T0 + timedelta(days=31)
    assert scheduler.prune_events() == PruneResult(deleted=3, tenants=2, before=T0 + timedelta(days=1))
    assert log(db, "acme") == ([], 2, 2)
    assert log(db, "globex") == ([2], 2, 1)
    assert log(db, "initech") == ([1], 1, 0)


def test_the_log_stays_one_run_of_seqs(db: Database, scheduler: Scheduler, clock: Clock) -> None:
    """A write takes its time before it waits for the counter, so an event may carry an earlier time than the one
    before it. Pruning deletes every event up to the newest one older than the retention: nothing that old stays."""
    clock.now = T0 + timedelta(days=2)
    make(scheduler, "acme", "Team")
    clock.now = T0
    make(scheduler, "acme", "Lab")
    clock.now = T0 + timedelta(days=31)  # only the Lab's event is older than the retention
    assert scheduler.prune_events().deleted == 2
    assert log(db, "acme") == ([], 2, 2)


def test_the_retention_is_at_least_an_hour(db: Database, clock: Clock) -> None:
    with pytest.raises(ValueError, match="at least one hour"):
        Scheduler(db, load_entry_points=False, event_retention=timedelta(minutes=59))
    assert Scheduler(db, load_entry_points=False, event_retention=timedelta(hours=1)).event_retention == timedelta(
        hours=1
    )
    forever = Scheduler(db, load_entry_points=False, clock=clock, event_retention=timedelta(days=999_999_999))
    make(forever, "acme", "Team")
    assert forever.prune_events().deleted == 0  # older than the calendar: nothing is that old


def test_a_prune_while_a_reader_reads_makes_it_start_again(db: Database, scheduler: Scheduler, clock: Clock) -> None:
    """The reader reads the events before the counter: a prune that commits between the two can't make it skip any."""
    make(scheduler, "acme", "Team", "Lab", "Garage")
    clock.now = T0 + timedelta(days=31)
    fired: list[bool] = []

    def prune_first(state: ORMExecuteState) -> None:
        if fired or not state.is_select or Event not in {mapper.class_ for mapper in state.all_mappers}:
            return
        fired.append(True)
        scheduler.prune_events()

    event.listen(OSSession, "do_orm_execute", prune_first)
    try:
        with scheduler.session("acme", User(id="audrey")) as reader, pytest.raises(EventsExpired):
            reader.events.list(after=1)
    finally:
        event.remove(OSSession, "do_orm_execute", prune_first)
    assert fired == [True]
