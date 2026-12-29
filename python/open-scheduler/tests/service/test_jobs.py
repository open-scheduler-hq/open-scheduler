"""Jobs (M3 spec §7.1): queued in the write that causes them, claimed with a lease, run in a session of their own
tenant, tried again on their kind's schedule, and pruned. A fixed clock drives every time."""

import copy
import logging
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import event as sqlalchemy_event
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.service import JobsRun, Scheduler, jobs
from open_scheduler.service.context import Context
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job, Workspace

from .build import workspace

T0 = datetime(2026, 12, 3, 9, tzinfo=UTC)
ALICE = User(id="alice")
KIND = "test.record"
MINUTE = timedelta(minutes=1)


class Clock:
    def __init__(self) -> None:
        self.now = T0

    def __call__(self) -> datetime:
        return self.now

    def advance(self, by: timedelta) -> None:
        self.now += by


@dataclass(frozen=True)
class Run:
    tenant: str
    payload: dict[str, Any]
    attempt: int
    workspaces: list[str]
    actor: str


class Recorder:
    """The test kind: records each run, with the workspaces its context sees, then raises the next of `outcomes`
    (None: succeeds)."""

    def __init__(self) -> None:
        self.runs: list[Run] = []
        self.outcomes: list[Exception | None] = []

    def __call__(self, running: jobs.Running) -> None:
        with running.ctx.read() as s:
            names = sorted(w.name for w in s.scalars(select(Workspace)))
        job = running.job
        self.runs.append(Run(job.tenant_id, job.payload, job.attempt, names, running.ctx.user.id))
        outcome = self.outcomes.pop(0) if self.outcomes else None
        if outcome is not None:
            raise outcome


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def scheduler(db: Database, clock: Clock) -> Scheduler:
    return Scheduler(db, load_entry_points=False, clock=clock)


@pytest.fixture
def recorder(monkeypatch: pytest.MonkeyPatch) -> Recorder:
    recorder = Recorder()
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(recorder, retries=(MINUTE, 10 * MINUTE)))
    return recorder


def context(scheduler: Scheduler, tenant: str = "acme") -> Context:
    return Context(scheduler.db, tenant, ALICE, None, scheduler.plugins, scheduler.clock)


def queue(
    scheduler: Scheduler,
    tenant: str = "acme",
    payload: dict[str, Any] | None = None,
    *,
    kind: str = KIND,
    run_at: datetime | None = None,
) -> None:
    ctx = context(scheduler, tenant)
    with ctx.write() as s:
        jobs.queue(s, kind, payload or {}, now=ctx.now(), run_at=run_at)


def stored(db: Database) -> list[Job]:
    """Every tenant's jobs: `os_job` is a system table, which a session of any tenant reads whole."""
    with db.session("any") as s:
        return list(s.scalars(select(Job).order_by(Job.run_at, Job.created_at)))


def test_a_job_is_queued_with_the_write_that_causes_it(scheduler: Scheduler, recorder: Recorder) -> None:
    ctx = context(scheduler)
    with pytest.raises(RuntimeError), ctx.write() as s:
        jobs.queue(s, KIND, {"n": 1}, now=ctx.now())
        raise RuntimeError("the write fails")
    with ctx.write(dry_run=True) as s:
        jobs.queue(s, KIND, {"n": 2}, now=ctx.now())
    assert stored(scheduler.db) == []
    with ctx.write() as s:
        jobs.queue(s, KIND, {"n": 3}, now=ctx.now(), run_at=T0 + timedelta(hours=1))
    [job] = stored(scheduler.db)
    assert (job.tenant_id, job.kind, job.payload, job.status, job.attempts) == ("acme", KIND, {"n": 3}, "queued", 0)
    assert (job.run_at, job.created_at) == (T0 + timedelta(hours=1), T0)
    assert (job.locked_until, job.finished_at, job.last_error) == (None, None, None)


def test_a_job_of_a_kind_nobody_runs_cant_be_queued(scheduler: Scheduler) -> None:
    ctx = context(scheduler)
    with pytest.raises(ValueError, match=r"unknown job kind 'no\.such'"), ctx.write() as s:
        jobs.queue(s, "no.such", {}, now=ctx.now())
    assert stored(scheduler.db) == []


def test_a_commit_that_queued_jobs_wakes_the_jobs_listeners(
    scheduler: Scheduler, recorder: Recorder, caplog: pytest.LogCaptureFixture
) -> None:
    woken: list[str] = []
    remove = scheduler.db.add_jobs_listener(lambda: woken.append("first"))

    def broken() -> None:
        raise RuntimeError("listener broke")

    remove_broken = scheduler.db.add_jobs_listener(broken)
    scheduler.db.add_jobs_listener(lambda: woken.append("last"))
    ctx = context(scheduler)
    with ctx.write() as s:
        jobs.queue(s, KIND, {"n": 1}, now=ctx.now())
        jobs.queue(s, KIND, {"n": 2}, now=ctx.now())
    assert woken == ["first", "last"]  # once per commit; one that raises is logged, and the others still run
    assert "a jobs listener failed" in caplog.text
    assert len(stored(scheduler.db)) == 2
    with ctx.write() as s:
        s.add(Workspace(name="Lab"))  # a write that queues nothing
    with ctx.write(dry_run=True) as s:
        jobs.queue(s, KIND, {}, now=ctx.now())
    with pytest.raises(RuntimeError), ctx.write() as s:
        jobs.queue(s, KIND, {}, now=ctx.now())
        raise RuntimeError("the write fails")
    assert woken == ["first", "last"]
    remove()
    remove_broken()
    queue(scheduler)
    assert woken == ["first", "last", "last"]


def test_a_job_runs_in_a_session_of_its_own_tenant(scheduler: Scheduler, recorder: Recorder) -> None:
    for tenant, name in (("acme", "Lab"), ("other", "Workshop")):
        with scheduler.session(tenant, ALICE) as s:
            workspace(s, name)
        queue(scheduler, tenant, {"for": tenant})
    assert scheduler.run_due_jobs() == JobsRun(done=2, retried=0, failed=0)
    assert sorted((r.tenant, r.payload["for"], r.workspaces, r.actor, r.attempt) for r in recorder.runs) == [
        ("acme", "acme", ["Lab"], "open-scheduler", 1),
        ("other", "other", ["Workshop"], "open-scheduler", 1),
    ]
    assert [(j.status, j.attempts, j.finished_at, j.locked_until) for j in stored(scheduler.db)] == [
        ("done", 1, T0, None)
    ] * 2
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)


def test_a_job_waits_until_its_run_at(scheduler: Scheduler, recorder: Recorder, clock: Clock) -> None:
    queue(scheduler, run_at=T0 + 30 * MINUTE)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)
    clock.advance(30 * MINUTE)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)


def test_a_failing_job_runs_again_on_its_kinds_schedule_then_fails(
    scheduler: Scheduler, recorder: Recorder, clock: Clock, caplog: pytest.LogCaptureFixture
) -> None:
    recorder.outcomes = [RuntimeError("boom 1"), RuntimeError("boom 2"), RuntimeError("boom 3")]
    queue(scheduler)
    with caplog.at_level(logging.ERROR):
        assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    assert "boom 1" in caplog.text  # with its traceback
    [job] = stored(scheduler.db)
    assert (job.status, job.attempts, job.run_at, job.last_error) == ("queued", 1, T0 + MINUTE, "RuntimeError: boom 1")
    assert job.locked_until is None
    clock.advance(MINUTE - timedelta(seconds=1))
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)
    clock.advance(timedelta(seconds=1))
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    [job] = stored(scheduler.db)
    assert (job.attempts, job.run_at, job.last_error) == (2, clock.now + 10 * MINUTE, "RuntimeError: boom 2")
    clock.advance(10 * MINUTE)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=1)
    [job] = stored(scheduler.db)
    assert (job.status, job.attempts, job.last_error) == ("failed", 3, "RuntimeError: boom 3")
    assert (job.finished_at, job.locked_until) == (clock.now, None)
    assert [r.attempt for r in recorder.runs] == [1, 2, 3]
    clock.advance(timedelta(days=1))
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)


def test_retry_can_ask_for_a_later_time_and_give_up_fails_at_once(
    scheduler: Scheduler, recorder: Recorder, clock: Clock
) -> None:
    hour = timedelta(hours=1)
    recorder.outcomes = [
        jobs.Retry("busy", not_before=T0 + hour),  # later than the schedule's minute: waits for it
        jobs.Retry("busy again", not_before=T0 + hour),  # earlier than the schedule's 10 minutes: the schedule wins
        None,
    ]
    queue(scheduler)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    [job] = stored(scheduler.db)
    assert (job.run_at, job.last_error) == (T0 + hour, "busy")
    clock.advance(hour)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    [job] = stored(scheduler.db)
    assert (job.run_at, job.last_error) == (T0 + hour + 10 * MINUTE, "busy again")
    clock.advance(10 * MINUTE)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)

    recorder.outcomes = [jobs.GiveUp("event 9 is gone")]
    queue(scheduler, payload={"n": 2})
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=1)
    gave_up = next(j for j in stored(scheduler.db) if j.payload == {"n": 2})
    assert (gave_up.status, gave_up.attempts, gave_up.last_error) == ("failed", 1, "event 9 is gone")


def test_a_wait_is_up_to_its_jitter_longer(scheduler: Scheduler, monkeypatch: pytest.MonkeyPatch) -> None:
    def down(running: jobs.Running) -> None:
        raise RuntimeError("down")

    monkeypatch.setitem(jobs.KINDS, "test.jitter", jobs.Kind(down, retries=(10 * MINUTE,), jitter=0.1))
    for n in range(20):
        queue(scheduler, payload={"n": n}, kind="test.jitter")
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=20, failed=0)
    waits = {job.run_at - T0 for job in stored(scheduler.db)}
    assert all(10 * MINUTE <= wait <= 11 * MINUTE for wait in waits)
    assert len(waits) > 1


def test_a_job_whose_kind_this_process_doesnt_know_waits(
    scheduler: Scheduler, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """M4 spec §4.3: a process without the plugin that queued a job never claims it (a rolling deploy, an API process
    without the plugin); a worker that knows the kind runs it, or maintenance fails it after 30 days."""
    queue(scheduler)
    monkeypatch.delitem(jobs.KINDS, KIND)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)
    [job] = stored(scheduler.db)
    assert (job.status, job.attempts) == ("queued", 0)
    assert recorder.runs == []


def test_a_claimed_job_whose_kind_is_gone_fails(
    scheduler: Scheduler, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A kind gone between the claim and the run (a scheduler's kinds changed under it) fails the job."""
    queue(scheduler)
    [claimed] = jobs.claim(scheduler.db, T0, limit=1, kinds={KIND})
    monkeypatch.delitem(jobs.KINDS, KIND)
    assert jobs.run(scheduler, claimed) == "failed"
    [job] = stored(scheduler.db)
    assert (job.status, job.attempts, job.last_error) == ("failed", 1, "unknown job kind 'test.record'")
    assert recorder.runs == []


def test_a_claim_takes_only_the_kinds_it_is_given(
    scheduler: Scheduler, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(jobs.KINDS, "test.other", jobs.Kind(recorder))
    queue(scheduler, payload={"n": 1})
    queue(scheduler, payload={"n": 2}, kind="test.other")
    assert jobs.claim(scheduler.db, T0, limit=10, kinds=()) == []
    [first] = jobs.claim(scheduler.db, T0, limit=10, kinds={"test.other", "test.unrelated"})
    assert (first.kind, first.payload) == ("test.other", {"n": 2})
    [second] = jobs.claim(scheduler.db, T0, limit=10, kinds=jobs.KINDS)
    assert (second.kind, second.payload) == (KIND, {"n": 1})


def test_fail_unknown_fails_the_jobs_no_worker_has_known_for_30_days(scheduler: Scheduler, recorder: Recorder) -> None:
    """The worker's daily maintenance (M4 spec §4.3): a job of a kind it doesn't know fails once it has been due for
    more than 30 days, queued (`run_at`) or claimed by a worker that's gone (`locked_until`)."""
    day = timedelta(days=1)

    def job(kind: str, status: str, *, run_at: datetime, locked_until: datetime | None = None) -> Job:
        return Job(
            tenant_id="acme", kind=kind, payload={}, run_at=run_at, status=status, attempts=0, locked_until=locked_until
        )

    with scheduler.db.session("any") as s:
        s.add_all(
            [
                job("ghost.queued", "queued", run_at=T0 - 31 * day),
                job("ghost.running", "running", run_at=T0 - 40 * day, locked_until=T0 - 31 * day),
                job("ghost.recent", "queued", run_at=T0 - 29 * day),
                job("ghost.leased", "running", run_at=T0 - 40 * day, locked_until=T0 - 29 * day),
                job("ghost.done", "done", run_at=T0 - 40 * day),
                job(KIND, "queued", run_at=T0 - 31 * day),
            ]
        )
        s.commit()
    assert jobs.fail_unknown(scheduler.db, T0, jobs.KINDS) == 2
    by_kind = {job.kind: job for job in stored(scheduler.db)}
    for kind in ("ghost.queued", "ghost.running"):
        found = by_kind[kind]
        assert (found.status, found.last_error, found.finished_at, found.locked_until) == (
            "failed",
            "no worker knows this job's kind",
            T0,
            None,
        )
    assert {kind: job.status for kind, job in by_kind.items() if kind not in ("ghost.queued", "ghost.running")} == {
        "ghost.recent": "queued",
        "ghost.leased": "running",
        "ghost.done": "done",
        KIND: "queued",
    }
    assert jobs.fail_unknown(scheduler.db, T0, jobs.KINDS) == 0


def test_a_lease_that_ran_out_is_claimed_again_and_the_late_outcome_is_dropped(
    scheduler: Scheduler, recorder: Recorder, clock: Clock
) -> None:
    db = scheduler.db
    queue(scheduler, payload={"n": 1})
    [first] = jobs.claim(db, clock(), limit=10, kinds=jobs.KINDS, lease=jobs.LEASE)
    assert (first.tenant_id, first.kind, first.payload, first.attempt) == ("acme", KIND, {"n": 1}, 1)
    [job] = stored(db)
    assert (job.status, job.attempts, job.locked_until) == ("running", 1, T0 + jobs.LEASE)
    clock.advance(jobs.LEASE - timedelta(seconds=1))
    assert jobs.claim(db, clock(), limit=10, kinds=jobs.KINDS, lease=jobs.LEASE) == []  # never twice at the same time
    clock.advance(timedelta(seconds=1))
    # its worker crashed: the job runs again
    [second] = jobs.claim(db, clock(), limit=10, kinds=jobs.KINDS, lease=jobs.LEASE)
    assert (second.id, second.attempt) == (first.id, 2)
    assert not jobs.finish(db, first, clock())
    assert not jobs.retry(db, first, clock() + MINUTE, "late")
    assert not jobs.fail(db, first, "late", clock())
    [job] = stored(db)
    assert (job.status, job.attempts, job.last_error) == ("running", 2, None)
    assert jobs.finish(db, second, clock())
    [job] = stored(db)
    assert (job.status, job.finished_at, job.locked_until) == ("done", clock.now, None)
    assert not jobs.finish(db, second, clock())  # an outcome is recorded once


def test_a_claim_takes_at_most_its_limit_of_due_jobs_the_earliest_first(
    scheduler: Scheduler, recorder: Recorder
) -> None:
    db = scheduler.db
    for n, run_at in ((1, T0 - MINUTE), (2, T0 - 3 * MINUTE), (3, T0 - 2 * MINUTE), (4, T0 + MINUTE)):
        queue(scheduler, payload={"n": n}, run_at=run_at)
    assert [c.payload["n"] for c in jobs.claim(db, T0, limit=2, kinds=jobs.KINDS, lease=jobs.LEASE)] == [2, 3]
    assert [c.payload["n"] for c in jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, lease=jobs.LEASE)] == [1]
    assert jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, lease=jobs.LEASE) == []


def test_a_tenants_jobs_in_one_lane_run_one_at_a_time_the_earliest_due_first(
    scheduler: Scheduler, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A kind may put its jobs in lanes, as webhooks do with their deliveries: a claim takes a lane's earliest due job,
    and only while none of the lane's jobs runs; other lanes' jobs, other tenants' and jobs without a lane go
    alongside."""
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(recorder, lane=lambda payload: payload.get("lane")))
    db = scheduler.db
    for n, tenant, lane, minutes in (
        (1, "acme", "a", 1),
        (2, "acme", "a", 2),
        (3, "acme", "a", 3),
        (4, "acme", "b", 1),
        (5, "globex", "a", 1),
        (6, "acme", None, 1),
    ):
        queue(scheduler, tenant, {"n": n, "lane": lane}, run_at=T0 - minutes * MINUTE)
    assert {job.payload["n"]: job.lane for job in stored(db)} == {1: "a", 2: "a", 3: "a", 4: "b", 5: "a", 6: None}
    first = {c.payload["n"]: c for c in jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, lease=jobs.LEASE)}
    assert sorted(first) == [3, 4, 5, 6]
    # acme's lane "a" runs 3: 2 and 1 wait
    assert jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, lease=jobs.LEASE) == []
    for n in (4, 5, 6):
        assert jobs.finish(db, first[n], T0)
    assert jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, lease=jobs.LEASE) == []
    assert jobs.retry(db, first[3], T0 + MINUTE, "failed")  # 3 comes due again after the lane's other jobs
    [two] = jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, lease=jobs.LEASE)
    assert two.payload["n"] == 2
    # 2's worker crashed: the lane waits until its lease runs out, then 2 runs again, before 1 and 3
    assert jobs.claim(db, T0 + jobs.LEASE - timedelta(seconds=1), limit=10, kinds=jobs.KINDS, lease=jobs.LEASE) == []
    [again] = jobs.claim(db, T0 + jobs.LEASE, limit=10, kinds=jobs.KINDS, lease=jobs.LEASE)
    assert (again.id, again.attempt) == (two.id, 2)


def test_a_lane_is_1_to_255_characters_on_every_database(
    scheduler: Scheduler, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(recorder, lane=lambda payload: "x" * payload["length"]))
    queue(scheduler, payload={"length": 255})
    for length in (0, 256):
        with pytest.raises(ValueError, match=rf"a job's lane is 1 to 255 characters, not {length}"):
            queue(scheduler, payload={"length": length})
    assert [len(job.lane or "") for job in stored(scheduler.db)] == [255]


def test_prune_deletes_done_jobs_after_7_days_and_failed_ones_after_30(
    scheduler: Scheduler, recorder: Recorder
) -> None:
    db = scheduler.db
    day = timedelta(days=1)
    second = timedelta(seconds=1)
    rows = [
        ("done", T0 - 7 * day - second),  # deleted
        ("done", T0 - 7 * day),
        ("failed", T0 - 30 * day - second),  # deleted
        ("failed", T0 - 29 * day),
        ("queued", None),
        ("running", None),
    ]
    with db.session("acme") as s:
        for n, (status, finished_at) in enumerate(rows):
            s.add(
                Job(
                    tenant_id="acme",
                    kind=KIND,
                    payload={"n": n},
                    run_at=T0 - 40 * day,
                    status=status,
                    finished_at=finished_at,
                )
            )
        s.commit()
    assert jobs.prune(db, T0) == 2
    assert sorted(job.payload["n"] for job in stored(db)) == [1, 3, 4, 5]
    assert jobs.prune(db, T0) == 0


def test_claiming_and_settling_on_sqlite_need_no_returning(scheduler: Scheduler, recorder: Recorder) -> None:
    """SQLite has RETURNING only since 3.35: a claim selects the due jobs, updates them and reads
    them back, in one BEGIN IMMEDIATE transaction."""
    db = scheduler.db
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only")
    queue(scheduler, payload={"n": 1})
    queue(scheduler, payload={"n": 2})
    statements: list[str] = []

    def seen(conn: object, cursor: object, statement: str, *rest: object) -> None:
        statements.append(statement)

    sqlalchemy_event.listen(db.engine, "before_cursor_execute", seen)
    try:
        claimed = jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, lease=jobs.LEASE)
        assert [(c.payload["n"], c.attempt) for c in claimed] == [(1, 1), (2, 1)]
        assert jobs.finish(db, claimed[0], T0)
        assert jobs.retry(db, claimed[1], T0 + MINUTE, "again")
        assert jobs.prune(db, T0) == 0
    finally:
        sqlalchemy_event.remove(db.engine, "before_cursor_execute", seen)
    assert statements
    assert not [s for s in statements if "RETURNING" in s.upper()]


def claimed(db: Database, now: datetime, *, limit: int = 10, most: int = 2) -> list[jobs.Claimed]:
    return jobs.claim(db, now, limit=limit, kinds=jobs.KINDS, limits={KIND: most})


def test_a_kinds_limit_holds_for_every_tenant_together_and_holds_up_no_other_kind(
    scheduler: Scheduler, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`max_running`: at most that many of the kind's jobs run at once, whoever's they are, the earliest due first;
    those that wait keep their attempts, and take no place in a claim from other kinds' jobs due after them."""
    monkeypatch.setitem(jobs.KINDS, "test.other", jobs.Kind(recorder))
    db = scheduler.db
    for n, tenant in enumerate(("acme", "globex", "initech", "umbrella")):
        queue(scheduler, tenant, {"n": n}, run_at=T0 - (9 - n) * MINUTE)
    queue(scheduler, "acme", {"n": 9}, kind="test.other", run_at=T0 - MINUTE)
    first = claimed(db, T0, limit=3)
    assert [c.payload["n"] for c in first] == [0, 1, 9]  # 2 and 3 wait; the other kind's goes
    assert claimed(db, T0) == []
    waiting = [job for job in stored(db) if job.payload["n"] in (2, 3)]
    assert [(job.status, job.attempts) for job in waiting] == [("queued", 0)] * 2
    assert jobs.finish(db, first[0], T0)
    assert [c.payload["n"] for c in claimed(db, T0)] == [2]  # one place came free: the earliest due takes it


def test_a_crashed_workers_job_frees_its_place_when_its_lease_ends(scheduler: Scheduler, recorder: Recorder) -> None:
    db = scheduler.db
    for n, tenant in enumerate(("acme", "globex", "initech")):
        queue(scheduler, tenant, {"n": n}, run_at=T0 - (9 - n) * MINUTE)
    assert [c.payload["n"] for c in claimed(db, T0)] == [0, 1]  # then their worker dies
    assert claimed(db, T0 + jobs.LEASE - timedelta(seconds=1)) == []
    again = claimed(db, T0 + jobs.LEASE)
    assert [(c.payload["n"], c.attempt) for c in again] == [(0, 2), (1, 2)]  # never more than two, the earliest first
    assert jobs.fail(db, again[0], "gave up", T0 + jobs.LEASE)
    assert [(c.payload["n"], c.attempt) for c in claimed(db, T0 + jobs.LEASE)] == [(2, 1)]


def test_a_limited_kinds_lanes_still_hold(
    scheduler: Scheduler, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One per tenant and two in all: a tenant's second job doesn't take the second place, another tenant's does."""
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(recorder, lane=lambda payload: "one"))
    db = scheduler.db
    for n, tenant in enumerate(("acme", "acme", "globex", "initech")):
        queue(scheduler, tenant, {"n": n}, run_at=T0 - (9 - n) * MINUTE)
    assert [c.payload["n"] for c in claimed(db, T0)] == [0, 2]


def test_a_scheduler_claims_with_its_kinds_limits(
    scheduler: Scheduler, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`Kind.max_running` reaches the claims of `run_due_jobs`, and the worker's."""
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(recorder, max_running=1))
    assert scheduler.job_limits == {KIND: 1}
    queue(scheduler, "acme", {"n": 0}, run_at=T0 - 2 * MINUTE)
    queue(scheduler, "globex", {"n": 1}, run_at=T0 - MINUTE)
    [held] = jobs.claim(scheduler.db, T0, limit=1, kinds={KIND})  # another worker runs the first
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)
    assert jobs.finish(scheduler.db, held, T0)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)


# --- fairness between tenants (M3 spec §7.2) -------------------------------------------------------------------------


def test_a_claim_takes_turns_between_tenants_the_least_busy_first(scheduler: Scheduler, recorder: Recorder) -> None:
    """Of the due jobs, a claim takes each tenant's earliest in turn, the tenants with the fewest jobs running first, so
    one tenant's backlog never holds up another's jobs."""
    db = scheduler.db
    for n in range(4):
        queue(scheduler, "acme", {"n": n}, run_at=T0 - (10 - n) * MINUTE)
    queue(scheduler, "globex", {"n": 10}, run_at=T0 - MINUTE)
    queue(scheduler, "initech", {"n": 20}, run_at=T0)
    first = {c.payload["n"]: c for c in jobs.claim(db, T0, limit=3, kinds=jobs.KINDS)}
    assert sorted(first) == [0, 10, 20]
    assert jobs.finish(db, first[10], T0)
    assert jobs.finish(db, first[20], T0)
    queue(scheduler, "globex", {"n": 11}, run_at=T0)
    [then] = jobs.claim(db, T0, limit=1, kinds=jobs.KINDS)
    assert then.payload["n"] == 11  # acme runs one already, globex none: globex's goes before acme's earlier ones
    assert [c.payload["n"] for c in jobs.claim(db, T0, limit=10, kinds=jobs.KINDS)] == [1, 2, 3]


def test_a_share_keeps_one_tenants_jobs_to_their_room_on_the_worker(
    scheduler: Scheduler, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`Kind.share`: of a share's kinds, a worker runs at most `most` jobs of one tenant at once (`held` counts those it
    runs); the claim leaves the rest queued, with their attempts, and takes other tenants' and other kinds' jobs."""
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(recorder, share="test"))
    monkeypatch.setitem(jobs.KINDS, "test.other", jobs.Kind(recorder))
    db = scheduler.db
    for n in range(4):
        queue(scheduler, "acme", {"n": n}, run_at=T0 - (10 - n) * MINUTE)
    queue(scheduler, "acme", {"n": 9}, kind="test.other", run_at=T0)
    queue(scheduler, "globex", {"n": 10}, run_at=T0)
    assert jobs.shares_of(jobs.KINDS)["test"] == [KIND]
    shares = jobs.Shares(kinds=jobs.shares_of(jobs.KINDS), most=2, held={("acme", "test"): 1})
    taken = jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, shares=shares)
    assert [c.payload["n"] for c in taken] == [0, 9, 10]  # acme's share had room for one more
    waiting = [job for job in stored(db) if job.payload["n"] in (1, 2, 3)]
    assert [(job.status, job.attempts) for job in waiting] == [("queued", 0)] * 3
    shares = jobs.Shares(kinds=jobs.shares_of(jobs.KINDS), most=2, held={("acme", "test"): 2})
    assert jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, shares=shares) == []
    shares = jobs.Shares(kinds=jobs.shares_of(jobs.KINDS), most=2)
    assert [c.payload["n"] for c in jobs.claim(db, T0, limit=10, kinds=jobs.KINDS, shares=shares)] == [1, 2]


def test_webhook_jobs_share_one_room_per_tenant() -> None:
    """A tenant's deliveries and pings, which wait on other servers, take at most half of a worker's threads."""
    assert jobs.shares_of(jobs.KINDS) == {"webhooks": ["webhook.delivery", "webhook.ping"]}


# --- a database too busy for a job ------------------------------------------------------------------------------------


def busy() -> sqlite3.OperationalError:
    """What a write is refused with that waited half a minute for SQLite's one write lock."""
    error = sqlite3.OperationalError("database is locked")
    error.sqlite_errorcode = sqlite3.SQLITE_BUSY
    return error


def test_a_job_refused_by_a_busy_database_runs_a_minute_later_and_keeps_its_attempts(
    scheduler: Scheduler, clock: Clock, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A long write, such as a large import, is no fault of the job's: its kind's schedule is for its own failures."""
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(recorder, retries=(10 * MINUTE,)))
    recorder.outcomes = [busy(), busy(), RuntimeError("its own fault"), None]
    queue(scheduler, payload={"n": 1})
    for minutes in (1, 2):
        assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
        [job] = stored(scheduler.db)
        assert (job.status, job.attempts, job.run_at) == ("queued", 0, T0 + minutes * MINUTE)
        assert job.last_error is not None and "database is locked" in job.last_error
        assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=0)  # not before
        clock.advance(MINUTE)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    [job] = stored(scheduler.db)
    assert (job.attempts, job.run_at) == (1, T0 + 12 * MINUTE)
    clock.advance(10 * MINUTE)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    assert [(run.payload, run.attempt) for run in recorder.runs] == [({"n": 1}, n) for n in (1, 1, 1, 2)]


def test_a_job_the_database_is_always_too_busy_for_ends(
    scheduler: Scheduler, clock: Clock, recorder: Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """After an hour of it, a refusal is a failure like any other."""
    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(recorder))  # one attempt
    recorder.outcomes = [busy() for _ in range(100)]
    queue(scheduler)
    for _ in range(60):
        assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
        clock.advance(MINUTE)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=1)
    [job] = stored(scheduler.db)
    assert (job.status, job.attempts, len(recorder.runs)) == ("failed", 1, 61)


def test_a_claim_taken_over_records_nothing_though_the_next_one_gave_its_attempt_back(
    scheduler: Scheduler, clock: Clock, recorder: Recorder
) -> None:
    """An attempt's number names its claim: given back, it's still never the number of a claim that may record."""
    recorder.outcomes = [busy()]
    queue(scheduler)

    def claim() -> jobs.Claimed:
        [claimed] = jobs.claim(scheduler.db, clock(), limit=1, kinds=[KIND])
        return claimed

    first = claim()
    clock.advance(jobs.LEASE)
    second = claim()  # the first one's lease ran out
    assert jobs.run(scheduler, second) == "retried"
    assert not jobs.finish(scheduler.db, first, clock())
    clock.advance(MINUTE)
    third = claim()
    assert (first.attempt, second.attempt, third.attempt) == (1, 2, 2)
    assert not jobs.finish(scheduler.db, first, clock())
    assert jobs.finish(scheduler.db, third, clock())


def test_a_put_off_job_keeps_its_payload_whatever_its_kind_did_to_it(
    scheduler: Scheduler, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A kind may take what it's given apart: the next run gets all of it again."""
    seen: list[dict[str, Any]] = []

    def work(running: jobs.Running) -> None:
        payload = running.job.payload
        seen.append(copy.deepcopy(payload))
        payload.pop("todo")
        payload["people"].clear()
        if len(seen) == 1:
            raise busy()

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(work))
    queue(scheduler, payload={"todo": "send", "people": ["ann", "ben"]})
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    clock.advance(MINUTE)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    assert seen == [{"todo": "send", "people": ["ann", "ben"]}] * 2


@pytest.mark.parametrize("odd", [["a", "list"], "a text", None, {"open_scheduler.busy": "x"}], ids=type)
def test_a_payload_that_isnt_what_it_should_be_costs_no_other_job(
    scheduler: Scheduler, clock: Clock, monkeypatch: pytest.MonkeyPatch, odd: Any
) -> None:
    """Only a row written past `queue` can hold one. Its kind gets it as it is, and its failure is its own."""
    ran: list[Any] = []

    def work(running: jobs.Running) -> None:
        ran.append(running.job.payload)
        if running.job.payload != {"n": 1}:
            raise busy()

    monkeypatch.setitem(jobs.KINDS, KIND, jobs.Kind(work))
    ctx = context(scheduler)
    with ctx.write() as s:
        jobs.queue(s, KIND, {}, now=ctx.now()).payload = odd
        jobs.queue(s, KIND, {"n": 1}, now=ctx.now())
    claimed = jobs.claim(scheduler.db, clock(), limit=5, kinds=[KIND])
    outcomes = [jobs.run(scheduler, job) for job in claimed]
    # nowhere to count how often it was put off, except in an object: an ordinary failure, of a kind with one attempt
    assert outcomes == ["retried" if isinstance(odd, dict) else "failed", "done"]
    assert ran == [{} if isinstance(odd, dict) else odd, {"n": 1}]
