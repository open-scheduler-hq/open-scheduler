"""Migration 0020: `os_notice_recipient.deleted`, what a deletion's notice may tell its recipient of what was deleted;
empty for the notices there are. Downgrading drops it and keeps the notices."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import event, inspect, select, text
from sqlalchemy.engine import Engine

from open_scheduler.ids import uuid7
from open_scheduler.storage import Database, migrate
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Notice, NoticeRecipient

from .migration_helpers import to_revision

NOW = datetime(2026, 12, 7, tzinfo=UTC)


@pytest.fixture
def m9_engine(empty_engine: Engine) -> Engine:
    """A database at revision 0019 with a notice for Bob; on SQLite with foreign keys on."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    migrate(empty_engine)
    with Database(empty_engine).session("acme") as s:
        notice = Notice(
            id=uuid7(), tenant_id="acme", kind="booking.deleted", subject_kind="booking", subject_id=uuid7(),
            event_id=uuid7(), event_seq=1, actor="alice", values={}, created_at=NOW, updated_at=NOW,
        )  # fmt: skip
        s.add(notice)
        s.flush()
        s.add(NoticeRecipient(tenant_id="acme", notice_id=notice.id, user_id="bob", created_at=NOW, updated_at=NOW))
        s.commit()
    to_revision(empty_engine, "0019", down=True)
    return empty_engine


def columns(engine: Engine) -> set[str]:
    return {str(c["name"]) for c in inspect(engine).get_columns("os_notice_recipient")}


def test_upgrade_adds_the_column_and_keeps_the_notices(m9_engine: Engine) -> None:
    assert "deleted" not in columns(m9_engine)
    migrate(m9_engine)
    assert schema_diff(m9_engine) == []
    with Database(m9_engine).session("acme") as s:
        assert [(row.user_id, row.deleted) for row in s.scalars(select(NoticeRecipient))] == [("bob", None)]


def test_downgrade_drops_it_and_keeps_the_notices(m9_engine: Engine) -> None:
    migrate(m9_engine)
    to_revision(m9_engine, "0019", down=True)
    assert "deleted" not in columns(m9_engine)
    with m9_engine.connect() as connection:
        assert connection.execute(text("SELECT user_id FROM os_notice_recipient")).scalars().all() == ["bob"]
