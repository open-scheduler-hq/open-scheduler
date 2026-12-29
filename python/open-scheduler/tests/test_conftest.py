"""The `db` fixture: what one test leaves behind doesn't fail the next."""

import threading
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from open_scheduler.storage.models import ResourceType

from .conftest import database_at


class Left(threading.Thread):
    """A worker nobody stops, without the seconds a test waits for one that was told to."""

    def join(self, timeout: float | None = None) -> None:
        return None


@pytest.mark.postgres
def test_a_test_that_leaves_a_worker_fails_alone(postgres_url: str) -> None:
    ends = threading.Event()
    with pytest.raises(AssertionError, match="left a worker running"), database_at(postgres_url) as db:
        with db.session("a") as s:
            s.add(ResourceType(name="Room", capacity_unit="unit", default_capacity=Decimal(1)))
            s.commit()
        Left(target=ends.wait, name="open-scheduler-worker", daemon=True).start()
    ends.set()
    with database_at(postgres_url) as db, db.session("a") as s:
        assert s.scalar(select(func.count()).select_from(ResourceType)) == 0
