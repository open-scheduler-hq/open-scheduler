"""`KnownUsers` (M6 spec §2.5): the users an engine has seen in tokens, in the system table `os_known_user`, so reads
name people and calendar feeds read as their owner. A fake clock; the statements on the table are counted."""

import logging
import time
from contextlib import ExitStack
from datetime import datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import event, insert, inspect, select
from sqlalchemy.engine import Engine

import open_scheduler.storage.db as storage
from open_scheduler.hooks import User
from open_scheduler.identity import KnownUsers
from open_scheduler.storage import Database
from open_scheduler.storage.models import KnownUserRow

from ..service.test_worker import hold_for
from .conftest import Clock

DAY = 24 * 3600


class Statements:
    """The SQL an engine runs on `os_known_user`, by its first word."""

    def __init__(self, engine: Engine) -> None:
        self.seen: list[str] = []
        event.listen(engine, "before_cursor_execute", self._record)

    def _record(self, conn: Any, cursor: Any, statement: str, parameters: Any, context: Any, many: bool) -> None:
        if "os_known_user" in statement:
            self.seen.append(statement.split()[0].upper())

    def count(self, kind: str) -> int:
        return self.seen.count(kind)


@pytest.fixture
def statements(db: Database) -> Statements:
    return Statements(db.engine)


@pytest.fixture
def known(db: Database, clock: Clock) -> KnownUsers:
    return KnownUsers(db, clock=clock.now)


def alice(*groups: str, name: str = "Alice") -> User:
    return User(id="alice", display_name=name, groups=groups)


def rows(db: Database) -> list[tuple[str, str, datetime]]:
    with db.engine.connect() as connection:
        found = connection.execute(select(KnownUserRow.tenant_id, KnownUserRow.user_id, KnownUserRow.seen_at))
        return sorted((tenant, user, seen) for tenant, user, seen in found)


# --- the table --------------------------------------------------------------------------------------------------------


def test_the_table_has_one_row_per_tenant_and_user_and_an_index_on_seen_at(db: Database) -> None:
    found = inspect(db.engine)
    assert found.get_pk_constraint("os_known_user")["constrained_columns"] == ["tenant_id", "user_id"]
    assert any(index["column_names"] == ["seen_at"] for index in found.get_indexes("os_known_user"))
    assert found.get_foreign_keys("os_known_user") == []


# --- recording and reading --------------------------------------------------------------------------------------------


def test_a_recorded_user_is_read_back_with_name_and_groups(known: KnownUsers) -> None:
    known.record("acme", alice("staff", "admins"), issued_at=None)
    assert known.get("acme", "alice") == alice("staff", "admins")
    assert known.get("acme", "bob") is None


def test_the_same_values_within_five_minutes_arent_written_again(
    known: KnownUsers, statements: Statements, clock: Clock, db: Database
) -> None:
    known.record("acme", alice("staff"), issued_at=None)
    assert statements.count("INSERT") == 1
    clock.advance(299)
    known.record("acme", alice("staff"), issued_at=None)
    assert statements.count("INSERT") == 1
    known.record("acme", alice("staff", "admins"), issued_at=None)  # the groups changed
    assert statements.count("INSERT") == 2
    known.record("acme", alice("staff", "admins", name="Alice L."), issued_at=None)  # the name changed
    assert statements.count("INSERT") == 3
    clock.advance(301)
    known.record("acme", alice("staff", "admins", name="Alice L."), issued_at=None)  # the memory is up
    assert statements.count("INSERT") == 4
    assert rows(db) == [("acme", "alice", clock.now())]


def test_an_older_token_doesnt_put_back_what_a_newer_one_changed(known: KnownUsers, clock: Clock, db: Database) -> None:
    newer, older = clock.now(), clock.now() - timedelta(hours=1)
    known.record("acme", alice("staff", name="Alice L."), issued_at=newer)
    clock.advance(600)
    known.record("acme", alice("staff", "admins"), issued_at=older)
    assert known.get("acme", "alice") == alice("staff", name="Alice L.")
    assert rows(db) == [("acme", "alice", clock.now())]  # seen again, all the same
    clock.advance(600)
    known.record("acme", alice("staff", "admins"), issued_at=clock.now())  # newer still: it counts
    assert known.get("acme", "alice") == alice("staff", "admins")


def test_issued_at_defaults_to_the_time_seen(known: KnownUsers, clock: Clock) -> None:
    known.record("acme", alice("staff"), issued_at=None)  # issued "now"
    clock.advance(600)
    known.record("acme", alice(), issued_at=clock.now() - timedelta(seconds=300))  # after the first: it counts
    assert known.get("acme", "alice") == alice()


def test_groups_count_for_a_day_and_the_user_for_ninety_days(known: KnownUsers, clock: Clock, db: Database) -> None:
    known.record("acme", alice("staff"), issued_at=None)
    clock.advance(DAY)
    assert known.get("acme", "alice") == alice("staff")
    clock.advance(1)
    assert known.get("acme", "alice") == alice()
    clock.advance(89 * DAY - 1)
    assert known.get("acme", "alice") == alice()
    clock.advance(1)
    assert known.get("acme", "alice") is None
    forever = KnownUsers(db, max_age=None, clock=clock.now)
    assert forever.get("acme", "alice") == alice()


def test_the_groups_last_known_have_no_age(known: KnownUsers, clock: Clock) -> None:
    """For counting against a limit (M8 spec §14.9), which old groups may do; they give no right (`get`)."""
    known.record("acme", alice("staff"), issued_at=None)
    clock.advance(3600)
    known.record("acme", alice("staff", "admins"), issued_at=None)
    known.record("acme", User(id="bob"), issued_at=None)
    clock.advance(DAY + 1)
    assert known.get("acme", "alice") == alice()
    assert known.last_known_groups("acme", "alice") == ("staff", "admins")
    assert known.last_known_groups("acme", "bob") == ()  # known, and in none
    clock.advance(90 * DAY)
    assert known.get("acme", "alice") is None
    assert known.last_known_groups("acme", "alice") == ("staff", "admins")  # while its record is there
    assert known.last_known_groups("other", "alice") is None
    known.prune()
    assert known.last_known_groups("acme", "alice") is None
    known.record("acme", alice("staff"), issued_at=None)
    known.forget("acme", "alice")
    assert known.last_known_groups("acme", "alice") is None


def test_the_ages_can_be_set(db: Database, clock: Clock) -> None:
    known = KnownUsers(db, max_age=timedelta(days=1), groups_max_age=timedelta(hours=1), clock=clock.now)
    known.record("acme", alice("staff"), issued_at=None)
    clock.advance(3601)
    assert known.get("acme", "alice") == alice()
    clock.advance(DAY)
    assert known.get("acme", "alice") is None


@pytest.mark.parametrize(
    "given",
    [
        {"max_age": timedelta(0)},
        {"groups_max_age": timedelta(seconds=-1)},
        {"memory": timedelta(seconds=-1)},
        {"max_age": timedelta(hours=1), "groups_max_age": timedelta(hours=2)},
    ],
    ids=["max-age-zero", "groups-negative", "memory-negative", "groups-beyond-max-age"],
)
def test_ages_that_cant_be_are_refused(db: Database, given: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        KnownUsers(db, **given)


def test_many_users_in_one_query(known: KnownUsers, statements: Statements, clock: Clock) -> None:
    for user in ("ann", "bob", "cy"):
        known.record("acme", User(id=user, display_name=user.title(), groups=("staff",)), issued_at=None)
    reads = statements.count("SELECT")
    found = known.get_many("acme", ["ann", "bob", "cy", "dee", "ann"])
    assert statements.count("SELECT") == reads + 1
    assert found == {user: User(id=user, display_name=user.title(), groups=("staff",)) for user in ("ann", "bob", "cy")}
    many = known.get_many("acme", [f"u{n}" for n in range(600)])
    assert (many, statements.count("SELECT")) == ({}, reads + 3)  # 500, then 100
    assert known.get_many("acme", []) == {}
    assert statements.count("SELECT") == reads + 3
    clock.advance(DAY + 1)
    assert known.get_many("acme", ["ann"]) == {"ann": User(id="ann", display_name="Ann")}


def test_forgetting(known: KnownUsers, statements: Statements) -> None:
    known.record("acme", alice("staff"), issued_at=None)
    assert known.forget("acme", "alice") is True
    assert known.get("acme", "alice") is None
    assert known.forget("acme", "alice") is False
    inserts = statements.count("INSERT")
    known.record("acme", alice("staff"), issued_at=None)  # forgotten here too: written at once
    assert statements.count("INSERT") == inserts + 1
    assert known.get("acme", "alice") == alice("staff")


def test_tenants_stay_apart(known: KnownUsers) -> None:
    known.record("acme", alice("staff"), issued_at=None)
    known.record("globex", alice("admins", name="Other Alice"), issued_at=None)
    assert known.get("acme", "alice") == alice("staff")
    assert known.get("globex", "alice") == alice("admins", name="Other Alice")
    assert known.get_many("acme", ["alice"]) == {"alice": alice("staff")}
    assert known.forget("globex", "alice") is True
    assert known.get("acme", "alice") == alice("staff")
    assert known.get("globex", "alice") is None
    assert known.get("initech", "alice") is None


# --- pruning ----------------------------------------------------------------------------------------------------------


def old_row(db: Database, tenant: str, user: str, seen: datetime) -> None:
    with db.engine.begin() as connection:
        values = {"display_name": "", "groups": [], "issued_at": seen, "seen_at": seen}
        connection.execute(insert(KnownUserRow), [{"tenant_id": tenant, "user_id": user, **values}])


def test_the_first_write_of_a_day_prunes_every_tenant(known: KnownUsers, clock: Clock, db: Database) -> None:
    long_ago = clock.now() - timedelta(days=91)
    old_row(db, "acme", "gone", long_ago)
    old_row(db, "globex", "gone", long_ago)
    old_row(db, "acme", "recent", clock.now() - timedelta(days=89))
    known.record("acme", alice(), issued_at=None)
    assert [(tenant, user) for tenant, user, _ in rows(db)] == [("acme", "alice"), ("acme", "recent")]
    old_row(db, "acme", "gone", long_ago)
    clock.advance(3600)
    known.record("acme", User(id="bob"), issued_at=None)  # the same day: no sweep
    assert ("acme", "gone") in [(tenant, user) for tenant, user, _ in rows(db)]
    clock.advance(DAY)
    known.record("acme", User(id="cy"), issued_at=None)  # the next day
    assert ("acme", "gone") not in [(tenant, user) for tenant, user, _ in rows(db)]


def test_prune_on_demand(known: KnownUsers, clock: Clock, db: Database) -> None:
    old_row(db, "acme", "gone", clock.now() - timedelta(days=91))
    old_row(db, "globex", "gone", clock.now() - timedelta(days=100))
    assert known.prune() == 2
    assert known.prune() == 0
    assert KnownUsers(db, max_age=None, clock=clock.now).prune() == 0


def test_a_failing_sweep_logs_and_the_write_stands(
    known: KnownUsers, db: Database, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(**how: Any) -> int:
        raise RuntimeError("the disk is full")

    monkeypatch.setattr(known, "prune", broken)
    with caplog.at_level(logging.WARNING, "open_scheduler.identity"):
        known.record("acme", alice(), issued_at=None)
    assert known.get("acme", "alice") == alice()
    assert any("prune" in r.getMessage() for r in caplog.records if r.name.startswith("open_scheduler.identity"))
    assert "the disk is full" in caplog.text


def test_a_failing_database_logs_and_doesnt_raise(
    clock: Clock, caplog: pytest.LogCaptureFixture, tmp_path: Any
) -> None:
    missing = KnownUsers(f"sqlite:///{tmp_path / 'empty.db'}", clock=clock.now)  # no tables
    with caplog.at_level(logging.WARNING, "open_scheduler.identity"):
        missing.record("acme", alice(), issued_at=None)
    assert any(
        "couldn't record" in r.getMessage() for r in caplog.records if r.name.startswith("open_scheduler.identity")
    )


def test_the_database_may_be_given_as_a_url_or_an_engine(db: Database, clock: Clock) -> None:
    KnownUsers(db.engine, clock=clock.now).record("acme", alice("staff"), issued_at=None)
    assert KnownUsers(db, clock=clock.now).get("acme", "alice") == alice("staff")


def test_a_naive_issued_at_is_refused(known: KnownUsers) -> None:
    with pytest.raises(ValueError, match="aware"):
        known.record("acme", alice(), issued_at=datetime(2026, 12, 5, 9))  # naive on purpose


# --- while a long write holds SQLite ----------------------------------------------------------------------------------


def test_a_request_doesnt_wait_to_be_noted(
    db: Database, clock: Clock, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A large import holds SQLite's one write lock for minutes, and every request, a read too, notes its user: it
    goes on at once, unnoted, and the user's next request notes them."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 1500)
    known = KnownUsers(db, clock=clock.now)
    with db.system_write(), caplog.at_level(logging.INFO):
        started = time.monotonic()
        for _ in range(3):
            known.record("acme", alice("staff"), issued_at=None)
        assert time.monotonic() - started < 1
    assert caplog.text == ""  # nothing went wrong
    assert known.get("acme", "alice") is None
    known.record("acme", alice("staff"), issued_at=None)
    assert known.get("acme", "alice") == alice("staff")


def test_an_ordinary_write_beside_it_doesnt_cost_the_note(db: Database, clock: Clock) -> None:
    """A write of a few milliseconds is worth a moment's wait: otherwise somebody new stays unknown, and so without
    notices, for as long as their requests meet others' writes."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    known = KnownUsers(db, clock=clock.now)

    def noted(n: int) -> bool:
        writer = hold_for(db, 0.01)
        known.record("acme", User(id=f"user-{n}"), issued_at=None)
        writer.join()
        return known.get("acme", f"user-{n}") is not None

    assert any(noted(n) for n in range(10))  # not every time, should the machine be slow


def test_a_request_doesnt_wait_for_the_days_pruning(
    db: Database, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The day's first note is written, then another write takes the lock before the old records go: they go with a
    later request, and not only the next day."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 1500)
    known = KnownUsers(db, clock=clock.now, max_age=timedelta(days=90))
    known.record("acme", alice(), issued_at=None)
    clock.advance(91 * DAY)
    bob = User(id="bob", display_name="Bob")
    upsert = known._upsert  # pyright: ignore[reportPrivateUsage]
    with ExitStack() as held:

        def then_somebody_writes(*args: Any) -> None:
            upsert(*args)
            held.enter_context(db.system_write())

        monkeypatch.setattr(known, "_upsert", then_somebody_writes)
        started = time.monotonic()
        known.record("acme", bob, issued_at=None)
        assert time.monotonic() - started < 1
    monkeypatch.setattr(known, "_upsert", upsert)
    assert [user for _, user, _ in rows(db)] == ["alice", "bob"]
    clock.advance(600)
    known.record("acme", bob, issued_at=None)
    assert [user for _, user, _ in rows(db)] == ["bob"]
