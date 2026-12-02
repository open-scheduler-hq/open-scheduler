from collections.abc import Iterator

import pytest

from open_scheduler.hooks import User
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

ALICE = User(id="alice", display_name="Alice")


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, load_entry_points=False)


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session
