"""Several instances on PostgreSQL (M3 spec §6.4): every commit with events sends `NOTIFY open_scheduler_events` with
its tenant, after the commit, and each instance's hub listens on a connection of its own, outside the host's pool,
while it has streams. So a stream hears of another instance's writes at once. Without notifications, the check every
few seconds still brings them; a listener whose connection drops connects again, then has its feeds look for what it
missed meanwhile."""

import asyncio
import inspect
import time
import uuid
from collections.abc import AsyncGenerator, Callable, Iterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.pool import QueuePool

from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingIn,
    BookingTypeOut,
    LiveBookingOp,
    Principal,
    ResourceOut,
    RoleAssignmentIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler
from open_scheduler.service.stream import LISTENER_NAME, StreamMessage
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


@pytest.fixture
def here(db: Database) -> Iterator[Scheduler]:
    """The instance whose streams the tests read. Its check waits a minute, so it hears of other instances' writes
    through notifications only, unless a test shortens it. A test ends once its listener is gone."""
    if db.dialect_name != "postgresql":
        pytest.skip("instances share a PostgreSQL database")
    scheduler = Scheduler(db, Decided(), load_entry_points=False)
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
    yield Scheduler(other, load_entry_points=False)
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
    if isinstance(db.engine.pool, QueuePool):
        assert db.engine.pool.checkedout() == 0  # the listener's connection isn't one of the host's
    made = write(there, world)
    assert booked(await asyncio.wait_for(stream, SOON)) == [made]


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
    """The writer sends its tenant after the commit; a dry run, which appends no event, sends nothing."""
    if db.dialect_name != "postgresql":
        pytest.skip("NOTIFY is PostgreSQL's")
    psycopg = pytest.importorskip("psycopg")
    tenant = f"notify-{uuid.uuid4().hex[:8]}"  # other writers' notifications don't count
    cargs, cparams = db.engine.dialect.create_connect_args(db.engine.url)
    with psycopg.connect(*cargs, **cparams, autocommit=True) as listener:
        listener.execute("LISTEN open_scheduler_events")

        def heard() -> list[str]:
            return [note.payload for note in listener.notifies(timeout=0.5) if note.payload == tenant]

        with Scheduler(db, load_entry_points=False).session(tenant, User(id="setup")) as setup:
            team = workspace(setup, "Team")
            room = resource(setup, "Room")  # a resource type, then the resource
            place(setup, team, room)
            meeting = booking_type(setup, team, "Meeting")
            assert heard() == [tenant] * 5
            draft = BookingIn(booking_type_id=meeting.id, start=at(9), end=at(10), resources=[alloc(room)])
            setup.bookings.create(draft, dry_run=True)
            assert heard() == []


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

    def cut(tenant_id: str) -> None:  # after the commit, before the notification: the writer's connection dies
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
