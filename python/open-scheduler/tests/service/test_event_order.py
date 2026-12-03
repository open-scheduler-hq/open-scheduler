"""The log's order under concurrent writers (M3 spec §5.1, plan Review Focus 1): writers in one tenant get seqs 1 to N
with no gaps, and a reader polling `seq > last` never sees a gap, so it never misses an event or sees a seq below one
it has already seen. Each write sleeps between taking the counter and committing, so they queue on it."""

import random
import threading
import time
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from sqlalchemy import event, select

from open_scheduler.hooks import User
from open_scheduler.plugins import Plugins
from open_scheduler.service import events
from open_scheduler.service.context import Context
from open_scheduler.storage import Database, OSSession
from open_scheduler.storage.models import Event

from .test_event_log import Thing

WRITERS, WRITES = 6, 8


@pytest.fixture
def slow_commits() -> Iterator[None]:
    """Every commit waits a little after the counter statement, holding the counter's row."""

    def pause(session: OSSession) -> None:
        time.sleep(random.uniform(0, 0.01))

    event.listen(OSSession, "before_commit", pause)
    yield
    event.remove(OSSession, "before_commit", pause)


def test_concurrent_writers_get_gapless_seqs_in_commit_order(db: Database, slow_commits: None) -> None:
    errors: list[BaseException] = []
    done = threading.Event()
    seen: list[list[int]] = []

    def writer(n: int) -> None:
        try:
            ctx = Context(db, "a", User(id=f"user{n}"), None, Plugins((), load_entry_points=False), _now)
            for i in range(WRITES):
                with ctx.write() as s:
                    for k in range(1 + (n + i) % 3):
                        events.created(s, "workspace", Thing(id=uuid.uuid4(), name=f"{n}-{i}-{k}"), workspace_id=None)
        except BaseException as error:  # noqa: BLE001 — reported below
            errors.append(error)

    def reader() -> None:
        last = 0
        while True:
            finished = done.is_set()
            with db.session("a") as s:
                batch = list(s.scalars(select(Event.seq).where(Event.seq > last).order_by(Event.seq)))
            if batch:
                seen.append(batch)
                last = batch[-1]
            if finished:
                return
            time.sleep(0.001)

    watching = threading.Thread(target=reader)
    watching.start()
    threads = [threading.Thread(target=writer, args=(n,)) for n in range(WRITERS)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    done.set()
    watching.join()
    assert errors == []
    total = sum(1 + (n + i) % 3 for n in range(WRITERS) for i in range(WRITES))
    flat = [seq for batch in seen for seq in batch]
    assert flat == list(range(1, total + 1))  # every batch went on from the last, with no gap
    with db.session("a") as s:
        assert list(s.scalars(select(Event.seq).order_by(Event.seq))) == list(range(1, total + 1))


def _now() -> datetime:
    return datetime.now(UTC)
