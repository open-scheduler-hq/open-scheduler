"""The stream (M3 spec §6.2, §6.4, §6.5): one user's messages for one workspace's timeline, while the log grows.

A `Hub` per `Scheduler` keeps a feed per tenant with open streams. A feed reads each new event of its tenant once and
keeps the latest ones for its streams. It reads when it hears of a commit that took the log past what it has read, and
at least every `check_every` seconds, which covers lost notifications. It hears of commits in this process from the
database, and on PostgreSQL of every instance's commits, its own included, from the hub's listener: a thread that runs
while the hub has streams and listens (`LISTEN open_scheduler_events`) on a connection of its own. Each stream catches
up from the log by itself, then follows its feed, and goes back to the log whenever the feed no longer reaches back to
it.

About every `recheck_every` seconds (a tenth either side, so streams opened together don't ask together) a stream
asks again whether its user may view the workspace (`Live.recheck`), in the groups the host's `get_user` still lists:
a group's members, say, change outside the log. A user who may not any more gets `forbidden`.

A stream holds no database connection while it waits. Its reads and the hook calls that decide what it sends run on
the hub's own small thread pool, so streams don't take the threads that serve the API. Streams run on asyncio: a
stream waits on the event loop that iterates it.
"""

import asyncio
import logging
import random
import threading
import time
import uuid
from collections import deque
from collections.abc import AsyncGenerator, Callable, Generator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import TYPE_CHECKING, Any, Final, Literal, TypeVar, cast

from sqlalchemy import Engine, select

from ..errors import EventsExpired, ServiceUnavailable
from ..schemas import LiveOp
from ..storage import Database
from ..storage.db import EVENTS_CHANNEL, read_notice
from ..storage.models import Event
from . import events
from .context import Context
from .live import Live, LiveBatch, ViewerState

if TYPE_CHECKING:
    import psycopg

__all__ = ["DEFAULT_MAX_AGE", "LISTENER_NAME", "Hub", "LiveStream", "StreamMessage", "jittered"]

DEFAULT_MAX_AGE = timedelta(minutes=15)
CHECK_EVERY = 5.0  # seconds between a feed's checks for events no commit in this process announced
PING_EVERY = 15.0  # seconds between a stream's pings
RECHECK_EVERY = 60.0  # seconds between a stream's checks of whether its user may still view the workspace
KEEP = 1000  # the latest events a feed keeps for its streams; also how many it reads at once
WORKERS = 4  # the hub's threads
LISTENER_NAME: Final = "open-scheduler-events"  # the listener connection's application_name (pg_stat_activity)
LISTEN_POLL = 0.5  # seconds: how soon a stopped listener lets go of its connection
RECONNECT_AFTER = (0.2, 1.0, 5.0)  # seconds before each attempt in a row to listen again; the last one repeats

T = TypeVar("T")
_log = logging.getLogger(__name__)


@dataclass(frozen=True)
class StreamMessage:
    """One message of a stream (M3 spec §6.2): `ops` with its event's seq; `ping` with the last seq the stream looked
    at; or how the stream ends, its last message: `restart` (`reason`: `max_age`, also when the caller's credentials
    expire; `expired`; `error` for an event it couldn't look at; `closing` when the hub closes, M6 spec §2.8),
    `forbidden` or `gone`."""

    kind: Literal["ops", "ping", "restart", "forbidden", "gone"]
    seq: int | None = None
    ops: tuple[LiveOp, ...] = ()
    reason: str | None = None


class Hub:
    """The streams of one `Scheduler` (M3 spec §6.4). `max_age`, `ping_every`, `check_every` and `recheck_every`
    (seconds) are read as streams go, so tests can shorten them. `listen`: on PostgreSQL, hear of other instances'
    commits at once (it needs the psycopg driver; without it, streams find them at the next check)."""

    def __init__(self, db: Database, *, max_age: timedelta = DEFAULT_MAX_AGE) -> None:
        self.max_age = max_age
        self.ping_every = PING_EVERY
        self.check_every = CHECK_EVERY
        self.recheck_every = RECHECK_EVERY
        self.listen = True
        self._db = db
        self._lock = threading.Lock()
        self._feeds: dict[str, _Feed] = {}
        self._pool: ThreadPoolExecutor | None = None
        self._unsubscribe: Callable[[], None] | None = None  # from the database's commits
        self._listener: _Listener | None = None
        self._warned = False
        self._closed = False

    @property
    def tenants(self) -> frozenset[str]:
        """The tenants with open streams."""
        with self._lock:
            return frozenset(self._feeds)

    @property
    def listening(self) -> bool:
        """Whether the hub hears of other instances' commits now (it listens only while it has streams). By then its
        feeds have been told to look for what was committed before it listened."""
        with self._lock:
            listener = self._listener
        return listener is not None and listener.listening

    @property
    def closed(self) -> bool:
        """Whether `close()` was called: the hub opens no more streams."""
        with self._lock:
            return self._closed

    def close(self) -> None:
        """Ends every open stream with `restart` (`reason`: `closing`), so that their clients reconnect to another
        instance at once, and opens no more (`ServiceUnavailable`, 503): for a process that shuts down (M6 spec §2.8).
        Calling it again does nothing more."""
        with self._lock:
            self._closed = True
            feeds = list(self._feeds.values())
        self._wake(feeds)

    def waiting(self, tenant_id: str) -> int:
        """How many of the tenant's streams wait for news."""
        with self._lock:
            feed = self._feeds.get(tenant_id)
        return 0 if feed is None else feed.waiting

    def open(
        self, ctx: Context, workspace_id: uuid.UUID, after: int | None, until: datetime | None = None
    ) -> "LiveStream":
        """The user's stream of the workspace, going on after `after` (None: the log's last seq), and ending by
        `until` (aware; None: at `max_age`). 503 on a closed hub; 404 for a workspace that doesn't exist;
        `workspace.view`."""
        if until is not None and until.utcoffset() is None:
            raise ValueError(f"until must be an aware datetime, not {until!r}")
        if self.closed:
            raise ServiceUnavailable("the hub is closed: this process opens no more streams")
        live = Live(ctx)
        viewer = live.open(workspace_id)
        return LiveStream(self, ctx.tenant_id, live, viewer, live.last_seq() if after is None else after, until)

    def join(self, tenant_id: str, wake: Callable[[], None]) -> "_Feed":
        """A stream joins its tenant's feed; `wake` wakes it from any thread."""
        with self._lock:
            if self._pool is None:
                self._pool = ThreadPoolExecutor(WORKERS, thread_name_prefix="open-scheduler-stream")
            if self._unsubscribe is None:
                self._unsubscribe = self._db.add_commit_listener(self._committed)
            if self._listener is None and self.listen and self._can_listen():
                self._listener = _Listener(self._db.engine, self._committed, self._look_everywhere)
            feed = self._feeds.get(tenant_id)
            if feed is None:
                feed = self._feeds[tenant_id] = _Feed(self._db, tenant_id)
            feed.wakes.add(wake)
            return feed

    def leave(self, feed: "_Feed", wake: Callable[[], None]) -> None:
        """The last stream to leave takes the tenant's feed with it, and the last feed the pool and the listeners."""
        with self._lock:
            feed.wakes.discard(wake)
            if feed.wakes or self._feeds.get(feed.tenant_id) is not feed:
                return
            del self._feeds[feed.tenant_id]
            if self._feeds:
                return
            unsubscribe, listener, pool = self._unsubscribe, self._listener, self._pool
            self._unsubscribe = self._listener = self._pool = None
        if unsubscribe is not None:
            unsubscribe()
        if listener is not None:
            listener.stop()
        if pool is not None:
            pool.shutdown(wait=False)

    def _can_listen(self) -> bool:
        if self._db.dialect_name != "postgresql":
            return False
        if self._db.engine.dialect.driver == "psycopg":
            return True
        if not self._warned:
            self._warned = True
            _log.warning("streams find other instances' writes at their checks: hearing of them needs psycopg")
        return False

    def _committed(self, tenant_id: str, last_seq: int) -> None:
        """A commit took the tenant's log to `last_seq`: from the database (in the writer's thread) or the listener (in
        its own)."""
        with self._lock:
            feed = self._feeds.get(tenant_id)
        if feed is not None:
            feed.hear(last_seq)
            self._wake([feed])

    def _look_everywhere(self) -> None:
        """The listener listens (again): the notifications sent before it did are lost, so every feed reads."""
        with self._lock:
            feeds = list(self._feeds.values())
        for feed in feeds:
            feed.look()
        self._wake(feeds)

    def _wake(self, feeds: list["_Feed"]) -> None:
        with self._lock:
            wakes = [wake for feed in feeds for wake in feed.wakes]
        for wake in wakes:
            wake()

    async def run(self, function: Callable[[], T]) -> T:
        """`function` on the hub's pool (only while a stream is open, which keeps the pool)."""
        with self._lock:
            pool = self._pool
        assert pool is not None, "the hub's pool runs only while a stream is open"
        return await asyncio.get_running_loop().run_in_executor(pool, function)


class _Listener:
    """Hears of other instances' commits (M3 spec §6.4): a thread that listens on a connection of its own, made by a
    copy of the engine's pool (`Pool.recreate()`: connected the way the host's connections are, outside its pool). It
    calls `heard(tenant_id, last_seq)` for each notice, skipping payloads that aren't one, and `on_listening()` each
    time it starts listening: the first time, and again after its connection dropped."""

    def __init__(self, engine: Engine, heard: Callable[[str, int], None], on_listening: Callable[[], None]) -> None:
        self.listening = False
        self._engine = engine
        self._heard = heard
        self._on_listening = on_listening
        self._stop = threading.Event()
        threading.Thread(target=self._run, name="open-scheduler-listener", daemon=True).start()

    def stop(self) -> None:
        """Ends the listener: it lets go of its connection within `LISTEN_POLL` seconds."""
        self._stop.set()

    def _run(self) -> None:
        failures = 0  # attempts in a row that failed
        while not self._stop.is_set():
            pool = self._engine.pool.recreate()
            try:
                record = pool.connect()
                try:
                    connection = cast("psycopg.Connection[Any]", record.driver_connection)
                    connection.autocommit = True
                    connection.execute(f"SET application_name TO '{LISTENER_NAME}'")
                    connection.execute(f"LISTEN {EVENTS_CHANNEL}")
                    failures = 0
                    self._on_listening()  # before it says it listens: whoever waits for that finds the look asked for
                    self.listening = True
                    while not self._stop.is_set():
                        for note in connection.notifies(timeout=LISTEN_POLL):
                            notice = read_notice(note.payload)
                            if notice is None:
                                _log.debug("skipped a notice that tells of no new events: %.80r", note.payload)
                            else:
                                self._heard(*notice)
                finally:
                    self.listening = False
                    record.invalidate()
            except Exception:
                if self._stop.is_set():
                    break
                level = logging.WARNING if failures == 0 else logging.DEBUG
                _log.log(level, "listening for other instances' commits failed: trying again", exc_info=True)
                failures += 1
            finally:
                pool.dispose()
            if failures:
                self._stop.wait(RECONNECT_AFTER[min(failures, len(RECONNECT_AFTER)) - 1])


class _Feed:
    """A tenant's latest events, read once for all its streams: those after `_base` up to `_seq`, oldest first. The
    first stream to follow it sets where it starts; `epoch` grows when the log went back (a restored database)."""

    def __init__(self, db: Database, tenant_id: str) -> None:
        self.tenant_id = tenant_id
        self.wakes: set[Callable[[], None]] = set()  # one per stream; under the hub's lock
        self.epoch = 0
        self._db = db
        self._lock = threading.Lock()  # the events kept and the counters
        self._reading = threading.Lock()  # one read at a time
        self._checked = float("-inf")  # when the last read began
        self._news = 0  # the highest seq heard of since the last read began; 0: none
        self._base: int | None = None
        self._seq = 0
        self._rows: deque[Event] = deque()
        self._waiting = 0

    @property
    def waiting(self) -> int:
        with self._lock:
            return self._waiting

    @contextmanager
    def waiter(self) -> Generator[None]:
        with self._lock:
            self._waiting += 1
        try:
            yield
        finally:
            with self._lock:
                self._waiting -= 1

    def hear(self, last_seq: int) -> None:
        """A commit took the log to `last_seq`: the next read looks, unless the feed has read that far by then."""
        with self._lock:
            self._news = max(self._news, last_seq)

    def look(self) -> None:
        """Notices may have been lost: the next read looks, whatever the feed heard."""
        with self._lock:
            self._checked = float("-inf")

    def follow(self, after: int) -> int:
        """A stream that read the log up to `after` follows the feed from there; returns the feed's epoch."""
        with self._lock:
            if self._base is None:
                self._base = self._seq = after
            return self.epoch

    def read(self, check_every: float) -> None:
        """Reads the tenant's new events, once for all its streams: when the feed heard of a seq past what it has read,
        was told to look, or `check_every` seconds have passed since the last read. Runs on the hub's pool. A read
        covers what the feed heard before it began; what it hears while the read runs makes the next read look, unless
        the read found that far."""
        with self._reading:
            with self._lock:
                if self._base is None:
                    return
                seq = self._seq
                if self._news <= seq and time.monotonic() - self._checked < check_every:
                    return
                self._news = 0
                self._checked = time.monotonic()
            with self._db.session(self.tenant_id) as s:
                rows = list(s.scalars(select(Event).where(Event.seq > seq).order_by(Event.seq).limit(KEEP)))
                last = events.position(s, self.tenant_id)[0]
            with self._lock:
                if last < self._seq:  # the log went back: every stream starts again
                    self.epoch += 1
                    self._base = self._seq = last
                    self._rows.clear()
                else:
                    self._rows.extend(rows)
                    if rows:
                        self._seq = rows[-1].seq
                    while len(self._rows) > KEEP:
                        self._base = self._rows.popleft().seq
                self._news = max(self._news, last)  # a log past the rows read (more than KEEP, a commit since) is news
                if self._news <= self._seq:
                    self._news = 0

    def after(self, seq: int, epoch: int) -> list[Event] | None:
        """The events after `seq`; None when the feed doesn't reach back to it, or started again since `epoch`."""
        with self._lock:
            if self._base is None or seq < self._base or epoch != self.epoch:
                return None
            return [row for row in self._rows if row.seq > seq]


class LiveStream:
    """One user's stream of one workspace (M3 spec §6.2), from `SchedulerSession.stream`: iterate `messages()` on an
    asyncio event loop. `after`: the seq it goes on after; `until`: when it ends at the latest, besides the hub's
    `max_age` (M6 spec §2.8)."""

    def __init__(
        self, hub: Hub, tenant_id: str, live: Live, viewer: ViewerState, after: int, until: datetime | None = None
    ) -> None:
        self.after = after
        self.until = until
        self._hub = hub
        self._tenant_id = tenant_id
        self._live = live
        self._viewer = viewer

    async def messages(self) -> AsyncGenerator[StreamMessage]:
        """The messages, up to the one that ends the stream. Closing the iterator (the client went away) ends it
        too."""
        hub = self._hub
        loop = asyncio.get_running_loop()
        woken = asyncio.Event()
        wake = _waker(loop, woken)
        feed = hub.join(self._tenant_id, wake)
        try:
            started = loop.time()
            deadline = started + hub.max_age.total_seconds()
            if self.until is not None:  # the caller's credentials expire first: end then (`max_age`: reload, reconnect)
                deadline = min(deadline, started + (self.until - datetime.now(UTC)).total_seconds())
            next_ping = started + hub.ping_every
            next_check = started + jittered(hub.recheck_every)
            seq, epoch = self.after, None  # epoch: None while the stream catches up from the log
            while True:
                if hub.closed:  # checked after each wait too: the close wakes every stream
                    yield StreamMessage("restart", reason="closing")
                    return
                if loop.time() >= next_check:  # before the events: those after it look as the user is now
                    checked = await hub.run(partial(self._live.recheck, self._viewer))
                    if checked == "restart":
                        yield StreamMessage("restart", reason="error")
                        return
                    if isinstance(checked, str):
                        yield StreamMessage(checked)
                        return
                    if checked:  # fewer groups: the client loads again, as the narrower user
                        yield StreamMessage("ops", seq, tuple(checked))
                    next_check = loop.time() + jittered(hub.recheck_every)
                woken.clear()  # before reading: news while it reads cuts the wait short
                if epoch is None:
                    try:
                        batch = await hub.run(partial(self._live.changes, self._viewer, seq))
                    except EventsExpired:
                        yield StreamMessage("restart", reason="expired")
                        return
                    if batch.last_seq == seq:  # the log's end: follow the feed from here
                        epoch = feed.follow(seq)
                else:
                    await hub.run(partial(feed.read, hub.check_every))
                    rows = feed.after(seq, epoch)
                    if rows is None:  # the feed doesn't reach back to the stream: catch up from the log
                        epoch = None
                        continue
                    look = partial(self._live.look_at, self._viewer, rows, seq)
                    batch = await hub.run(look) if rows else LiveBatch([], seq)
                for at, change in batch.items:
                    if change == "restart":
                        yield StreamMessage("restart", reason="error")
                        return
                    if isinstance(change, str):
                        yield StreamMessage(change)
                        return
                    yield StreamMessage("ops", at, tuple(change))
                moved, seq = batch.last_seq != seq, batch.last_seq
                now = loop.time()
                if now >= deadline:
                    yield StreamMessage("restart", reason="max_age")
                    return
                if now >= next_ping:
                    yield StreamMessage("ping", seq)
                    next_ping = now + hub.ping_every
                if moved:
                    continue  # there may be more
                # in this task, not wait_for's: on Python 3.11 a cancellation that came with the news lost to it
                with feed.waiter(), suppress(TimeoutError):
                    async with asyncio.timeout_at(min(deadline, next_ping, next_check, now + hub.check_every)):
                        await woken.wait()
        finally:
            hub.leave(feed, wake)


def jittered(every: float) -> float:
    """`every` seconds, a tenth more or less at random: when a stream asks next whether its user may still view the
    workspace, so streams that reconnected together don't all ask the host at once on the hub's threads."""
    return every * random.uniform(0.9, 1.1)


def _waker(loop: asyncio.AbstractEventLoop, woken: asyncio.Event) -> Callable[[], None]:
    """Wakes a stream from any thread."""

    def wake() -> None:
        with suppress(RuntimeError):  # its loop has closed: the stream went with it
            loop.call_soon_threadsafe(woken.set)

    return wake
