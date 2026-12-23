"""A series' quota checks read the usage once for the whole write, not once per occurrence (M2 spec §7.3): each
occurrence's check is counted against the stored usage and the occurrences before it, kept in memory (`QuotaLedger`).
The results are the per-occurrence check's (test_series_quota_ledger.py)."""

from collections.abc import Generator
from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import event, select

from open_scheduler.schemas import SeriesPatch
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import QuotaUsage

from .build import alloc
from .quota_build import Office, annual_leave, days_off, make_office, midnight
from .series_build import repeat

COUNT = 12


@pytest.fixture
def office(s: SchedulerSession) -> Office:
    return make_office(s)


@contextmanager
def usage_reads(db: Database) -> Generator[list[str]]:
    """The SELECTs on the usage table run meanwhile."""
    found: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        if statement.lstrip().upper().startswith("SELECT") and "os_quota_usage" in statement:
            found.append(statement)

    event.listen(db.engine, "before_cursor_execute", record)
    try:
        yield found
    finally:
        event.remove(db.engine, "before_cursor_execute", record)


def weekly_vacation(s: SchedulerSession, office: Office) -> Any:
    return repeat(
        s,
        office.vacation,
        midnight(date(2027, 1, 4)),
        midnight(date(2027, 1, 6)),
        office.alice,
        rule=f"FREQ=WEEKLY;COUNT={COUNT}",
        on_conflict="skip",
    )


def test_creating_a_series_reads_the_usage_once(s: SchedulerSession, db: Database, office: Office) -> None:
    annual_leave(s, office, allowance=Decimal(20))
    days_off(s, office, office.alice, date(2027, 1, 1))  # usage stored before the series
    with usage_reads(db) as reads:
        made = weekly_vacation(s, office)
    assert (len(made.bookings), len(made.skipped)) == (9, 3)  # 1 + 9 × 2 days of 20; the rest is over
    assert len(reads) <= 1, reads


def test_changing_a_series_resources_reads_the_usage_once(s: SchedulerSession, db: Database, office: Office) -> None:
    annual_leave(s, office, allowance=Decimal(30), on_exceed="warn")
    days_off(s, office, office.alice, date(2027, 1, 1))
    made = weekly_vacation(s, office)
    with usage_reads(db) as reads:
        changed = s.series.update(made.id, SeriesPatch(resources=[alloc(office.bob)]))
    assert len(changed.bookings) == COUNT
    # the quotas the occurrences use, their stored rows, and the usage of Alice and Bob
    assert len(reads) <= 3, reads


def test_moving_a_series_reads_the_usage_once(s: SchedulerSession, db: Database, office: Office) -> None:
    annual_leave(s, office, allowance=Decimal(30), on_exceed="warn")
    days_off(s, office, office.alice, date(2027, 1, 1))
    made = weekly_vacation(s, office)
    with usage_reads(db) as reads:
        moved = s.series.update(made.id, SeriesPatch(start=midnight(date(2027, 1, 5)), end=midnight(date(2027, 1, 7))))
    assert len(moved.bookings) == COUNT
    assert len(reads) <= 2, reads  # the quotas the occurrences use, and Alice's usage
    with s._ctx.read() as session:  # pyright: ignore[reportPrivateUsage]
        stored = session.scalars(select(QuotaUsage)).all()
    assert len(stored) == 1 + 2 * COUNT  # Alice's New Year's Day, and two days for each occurrence
