"""The MCP server while a long write, such as a large import, holds SQLite's one write lock: an assistant reads on, and
one that proposes a change is told to try again in a minute. Its calls are counted all the same: those that can't be
written down go through, unless the person is over the limit already."""

import logging
import time
from datetime import timedelta

import pytest

import open_scheduler.storage.db as storage
from open_scheduler.errors import TooManyRequests
from open_scheduler.storage import Database
from open_scheduler_ai.limits import check_throttle

from ..booking.world import ANNA
from .test_tools import failed, mcp_world, ok, proposals

WAIT = 1.5
"""How long a write waits for another here, in seconds: no reading tool may take that long."""


@pytest.fixture(autouse=True)
def _hasty(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", int(WAIT * 1000))


@pytest.fixture(autouse=True)
def _sqlite_only(_hasty: None, db: Database) -> None:
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")


def test_an_assistant_reads_on(db: Database) -> None:
    with mcp_world(db) as w:
        free = ok(w, "list_workspaces")
        with db.system_write():
            started = time.monotonic()
            assert ok(w, "list_workspaces") == free
            assert ok(w, "describe_workspace", {"workspace_id": w.workspaces["vacation"]["id"]})
            assert time.monotonic() - started < WAIT


def test_a_proposal_is_told_when_to_try_again(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    with mcp_world(db) as w:
        booking = {
            "workspace_id": w.workspaces["equipment"]["id"],
            "booking_type": w.types["equipment"]["Booking"],
            "resources": [{"id": w.resources["equipment"]["Confocal microscope"]}],
            "start": "2026-12-15T10:00",
            "end": "2026-12-15T12:00",
        }
        with db.system_write(), caplog.at_level(logging.WARNING):
            failure = failed(w, "propose_booking", booking)
        assert failure["code"] == "database.busy" and failure["params"] == {"retry_after": 60}
        assert "try again in a minute" in failure["message"]
        assert "Traceback" not in caplog.text
        assert proposals(w) == 0
        ok(w, "propose_booking", booking)
        assert proposals(w) == 1


def test_who_is_over_the_limit_stays_out(db: Database) -> None:
    """A call that can't be counted now is let through, but not one past the limit as it was counted before."""
    minute = timedelta(minutes=1)
    with mcp_world(db) as w:
        scheduler = w.env.scheduler
        for _ in range(2):
            check_throttle(scheduler, "acme", ANNA, "mcp", 3, minute, wait=0)
        with db.system_write():
            check_throttle(scheduler, "acme", ANNA, "mcp", 3, minute, wait=0)
        check_throttle(scheduler, "acme", ANNA, "mcp", 3, minute, wait=0)  # the third that is written down
        with db.system_write(), pytest.raises(TooManyRequests):
            check_throttle(scheduler, "acme", ANNA, "mcp", 3, minute, wait=0)
