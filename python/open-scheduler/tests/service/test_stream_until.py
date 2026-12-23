"""A stream ends with its caller's credentials (M6 spec §2.8): at the earlier of the hub's `max_age` and `until`; and
`Hub.close()` ends every stream with `restart`/`closing`, after which the hub opens none (503)."""

import asyncio
import time
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta

import pytest

from open_scheduler.errors import ServiceUnavailable
from open_scheduler.hooks import User
from open_scheduler.schemas import WorkspaceOut
from open_scheduler.service import Scheduler
from open_scheduler.service.stream import StreamMessage
from open_scheduler.storage import Database

from ..timing import quick, undisturbed
from .build import workspace
from .rules import Decided
from .test_live_stream import WAIT, Watch

pytestmark = pytest.mark.anyio

MAX_AGE = StreamMessage("restart", reason="max_age")
CLOSING = StreamMessage("restart", reason="closing")


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    scheduler = Scheduler(db, Decided(), load_entry_points=False)
    scheduler.hub.ping_every = scheduler.hub.check_every = 60.0
    return scheduler


@pytest.fixture
def spaces(scheduler: Scheduler) -> dict[str, WorkspaceOut]:
    """A workspace in each of two tenants."""
    made: dict[str, WorkspaceOut] = {}
    for tenant in ("acme", "globex"):
        with scheduler.session(tenant, User(id="setup")) as s:
            made[tenant] = workspace(s, "Team")
    return made


Opener = Callable[..., Watch]


@pytest.fixture
async def watch(scheduler: Scheduler, spaces: dict[str, WorkspaceOut]) -> AsyncIterator[Opener]:
    """Opens a stream of the tenant's workspace, from now, ending at `until`; every stream is closed at the end."""
    opened: list[Watch] = []

    def open_stream(until: datetime | None = None, tenant: str = "acme") -> Watch:
        with scheduler.session(tenant, User(id="setup")) as s:
            found = Watch(s.stream(spaces[tenant].id, until=until).messages())
        opened.append(found)
        return found

    yield open_stream
    for found in opened:
        await found.close()


async def timed(stream: Watch) -> tuple[StreamMessage, float]:
    """The stream's next message, and the seconds it took."""
    with undisturbed():
        began = time.monotonic()
        message = await stream.next()
        return message, time.monotonic() - began


async def ends_at_until(watch: Opener, until: datetime) -> None:
    """The stream ends with `max_age` at `until`: not before it, nor long after. What's left is measured once the
    stream is open, since opening it takes its time on a loaded machine."""
    stream = watch(until)
    left = (until - datetime.now(UTC)).total_seconds()
    message, took = await timed(stream)
    assert message == MAX_AGE  # the client loads the timeline again and reconnects, as after 15 minutes
    assert left - 0.05 < took < left + 2.0, (left, took)


# --- until ------------------------------------------------------------------------------------------------------------


async def test_a_stream_ends_at_until_when_that_comes_before_its_max_age(watch: Opener) -> None:
    await ends_at_until(watch, datetime.now(UTC) + timedelta(seconds=1))


async def test_an_until_in_the_past_ends_the_stream_at_its_first_pass(watch: Opener) -> None:
    message, took = await timed(watch(datetime.now(UTC) - timedelta(minutes=5)))
    assert message == MAX_AGE
    assert took < 1.0


async def test_an_until_after_the_max_age_changes_nothing(scheduler: Scheduler, watch: Opener) -> None:
    scheduler.hub.max_age = timedelta(milliseconds=200)
    message, took = await timed(watch(datetime.now(UTC) + timedelta(hours=1)))
    assert message == MAX_AGE
    assert took < 1.0


async def test_until_in_another_zone_is_the_same_moment(watch: Opener) -> None:
    await ends_at_until(watch, datetime.now(UTC).astimezone() + timedelta(seconds=1))


def test_a_naive_until_is_refused(scheduler: Scheduler, spaces: dict[str, WorkspaceOut]) -> None:
    with scheduler.session("acme", User(id="setup")) as s, pytest.raises(ValueError, match="until"):
        s.stream(spaces["acme"].id, until=datetime.now())  # naive on purpose


# --- closing ----------------------------------------------------------------------------------------------------------


async def test_close_ends_every_open_stream_with_closing(scheduler: Scheduler, watch: Opener) -> None:
    acme, globex = watch(), watch(tenant="globex")
    acme.ahead()
    globex.ahead()
    loop = asyncio.get_running_loop()
    deadline = loop.time() + WAIT
    while scheduler.hub.waiting("acme") + scheduler.hub.waiting("globex") < 2:
        assert loop.time() < deadline, "the streams never waited"
        await asyncio.sleep(0.002)
    with quick(1.0):
        scheduler.hub.close()
        assert [await acme.next(), await globex.next()] == [CLOSING, CLOSING]
    with pytest.raises(StopAsyncIteration):
        await acme.next()
    assert scheduler.hub.closed


async def test_a_stream_opened_before_the_close_and_read_after_it_ends_with_closing(
    scheduler: Scheduler, watch: Opener
) -> None:
    stream = watch()
    scheduler.hub.close()
    assert await stream.next() == CLOSING


def test_a_closed_hub_opens_no_stream_and_closing_twice_is_harmless(
    scheduler: Scheduler, spaces: dict[str, WorkspaceOut]
) -> None:
    assert not scheduler.hub.closed
    scheduler.hub.close()
    scheduler.hub.close()
    with scheduler.session("acme", User(id="setup")) as s, pytest.raises(ServiceUnavailable) as refused:
        s.stream(spaces["acme"].id)
    assert refused.value.code == "service_unavailable"
