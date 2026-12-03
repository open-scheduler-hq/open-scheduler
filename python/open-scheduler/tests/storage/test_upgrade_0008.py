"""Migration 0008 on a database that already holds part C data (M3 spec §7): the job table, webhooks and their
attempts, all empty. Downgrading drops them.

Like the earlier upgrade tests, this runs SQLite with foreign keys on, since earlier upgrades rebuild tables.
"""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import Column, String, event, inspect, select
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from open_scheduler.storage import Database, migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Event, Job, Webhook, WebhookAttempt, Workspace

from .migration_helpers import old_table, to_revision

TENANT = "t1"
CREATED = datetime(2026, 12, 3, 8, tzinfo=UTC)
WORKSPACE = uuid.UUID(int=1)
NEW_TABLES = {"os_job", "os_webhook", "os_webhook_attempt"}
SECRET = "whsec_" + "A" * 43 + "="

WORKSPACES = old_table("os_workspace", Column("name", String(200)))


@pytest.fixture
def part_c_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0007 with a workspace; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0007")
    with empty_engine.begin() as connection:
        row = {"id": WORKSPACE, "tenant_id": TENANT, "name": "Team", "metadata": {}}
        connection.execute(WORKSPACES.insert(), [row | {"created_at": CREATED, "updated_at": CREATED}])
    return empty_engine


def webhook(**values: object) -> Webhook:
    row = Webhook(url="https://example.org/hooks", secret=SECRET)
    for name, value in values.items():
        setattr(row, name, value)
    return row


def attempt(webhook_id: uuid.UUID, number: int = 1) -> WebhookAttempt:
    return WebhookAttempt(
        webhook_id=webhook_id,
        message_id=uuid.UUID(int=7),
        type="booking.created",
        attempt=number,
        attempted_at=CREATED,
        duration_ms=12,
    )


def job(**values: object) -> Job:
    row = Job(tenant_id=TENANT, kind="webhook.deliver", payload={"webhook_id": "w", "event_id": "e"}, run_at=CREATED)
    for name, value in values.items():
        setattr(row, name, value)
    return row


def test_upgrade_adds_jobs_webhooks_and_attempts(part_c_engine: Engine) -> None:
    migrate(part_c_engine)
    assert schema_diff(part_c_engine) == []
    assert set(inspect(part_c_engine).get_table_names()) >= NEW_TABLES
    db = Database(part_c_engine)
    with db.session(TENANT) as s:
        assert [w.name for w in s.scalars(select(Workspace))] == ["Team"]
        assert s.scalars(select(Event)).all() == []
        hook = webhook()
        s.add(hook)
        s.flush()
        s.add(attempt(hook.id))
        s.add(job())
        s.commit()
        stored = s.scalars(select(Webhook)).one()
        assert (stored.events, stored.workspace_ids, stored.include_private, stored.active) == (["*"], [], False, True)
        assert (stored.secret, stored.secret_rotated_at, stored.meta) == (SECRET, None, {})
        tried = s.scalars(select(WebhookAttempt)).one()
        assert (tried.status_code, tried.error, tried.response, tried.succeeded, tried.private) == (
            None,
            None,
            "",
            False,
            False,
        )
        queued = s.scalars(select(Job)).one()
        assert (queued.status, queued.attempts, queued.last_error, queued.locked_until) == ("queued", 0, None, None)
        assert queued.finished_at is None


def test_a_job_has_one_of_four_statuses(part_c_engine: Engine) -> None:
    migrate(part_c_engine)
    with Database(part_c_engine).session(TENANT) as s:
        for status in ("queued", "running", "done", "failed"):
            s.add(job(status=status))
        s.commit()
        s.add(job(status="waiting"))
        with pytest.raises(IntegrityError):
            s.commit()


def test_an_attempt_belongs_to_a_webhook_of_its_tenant(part_c_engine: Engine) -> None:
    migrate(part_c_engine)
    db = Database(part_c_engine)
    with db.session("other") as s:
        theirs = webhook()
        s.add(theirs)
        s.commit()
        theirs_id = theirs.id
    with db.session(TENANT) as s:
        s.add(attempt(theirs_id))
        with pytest.raises(IntegrityError):
            s.commit()


def test_downgrade_to_0007_drops_the_three_tables_and_upgrade_again(part_c_engine: Engine) -> None:
    migrate(part_c_engine)
    with Database(part_c_engine).session(TENANT) as s:
        hook = webhook()
        s.add(hook)
        s.flush()
        s.add_all([attempt(hook.id), job()])
        s.commit()
    to_revision(part_c_engine, "0007", down=True)
    assert not NEW_TABLES & set(inspect(part_c_engine).get_table_names())
    migrate(part_c_engine)
    assert schema_diff(part_c_engine) == []
    with Database(part_c_engine).session(TENANT) as s:
        assert s.scalars(select(Webhook)).all() == []
        assert s.scalars(select(Job)).all() == []
