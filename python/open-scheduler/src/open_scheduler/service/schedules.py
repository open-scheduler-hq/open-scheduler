"""Periodic schedules (M8 spec §4.1; plan decisions 1–7): every slot, one job of the schedule's kind per tenant, queued
once by whichever worker gets there first, under a unique key.

Fanned out when queued, rather than by a job of no tenant: a kind always runs in a tenant, with a context, as every
other job does, and one tenant's failure retries alone.
"""

import uuid
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any, Final

from sqlalchemy import Engine, Table, select
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ..engine.durations import parse_duration
from ..ids import uuid7
from ..plugins.declarations import Schedule
from ..storage import Database
from ..storage.models import Job, Workspace
from . import jobs

__all__ = [
    "CORE_SCHEDULES",
    "MAX_EVERY",
    "MIN_EVERY",
    "check_every",
    "queue_keyed",
    "queue_now",
    "queue_slot",
    "slot_key",
    "slot_start",
    "tenants_with_workspaces",
]

MIN_EVERY: Final = timedelta(minutes=5)
MAX_EVERY: Final = timedelta(days=1)
_EPOCH: Final = datetime(1970, 1, 1, tzinfo=UTC)
_DAY: Final = timedelta(days=1)

CORE_SCHEDULES: dict[str, Schedule] = {}
"""The library's own schedules (plan decision 3), registered by the modules whose kinds they run, as `jobs.KINDS`."""


def check_every(text: str) -> timedelta:
    """`every` as a timedelta: an ISO 8601 duration without years or months, from `PT5M` to `P1D`, that divides a day
    evenly, so slots line up with midnight UTC. Raises ValueError otherwise."""
    duration = parse_duration(text)
    if duration.years or duration.months:
        raise ValueError(f"{text!r} has years or months; give it in weeks, days, hours, minutes or seconds")
    every = timedelta(
        weeks=duration.weeks,
        days=duration.days,
        hours=duration.hours,
        minutes=duration.minutes,
        seconds=duration.seconds,
    )
    if not MIN_EVERY <= every <= MAX_EVERY:
        raise ValueError(f"{text!r} isn't from PT5M to P1D")
    if _DAY % every:
        raise ValueError(f"{text!r} doesn't divide a day evenly")
    return every


def slot_start(now: datetime, every: timedelta) -> datetime:
    """The start of the slot `now` falls in: slots of `every` counted from the Unix epoch, in UTC."""
    return _EPOCH + (now - _EPOCH) // every * every


def slot_key(name: str, slot: datetime, tenant: str) -> str:
    return f"schedule:{name}:{slot.astimezone(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')}:{tenant}"


def tenants_with_workspaces(engine: Engine) -> list[str]:
    """The tenants that have workspaces: a schedule's tenants unless it says otherwise."""
    table: Table = Workspace.__table__  # pyright: ignore[reportAssignmentType]
    with engine.connect() as connection:
        return sorted(connection.scalars(select(table.c.tenant_id).distinct()))


def queue_keyed(
    db: Database,
    rows: list[tuple[str, str, dict[str, Any], str | None, str]],
    now: datetime,
) -> dict[str, uuid.UUID]:
    """Insert jobs (tenant, kind, payload, lane, key), each unless a job with its key exists: `ON CONFLICT DO NOTHING`
    on both databases, in one system write. Returns the inserted jobs' ids by key, and wakes this process's worker if
    any."""
    if not rows:
        return {}
    table: Table = Job.__table__  # pyright: ignore[reportAssignmentType]
    insert = postgresql_insert if db.dialect_name == "postgresql" else sqlite_insert
    inserted: dict[str, uuid.UUID] = {}
    with db.system_write() as connection:
        for tenant, kind, payload, lane, key in rows:
            job_id = uuid7()
            statement = (
                insert(table)
                .values(
                    id=job_id,
                    tenant_id=tenant,
                    kind=kind,
                    lane=lane,
                    payload=payload,
                    run_at=now,
                    attempts=0,
                    status="queued",
                    created_at=now,
                    key=key,
                )
                .on_conflict_do_nothing(index_elements=["key"])
                .returning(table.c.id)
            )
            # RETURNING, not rowcount: psycopg reports -1 for these inserts, conflict or not (test-pg).
            if connection.execute(statement).first() is not None:
                inserted[key] = job_id
    if inserted:
        db.jobs_queued()
    return inserted


def queue_slot(
    db: Database,
    schedule: Schedule,
    kinds: Mapping[str, jobs.Kind],
    now: datetime,
    tenants: Callable[[Engine], list[str]] | None = None,
) -> list[str]:
    """Queue `schedule`'s jobs for the slot `now` falls in, one per tenant, each keyed by the schedule, the slot and the
    tenant. Returns the keys inserted (none when another worker queued them first)."""
    every = check_every(schedule.every)
    slot = slot_start(now, every)
    kind = kinds[schedule.job_kind]
    found = (tenants or schedule.tenants or tenants_with_workspaces)(db.engine)
    rows: list[tuple[str, str, dict[str, Any], str | None, str]] = []
    for tenant in found:
        payload: dict[str, Any] = {"schedule": schedule.name, "slot": slot.isoformat()}
        lane = kind.lane(payload) if kind.lane is not None else None
        rows.append((tenant, schedule.job_kind, payload, lane, slot_key(schedule.name, slot, tenant)))
    return list(queue_keyed(db, rows, now))


def queue_now(db: Database, schedule: Schedule, kind: jobs.Kind, tenant: str, now: datetime) -> uuid.UUID:
    """Queue `schedule`'s job for one tenant now, outside its slots (`POST /v1/schedules/{name}/run`; plan decision
    6), under a key of its own, and return its id."""
    payload: dict[str, Any] = {"schedule": schedule.name, "slot": now.astimezone(UTC).isoformat()}
    lane = kind.lane(payload) if kind.lane is not None else None
    key = f"schedule:{schedule.name}:manual:{tenant}:{uuid7().hex}"
    return queue_keyed(db, [(tenant, schedule.job_kind, payload, lane, key)], now)[key]
