"""Appending to the event log (M3 spec §5.1): each write's events, numbered right before its commit, from 1 in each
tenant, gapless and in commit order. Failed writes and dry runs append nothing. After a commit with events, the
database tells its listeners which tenant's log grew.

These tests drive the recorders directly; the services' own events are in test_catalogue_events.py and
test_booking_events.py."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from pydantic import BaseModel
from sqlalchemy import event as sqlalchemy_event
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.plugins import Plugins
from open_scheduler.service import events
from open_scheduler.service.context import Context
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, EventCounter

NOW = datetime(2026, 12, 3, 9, tzinfo=UTC)
AT = {"updated_at": "2026-12-03T09:00:00Z"}
WORKSPACE = uuid.UUID(int=7)


class Thing(BaseModel):
    """A record's API output, as the services pass it."""

    id: uuid.UUID
    name: str
    color: str = "#000000"
    version: int = 1
    updated_at: datetime = NOW


def thing(name: str, **values: object) -> Thing:
    return Thing.model_validate({"id": uuid.UUID(int=len(name)), "name": name, **values})


def context(db: Database, tenant: str = "a", user: str = "alice") -> Context:
    return Context(db, tenant, User(id=user), None, Plugins((), load_entry_points=False), lambda: NOW)


def record(db: Database, *names: str, tenant: str = "a", dry_run: bool = False) -> None:
    with context(db, tenant).write(dry_run=dry_run) as s:
        for name in names:
            events.created(s, "workspace", thing(name), workspace_id=WORKSPACE)


def log(db: Database, tenant: str = "a") -> list[Event]:
    with db.session(tenant) as s:
        return list(s.scalars(select(Event).order_by(Event.seq)))


def last_seq(db: Database, tenant: str = "a") -> int | None:
    with db.session(tenant) as s:
        counter = s.get(EventCounter, tenant)
        return None if counter is None else counter.last_seq


def test_events_are_numbered_from_one_in_commit_order(db: Database) -> None:
    record(db, "Team", "Lab")
    record(db, "Rooms")
    record(db, "Desks", "Cars", "Bikes")
    stored = log(db)
    assert [(e.seq, e.data["name"]) for e in stored] == [
        (1, "Team"),
        (2, "Lab"),
        (3, "Rooms"),
        (4, "Desks"),
        (5, "Cars"),
        (6, "Bikes"),
    ]
    first = stored[0]
    assert (first.type, first.subject_kind, first.subject_id, first.workspace_id) == (
        "workspace.created",
        "workspace",
        uuid.UUID(int=4),
        WORKSPACE,
    )
    assert (first.actor, first.occurred_at, first.changes, first.comment, first.overridden, first.facts) == (
        "alice",
        NOW,
        None,
        None,
        [],
        {},
    )
    assert first.data == {"id": str(uuid.UUID(int=4)), "name": "Team", "color": "#000000", "version": 1, **AT}
    assert last_seq(db) == 6


def test_a_failed_write_and_a_dry_run_append_nothing(db: Database) -> None:
    with pytest.raises(RuntimeError, match="refused"), context(db).write() as s:
        events.created(s, "workspace", thing("Team"), workspace_id=WORKSPACE)
        raise RuntimeError("refused")
    record(db, "Lab", dry_run=True)
    assert (log(db), last_seq(db)) == ([], None)
    record(db, "Rooms")
    assert [(e.seq, e.data["name"]) for e in log(db)] == [(1, "Rooms")]


def test_a_write_without_events_leaves_the_counter_alone(db: Database) -> None:
    record(db)
    assert last_seq(db) is None
    record(db, "Team")
    record(db)
    assert last_seq(db) == 1


def test_each_tenant_has_its_own_log(db: Database) -> None:
    record(db, "Team", tenant="a")
    record(db, "Lab", "Rooms", tenant="b")
    record(db, "Desks", tenant="a")
    assert [(e.seq, e.data["name"]) for e in log(db, "a")] == [(1, "Team"), (2, "Desks")]
    assert [(e.seq, e.data["name"]) for e in log(db, "b")] == [(1, "Lab"), (2, "Rooms")]
    with db.session("a") as s:
        assert sorted((c.tenant_id, c.last_seq) for c in s.scalars(select(EventCounter))) == [("a", 2), ("b", 2)]


def test_an_update_holds_each_changed_property_with_its_previous_value(db: Database) -> None:
    before = thing("Team")
    with context(db).write() as s:
        # `version` and `updated_at` change with every write: alone, they're no change.
        assert not events.updated(s, "workspace", before, before.model_copy(update={"version": 2}), workspace_id=None)
        assert events.updated(
            s,
            "workspace",
            before,
            before.model_copy(update={"name": "Lab", "color": "#ffffff", "version": 2}),
            workspace_id=None,
            facts={"private_keys": []},
        )
    (stored,) = log(db)
    assert (stored.type, stored.seq, stored.workspace_id, stored.facts) == (
        "workspace.updated",
        1,
        None,
        {"private_keys": []},
    )
    assert stored.data["name"] == "Lab"
    assert stored.changes == {"name": "Team", "color": "#000000"}


def test_a_deletion_holds_the_record_before_it(db: Database) -> None:
    with context(db).write() as s:
        events.deleted(s, "workspace", thing("Team"), workspace_id=WORKSPACE)
    (stored,) = log(db)
    assert (stored.type, stored.data["name"], stored.changes) == ("workspace.deleted", "Team", None)


def test_a_status_action_holds_its_comment_and_what_it_let_through(db: Database) -> None:
    before = thing("Leave", color="requested")
    with context(db).write() as s:
        events.acted(
            s,
            "booking",
            "approved",
            before,
            before.model_copy(update={"color": "confirmed"}),
            workspace_id=WORKSPACE,
            comment="Enjoy",
            overridden=("booking.notice",),
        )
    (stored,) = log(db)
    assert (stored.type, stored.changes, stored.comment, stored.overridden) == (
        "booking.approved",
        {"color": "requested"},
        "Enjoy",
        ["booking.notice"],
    )


@pytest.fixture
def heard(db: Database) -> Iterator[list[tuple[str, int, list[int]]]]:
    """What a commit listener heard: each tenant and the log's last seq, with the seqs a new session saw then."""
    calls: list[tuple[str, int, list[int]]] = []

    def listener(tenant: str, last_seq: int) -> None:
        calls.append((tenant, last_seq, [e.seq for e in log(db, tenant)]))

    remove = db.add_commit_listener(listener)
    yield calls
    remove()


def test_listeners_hear_the_tenant_and_its_last_seq_after_the_commit(
    db: Database, heard: list[tuple[str, int, list[int]]]
) -> None:
    record(db, "Team", "Lab")
    record(db)  # no events
    record(db, "Rooms", dry_run=True)
    with pytest.raises(RuntimeError), context(db).write() as s:
        events.created(s, "workspace", thing("Desks"), workspace_id=WORKSPACE)
        raise RuntimeError("refused")
    record(db, "Cars", tenant="b")
    record(db, "Desks")
    assert heard == [("a", 2, [1, 2]), ("b", 1, [1]), ("a", 3, [1, 2, 3])]


def test_a_failing_listener_neither_undoes_the_write_nor_silences_the_others(db: Database) -> None:
    def broken(tenant: str, last_seq: int) -> None:
        raise RuntimeError("listener broke")

    later: list[tuple[str, int]] = []

    def note(tenant: str, last_seq: int) -> None:
        later.append((tenant, last_seq))

    removals = [db.add_commit_listener(broken), db.add_commit_listener(note)]
    try:
        record(db, "Team")  # doesn't raise
    finally:
        for remove in removals:
            remove()
    assert [e.seq for e in log(db)] == [1]
    assert later == [("a", 1)]
    record(db, "Lab")
    assert later == [("a", 1)]  # removed


def test_numbering_needs_no_returning_on_sqlite(db: Database) -> None:
    """SQLite gained RETURNING in 3.35, and system Pythons on some long-term distributions ship 3.34 (review I6): on
    SQLite the counter is raised, then read in the same transaction, which BEGIN IMMEDIATE keeps to itself."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only")
    statements: list[str] = []

    def seen(conn: object, cursor: object, statement: str, *rest: object) -> None:
        statements.append(statement)

    sqlalchemy_event.listen(db.engine, "before_cursor_execute", seen)
    try:
        record(db, "first", "second")
        record(db, "third")
    finally:
        sqlalchemy_event.remove(db.engine, "before_cursor_execute", seen)
    assert [e.seq for e in log(db)] == [1, 2, 3]
    assert last_seq(db) == 3
    assert not [s for s in statements if "RETURNING" in s.upper()]
