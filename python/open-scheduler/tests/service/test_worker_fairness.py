"""One tenant's webhooks can't starve another's (M3 spec §7.2): the worker claims the due jobs of the tenant with the
fewest running first, taking turns between tenants, and one tenant's deliveries hold at most half of a worker's threads,
so receivers that never answer leave threads for everyone else."""

import socket
import threading
import time
from collections.abc import Iterator
from datetime import timedelta

import pytest

from open_scheduler.hooks import User
from open_scheduler.schemas import WebhookIn, WorkspaceIn
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .receivers import Receiver

ALICE = User(id="alice")


class Tarpit:
    """Accepts connections and never answers, until closed."""

    def __init__(self) -> None:
        self._listener = socket.create_server(("127.0.0.1", 0), backlog=200)
        self._listener.settimeout(0.05)
        self.port: int = self._listener.getsockname()[1]
        self.held: list[socket.socket] = []
        self._closing = threading.Event()
        self._thread = threading.Thread(target=self._accept, daemon=True)
        self._thread.start()

    def _accept(self) -> None:
        while not self._closing.is_set():
            try:
                connection, _ = self._listener.accept()
            except TimeoutError:
                continue
            self.held.append(connection)

    def close(self) -> None:
        self._closing.set()
        self._thread.join(5)
        for connection in self.held:
            connection.close()
        self._listener.close()


@pytest.fixture
def tarpit() -> Iterator[Tarpit]:
    found = Tarpit()
    yield found
    found.close()


@pytest.fixture
def receiver() -> Iterator[Receiver]:
    found = Receiver()
    yield found
    found.close()


def make_scheduler(db: Database, timeout: timedelta) -> Scheduler:
    return Scheduler(db, load_entry_points=False, webhooks_allow_private_networks=True, webhook_timeout=timeout)


def stuck_tenant(scheduler: Scheduler, tarpit: Tarpit, *, webhooks: int = 8, writes: int = 6) -> None:
    """`evil`: webhooks (each a lane of its own) to a receiver that never answers, and writes that queue a delivery to
    each."""
    with scheduler.session("evil", ALICE) as s:
        for n in range(webhooks):
            s.webhooks.create(WebhookIn(url=f"http://127.0.0.1:{tarpit.port}/{n}"))
        for n in range(writes):
            s.workspaces.create(WorkspaceIn(name=f"W{n}"))


def victim_writes(scheduler: Scheduler, receiver: Receiver) -> None:
    with scheduler.session("victim", ALICE) as s:
        s.webhooks.create(WebhookIn(url=f"{receiver.url}/in", events=["workspace.*"]))
        s.workspaces.create(WorkspaceIn(name="Ours"))


def wait_for(receiver: Receiver, *, within: float) -> float:
    """Seconds until the receiver got its first delivery; fails after `within`."""
    started = time.monotonic()
    while not receiver.received:
        assert time.monotonic() - started < within, f"no delivery within {within} seconds"
        time.sleep(0.01)
    return time.monotonic() - started


def test_a_tenants_stuck_deliveries_queued_first_dont_hold_up_another_tenants(
    db: Database, tarpit: Tarpit, receiver: Receiver
) -> None:
    """48 deliveries to a receiver that never answers, queued before the victim's one: taking them by age alone, four
    threads with a 1-second timeout would take 12 seconds to reach the victim's."""
    scheduler = make_scheduler(db, timedelta(seconds=1))
    stuck_tenant(scheduler, tarpit)
    victim_writes(scheduler, receiver)
    started = time.monotonic()
    scheduler.start_worker(poll_every=timedelta(milliseconds=200))
    try:
        wait_for(receiver, within=30)
        assert time.monotonic() - started < 2
    finally:
        tarpit.close()
        scheduler.stop_worker(timeout=10)


def test_a_tenants_stuck_deliveries_leave_threads_for_another_tenants(
    db: Database, tarpit: Tarpit, receiver: Receiver
) -> None:
    """The stuck tenant's deliveries run already when the victim's comes: they hold at most half of the threads, so the
    victim's goes out at once, not when one of them times out (10 seconds here)."""
    scheduler = make_scheduler(db, timedelta(seconds=10))
    stuck_tenant(scheduler, tarpit)
    scheduler.start_worker(poll_every=timedelta(milliseconds=200))
    try:
        deadline = time.monotonic() + 5
        while len(tarpit.held) < 2:
            assert time.monotonic() < deadline, "the stuck deliveries didn't start"
            time.sleep(0.01)
        time.sleep(0.3)  # the worker claimed what it would
        assert len(tarpit.held) == 2  # half of the 4 threads
        victim_writes(scheduler, receiver)
        assert wait_for(receiver, within=30) < 2
    finally:
        tarpit.close()
        scheduler.stop_worker(timeout=10)
