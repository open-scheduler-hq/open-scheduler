"""A write that PostgreSQL ended because of another one (a deadlock), in the AI's own words: a tool error for an
assistant, and the check's error of a draft, whose answer is paid for. The errors here are made up, so both databases
run these."""

import json
import logging
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy.exc import OperationalError

from open_scheduler.storage import Database
from open_scheduler_ai.booking import routes as booking_routes
from open_scheduler_ai.mcp import routes as mcp_routes

from ..booking.test_propose import answer, propose
from ..booking.world import world
from .test_tools import failed, mcp_world, ok

TEXTS = Path(__file__).parents[4] / "js/core/src/i18n/en.json"
"""What the app says to a person."""


class Ended(Exception):
    sqlstate = "40P01"


class Ends:
    """A deadlock each time it is asked, which it counts."""

    def __init__(self) -> None:
        self.asked = 0

    def __call__(self, *given: Any, **more: Any) -> None:
        self.asked += 1
        raise OperationalError("INSERT INTO osp_ai_throttle", {}, Ended())


def test_a_tool_says_when_to_try_again(
    db: Database, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    ended = Ends()
    with mcp_world(db) as w:
        with monkeypatch.context() as patch, caplog.at_level(logging.WARNING):
            patch.setattr(mcp_routes, "check_throttle", ended)
            failure = failed(w, "list_workspaces")
        assert (failure["code"], failure["params"]) == ("database.conflict", {"retry_after": 1})
        assert failure["message"] == json.loads(TEXTS.read_text(encoding="utf-8"))["database.conflict"]
        assert ended.asked == 1
        assert [r.exc_info for r in caplog.records if r.name == "open_scheduler_ai"] == [None]
        ok(w, "list_workspaces")


def test_a_draft_comes_back_without_its_check(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    ended = Ends()
    with world(db) as w:
        w.env.made.fake.replies = [
            answer(booking_type=w.types["vacation"]["Vacation"], start="2026-12-23", end="2027-01-02")
        ]
        monkeypatch.setattr(booking_routes, "check_draft", ended)
        got = propose(w, "vacation", "I'm off Dec 23 – Jan 2")
    assert got["draft"]["start"] == "2026-12-23T00:00:00+01:00"
    assert got["check"]["errors"] == [{"code": "database.conflict", "path": [], "params": {"retry_after": 1}}]
    assert ended.asked == 1
