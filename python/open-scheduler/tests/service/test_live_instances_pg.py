"""Several instances on PostgreSQL (M3 spec §6.4): every commit with events sends `NOTIFY open_scheduler_events` with
its tenant and the log's last seq, after the commit, and each instance's hub listens on a connection of its own,
outside the host's pool, while it has streams. So a stream hears of another instance's writes at once. Without
notifications, the check every few seconds still brings them; a listener whose connection drops connects again, then
has its feeds look for what it missed meanwhile."""

import asyncio
import inspect
import json
import threading
import time
import uuid
from collections.abc import AsyncGenerator, Callable, Iterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from typing import Any

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.pool import QueuePool

from open_scheduler.hooks import User
from open_scheduler.plugins import EventKind, hookimpl
from open_scheduler.schemas import (
    BookingIn,
    BookingTypeOut,
    LiveBookingOp,
    LivePluginOp,
    Principal,
    ResourceOut,
    RoleAssignmentIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler
from open_scheduler.service.stream import LISTENER_NAME, Hub, StreamMessage
from open_scheduler.storage import Database

from .build import alloc, at, book, booking_type, place, resource, workspace
from .rules import Decided

pytestmark = pytest.mark.anyio
SOON = 2.0  # seconds: another instance's write reaches a stream at once
WAIT = 10.0  # seconds: a stream that hangs fails its test instead of blocking the run


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def listeners(db: Database) -> list[int]:
    """The backends that listen for events in this database, by process id."""
    with db.engine.connect() as connection:
        found = text("SELECT pid FROM pg_stat_activity WHERE application_name = :name AND datname = current_database()")
        return list(connection.execute(found, {"name": LISTENER_NAME}).scalars())


PLAN, SECRET = uuid.UUID(int=1), uuid.UUID(int=2)


class Plans:
    """A plugin with an event kind of its own (M12 spec §4.7): nobody may hear of `SECRET`."""

    OPEN_SCHEDULER_NAME = "plans"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def event_kinds(self) -> list[EventKind]:
        return [EventKind("plans.changed", lambda read, user, permissions, subject, data: subject != SECRET)]


@pytest.fixture
def here(db: Database) -> Iterator[Scheduler]:
    """The instance whose streams the tests read. Its check waits a minute, so it hears of other instances' writes
    through notifications only, unless a test shortens it. A test ends once its listener is gone."""
    if db.dialect_name != "postgresql":
        pytest.skip("instances share a PostgreSQL database")
    scheduler = Scheduler(db, Decided(), plugins=[Plans()], load_entry_points=False)
    scheduler.hub.check_every = scheduler.hub.ping_every = 60.0
    yield scheduler
    deadline = time.monotonic() + WAIT
    while listeners(db):
        assert time.monotonic() < deadline, "a listener outlived its streams"
        time.sleep(0.01)


@pytest.fixture
def there(db: Database, here: Scheduler) -> Iterator[Scheduler]:
    """Another instance on the same database, with an engine and a hub of its own."""
    other = Database(db.engine.url)
    yield Scheduler(other, plugins=[Plans()], load_entry_points=False)
    other.engine.dispose()


@dataclass
class World:
    team: WorkspaceOut
    room: ResourceOut
    meeting: BookingTypeOut


@pytest.fixture
def world(there: Scheduler) -> World:
    with there.session("acme", User(id="setup")) as setup:
        team = workspace(setup, "Team")
        room = resource(setup, "Room")
        place(setup, team, room)
        viewer = next(role for role in setup.roles.presets() if role.preset == "viewer")
        principal = Principal(kind="user", id="vera")
        setup.role_assignments.create(RoleAssignmentIn(role_id=viewer.id, principal=principal, workspace_id=team.id))
        return World(team, room, booking_type(setup, team, "Meeting"))


@asynccontextmanager
async def watching(scheduler: Scheduler, world: World) -> AsyncGenerator[asyncio.Task[StreamMessage]]:
    """Vera's stream of the team on `scheduler`, from now: its first message, in a task, once the stream waits."""
    with scheduler.session("acme", User(id="vera")) as vera:
        messages = vera.stream(world.team.id).messages()

    async def first() -> StreamMessage:
        return await anext(messages)

    pending = asyncio.create_task(first())
    try:
        await until(lambda: scheduler.hub.waiting("acme") == 1)
        yield pending
    finally:
        pending.cancel()
        with suppress(asyncio.CancelledError, StopAsyncIteration):
            await pending
        await messages.aclose()


@pytest.fixture
async def stream(here: Scheduler, world: World) -> AsyncGenerator[asyncio.Task[StreamMessage]]:
    async with watching(here, world) as first:
        yield first


async def until(condition: Callable[[], bool]) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + WAIT
    while not condition():
        assert loop.time() < deadline, f"never got there: {inspect.getsource(condition).strip()}"
        await asyncio.sleep(0.005)


def write(there: Scheduler, world: World) -> uuid.UUID:
    with there.session("acme", User(id="setup")) as setup:
        return book(setup, world.meeting, at(9), at(10), world.room).id


def booked(message: StreamMessage) -> list[uuid.UUID]:
    return [op.booking.id for op in message.ops if isinstance(op, LiveBookingOp)]


async def test_a_stream_hears_of_another_instances_write_at_once(
    db: Database, here: Scheduler, there: Scheduler, world: World, stream: asyncio.Task[StreamMessage]
) -> None:
    await until(lambda: here.hub.listening)
    assert len(listeners(db)) == 1
    pool = db.engine.pool
    if isinstance(pool, QueuePool):
        # The listener's connection isn't one of the host's: the host's pool empties while it listens. Not at once:
        # the look the listener asked for as it started reads with one of them a moment.
        await until(lambda: pool.checkedout() == 0)
        assert here.hub.listening
    made = write(there, world)
    assert booked(await asyncio.wait_for(stream, SOON)) == [made]


async def test_a_plugins_event_reaches_another_instances_streams(
    here: Scheduler, there: Scheduler, world: World, stream: asyncio.Task[StreamMessage]
) -> None:
    """As it happens, and only what the viewer may hear of."""
    await until(lambda: here.hub.listening)

    def announce() -> None:
        with there.session("acme", User(id="setup")) as s, s.write():
            s.announce("plans.changed", world.team.id, SECRET, {})
            s.announce("plans.changed", world.team.id, PLAN, {"revision": 2})

    await asyncio.to_thread(announce)
    message = await asyncio.wait_for(stream, SOON)
    assert message.ops == (LivePluginOp(op="plugin", type="plans.changed", subject_id=PLAN, data={"revision": 2}),)


async def test_without_notifications_the_check_still_brings_them(
    db: Database, here: Scheduler, there: Scheduler, world: World
) -> None:
    here.hub.listen = False
    here.hub.check_every = 0.1
    async with watching(here, world) as first:
        made = write(there, world)
        assert booked(await asyncio.wait_for(first, WAIT)) == [made]
        assert (here.hub.listening, listeners(db)) == (False, [])  # the check brought it: nobody listens


async def test_without_psycopg_the_hub_says_so_and_streams_rely_on_the_check(
    db: Database,
    here: Scheduler,
    there: Scheduler,
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Hearing of other instances' commits needs psycopg 3's notifications: with another driver, the hub says so once,
    and its streams find other instances' writes at their checks."""
    monkeypatch.setattr(db.engine.dialect, "driver", "pg8000")
    here.hub.check_every = 0.1
    async with watching(here, world) as first:
        made = write(there, world)
        assert booked(await asyncio.wait_for(first, WAIT)) == [made]
        assert (here.hub.listening, listeners(db)) == (False, [])
    async with watching(here, world):
        pass
    assert caplog.text.count("hearing of them needs psycopg") == 1


async def test_a_listener_whose_connection_drops_connects_again_and_looks(
    db: Database, here: Scheduler, there: Scheduler, world: World, stream: asyncio.Task[StreamMessage]
) -> None:
    await until(lambda: here.hub.listening)
    (pid,) = listeners(db)
    with db.engine.connect() as connection:
        assert connection.execute(text("SELECT pg_terminate_backend(:pid)"), {"pid": pid}).scalar() is True
    await until(lambda: not here.hub.listening)
    made = write(there, world)  # nobody hears its notification: the listener looks once it listens again
    assert booked(await asyncio.wait_for(stream, WAIT)) == [made]
    await until(lambda: here.hub.listening and pid not in listeners(db))
    assert len(listeners(db)) == 1


async def test_the_hub_listens_only_once_its_feeds_were_told_to_look(
    here: Scheduler, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Whoever waits for `listening` before writing finds the look asked for already: asked for later, while a feed
    reads, it would make the feed read again."""
    entered, release = threading.Event(), threading.Event()
    look = Hub._look_everywhere

    def held(hub: Hub) -> None:  # the listener's thread waits as it asks the feeds to look
        entered.set()
        release.wait(WAIT)
        look(hub)

    monkeypatch.setattr(Hub, "_look_everywhere", held)
    async with watching(here, world):
        try:
            await until(entered.is_set)
            assert not here.hub.listening
        finally:
            release.set()
        await until(lambda: here.hub.listening)


async def test_the_last_stream_takes_the_listener_with_it(
    db: Database, here: Scheduler, world: World, stream: asyncio.Task[StreamMessage]
) -> None:
    await until(lambda: here.hub.listening)
    stream.cancel()
    with suppress(asyncio.CancelledError):
        await stream
    assert (here.hub.tenants, here.hub.listening) == (frozenset(), False)
    await until(lambda: listeners(db) == [])


def test_each_commit_with_events_notifies_once(db: Database) -> None:
    """The writer sends its tenant and the log's last seq after the commit; a dry run, which appends no event, sends
    nothing."""
    if db.dialect_name != "postgresql":
        pytest.skip("NOTIFY is PostgreSQL's")
    psycopg = pytest.importorskip("psycopg")
    tenant = f"notify-{uuid.uuid4().hex[:8]}"  # other writers' notifications don't count
    cargs, cparams = db.engine.dialect.create_connect_args(db.engine.url)
    with psycopg.connect(*cargs, **cparams, autocommit=True) as listener:
        listener.execute("LISTEN open_scheduler_events")

        def heard() -> list[dict[str, Any]]:
            notes = [json.loads(note.payload) for note in listener.notifies(timeout=0.5)]
            return [note for note in notes if note["tenant"] == tenant]

        with Scheduler(db, load_entry_points=False).session(tenant, User(id="setup")) as setup:
            team = workspace(setup, "Team")
            room = resource(setup, "Room")  # a resource type, then the resource
            place(setup, team, room)
            meeting = booking_type(setup, team, "Meeting")
            assert heard() == [{"tenant": tenant, "seq": seq} for seq in range(1, 6)]
            draft = BookingIn(booking_type_id=meeting.id, start=at(9), end=at(10), resources=[alloc(room)])
            setup.bookings.create(draft, dry_run=True)
            assert heard() == []


async def test_a_notice_the_listener_cant_read_is_skipped(
    db: Database, here: Scheduler, there: Scheduler, world: World, stream: asyncio.Task[StreamMessage]
) -> None:
    """Anyone with access to the database can notify on the channel: what isn't a notice of new events (another
    version's, say) is skipped, and the listener goes on listening on the same connection."""
    await until(lambda: here.hub.listening)
    (listening,) = listeners(db)
    with db.engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        for payload in ("acme", "", "{}", '{"tenant": "acme", "seq": "x"}', '{"tenant": 1, "seq": 1}', "[1]", "\x7f"):
            connection.execute(text("SELECT pg_notify('open_scheduler_events', :payload)"), {"payload": payload})
    made = write(there, world)
    assert booked(await asyncio.wait_for(stream, SOON)) == [made]
    assert listeners(db) == [listening]


def test_a_write_succeeds_when_its_notification_fails(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    """The write has committed when the writer announces it: a connection lost then is logged, never raised (the
    client would write again), and the check covers the lost notification."""
    if db.dialect_name != "postgresql":
        pytest.skip("NOTIFY is PostgreSQL's")
    name = f"cut-{uuid.uuid4().hex[:8]}"
    engine = create_engine(db.engine.url, connect_args={"application_name": name})

    def alive() -> int:
        with db.engine.connect() as connection:  # a new transaction: a fresh look at pg_stat_activity
            found = text("SELECT count(*) FROM pg_stat_activity WHERE application_name = :name")
            return connection.execute(found, {"name": name}).scalar_one()

    def cut(tenant_id: str, last_seq: int) -> None:  # after the commit, before the notice: the writer's connection dies
        with db.engine.connect() as connection:
            end = text("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = :name")
            connection.execute(end, {"name": name})
        deadline = time.monotonic() + WAIT
        while alive():
            assert time.monotonic() < deadline, "the connection outlived its end"
            time.sleep(0.01)

    other = Database(engine)
    other.add_commit_listener(cut)
    try:
        with Scheduler(other, load_entry_points=False).session("acme", User(id="setup")) as setup:
            made = workspace(setup, "Team")
        with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as setup:
            assert setup.workspaces.get(made.id).name == "Team"
        assert "could not announce" in caplog.text
    finally:
        engine.dispose()
