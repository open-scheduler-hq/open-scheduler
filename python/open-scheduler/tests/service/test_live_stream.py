"""The stream (M3 spec §6.2, §6.4, §6.5): what a viewer gets, as messages, while the log grows. A stream catches up
from `after`, then follows its tenant's feed, which reads each new event once for all the tenant's streams: when a
commit in this process says the log grew, and at least every `check_every`. A stream pings with the last seq it
looked at, and ends with `restart` (after `max_age`, or for an `after` outside the log), `forbidden` or `gone`.

The tests wait for what they cause, never for the real intervals: pings and checks come only when a test shortens
them (the fixture sets both to a minute).
"""

import asyncio
import threading
import uuid
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Generator, Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import Engine, event, select, update
from sqlalchemy.orm import ORMExecuteState, Session
from sqlalchemy.pool import QueuePool

from open_scheduler.engine import Blocks
from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.identity import KnownUsers
from open_scheduler.schemas import (
    BookingTypeOut,
    LiveBookingOp,
    LivePrivateOp,
    LiveReloadOp,
    Principal,
    ResourceOut,
    RoleAssignmentIn,
    RoleAssignmentOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service import live as live_module
from open_scheduler.service import stream as stream_module
from open_scheduler.service.stream import StreamMessage
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, RoleAssignment
from open_scheduler.storage.tenant import OSSession

from .build import at, book, booking_type, place, resource, workspace
from .rules import Decided

pytestmark = pytest.mark.anyio
WAIT = 10.0  # seconds: a stream that hangs fails its test instead of blocking the run


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@dataclass
class World:
    team: WorkspaceOut  # Vera views it
    lab: WorkspaceOut  # Vera has no role there
    room: ResourceOut  # on the team's tree
    van: ResourceOut  # on the lab's tree only
    meeting: BookingTypeOut  # the team's
    errand: BookingTypeOut  # the lab's, blocking the lab only
    veras_role: RoleAssignmentOut


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    scheduler = Scheduler(db, Decided(), load_entry_points=False)
    scheduler.hub.ping_every = scheduler.hub.check_every = 60.0
    return scheduler


@pytest.fixture
def setup(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def world(setup: SchedulerSession) -> World:
    team, lab = workspace(setup, "Team"), workspace(setup, "Lab")
    room, van = resource(setup, "Room"), resource(setup, "Van")
    place(setup, team, room)
    place(setup, lab, van)
    viewer = next(role for role in setup.roles.presets() if role.preset == "viewer")
    vera = RoleAssignmentIn(role_id=viewer.id, principal=Principal(kind="user", id="vera"), workspace_id=team.id)
    veras_role = setup.role_assignments.create(vera)
    meeting = booking_type(setup, team, "Meeting")
    errand = booking_type(setup, lab, "Errand", blocks=Blocks.WORKSPACE)
    return World(team, lab, room, van, meeting, errand, veras_role)


class Watch:
    """A stream being read: `next()` takes its next message; `ahead()` starts taking it while the test goes on."""

    def __init__(self, messages: AsyncGenerator[StreamMessage]) -> None:
        self._messages = messages
        self._pending: asyncio.Task[StreamMessage] | None = None

    async def _take(self) -> StreamMessage:
        return await anext(self._messages)

    def ahead(self) -> None:
        self._pending = asyncio.ensure_future(self._take())

    async def next(self) -> StreamMessage:
        pending, self._pending = self._pending, None
        return await asyncio.wait_for(pending or self._take(), WAIT)

    async def close(self) -> None:
        """As when the client goes away: a message being waited for is cancelled, and the stream is closed."""
        if self._pending is not None:
            self._pending.cancel()
            with suppress(asyncio.CancelledError, StopAsyncIteration):
                await self._pending
            self._pending = None
        await self._messages.aclose()


Opener = Callable[..., Watch]


@pytest.fixture
async def watch(scheduler: Scheduler, world: World) -> AsyncIterator[Opener]:
    """Opens Vera's stream of the team (after `after`; None: from now); every stream is closed at the end."""
    opened: list[Watch] = []

    def open_stream(after: int | None = None) -> Watch:
        with scheduler.session("acme", User(id="vera")) as vera:
            found = Watch(vera.stream(world.team.id, after).messages())
        opened.append(found)
        return found

    yield open_stream
    for found in opened:
        await found.close()


def now(s: SchedulerSession) -> int:
    return s.events.list().last_seq


async def until(condition: Callable[[], bool]) -> None:
    """Wait for what the streams do on other threads, at most WAIT seconds."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + WAIT
    while not condition():
        assert loop.time() < deadline, "the streams never got there"
        await asyncio.sleep(0.002)


def booked(message: StreamMessage) -> list[uuid.UUID]:
    return [op.booking.id for op in message.ops if isinstance(op, LiveBookingOp)]


async def test_a_stream_catches_up_then_follows_the_log(
    scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    start = now(setup)
    first = book(setup, world.meeting, at(9), at(10), world.room)
    stream = watch(start)
    caught = await stream.next()
    assert (caught.kind, caught.seq, booked(caught)) == ("ops", start + 1, [first.id])
    stream.ahead()
    await until(lambda: scheduler.hub.waiting("acme") == 1)
    later = book(setup, world.meeting, at(11), at(12), world.room)
    followed = await stream.next()  # the check waits a minute: only the commit's word brings it this soon
    assert (followed.kind, followed.seq, booked(followed)) == ("ops", start + 2, [later.id])


async def test_a_stream_goes_on_after_the_seq_it_is_given(
    scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    start = now(setup)
    made = [book(setup, world.meeting, at(9 + hour), at(10 + hour), world.room).id for hour in range(3)]
    resumed = watch(start + 1)  # as with `Last-Event-ID`: the first booking's message had arrived
    got = [await resumed.next(), await resumed.next()]
    assert [(m.seq, booked(m)) for m in got] == [(start + 2, [made[1]]), (start + 3, [made[2]])]
    fresh = watch()  # without `after`: from now
    fresh.ahead()
    await until(lambda: scheduler.hub.waiting("acme") == 1)
    later = book(setup, world.meeting, at(14), at(15), world.room)
    assert (await fresh.next()).seq == start + 4
    assert booked(await resumed.next()) == [later.id]  # the first stream gets it too


async def test_a_ping_carries_the_last_seq_looked_at(
    scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    scheduler.hub.ping_every = 0.05
    start = now(setup)
    book(setup, world.errand, at(9), at(10), world.van)  # the lab's, on a row the team doesn't have: nothing for Vera
    assert await watch(start).next() == StreamMessage("ping", start + 1)


async def test_a_stream_ends_with_restart_after_its_max_age(scheduler: Scheduler, watch: Opener) -> None:
    scheduler.hub.max_age = timedelta(milliseconds=50)
    stream = watch()
    assert await stream.next() == StreamMessage("restart", reason="max_age")
    with pytest.raises(StopAsyncIteration):
        await stream.next()


async def test_an_after_outside_the_log_restarts(
    db: Database, scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    last = now(setup)
    assert await watch(last + 1).next() == StreamMessage("restart", reason="expired")  # a restored database
    later = datetime.now(UTC) + timedelta(days=60)
    pruner = Scheduler(db, load_entry_points=False, clock=lambda: later, event_retention=timedelta(hours=1))
    assert pruner.prune_events().deleted == last
    assert await watch(0).next() == StreamMessage("restart", reason="expired")  # pruned


async def test_a_stream_too_far_behind_restarts_instead_of_catching_up(
    monkeypatch: pytest.MonkeyPatch, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    """Deferred finding 027: a client far behind (a laptop waking after hours) loads the timeline again rather than
    have the server read and look at every event since. The limit is 1,000 events; here 2."""
    monkeypatch.setattr(live_module, "MAX_BEHIND", 2)
    start = now(setup)
    made = [book(setup, world.meeting, at(9 + hour), at(10 + hour), world.room).id for hour in range(3)]
    assert await watch(start).next() == StreamMessage("restart", reason="expired")
    assert booked(await watch(start + 1).next()) == [made[1]]  # 2 behind: it catches up


async def test_an_event_the_stream_cannot_look_at_ends_it_with_restart(
    db: Database,
    scheduler: Scheduler,
    setup: SchedulerSession,
    world: World,
    watch: Opener,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A hook that raises on an event, or an event an older release wrote that the models can't read any more, would
    break the stream at that event each time the client came back. The stream sends what came before it, logs why, and
    ends with `restart`: the client loads the timeline again and goes on after it."""
    start = now(setup)
    first = book(setup, world.meeting, at(9), at(10), world.room)
    broken = book(setup, world.meeting, at(11), at(12), world.room)
    old = book(setup, world.meeting, at(13), at(14), world.room)
    hooks = scheduler.hooks
    assert hooks is not None
    authorize = hooks.authorize

    def raising(check: AuthCheck) -> bool:
        if check.user.id == "vera" and getattr(check.target, "id", None) == broken.id:
            raise RuntimeError("the host's hook broke")
        return authorize(check)

    monkeypatch.setattr(hooks, "authorize", raising)
    stream = watch(start)
    assert booked(await stream.next()) == [first.id]
    assert await stream.next() == StreamMessage("restart", reason="error")
    with pytest.raises(StopAsyncIteration):
        await stream.next()
    assert "the host's hook broke" in caplog.text

    monkeypatch.setattr(hooks, "authorize", authorize)
    with db.session("acme") as s:  # as an older release wrote it: without a property BookingOut needs now
        row = s.scalars(select(Event).where(Event.subject_id == old.id)).one()
        written = {key: value for key, value in row.data.items() if key != "created_by"}
        s.execute(update(Event).where(Event.id == row.id).values(data=written))
        s.commit()
    assert await watch(start + 2).next() == StreamMessage("restart", reason="error")


async def test_a_user_who_loses_workspace_view_is_told_forbidden(
    scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    stream = watch()
    stream.ahead()
    await until(lambda: scheduler.hub.waiting("acme") == 1)
    setup.role_assignments.delete(world.veras_role.id)
    assert await stream.next() == StreamMessage("forbidden")
    with pytest.raises(StopAsyncIteration):
        await stream.next()


async def test_the_workspaces_deletion_ends_its_streams_with_gone(
    scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    stream = watch()
    stream.ahead()
    await until(lambda: scheduler.hub.waiting("acme") == 1)
    setup.workspaces.delete(world.team.id)
    assert await stream.next() == StreamMessage("gone")
    with pytest.raises(StopAsyncIteration):
        await stream.next()


async def test_a_stream_that_ends_leaves_the_feed(
    scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    start = now(setup)
    book(setup, world.meeting, at(9), at(10), world.room)
    dropped, closed = watch(), watch(start)
    dropped.ahead()
    await closed.next()  # it waits at its message, not for news
    await until(lambda: scheduler.hub.waiting("acme") == 1)
    assert scheduler.hub.tenants == {"acme"}
    await dropped.close()  # the client went away while the stream waited
    assert (scheduler.hub.waiting("acme"), scheduler.hub.tenants) == (0, {"acme"})
    await closed.close()  # it went away while the stream sent
    assert scheduler.hub.tenants == frozenset()


async def test_a_stream_cancelled_as_news_wakes_it_ends_at_once(
    scheduler: Scheduler, setup: SchedulerSession, world: World
) -> None:
    """The client goes away in the very turn of the loop that news wakes the stream: the cancellation still ends it,
    and it leaves the feed. (On Python 3.11, `asyncio.wait_for` returned the news instead, so the stream went on, to its
    next message.)"""
    with scheduler.session("acme", User(id="vera")) as vera:
        messages = vera.stream(world.team.id).messages()

    async def first() -> StreamMessage:
        return await anext(messages)

    pending = asyncio.create_task(first())
    try:
        await until(lambda: scheduler.hub.waiting("acme") == 1)
        book(setup, world.meeting, at(9), at(10), world.room)  # its commit wakes the stream at the loop's next turn
        await asyncio.sleep(0)  # that turn: the stream is woken, and hasn't run yet
        pending.cancel()
        await asyncio.wait([pending], timeout=WAIT)
        assert pending.cancelled(), "the stream went on"
        assert scheduler.hub.tenants == frozenset()
    finally:
        pending.cancel()
        with suppress(asyncio.CancelledError, StopAsyncIteration):
            await pending
        await messages.aclose()


async def test_another_tenants_events_never_arrive(
    scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    stream = watch()
    stream.ahead()
    await until(lambda: scheduler.hub.waiting("acme") == 1)
    start = now(setup)
    with scheduler.session("globex", User(id="setup")) as globex:
        for n in range(start + 3):  # more events than acme's log holds: a feed reading every tenant would take them
            workspace(globex, f"Depot {n}")
    made = book(setup, world.meeting, at(9), at(10), world.room)
    message = await stream.next()
    assert (message.seq, booked(message)) == (start + 1, [made.id])


async def test_each_new_event_is_read_once_for_all_streams(
    db: Database, scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    streams = [watch(), watch(), watch()]
    for stream in streams:
        stream.ahead()
    listens = db.dialect_name == "postgresql"  # its listener has the feed look once as it starts: not while we count
    await until(lambda: scheduler.hub.waiting("acme") == 3 and scheduler.hub.listening == listens)
    if isinstance(db.engine.pool, QueuePool):
        assert db.engine.pool.checkedout() == 0  # waiting streams hold no connection
    reads: list[ORMExecuteState] = []
    loaded: list[int] = []

    def read(state: ORMExecuteState) -> None:
        if state.is_select and Event in {mapper.class_ for mapper in state.all_mappers}:
            reads.append(state)

    def load(session: Session, instance: object) -> None:
        if isinstance(instance, Event):
            loaded.append(instance.seq)

    event.listen(OSSession, "do_orm_execute", read)
    event.listen(OSSession, "loaded_as_persistent", load)
    try:
        made = book(setup, world.meeting, at(9), at(10), world.room)
        assert [booked(await stream.next()) for stream in streams] == [[made.id]] * 3
    finally:
        event.remove(OSSession, "do_orm_execute", read)
        event.remove(OSSession, "loaded_as_persistent", load)
    assert (len(reads), loaded) == (1, [now(setup)])  # one read for the three streams


@contextmanager
def reading_events(during: Callable[[int], None] | None = None) -> Generator[list[ORMExecuteState]]:
    """The reads of the event log, on any thread; `during(n)` runs as the n-th starts (from 1), before it runs."""
    reads: list[ORMExecuteState] = []

    def read(state: ORMExecuteState) -> None:
        if state.is_select and Event in {mapper.class_ for mapper in state.all_mappers}:
            reads.append(state)
            if during is not None:
                during(len(reads))

    event.listen(OSSession, "do_orm_execute", read)
    try:
        yield reads
    finally:
        event.remove(OSSession, "do_orm_execute", read)


async def test_its_own_commit_heard_from_postgresql_as_the_feed_reads_it_reads_nothing_more(
    db: Database,
    scheduler: Scheduler,
    setup: SchedulerSession,
    world: World,
    watch: Opener,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """On PostgreSQL an instance hears of its own commits twice: in memory, then from its listener. Heard again while
    the feed reads what the commit added, it makes the feed read nothing more (a CI runner saw that second read)."""
    if db.dialect_name != "postgresql":
        pytest.skip("only PostgreSQL notifies")
    release, heard = threading.Event(), threading.Event()
    listener_init = stream_module._Listener.__init__

    def holding(
        listener: stream_module._Listener, engine: Engine, notice: Callable[[str, int], None], *rest: Any
    ) -> None:
        def held(tenant_id: str, last_seq: int) -> None:  # the listener's thread waits, as on a busy machine
            release.wait(WAIT)
            notice(tenant_id, last_seq)
            heard.set()

        listener_init(listener, engine, held, *rest)

    monkeypatch.setattr(stream_module._Listener, "__init__", holding)
    streams = [watch(), watch(), watch()]
    for stream in streams:
        stream.ahead()
    await until(lambda: scheduler.hub.waiting("acme") == 3 and scheduler.hub.listening)

    def during(n: int) -> None:
        if n == 1:  # the listener hears of the commit now, as the feed reads it
            release.set()
            heard.wait(WAIT)

    try:
        with reading_events(during) as reads:
            made = book(setup, world.meeting, at(9), at(10), world.room)
            assert [booked(await stream.next()) for stream in streams] == [[made.id]] * 3
    finally:
        release.set()
    assert heard.is_set()
    assert len(reads) == 1


CHECK = 60.0  # seconds: no feed's check comes due during a test


def feed_from(db: Database, after: int) -> stream_module._Feed:
    """Acme's feed, as the first stream to follow it from `after` starts it, after its first read."""
    feed = stream_module._Feed(db, "acme")
    feed.follow(after)
    feed.read(CHECK)  # its first check is due at once
    return feed


def ids(rows: list[Event] | None) -> list[uuid.UUID]:
    assert rows is not None, "the feed doesn't reach back there"
    return [row.subject_id for row in rows]


def test_a_feed_reads_when_it_hears_of_news_past_what_it_has_read(
    db: Database, setup: SchedulerSession, world: World
) -> None:
    start = now(setup)
    feed = feed_from(db, start)
    made = book(setup, world.meeting, at(9), at(10), world.room)
    with reading_events() as reads:
        feed.read(CHECK)  # heard of nothing
        assert reads == []
        feed.hear(start + 1)
        feed.read(CHECK)
        feed.hear(start + 1)  # the same commit again: from PostgreSQL, after the writer's process told
        feed.read(CHECK)
    assert len(reads) == 1
    assert ids(feed.after(start, feed.epoch)) == [made.id]


def test_a_notice_of_more_than_the_log_holds_makes_the_feed_read_once(db: Database, setup: SchedulerSession) -> None:
    feed = feed_from(db, now(setup))
    with reading_events() as reads:
        feed.hear(10**6)  # another schema's log in the same database, say: not this one's
        feed.read(CHECK)
        feed.read(CHECK)
    assert len(reads) == 1


def test_a_feed_told_to_look_reads_whatever_it_heard(db: Database, setup: SchedulerSession) -> None:
    feed = feed_from(db, now(setup))
    with reading_events() as reads:
        feed.look()  # its listener listens again: notices sent meanwhile are lost
        feed.read(CHECK)
        feed.read(CHECK)
    assert len(reads) == 1


def test_a_feed_reads_on_while_the_log_holds_more_than_it_reads_at_once(
    db: Database, setup: SchedulerSession, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(stream_module, "KEEP", 2)
    start = now(setup)
    feed = feed_from(db, start)
    made = [book(setup, world.meeting, at(9 + n), at(10 + n), world.room) for n in range(3)]
    with reading_events() as reads:
        feed.hear(start + 3)
        feed.read(CHECK)  # the first two
        feed.read(CHECK)  # the third
        feed.read(CHECK)  # nothing more
    assert len(reads) == 2
    assert ids(feed.after(start + 1, feed.epoch)) == [booking.id for booking in made[1:]]  # it keeps the latest two
    assert feed.after(start, feed.epoch) is None


def test_a_notice_heard_as_the_feed_reads_what_it_tells_of_makes_it_read_nothing_more(
    db: Database, setup: SchedulerSession, world: World
) -> None:
    start = now(setup)
    feed = feed_from(db, start)
    made = book(setup, world.meeting, at(9), at(10), world.room)
    feed.hear(start + 1)  # in memory, at the commit
    with reading_events(lambda n: feed.hear(start + 1)) as reads:  # from PostgreSQL, as the feed reads
        feed.read(CHECK)
        feed.read(CHECK)
    assert len(reads) == 1
    assert ids(feed.after(start, feed.epoch)) == [made.id]


def test_a_notice_heard_as_the_feed_reads_of_news_the_read_misses_makes_it_read_again(
    db: Database, setup: SchedulerSession, world: World
) -> None:
    start = now(setup)
    feed = feed_from(db, start)
    first = book(setup, world.meeting, at(9), at(10), world.room)
    feed.hear(start + 1)

    def during(n: int) -> None:
        if n == 1:
            feed.hear(start + 2)  # a commit this read doesn't find: it commits right after the read's look

    with reading_events(during) as reads:
        feed.read(CHECK)
        second = book(setup, world.meeting, at(10), at(11), world.room)
        feed.read(CHECK)
        feed.read(CHECK)
    assert len(reads) == 2
    assert ids(feed.after(start, feed.epoch)) == [first.id, second.id]


async def test_a_stream_reads_the_users_role_assignments_once(
    scheduler: Scheduler, setup: SchedulerSession, world: World, watch: Opener
) -> None:
    """A stream keeps the user's role assignments from when it opened, and reads them again only after an event that
    changes roles or assignments, which it sees in order: no read per stream for every booking."""
    streams = [watch(), watch(), watch()]
    for stream in streams:
        stream.ahead()
    await until(lambda: scheduler.hub.waiting("acme") == 3)
    reads: list[ORMExecuteState] = []

    def read(state: ORMExecuteState) -> None:
        if state.is_select and RoleAssignment in {mapper.class_ for mapper in state.all_mappers}:
            reads.append(state)

    event.listen(OSSession, "do_orm_execute", read)
    try:
        made = book(setup, world.meeting, at(9), at(10), world.room)
        assert [booked(await stream.next()) for stream in streams] == [[made.id]] * 3
        assert len(reads) == 1  # the writer's own
        for stream in streams:
            stream.ahead()
        await until(lambda: scheduler.hub.waiting("acme") == 3)
        setup.role_assignments.delete(world.veras_role.id)
        assert [await stream.next() for stream in streams] == [StreamMessage("forbidden")] * 3
    finally:
        event.remove(OSSession, "do_orm_execute", read)


async def test_the_check_finds_events_no_commit_announced(
    db: Database, scheduler: Scheduler, world: World, watch: Opener
) -> None:
    scheduler.hub.check_every = 0.05
    stream = watch()
    stream.ahead()
    await until(lambda: scheduler.hub.waiting("acme") == 1)
    elsewhere = Database(db.engine.url)  # another process on the same database: its commits don't reach this hub
    try:
        with Scheduler(elsewhere, load_entry_points=False).session("acme", User(id="setup")) as other:
            made = book(other, world.meeting, at(9), at(10), world.room)
        assert booked(await stream.next()) == [made.id]
    finally:
        elsewhere.engine.dispose()


async def test_opening_a_stream_needs_the_workspace_and_workspace_view(scheduler: Scheduler, world: World) -> None:
    with scheduler.session("acme", User(id="vera")) as vera:
        with pytest.raises(NotFound):
            vera.stream(uuid.uuid4())
        with pytest.raises(Forbidden):
            vera.stream(world.lab.id)
    assert scheduler.hub.tenants == frozenset()  # nothing to clean up: no stream started


def test_streams_end_after_fifteen_minutes_by_default(db: Database) -> None:
    assert Scheduler(db, load_entry_points=False).stream_max_age == timedelta(minutes=15)
    assert Scheduler(db, load_entry_points=False, stream_max_age=timedelta(seconds=1)).hub.max_age == timedelta(
        seconds=1
    )
    for wrong in (timedelta(0), timedelta(seconds=-1)):
        with pytest.raises(ValueError, match="stream_max_age must be positive"):
            Scheduler(db, load_entry_points=False, stream_max_age=wrong)


class Grouped(Decided):
    """`Decided`, with `get_user`: each user as they are now, in the groups of `groups`; those in `gone` unknown."""

    def __init__(self) -> None:
        super().__init__()
        self.groups: dict[str, tuple[str, ...]] = {}
        self.gone: set[str] = set()
        self.failing = False
        self.asked: int = 0  # get_user's calls

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        self.asked += 1
        if self.failing:
            raise RuntimeError("the directory is down")
        return None if user_id in self.gone else User(id=user_id, groups=self.groups.get(user_id, ()))


@dataclass
class Staff:
    """Gil views the team through the group `staff`, which no role event changes: only the host knows its members."""

    scheduler: Scheduler
    hooks: Grouped
    setup: SchedulerSession
    team: WorkspaceOut
    room: ResourceOut
    meeting: BookingTypeOut


@pytest.fixture
def staff(db: Database) -> Iterator[Staff]:
    hooks = Grouped()
    scheduler = Scheduler(db, hooks, load_entry_points=False)
    scheduler.hub.ping_every = scheduler.hub.check_every = 60.0
    with scheduler.session("acme", User(id="setup")) as setup:
        team, room = workspace(setup, "Team"), resource(setup, "Room")
        place(setup, team, room)
        viewer = next(role for role in setup.roles.presets() if role.preset == "viewer")
        group = Principal(kind="group", id="staff")
        setup.role_assignments.create(RoleAssignmentIn(role_id=viewer.id, principal=group, workspace_id=team.id))
        hooks.groups["gil"] = ("staff",)
        yield Staff(scheduler, hooks, setup, team, room, booking_type(setup, team, "Meeting"))


async def test_a_user_taken_out_of_the_group_that_lets_them_view_is_told_forbidden(staff: Staff) -> None:
    """Follow-up of the 0.1.0 review: the host takes Gil out of `staff`, which writes nothing to the log. The stream
    asks again as he is now (`get_user`) every `recheck_every`, and ends with `forbidden`, not after `max_age`."""
    staff.scheduler.hub.recheck_every = 0.05
    with staff.scheduler.session("acme", User(id="gil", groups=("staff",))) as gil:
        stream = Watch(gil.stream(staff.team.id).messages())
    try:
        stream.ahead()
        await until(lambda: staff.scheduler.hub.waiting("acme") == 1)
        made = book(staff.setup, staff.meeting, at(9), at(10), staff.room)
        assert booked(await stream.next()) == [made.id]  # rechecked meanwhile: still in the group
        staff.hooks.groups["gil"] = ()
        assert await stream.next() == StreamMessage("forbidden")
        with pytest.raises(StopAsyncIteration):
            await stream.next()
    finally:
        await stream.close()


async def test_a_user_the_host_no_longer_knows_is_told_forbidden(staff: Staff) -> None:
    staff.scheduler.hub.recheck_every = 0.05
    with staff.scheduler.session("acme", User(id="gil", groups=("staff",))) as gil:
        stream = Watch(gil.stream(staff.team.id).messages())
    try:
        staff.hooks.gone.add("gil")
        assert await stream.next() == StreamMessage("forbidden")
    finally:
        await stream.close()


async def test_a_failing_get_user_is_logged_and_asked_again_while_the_stream_goes_on(
    staff: Staff, caplog: pytest.LogCaptureFixture
) -> None:
    """A directory that is down denies nothing: restarting every minute would only load every timeline again. The
    stream logs it and asks again at the next check, which narrows as usual once the directory answers."""
    staff.scheduler.hub.recheck_every = 0.05
    with staff.scheduler.session("acme", User(id="gil", groups=("staff",))) as gil:
        stream = Watch(gil.stream(staff.team.id).messages())
    try:
        staff.hooks.failing = True
        stream.ahead()
        asked = staff.hooks.asked
        await until(lambda: staff.hooks.asked >= asked + 2)
        made = book(staff.setup, staff.meeting, at(9), at(10), staff.room)
        assert booked(await stream.next()) == [made.id]
        assert "the directory is down" in caplog.text
        staff.hooks.failing = False
        staff.hooks.groups["gil"] = ()
        assert await stream.next() == StreamMessage("forbidden")
    finally:
        await stream.close()


def owners_see_private(staff: Staff) -> BookingTypeOut:
    """The group `owners` gets the owner role in the team, which may see private bookings; a private type there."""
    owner = next(role for role in staff.setup.roles.presets() if role.preset == "owner")
    owners = Principal(kind="group", id="owners")
    staff.setup.role_assignments.create(
        RoleAssignmentIn(role_id=owner.id, principal=owners, workspace_id=staff.team.id)
    )
    return booking_type(staff.setup, staff.team, "Sick", privacy="private", private_label="Away")


async def test_a_group_the_host_adds_doesnt_widen_an_open_stream(staff: Staff) -> None:
    """Review of the follow-up: a check only narrows. Gil opened the stream as a member of `staff`; the host now also
    lists him in `owners`, who may see private bookings: the stream goes on as he opened it, and what `owners` may see
    waits for a reconnect, which asks the host as the request's credentials say."""
    sick = owners_see_private(staff)
    staff.scheduler.hub.recheck_every = 0.05
    with staff.scheduler.session("acme", User(id="gil", groups=("staff",))) as gil:
        stream = Watch(gil.stream(staff.team.id).messages())
    try:
        staff.hooks.groups["gil"] = ("owners", "staff")
        stream.ahead()
        asked = staff.hooks.asked
        await until(lambda: staff.hooks.asked >= asked + 2)
        book(staff.setup, sick, at(9), at(10), staff.room)
        message = await stream.next()
        assert [type(op) for op in message.ops] == [LivePrivateOp]
    finally:
        await stream.close()


class Remembered(Grouped):
    """`get_user` as the identity adapter answers it in service mode: from `KnownUsers`, the newest token's groups."""

    def __init__(self, known: KnownUsers) -> None:
        super().__init__()
        self.known = known

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        self.asked += 1
        return self.known.get(tenant_id, user_id)


async def test_a_check_that_narrows_the_groups_has_the_client_load_again(staff: Staff) -> None:
    """Review of the follow-up: the host takes Gil out of `owners` but keeps him in `staff`, so he may still view. The
    page holds what it loaded as an owner (Bob's private booking in full): the check that narrows his groups sends
    `reload`, as a role event does, and only that check."""
    owners_see_private(staff)
    staff.scheduler.hub.recheck_every = 0.05
    staff.hooks.groups["gil"] = ("owners", "staff")
    with staff.scheduler.session("acme", User(id="gil", groups=("owners", "staff"))) as gil:
        stream = Watch(gil.stream(staff.team.id).messages())
    try:
        stream.ahead()
        await until(lambda: staff.scheduler.hub.waiting("acme") == 1)
        staff.hooks.groups["gil"] = ("staff",)
        message = await stream.next()
        assert (message.kind, message.ops) == ("ops", (LiveReloadOp(op="reload", reason="group"),))
        stream.ahead()
        asked = staff.hooks.asked
        await until(lambda: staff.hooks.asked >= asked + 2)  # checks since: nothing more narrows, nothing is sent
        made = book(staff.setup, staff.meeting, at(9), at(10), staff.room)
        assert booked(await stream.next()) == [made.id]
    finally:
        await stream.close()


async def test_a_newer_tokens_groups_dont_widen_an_older_tokens_stream(db: Database) -> None:
    """Service mode: `KnownUsers` answers `get_user` with the newest token's groups. Gil's stream, opened with a token
    of `staff` only, stays so after a newer token of his also names `owners`."""
    known = KnownUsers(db, memory=timedelta(0))
    hooks = Remembered(known)
    scheduler = Scheduler(db, hooks, load_entry_points=False)
    scheduler.hub.ping_every = scheduler.hub.check_every = 60.0
    with scheduler.session("acme", User(id="setup")) as setup:
        team, room = workspace(setup, "Team"), resource(setup, "Room")
        place(setup, team, room)
        viewer = next(role for role in setup.roles.presets() if role.preset == "viewer")
        group = Principal(kind="group", id="staff")
        setup.role_assignments.create(RoleAssignmentIn(role_id=viewer.id, principal=group, workspace_id=team.id))
        staff = Staff(scheduler, hooks, setup, team, room, booking_type(setup, team, "Meeting"))
        sick = owners_see_private(staff)
        issued = datetime.now(UTC) - timedelta(minutes=5)
        narrow = User(id="gil", groups=("staff",))
        known.record("acme", narrow, issued_at=issued)
        scheduler.hub.recheck_every = 0.05
        with scheduler.session("acme", narrow) as gil:
            stream = Watch(gil.stream(team.id).messages())
        try:
            known.record("acme", User(id="gil", groups=("owners", "staff")), issued_at=issued + timedelta(minutes=1))
            assert known.get("acme", "gil") == User(id="gil", groups=("owners", "staff"))
            stream.ahead()
            asked = hooks.asked
            await until(lambda: hooks.asked >= asked + 2)
            book(setup, sick, at(9), at(10), room)
            message = await stream.next()
            assert [type(op) for op in message.ops] == [LivePrivateOp]
        finally:
            await stream.close()


def test_the_checks_spread_over_a_tenth_either_side() -> None:
    """Streams that reconnect together don't all ask the host again at the same moment on the hub's threads."""
    found = [stream_module.jittered(60.0) for _ in range(200)]
    assert all(54.0 <= value <= 66.0 for value in found)
    assert len(set(found)) > 100


class Closing(Decided):
    """`Decided`, but `workspace.view` is refused to the users in `closed`: a rule of the host's own."""

    def __init__(self) -> None:
        super().__init__()
        self.closed: set[str] = set()

    def authorize(self, check: AuthCheck) -> bool:
        return not (check.action == "workspace.view" and check.user.id in self.closed) and super().authorize(check)


async def test_without_get_user_the_host_is_asked_again_as_the_user_opened_it(db: Database, world: World) -> None:
    """A host without `get_user` changes a rule of its own, outside the log: the next check asks its `authorize`
    again, with the user the stream was opened with."""
    hooks = Closing()
    scheduler = Scheduler(db, hooks, load_entry_points=False)
    scheduler.hub.ping_every = scheduler.hub.check_every = 60.0
    scheduler.hub.recheck_every = 0.05
    with scheduler.session("acme", User(id="vera")) as vera:
        stream = Watch(vera.stream(world.team.id).messages())
    try:
        stream.ahead()
        await until(lambda: scheduler.hub.waiting("acme") == 1)
        hooks.closed.add("vera")
        assert await stream.next() == StreamMessage("forbidden")
    finally:
        await stream.close()


def test_streams_ask_again_every_minute_by_default(db: Database) -> None:
    assert Scheduler(db, load_entry_points=False).hub.recheck_every == 60.0
