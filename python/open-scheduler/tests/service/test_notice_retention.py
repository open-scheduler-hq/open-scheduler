"""Notice retention (M7 spec §2.6): notices older than `notice_retention` (default 90 days) go with their recipients,
in every tenant, through `Scheduler.prune_notices`, the worker's maintenance and `open-scheduler events prune`."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from open_scheduler.ids import uuid7
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Notice, NoticeRecipient

from .test_worker import LONG, eventually

NOW = datetime(2026, 12, 7, tzinfo=UTC)


def old_notice(
    db: Database, tenant: str, age: timedelta, now: datetime = NOW, users: tuple[str, ...] = ("bob",)
) -> uuid.UUID:
    """A notice made `age` before `now`, for `users`."""
    made = now - age
    with db.session(tenant) as s:
        notice = Notice(
            id=uuid7(), tenant_id=tenant, kind="booking.changed", workspace_id=None, subject_kind="booking",
            subject_id=uuid7(), event_id=uuid7(), event_seq=1, write_id=None, actor="alice", comment=None, values={},
            created_at=made, updated_at=made,
        )  # fmt: skip
        s.add(notice)
        s.flush()
        for user in users:
            s.add(
                NoticeRecipient(tenant_id=tenant, notice_id=notice.id, user_id=user, created_at=made, updated_at=made)
            )
        s.commit()
        return notice.id


def kept(db: Database, tenant: str) -> tuple[set[uuid.UUID], set[uuid.UUID]]:
    """The tenant's notices, and the notices its recipients' rows name."""
    with db.session(tenant) as s:
        return set(s.scalars(select(Notice.id))), set(s.scalars(select(NoticeRecipient.notice_id)))


def test_notices_older_than_the_retention_go_with_their_recipients_in_every_tenant(db: Database) -> None:
    old = [old_notice(db, tenant, timedelta(days=91), users=("bob", "eve")) for tenant in ("acme", "globex")]
    recent = old_notice(db, "acme", timedelta(days=89))
    scheduler = Scheduler(db, load_entry_points=False, clock=lambda: NOW)
    assert scheduler.prune_notices() == 2
    assert kept(db, "acme") == ({recent}, {recent})
    assert kept(db, "globex") == (set(), set())
    assert scheduler.prune_notices() == 0
    assert old[0] not in kept(db, "acme")[0]


def test_the_retention_is_a_setting_of_at_least_an_hour(db: Database) -> None:
    old_notice(db, "acme", timedelta(hours=3))
    with pytest.raises(ValueError, match="notice_retention"):
        Scheduler(db, load_entry_points=False, notice_retention=timedelta(minutes=59))
    scheduler = Scheduler(db, load_entry_points=False, clock=lambda: NOW, notice_retention=timedelta(hours=2))
    assert scheduler.notice_retention == timedelta(hours=2)
    assert scheduler.prune_notices() == 1


def test_a_retention_reaching_past_the_calendar_prunes_nothing(db: Database) -> None:
    old_notice(db, "acme", timedelta(days=91))
    scheduler = Scheduler(db, load_entry_points=False, clock=lambda: NOW, notice_retention=timedelta(days=999_999_999))
    assert scheduler.prune_notices() == 0


def test_the_worker_prunes_notices_when_it_starts(db: Database) -> None:
    old_notice(db, "acme", timedelta(days=91))
    scheduler = Scheduler(db, load_entry_points=False, clock=lambda: NOW)
    try:
        scheduler.start_worker(poll_every=LONG)
        eventually(lambda: kept(db, "acme") == (set(), set()))
    finally:
        scheduler.stop_worker()
