"""Jobs (M3 spec §7.1): work a write leaves for later, queued in the write's own transaction, so a write that rolls
back queues nothing.

`os_job` is a system table: the tenant filter doesn't touch it. A worker claims due jobs of every tenant through the
engine (`claim`), holding each for a lease; runs each with a context of the job's own tenant (`run`); and records the
outcome (`finish`, `retry`, `fail`) only while its claim still holds, that is while the job is `running` with the
`attempts` the claim left. A job whose lease ran out (its worker crashed) is claimed again, so a job runs at least
once, and never twice at the same time. A failed attempt runs again on its kind's schedule; after the last one, the job
is `failed`. Done jobs are deleted after 7 days, failed ones after 30 (`prune`).

Each kind of job registers in `KINDS`: the function that runs one attempt, its retry schedule, and the lane its jobs run
in, if any. A tenant's jobs in one lane run one at a time, the earliest due first: a webhook's deliveries share a lane,
so a receiver that doesn't answer holds one of the worker's threads, not all of them.
"""

import logging
import random
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal

from sqlalchemy import ColumnElement, and_, delete, or_, select, update
from sqlalchemy.orm import Session, aliased

from ..hooks import SYSTEM_USER_ID, User
from ..ids import uuid7
from ..storage import Database
from ..storage.models import Job
from ..storage.tenant import session_tenant

if TYPE_CHECKING:
    from . import Scheduler
    from .context import Context

__all__ = [
    "KEEP_DONE",
    "KEEP_FAILED",
    "KINDS",
    "LEASE",
    "SYSTEM_USER",
    "Claimed",
    "GiveUp",
    "JobsRun",
    "Kind",
    "Outcome",
    "Retry",
    "Running",
    "claim",
    "fail",
    "finish",
    "next_run",
    "prune",
    "queue",
    "queued",
    "retry",
    "run",
]

LEASE: Final = timedelta(minutes=5)
KEEP_DONE: Final = timedelta(days=7)
KEEP_FAILED: Final = timedelta(days=30)
SYSTEM_USER: Final = User(id=SYSTEM_USER_ID, display_name="Open Scheduler")  # the actor of what jobs write

_QUEUED: Final = "open_scheduler.jobs_queued"  # in a write session's `info`: the write queued jobs
_MAX_ERROR: Final = 2000  # characters of an error kept in `last_error`
_MAX_LANE: Final = 255  # characters of a lane, as `os_job.lane` holds them

_log = logging.getLogger(__name__)
_random = random.Random()

Outcome = Literal["done", "retried", "failed", "lost"]


@dataclass(frozen=True)
class Claimed:
    """A job a worker claimed. `attempt` is the job's `attempts` after the claim (1 the first time): it names the
    claim, and only the claim that still holds records an outcome."""

    id: uuid.UUID
    tenant_id: str
    kind: str
    payload: dict[str, Any]
    attempt: int


@dataclass(frozen=True)
class Running:
    """What a kind's run function gets: the claimed job; a context of the job's tenant, acting as `SYSTEM_USER` without
    hooks (it may see and do everything in that tenant, and nothing in another); and the scheduler, for its settings."""

    job: Claimed
    ctx: "Context"
    scheduler: "Scheduler"


@dataclass(frozen=True)
class Kind:
    """A kind of job. `run` does one attempt and returns when it succeeded. Raising `Retry`, or anything else, fails
    the attempt: the job runs again `retries[n - 1]` later, n being its attempts so far, each wait up to `jitter` of
    itself longer at random; after the last wait's attempt, the job is `failed`. Raising `GiveUp` fails it at once.

    `lane`, given a job's payload, names the lane the job runs in (None: none), 1 to 255 characters: a tenant's jobs in
    one lane run one at a time, the earliest due first, so jobs that hang hold one of the worker's threads, not all of
    them. A job that fails comes due again after the lane's jobs due before it."""

    run: Callable[[Running], None]
    retries: tuple[timedelta, ...] = ()
    jitter: float = 0.0
    lane: Callable[[dict[str, Any]], str | None] | None = None


KINDS: dict[str, Kind] = {}  # each kind's module registers it


class Retry(Exception):
    """This attempt failed: run the job again on its kind's schedule, or at `not_before` if that is later (a
    receiver's `Retry-After`)."""

    def __init__(self, error: str, *, not_before: datetime | None = None) -> None:
        super().__init__(error)
        self.not_before = not_before


class GiveUp(Exception):
    """The job can't succeed (what it was for is gone): fail it now, without running it again."""


@dataclass(frozen=True)
class JobsRun:
    """What `Scheduler.run_due_jobs` did: jobs done, to run again later, and failed."""

    done: int
    retried: int
    failed: int


def queue(s: Session, kind: str, payload: dict[str, Any], *, now: datetime, run_at: datetime | None = None) -> Job:
    """Queue a job of the session's tenant in the session's write, due at `run_at` (default: `now`, the scheduler's
    time). A write that rolls back queues nothing (M3 spec §7.1); after its commit, `Context.write` wakes this
    process's worker. Raises `ValueError` for a kind not in `KINDS`, or a lane its kind names that isn't 1 to 255
    characters."""
    found = KINDS.get(kind)
    if found is None:
        raise ValueError(f"unknown job kind {kind!r}")
    lane = found.lane(payload) if found.lane is not None else None
    if lane is not None and not 1 <= len(lane) <= _MAX_LANE:
        raise ValueError(f"a job's lane is 1 to {_MAX_LANE} characters, not {len(lane)}")
    job = Job(
        id=uuid7(),
        tenant_id=session_tenant(s),
        kind=kind,
        lane=lane,
        payload=payload,
        run_at=run_at or now,
        attempts=0,
        status="queued",
        created_at=now,
    )
    s.add(job)
    s.info[_QUEUED] = True
    return job


def queued(s: Session) -> bool:
    """Whether the write in this session queued jobs."""
    return bool(s.info.get(_QUEUED))


def _due(job: type[Job], now: datetime) -> ColumnElement[bool]:
    return or_(
        and_(job.status == "queued", job.run_at <= now),
        and_(job.status == "running", job.locked_until <= now),
    )


def _first_in_lane(now: datetime) -> ColumnElement[bool]:
    """A job without a lane, or one no other job of its tenant's lane is ahead of: running (its lease holds), or due
    before it. A lane's earliest due job is the only one a claim may take, so claims at the same time, which skip the
    rows other claims locked, never take two jobs of one lane."""
    other = aliased(Job)
    ahead = (
        select(other.id)
        .where(
            other.tenant_id == Job.tenant_id,
            other.lane == Job.lane,
            other.status.in_(("queued", "running")),  # as `ix_os_job_lane` finds them
            other.id != Job.id,
            or_(
                and_(other.status == "running", other.locked_until > now),
                and_(
                    _due(other, now),
                    or_(other.run_at < Job.run_at, and_(other.run_at == Job.run_at, other.id < Job.id)),
                ),
            ),
        )
        .exists()
    )
    return or_(Job.lane.is_(None), ~ahead)


def claim(db: Database, now: datetime, *, limit: int, lease: timedelta = LEASE) -> list[Claimed]:
    """Claim up to `limit` due jobs of any tenant, the earliest first: `queued` ones whose `run_at` has come, and
    `running` ones whose lease ran out; of a lane, only its earliest due job, while none of its jobs runs. Each becomes
    `running` with one more attempt, held until `now + lease`. Claims at the same time never take the same job: on
    PostgreSQL a claim skips the rows another one locked (FOR UPDATE SKIP LOCKED); on SQLite, which has RETURNING only
    since 3.35, claims run one at a time (BEGIN IMMEDIATE), selecting the due jobs, updating them, then reading them
    back."""
    values = {"status": "running", "attempts": Job.attempts + 1, "locked_until": now + lease}
    columns = (Job.id, Job.tenant_id, Job.kind, Job.payload, Job.attempts, Job.run_at)
    due = select(Job.id).where(_due(Job, now), _first_in_lane(now)).order_by(Job.run_at, Job.id).limit(limit)
    with db.system_write() as connection:
        if db.dialect_name == "postgresql":
            locked = due.with_for_update(skip_locked=True).cte("due")
            statement = update(Job).where(Job.id == locked.c.id).values(values).returning(*columns)
            rows = connection.execute(statement).all()
        else:
            ids = list(connection.execute(due).scalars())
            if not ids:
                return []
            connection.execute(update(Job).where(Job.id.in_(ids)).values(values))
            rows = connection.execute(select(*columns).where(Job.id.in_(ids))).all()
    rows = sorted(rows, key=lambda row: (row.run_at, row.id))
    return [Claimed(row.id, row.tenant_id, row.kind, row.payload, row.attempts) for row in rows]


def _settle(db: Database, job: Claimed, **values: object) -> bool:
    """Change the job as `values` say if `job`'s claim still holds, and end its lease; whether it did."""
    with db.system_write() as connection:
        result = connection.execute(
            update(Job)
            .where(Job.id == job.id, Job.status == "running", Job.attempts == job.attempt)
            .values(locked_until=None, **values)
        )
        return result.rowcount == 1


def _cut(error: str) -> str:
    return error if len(error) <= _MAX_ERROR else error[: _MAX_ERROR - 1] + "…"


def finish(db: Database, job: Claimed, now: datetime) -> bool:
    """Record that the claim's attempt succeeded: the job is `done`. False, and nothing changes, when the claim no
    longer holds: its lease ran out and another claim took the job over."""
    return _settle(db, job, status="done", finished_at=now)


def retry(db: Database, job: Claimed, run_at: datetime, error: str) -> bool:
    """Record that the claim's attempt failed with `error` and the job runs again at `run_at`; False, and nothing
    changes, when the claim no longer holds."""
    return _settle(db, job, status="queued", run_at=run_at, last_error=_cut(error))


def fail(db: Database, job: Claimed, error: str, now: datetime) -> bool:
    """Record that the job failed for good with `error`; False, and nothing changes, when the claim no longer holds."""
    return _settle(db, job, status="failed", last_error=_cut(error), finished_at=now)


def prune(db: Database, now: datetime) -> int:
    """Delete the jobs done more than 7 days before `now` and those failed more than 30 days before (M3 spec §7.1);
    returns how many. The worker runs it daily."""
    with db.system_write() as connection:
        result = connection.execute(
            delete(Job).where(
                or_(
                    and_(Job.status == "done", Job.finished_at < now - KEEP_DONE),
                    and_(Job.status == "failed", Job.finished_at < now - KEEP_FAILED),
                )
            )
        )
        return result.rowcount


def next_run(kind: Kind, attempt: int, now: datetime, not_before: datetime | None = None) -> datetime | None:
    """When a job of `kind` runs again after its attempt number `attempt` failed at `now`: the schedule's wait, up to
    the kind's jitter longer, or `not_before` if later. None when that attempt was the schedule's last."""
    if attempt > len(kind.retries):
        return None
    at = now + kind.retries[attempt - 1] * (1 + kind.jitter * _random.random())
    return max(at, not_before) if not_before is not None else at


def run(scheduler: "Scheduler", job: Claimed) -> Outcome:
    """Run a claimed job with its kind, then record the outcome while the claim holds ("lost" when it no longer does:
    the lease ran out and another claim took the job over). The worker and `Scheduler.run_due_jobs` run jobs here.

    The job runs with a context of its own tenant, acting as `SYSTEM_USER` without hooks. Anything it raises fails the
    attempt and is logged, so a bug in a kind, or a database that's briefly gone, costs a retry, never the worker;
    `GiveUp` fails the job at once. A job of a kind nobody registered fails."""
    from .context import Context  # context.py imports this module (`queued`)

    db = scheduler.db
    ctx = Context(db, job.tenant_id, SYSTEM_USER, None, scheduler.plugins, scheduler.clock)
    kind = KINDS.get(job.kind)
    if kind is None:
        _log.error("job %s of tenant %r has an unknown kind %r", job.id, job.tenant_id, job.kind)
        return _failed(db, job, f"unknown job kind {job.kind!r}", ctx.now())
    try:
        kind.run(Running(job, ctx, scheduler))
    except GiveUp as error:
        _log.warning("job %s (%s) of tenant %r gave up: %s", job.id, job.kind, job.tenant_id, error)
        return _failed(db, job, str(error), ctx.now())
    except Retry as error:
        _log.info("job %s (%s) of tenant %r runs again: %s", job.id, job.kind, job.tenant_id, error)
        return _again(db, kind, job, str(error), ctx.now(), error.not_before)
    except Exception as error:
        _log.exception("job %s (%s) of tenant %r failed on attempt %d", job.id, job.kind, job.tenant_id, job.attempt)
        return _again(db, kind, job, f"{type(error).__name__}: {error}", ctx.now(), None)
    return "done" if finish(db, job, ctx.now()) else "lost"


def _again(db: Database, kind: Kind, job: Claimed, error: str, now: datetime, not_before: datetime | None) -> Outcome:
    at = next_run(kind, job.attempt, now, not_before)
    if at is None:
        return _failed(db, job, error, now)
    return "retried" if retry(db, job, at, error) else "lost"


def _failed(db: Database, job: Claimed, error: str, now: datetime) -> Outcome:
    return "failed" if fail(db, job, error, now) else "lost"
