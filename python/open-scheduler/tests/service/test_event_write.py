"""Every event of one write carries the same `write` (M7 spec §2.1): the log, handlers and webhook payloads show it, so
a reader can tell a series' occurrences changed with it from changes made one by one."""

import uuid
from datetime import UTC, datetime

from open_scheduler.hooks import User
from open_scheduler.plugins import EventHandler, Handling, Plugins, hookimpl
from open_scheduler.schemas import EventOut, WorkspaceIn
from open_scheduler.service import Scheduler, events
from open_scheduler.service.context import Context
from open_scheduler.service.delivery import message
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .conftest import ALICE
from .test_event_log import WORKSPACE, log, thing

NOW = datetime(2026, 12, 6, 9, tzinfo=UTC)


def _record(db: Database, *names: str) -> None:
    ctx = Context(db, "a", User(id="alice"), None, Plugins((), load_entry_points=False), lambda: NOW)
    with ctx.write() as s:
        for name in names:
            events.created(s, "workspace", thing(name), workspace_id=WORKSPACE)


def test_the_events_of_one_write_share_a_write(db: Database) -> None:
    _record(db, "one", "two", "three")
    writes = {row.write_id for row in log(db)}
    assert len(writes) == 1
    assert None not in writes


def test_two_writes_have_two_writes(db: Database) -> None:
    _record(db, "one")
    _record(db, "two")
    first, second = log(db)
    assert first.write_id is not None and second.write_id is not None
    assert first.write_id != second.write_id


def test_the_log_shows_the_write(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        s.workspaces.create(WorkspaceIn(name="Lab"))
        page = s.events.list(after=0)
    assert [event.type for event in page.items] == ["workspace.created"]
    assert isinstance(page.items[0].write, uuid.UUID)


def test_a_webhook_payload_shows_the_write(db: Database) -> None:
    _record(db, "one")
    (row,) = log(db)
    for include_private in (False, True):
        sent = message(row, include_private=include_private)
        assert sent is not None
        assert EventOut.model_validate_json(sent[0]).write == row.write_id


class Hears:
    OPEN_SCHEDULER_NAME = "hears"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.heard: list[EventOut] = []

    def _hear(self, handling: Handling) -> None:
        self.heard.append(handling.event)

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [EventHandler("hears.all", self._hear)]


def test_a_handler_hears_the_write(db: Database) -> None:
    hears = Hears()
    scheduler = Scheduler(db, plugins=[hears], load_entry_points=False)
    with scheduler.session("acme", ALICE) as s:
        s.workspaces.create(WorkspaceIn(name="Lab"))
    scheduler.run_due_jobs()
    (heard,) = hears.heard
    (row,) = log(db, "acme")
    assert heard.write == row.write_id is not None


def test_an_event_without_a_write_reads_with_none(db: Database) -> None:
    _record(db, "one")
    with db.session("a") as s:
        row = s.get(Event, log(db)[0].id)
        assert row is not None
        row.write_id = None
        s.commit()
    (row,) = log(db)
    sent = message(row, include_private=True)
    assert sent is not None
    assert EventOut.model_validate_json(sent[0]).write is None
