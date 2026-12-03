"""The stream (M3 spec §6.2, §6.4, §6.5): one user's messages for one workspace's timeline, while the log grows.

A `Hub` per `Scheduler` keeps a feed per tenant with open streams. A feed reads each new event of its tenant once and
keeps the latest ones for its streams. It reads when the database says that a commit in this process grew the log, and
at least every `check_every` seconds, which covers other processes and lost notifications. Each stream catches up from
the log by itself, then follows its feed, and goes back to the log whenever the feed no longer reaches back to it.

A stream holds no database connection while it waits. Its reads and the hook calls that decide what it sends run on
the hub's own small thread pool, so streams don't take the threads that serve the API. Streams run on asyncio: a
stream waits on the event loop that iterates it.
"""

import asyncio
import threading
import time
import uuid
from collections import deque
from collections.abc import AsyncGenerator, Callable, Generator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from datetime import timedelta
from functools import partial
from typing import Literal, TypeVar

from sqlalchemy import select

from ..errors import EventsExpired
from ..schemas import LiveOp
from ..storage import Database
from ..storage.models import Event
from . import events
from .context import Context
from .live import Live, LiveBatch, ViewerState

__all__ = ["DEFAULT_MAX_AGE", "Hub", "LiveStream", "StreamMessage"]

DEFAULT_MAX_AGE = timedelta(minutes=15)
CHECK_EVERY = 5.0  # seconds between a feed's checks for events no commit in this process announced
PING_EVERY = 15.0  # seconds between a stream's pings
KEEP = 1000  # the latest events a feed keeps for its streams; also how many it reads at once
WORKERS = 4  # the hub's threads

T = TypeVar("T")


@dataclass(frozen=True)
class StreamMessage:
    """One message of a stream (M3 spec §6.2): `ops` with its event's seq; `ping` with the last seq the stream looked
    at; or how the stream ends, its last message: `restart` (`reason`: `max_age` or `expired`), `forbidden` or
    `gone`."""

    kind: Literal["ops", "ping", "restart", "forbidden", "gone"]
    seq: int | None = None
    ops: tuple[LiveOp, ...] = ()
    reason: str | None = None


class Hub:
    """The streams of one `Scheduler` (M3 spec §6.4). `max_age`, `ping_every` and `check_every` (seconds) are read as
    streams go, so tests can shorten them."""

    def __init__(self, db: Database, *, max_age: timedelta = DEFAULT_MAX_AGE) -> None:
        self.max_age = max_age
        self.ping_every = PING_EVERY
        self.check_every = CHECK_EVERY
        self._db = db
        self._lock = threading.Lock()
        self._feeds: dict[str, _Feed] = {}
        self._pool: ThreadPoolExecutor | None = None
        self._stop_listening: Callable[[], None] | None = None

    @property
    def tenants(self) -> frozenset[str]:
        """The tenants with open streams."""
        with self._lock:
            return frozenset(self._feeds)

    def waiting(self, tenant_id: str) -> int:
        """How many of the tenant's streams wait for news."""
        with self._lock:
            feed = self._feeds.get(tenant_id)
        return 0 if feed is None else feed.waiting

    def open(self, ctx: Context, workspace_id: uuid.UUID, after: int | None) -> "LiveStream":
        """The user's stream of the workspace, going on after `after` (None: the log's last seq). 404 for a workspace
        that doesn't exist; `workspace.view`."""
        live = Live(ctx)
        viewer = live.open(workspace_id)
        return LiveStream(self, ctx.tenant_id, live, viewer, live.last_seq() if after is None else after)

    def join(self, tenant_id: str, wake: Callable[[], None]) -> "_Feed":
        """A stream joins its tenant's feed; `wake` wakes it from any thread."""
        with self._lock:
            if self._pool is None:
                self._pool = ThreadPoolExecutor(WORKERS, thread_name_prefix="open-scheduler-stream")
            if self._stop_listening is None:
                self._stop_listening = self._db.add_commit_listener(self._committed)
            feed = self._feeds.get(tenant_id)
            if feed is None:
                feed = self._feeds[tenant_id] = _Feed(self._db, tenant_id)
            feed.wakes.add(wake)
            return feed

    def leave(self, feed: "_Feed", wake: Callable[[], None]) -> None:
        """The last stream to leave takes the tenant's feed with it, and the last feed the pool and the listener."""
        with self._lock:
            feed.wakes.discard(wake)
            if feed.wakes or self._feeds.get(feed.tenant_id) is not feed:
                return
            del self._feeds[feed.tenant_id]
            if self._feeds:
                return
            stop, pool = self._stop_listening, self._pool
            self._stop_listening = self._pool = None
        if stop is not None:
            stop()
        if pool is not None:
            pool.shutdown(wait=False)

    def _committed(self, tenant_id: str) -> None:
        """The database's commit listener, in the writer's thread: the tenant's log grew."""
        with self._lock:
            feed = self._feeds.get(tenant_id)
            wakes = list(feed.wakes) if feed is not None else []
        if feed is not None:
            feed.dirty = True
        for wake in wakes:
            wake()

    async def run(self, function: Callable[[], T]) -> T:
        """`function` on the hub's pool (only while a stream is open, which keeps the pool)."""
        with self._lock:
            pool = self._pool
        assert pool is not None, "the hub's pool runs only while a stream is open"
        return await asyncio.get_running_loop().run_in_executor(pool, function)


class _Feed:
    """A tenant's latest events, read once for all its streams: those after `_base` up to `_seq`, oldest first. The
    first stream to follow it sets where it starts; `epoch` grows when the log went back (a restored database)."""

    def __init__(self, db: Database, tenant_id: str) -> None:
        self.tenant_id = tenant_id
        self.wakes: set[Callable[[], None]] = set()  # one per stream; under the hub's lock
        self.dirty = False  # a commit in this process grew the log since the last read
        self.epoch = 0
        self._db = db
        self._lock = threading.Lock()  # the events kept and the counters
        self._reading = threading.Lock()  # one read at a time
        self._checked = float("-inf")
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

    def follow(self, after: int) -> int:
        """A stream that read the log up to `after` follows the feed from there; returns the feed's epoch."""
        with self._lock:
            if self._base is None:
                self._base = self._seq = after
            return self.epoch

    def read(self, check_every: float) -> None:
        """Reads the tenant's new events, once for all its streams: when a commit said the log grew, or when
        `check_every` seconds have passed since the last read. Runs on the hub's pool."""
        with self._reading:
            with self._lock:
                if self._base is None:
                    return
                seq = self._seq
            if not self.dirty and time.monotonic() - self._checked < check_every:
                return
            self.dirty = False  # before the read: a commit while it runs makes the next read look again
            self._checked = time.monotonic()
            with self._db.session(self.tenant_id) as s:
                rows = list(s.scalars(select(Event).where(Event.seq > seq).order_by(Event.seq).limit(KEEP)))
                last = events.position(s, self.tenant_id)[0]
            with self._lock:
                if last < self._seq:  # the log went back: every stream starts again
                    self.epoch += 1
                    self._base = self._seq = last
                    self._rows.clear()
                    return
                self._rows.extend(rows)
                if rows:
                    self._seq = rows[-1].seq
                while len(self._rows) > KEEP:
                    self._base = self._rows.popleft().seq
            if len(rows) == KEEP:
                self.dirty = True  # there's more

    def after(self, seq: int, epoch: int) -> list[Event] | None:
        """The events after `seq`; None when the feed doesn't reach back to it, or started again since `epoch`."""
        with self._lock:
            if self._base is None or seq < self._base or epoch != self.epoch:
                return None
            return [row for row in self._rows if row.seq > seq]


class LiveStream:
    """One user's stream of one workspace (M3 spec §6.2), from `SchedulerSession.stream`: iterate `messages()` on an
    asyncio event loop. `after`: the seq it goes on after."""

    def __init__(self, hub: Hub, tenant_id: str, live: Live, viewer: ViewerState, after: int) -> None:
        self.after = after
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
            next_ping = started + hub.ping_every
            seq, epoch = self.after, None  # epoch: None while the stream catches up from the log
            while True:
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
                with feed.waiter(), suppress(TimeoutError):
                    await asyncio.wait_for(woken.wait(), min(deadline, next_ping, now + hub.check_every) - now)
        finally:
            hub.leave(feed, wake)


def _waker(loop: asyncio.AbstractEventLoop, woken: asyncio.Event) -> Callable[[], None]:
    """Wakes a stream from any thread."""

    def wake() -> None:
        with suppress(RuntimeError):  # its loop has closed: the stream went with it
            loop.call_soon_threadsafe(woken.set)

    return wake
