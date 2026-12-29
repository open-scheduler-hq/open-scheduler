"""Jobs (M3 spec §7.1): work a write leaves for later, queued in the write's own transaction, so a write that rolls
back queues nothing.

`os_job` is a system table: the tenant filter doesn't touch it. A worker claims due jobs of every tenant through the
engine (`claim`), holding each for a lease; runs each with a context of the job's own tenant (`run`); and records the
outcome (`finish`, `retry`, `fail`) only while its claim still holds, that is while the job is `running` with the
`attempts` the claim left; while another write holds SQLite, that is tried again until it's free (`record`). A job whose
lease ran out (its worker crashed) is claimed again, so a job runs at least once, and never twice at the same time. A
failed attempt runs again on its kind's schedule; after the last one, the job is `failed`. Done jobs are deleted after 7
days, failed ones after 30 (`prune`).

Each kind of job registers in `KINDS`: the function that runs one attempt, its retry schedule, and the lane its jobs run
in, if any. A tenant's jobs in one lane run one at a time, the earliest due first: a webhook's deliveries share a lane,
so a receiver that doesn't answer holds one of the worker's threads, not all of them. A kind may also limit how many of
its jobs run at once in all, whoever's they are and whichever workers run them (`max_running`), and name a share of
kinds whose jobs of one tenant take at most part of a worker's threads (`share`: webhooks' deliveries and pings, which
wait on other servers). Plugins' kinds belong to the scheduler that has the plugin (`Scheduler.kinds`, M4 spec §4.1): a
worker claims only the kinds its scheduler knows, so a process without a plugin leaves that plugin's jobs to one with it
(§4.3).

Tenants take turns (M3 spec §7.2): a claim takes the due jobs of the tenants with the fewest jobs running first, each
tenant's earliest due first, so one tenant's backlog never holds up another's jobs.
"""

import copy
import logging
import random
import threading
import time
import uuid
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from functools import cached_property
from typing import TYPE_CHECKING, Any, Final, Literal, TypeVar, cast

from sqlalchemy import ColumnElement, Connection, and_, case, delete, func, literal, or_, select, text, update
from sqlalchemy.orm import Session, aliased

from ..hooks import SYSTEM_USER_ID, User
from ..ids import uuid7
from ..storage import Database, database_busy
from ..storage.models import Job
from ..storage.tenant import session_tenant

if TYPE_CHECKING:
    from . import Scheduler, SchedulerSession
    from .context import Context

__all__ = [
    "BUSY_AGAIN",
    "BUSY_AT_MOST",
    "KEEP_DONE",
    "KEEP_FAILED",
    "KINDS",
    "LEASE",
    "RECORD_AGAIN",
    "RECORD_FOR",
    "SYSTEM_USER",
    "UNKNOWN_AFTER",
    "UNKNOWN_KIND",
    "Claimed",
    "GiveUp",
    "JobsRun",
    "Kind",
    "Outcome",
    "Retry",
    "Running",
    "Shares",
    "claim",
    "fail",
    "fail_unknown",
    "finish",
    "limits_of",
    "next_run",
    "prune",
    "queue",
    "queued",
    "record",
    "retry",
    "run",
    "shares_of",
]

LEASE: Final = timedelta(minutes=5)
RECORD_FOR = LEASE  # how long what a job did is tried to be recorded while the database is busy; tests make it short
RECORD_AGAIN = timedelta(seconds=1)  # the pause between two tries, each of which waits for the lock itself
BUSY_AGAIN = timedelta(minutes=1)  # when a job runs again that was refused only because the database is busy
BUSY_AT_MOST: Final = 60  # how often that costs a job no attempt, about an hour; then it's a failure like any other
KEEP_DONE: Final = timedelta(days=7)
KEEP_FAILED: Final = timedelta(days=30)
UNKNOWN_AFTER: Final = timedelta(days=30)  # how long a job no worker knows waits before maintenance fails it
UNKNOWN_KIND: Final = "no worker knows this job's kind"  # its `last_error` then
SYSTEM_USER: Final = User(id=SYSTEM_USER_ID, display_name="Open Scheduler")  # the actor of what jobs write

_QUEUED: Final = "open_scheduler.jobs_queued"  # in a write session's `info`: the write queued jobs
_BUSY: Final = "open_scheduler.busy"  # in a put-off job's stored payload: how often it was; its kind never sees it
_MAX_ERROR: Final = 2000  # characters of an error kept in `last_error`
_MAX_LANE: Final = 255  # characters of a lane, as `os_job.lane` holds them
_LIMITS_LOCK: Final = text("SELECT pg_try_advisory_xact_lock(hashtext('open_scheduler.job_limits'))")

_log = logging.getLogger(__name__)
_random = random.Random()

T = TypeVar("T")
Outcome = Literal["done", "retried", "failed", "lost"]


@dataclass(frozen=True)
class Claimed:
    """A job a worker claimed. `attempt` is the job's `attempts` after the claim (1 the first time): it names the
    claim, and only the claim that still holds records an outcome. `busy`: how often the job was put off because the
    database was busy (`_put_off`)."""

    id: uuid.UUID
    tenant_id: str
    kind: str
    payload: dict[str, Any]
    attempt: int
    busy: int = 0


@dataclass(frozen=True)
class Running:
    """What a kind's run function gets: the claimed job; a context of the job's tenant, acting as `SYSTEM_USER` (a
    plugin's kind: as `plugin:<name>`) without hooks, so it may see and do everything in that tenant, and nothing in
    another; and the scheduler, for its settings.

    For plugins, `job` and `session` are the supported part. `ctx` and `scheduler` are internals, for the library's own
    kinds: they may change in any 0.x release."""

    job: Claimed
    ctx: "Context"
    scheduler: "Scheduler"

    @cached_property
    def session(self) -> "SchedulerSession":
        """The job's `SchedulerSession` (M4 spec §4.1): the services, `read()`, `write()` and `authorize`, acting as the
        context's user. What it writes records that user as the actor of its events."""
        from . import SchedulerSession  # the package imports this module

        return SchedulerSession(self.ctx, self.scheduler.hub, secrets=self.scheduler.secrets)


@dataclass(frozen=True)
class Kind:
    """A kind of job. `run` does one attempt and returns when it succeeded. Raising `Retry`, or anything else, fails
    the attempt: the job runs again `retries[n - 1]` later, n being its attempts so far, each wait up to `jitter` of
    itself longer at random; after the last wait's attempt, the job is `failed`. Raising `GiveUp` fails it at once.

    `lane`, given a job's payload, names the lane the job runs in (None: none), 1 to 255 characters: a tenant's jobs in
    one lane run one at a time, the earliest due first, so jobs that hang hold one of the worker's threads, not all of
    them. A job that fails comes due again after the lane's jobs due before it.

    `plugin`: the plugin whose kind it is (None: the core's). Its jobs act as `plugin:<name>`.

    `max_running`: at most this many of the kind's jobs run at once, of every tenant and on every worker together (None:
    no limit), so a kind with long jobs leaves threads to the others. The rest stay queued, the earliest due next. A
    crashed worker's job counts until its lease runs out.

    `share`: the name of a share of kinds (None: none) whose jobs of one tenant take at most half of a worker's threads
    (at least one) at once, so jobs that wait on other servers leave threads for the other tenants (`Shares`)."""

    run: Callable[[Running], None]
    retries: tuple[timedelta, ...] = ()
    jitter: float = 0.0
    lane: Callable[[dict[str, Any]], str | None] | None = None
    plugin: str | None = None
    max_running: int | None = None
    share: str | None = None


@dataclass(frozen=True)
class Shares:
    """What a worker's claim leaves to the other tenants (M3 spec §7.2): of the kinds of each share (`kinds`: a share's
    name and its kinds, `shares_of`), one tenant's jobs take at most `most` of the worker's threads; `held` counts those
    the worker runs now, by tenant and share."""

    kinds: Mapping[str, Collection[str]]
    most: int
    held: Mapping[tuple[str, str], int] = field(default_factory=dict[tuple[str, str], int])


def shares_of(kinds: Mapping[str, Kind]) -> dict[str, list[str]]:
    """Each share and its kinds, in name order (`Kind.share`), for `Shares`."""
    found: dict[str, list[str]] = {}
    for name in sorted(kinds):
        share = kinds[name].share
        if share is not None:
            found.setdefault(share, []).append(name)
    return found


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
    process's worker. The kind is the core's (`KINDS`) or one of the plugins of the scheduler whose write this is.
    Raises `ValueError` for any other kind, or a lane its kind names that isn't 1 to 255 characters."""
    from .context import CONTEXT_KEY  # context.py imports this module

    found = KINDS.get(kind)
    ctx: Context | None = s.info.get(CONTEXT_KEY)
    if found is None and ctx is not None:
        found = ctx.plugins.job_kinds.get(kind)
    if found is None:
        raise ValueError(f"unknown job kind {kind!r}")
    return queue_known(s, kind, found, payload, now=now, run_at=run_at)


def queue_known(
    s: Session, name: str, kind: Kind, payload: dict[str, Any], *, now: datetime, run_at: datetime | None = None
) -> Job:
    """`queue` with the kind given: the library's notice jobs (M7 spec §2.6), whose kinds only schedulers with the
    host's `get_user` have."""
    lane = kind.lane(payload) if kind.lane is not None else None
    if lane is not None and not 1 <= len(lane) <= _MAX_LANE:
        raise ValueError(f"a job's lane is 1 to {_MAX_LANE} characters, not {len(lane)}")
    job = Job(
        id=uuid7(),
        tenant_id=session_tenant(s),
        kind=name,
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


def _first_in_lane(now: datetime, job: type[Job]) -> ColumnElement[bool]:
    """A job (`job`, the table or an alias of it) without a lane, or one no other job of its tenant's lane is ahead of:
    running (its lease holds), or due before it. A lane's earliest due job is the only one a claim may take, so claims
    at the same time, which skip the rows other claims locked, never take two jobs of one lane."""
    other = aliased(Job)
    ahead = (
        select(other.id)
        .where(
            other.tenant_id == job.tenant_id,
            other.lane == job.lane,
            other.status.in_(("queued", "running")),  # as `ix_os_job_lane` finds them
            other.id != job.id,
            or_(
                and_(other.status == "running", other.locked_until > now),
                and_(
                    _due(other, now),
                    or_(other.run_at < job.run_at, and_(other.run_at == job.run_at, other.id < job.id)),
                ),
            ),
        )
        .exists()
    )
    return or_(job.lane.is_(None), ~ahead)


def limits_of(kinds: Mapping[str, Kind]) -> dict[str, int]:
    """The kinds with a `max_running`, for `claim`."""
    return {name: kind.max_running for name, kind in kinds.items() if kind.max_running is not None}


def _within_limits(connection: Connection, now: datetime, limits: Mapping[str, int]) -> ColumnElement[bool]:
    """A job of a kind without a limit, or one its kind's limit has room for: of each limited kind, as many of the
    earliest due jobs a claim may take as there are places free, the kind's running jobs whose lease holds taking one
    each.

    Of the claims that see a limited kind's due jobs, one at a time takes them, so two at once never fill the same
    place: on PostgreSQL it holds an advisory lock until it commits, and a claim that finds the lock held leaves the
    limited kinds for a later one rather than wait, so a claim that hangs never holds up the other kinds; on SQLite
    claims run one at a time anyway."""
    waiting = connection.execute(select(Job.kind).where(_due(Job, now), Job.kind.in_(sorted(limits))).distinct())
    found = sorted(waiting.scalars())
    if not found:  # whatever is queued meanwhile waits for the next claim
        return Job.kind.not_in(sorted(limits))
    if connection.dialect.name == "postgresql" and not connection.execute(_LIMITS_LOCK).scalar_one():
        return Job.kind.not_in(sorted(limits))
    running = select(Job.kind, func.count()).where(Job.kind.in_(found), Job.status == "running", Job.locked_until > now)
    taken = {kind: count for kind, count in connection.execute(running.group_by(Job.kind))}
    allowed: list[ColumnElement[bool]] = [Job.kind.not_in(sorted(limits))]
    for kind in found:
        free = limits[kind] - taken.get(kind, 0)
        if free > 0:
            other = aliased(Job)
            first = select(other.id).where(other.kind == kind, _due(other, now), _first_in_lane(now, other))
            allowed.append(Job.id.in_(first.order_by(other.run_at, other.id).limit(free)))
    return or_(*allowed)


def claim(
    db: Database,
    now: datetime,
    *,
    limit: int,
    kinds: Collection[str],
    limits: Mapping[str, int] | None = None,
    lease: timedelta = LEASE,
    shares: Shares | None = None,
) -> list[Claimed]:
    """Claim up to `limit` due jobs of `kinds` (a scheduler's, M4 spec §4.3), of any tenant: `queued` ones whose
    `run_at` has come, and `running` ones whose lease ran out; of a lane, only its earliest due job, while none of its
    jobs runs; of a kind in `limits` (`limits_of`), no more than it leaves room for beside those that run; of a share's
    kinds in `shares`, no more of one tenant's than the worker has room for. Tenants take turns (M3 spec §7.2): the
    tenants with the fewest jobs running come first, and each tenant's earliest due job before its later ones, so one
    tenant's backlog never holds up another's. Each becomes `running` with one more attempt, held until `now + lease`;
    the others keep their attempts. Jobs of other kinds wait for a process that knows them. Claims at the same time
    never take the same job: on PostgreSQL a claim skips the rows another one locked (FOR UPDATE SKIP LOCKED); on
    SQLite, which has RETURNING only since 3.35, claims run one at a time (BEGIN IMMEDIATE), selecting the due jobs,
    updating them, then reading them back. Returns them the earliest due first."""
    values = {"status": "running", "attempts": Job.attempts + 1, "locked_until": now + lease}
    columns = (Job.id, Job.tenant_id, Job.kind, Job.payload, Job.attempts, Job.run_at)
    limited = {kind: most for kind, most in (limits or {}).items() if kind in kinds}
    with db.system_write() as connection:
        eligible = [_due(Job, now), Job.kind.in_(sorted(kinds)), _first_in_lane(now, Job)]
        if limited:
            eligible.append(_within_limits(connection, now, limited))
        ranked = _ranked(now, eligible, shares)
        if db.dialect_name == "postgresql":
            # The ranking is read, not locked; the rows it orders are locked here, skipping those another claim
            # holds, and checked again as they are once locked (a claim that committed meanwhile took them).
            due = (
                select(Job.id)
                .join(ranked, ranked.c.id == Job.id)
                .where(_due(Job, now), _first_in_lane(now, Job), *_room(ranked, shares))
                .order_by(ranked.c.turn, ranked.c.run_at, ranked.c.id)
                .limit(limit)
                .with_for_update(of=Job, skip_locked=True)
                .cte("due")
            )
            statement = update(Job).where(Job.id == due.c.id).values(values).returning(*columns)
            rows = connection.execute(statement).all()
        else:
            picked = (
                select(ranked.c.id)
                .where(*_room(ranked, shares))
                .order_by(ranked.c.turn, ranked.c.run_at, ranked.c.id)
                .limit(limit)
            )
            ids = list(connection.execute(picked).scalars())
            if not ids:
                return []
            connection.execute(update(Job).where(Job.id.in_(ids)).values(values))
            rows = connection.execute(select(*columns).where(Job.id.in_(ids))).all()
    rows = sorted(rows, key=lambda row: (row.run_at, row.id))
    return [_claimed(row.id, row.tenant_id, row.kind, row.payload, row.attempts) for row in rows]


def _claimed(id: uuid.UUID, tenant_id: str, kind: str, stored: Any, attempt: int) -> Claimed:
    """The claim is committed by now, so nothing here may raise: the jobs claimed with this one would wait for their
    leases. A payload that isn't an object, which only a row written past `queue` can hold, goes to its kind as it is;
    there's nowhere in it to count, so a busy database costs such a job an attempt."""
    if not isinstance(stored, dict):
        return Claimed(id, tenant_id, kind, stored, attempt, busy=BUSY_AT_MOST)
    payload = cast(dict[str, Any], stored)
    count = payload.get(_BUSY)
    payload = {key: value for key, value in payload.items() if key != _BUSY}
    return Claimed(id, tenant_id, kind, payload, attempt, busy=count if isinstance(count, int) else 0)


def _ranked(now: datetime, eligible: list[ColumnElement[bool]], shares: Shares | None) -> Any:
    """The jobs a claim may take, each with its `turn`: its place among its tenant's, the earliest due first, after the
    jobs its tenant runs now (whose lease holds); and for each share (`share_<n>`), its place among its tenant's jobs of
    the share's kinds."""
    other = aliased(Job)
    busy = (
        select(other.tenant_id.label("tenant_id"), func.count().label("running"))
        .where(other.status == "running", other.locked_until > now)
        .group_by(other.tenant_id)
        .subquery("busy")
    )
    order = (Job.run_at, Job.id)
    turn = func.row_number().over(partition_by=Job.tenant_id, order_by=order) + func.coalesce(busy.c.running, 0)
    picked: list[Any] = [Job.id.label("id"), Job.tenant_id.label("tenant_id"), Job.kind.label("kind")]
    picked += [Job.run_at.label("run_at"), turn.label("turn")]
    of_shares: Mapping[str, Collection[str]] = shares.kinds if shares is not None else {}
    for n, kinds in enumerate(of_shares.values()):
        member = case((Job.kind.in_(sorted(kinds)), 1), else_=0)
        place = func.row_number().over(partition_by=(Job.tenant_id, member), order_by=order)
        picked.append(place.label(f"share_{n}"))
    joined = select(*picked).select_from(Job).outerjoin(busy, busy.c.tenant_id == Job.tenant_id)
    return joined.where(*eligible).subquery("ranked")


def _room(ranked: Any, shares: Shares | None) -> list[ColumnElement[bool]]:
    """Of each share's kinds, a tenant's jobs only as many as the worker has room for beside those it runs."""
    if shares is None:
        return []
    conditions: list[ColumnElement[bool]] = []
    for n, (name, kinds) in enumerate(shares.kinds.items()):
        held = {tenant: count for (tenant, share), count in shares.held.items() if share == name and count}
        room: Any = literal(shares.most)
        if held:
            room = case(
                {tenant: max(shares.most - count, 0) for tenant, count in held.items()},
                value=ranked.c.tenant_id,
                else_=shares.most,
            )
        conditions.append(or_(ranked.c.kind.not_in(sorted(kinds)), ranked.c[f"share_{n}"] <= room))
    return conditions


def record(write: Callable[[], T]) -> T:
    """Do `write`, which records what a job did: what went out, such as an email, can't be called back, and a job whose
    outcome isn't recorded runs again. So while another write holds SQLite's one write lock, such as a large import, it
    is tried again, for `RECORD_FOR`. A refused write kept nothing, so it can be done over from its start."""
    until = time.monotonic() + RECORD_FOR.total_seconds()
    while True:
        try:
            return write()
        except Exception as error:
            if not database_busy(error) or time.monotonic() >= until:
                raise
        _log.debug("another write holds the database: what a job did is recorded once it's free")
        time.sleep(RECORD_AGAIN.total_seconds())


def _settle(db: Database, job: Claimed, **values: object) -> bool:
    """Change the job as `values` say if `job`'s claim still holds, and end its lease; whether it did."""

    def settle() -> bool:
        with db.system_write() as connection:
            result = connection.execute(
                update(Job)
                .where(Job.id == job.id, Job.status == "running", Job.attempts == job.attempt)
                .values(locked_until=None, **values)
            )
            return result.rowcount == 1

    return record(settle)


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


def fail_unknown(db: Database, now: datetime, kinds: Collection[str]) -> int:
    """Fail the jobs of kinds not in `kinds` that have been due for more than 30 days (M4 spec §4.3): queued ones whose
    `run_at`, and running ones whose lease, ended more than 30 days before `now`. Nothing that ran in that time claimed
    them: no worker knows their kind (a plugin was removed, or its processes don't run). Their `last_error` says so.
    Returns how many. The worker runs it daily, with its scheduler's kinds."""
    before = now - UNKNOWN_AFTER
    with db.system_write() as connection:
        result = connection.execute(
            update(Job)
            .where(
                Job.kind.not_in(sorted(kinds)),
                or_(
                    and_(Job.status == "queued", Job.run_at < before),
                    and_(Job.status == "running", Job.locked_until < before),
                ),
            )
            .values(status="failed", last_error=UNKNOWN_KIND, finished_at=now, locked_until=None)
        )
        return result.rowcount


def next_run(kind: Kind, attempt: int, now: datetime, not_before: datetime | None = None) -> datetime | None:
    """When a job of `kind` runs again after its attempt number `attempt` failed at `now`: the schedule's wait, up to
    the kind's jitter longer, or `not_before` if later. None when that attempt was the schedule's last."""
    if attempt > len(kind.retries):
        return None
    at = now + kind.retries[attempt - 1] * (1 + kind.jitter * _random.random())
    return max(at, not_before) if not_before is not None else at


def own_context(scheduler: "Scheduler", tenant_id: str, user: User) -> "Context":
    """A context of the library's own `user` (`SYSTEM_USER`, `plugin:<name>`) in the tenant, without hooks, so every
    check in it passes: a job's, and a plugin's public route's."""
    from .context import Context  # context.py imports this module (`queued`)

    return Context(
        scheduler.db,
        tenant_id,
        user,
        None,
        scheduler.plugins,
        scheduler.clock,
        notices=scheduler.notices,
        files=scheduler.files,
        unnamed_file_limit=scheduler.unnamed_file_limit,
        lookups=scheduler.hooks,
    )


def run(scheduler: "Scheduler", job: Claimed) -> Outcome:
    """Run a claimed job with its kind, then record the outcome while the claim holds ("lost" when it no longer does:
    the lease ran out and another claim took the job over). The worker and `Scheduler.run_due_jobs` run jobs here.

    The job runs with a context of its own tenant, acting as `SYSTEM_USER` (a plugin's kind: as `plugin:<name>`) without
    hooks. Anything it raises fails the attempt and is logged, `BaseException`s included (`SystemExit`, asyncio's
    `CancelledError`, …), so a bug in a kind, or a database that's briefly gone, costs a retry, never the worker's
    thread; `GiveUp` fails the job at once, and a write refused because another holds SQLite's one write lock costs no
    attempt, `BUSY_AT_MOST` times (`_put_off`). Only `KeyboardInterrupt` on the main thread, Ctrl+C while
    `Scheduler.run_due_jobs` runs, ends the call: the claim holds until its lease runs out, then the job runs again. A
    job of a kind the scheduler doesn't know (it was claimed, then the kind went away) fails."""
    db = scheduler.db
    kind = scheduler.kinds.get(job.kind)
    user = SYSTEM_USER if kind is None or kind.plugin is None else User(id=f"plugin:{kind.plugin}")
    ctx = own_context(scheduler, job.tenant_id, user)
    if kind is None:
        _log.error("job %s of tenant %r has an unknown kind %r", job.id, job.tenant_id, job.kind)
        return _failed(db, job, f"unknown job kind {job.kind!r}", ctx.now())
    try:
        own = replace(job, payload=copy.deepcopy(job.payload))  # its kind may change it, and a put-off job stores it
        kind.run(Running(own, ctx, scheduler))
    except GiveUp as error:
        _log.warning("job %s (%s) of tenant %r gave up: %s", job.id, job.kind, job.tenant_id, error)
        return _failed(db, job, str(error), ctx.now())
    except Retry as error:
        _log.info("job %s (%s) of tenant %r runs again: %s", job.id, job.kind, job.tenant_id, error)
        return _again(db, kind, job, str(error), ctx.now(), error.not_before)
    except BaseException as error:
        if isinstance(error, KeyboardInterrupt) and threading.current_thread() is threading.main_thread():
            raise  # Ctrl+C; elsewhere, only the job itself can raise it (a signal goes to the main thread)
        said = f"{type(error).__name__}: {error}"
        what = "job %s (%s) of tenant %r failed on attempt %d"
        if database_busy(error):  # no fault of the job's
            _log.warning(f"{what}: another write holds the database", job.id, job.kind, job.tenant_id, job.attempt)
            if job.busy < BUSY_AT_MOST:
                return _put_off(db, job, said, ctx.now())
        else:
            _log.exception(what, job.id, job.kind, job.tenant_id, job.attempt)
        return _again(db, kind, job, said, ctx.now(), None)
    return "done" if finish(db, job, ctx.now()) else "lost"


def _put_off(db: Database, job: Claimed, error: str, now: datetime) -> Outcome:
    """Queue the job again in a minute, whatever its kind's schedule, and give its attempt back: it did nothing wrong,
    and a kind with one attempt would lose what it was for. The number given back names the next claim, never one that
    may still record: this claim ends here, and an earlier one has a lower number."""
    payload = {**job.payload, _BUSY: job.busy + 1}
    values: dict[str, object] = {"attempts": job.attempt - 1, "payload": payload, "last_error": _cut(error)}
    return "retried" if _settle(db, job, status="queued", run_at=now + BUSY_AGAIN, **values) else "lost"


def _again(db: Database, kind: Kind, job: Claimed, error: str, now: datetime, not_before: datetime | None) -> Outcome:
    at = next_run(kind, job.attempt, now, not_before)
    if at is None:
        return _failed(db, job, error, now)
    return "retried" if retry(db, job, at, error) else "lost"


def _failed(db: Database, job: Claimed, error: str, now: datetime) -> Outcome:
    return "failed" if fail(db, job, error, now) else "lost"
