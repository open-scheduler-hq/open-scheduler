"""The worker (M3 spec §7.2): runs the due jobs of every tenant on a small pool of threads.

One thread claims jobs of its scheduler's kinds, at most as many as the pool has free threads, and hands them to the
pool, which runs each with `jobs.run`. Tenants take turns (`jobs.claim`), and of a share's kinds (`Kind.share`:
webhooks' deliveries and pings), one tenant's jobs take at most half of the threads (at least one), so receivers that
never answer leave threads for the other tenants. It claims again when a job ends, when a commit through its scheduler's
database queued jobs, and at least every `poll_every` (5 seconds), which finds the jobs other processes queue and those
whose time came. When it starts, then every 24 hours, it prunes events, notices, jobs and webhook attempts, fails the
jobs whose kind no worker has known for 30 days (M4 spec §4.3), and, with the host's key, seals the webhook secrets
kept as they were shown (M9 spec §2.5). An unexpected error in a cycle is logged, and the loop goes on `RECOVER_AFTER`
later; a `BaseException` (`SystemExit`, `KeyboardInterrupt`) ends it.

Its threads are daemon threads, since a mounted app gets no shutdown event: they end with the process, and a job cut
short keeps its claim until the lease runs out, then runs again (at least once, §7.1). A stop that doesn't wait for
them all names those in the log.
"""

import logging
import queue
import threading
import time
import uuid
from collections import Counter
from datetime import timedelta
from typing import TYPE_CHECKING, Final

from ..stopping import interrupted
from ..storage import database_busy
from . import delivery, jobs, notices, webhooks

if TYPE_CHECKING:
    from . import Scheduler

__all__ = ["MAINTAIN_EVERY", "POLL_EVERY", "RECOVER_AFTER", "THREADS", "Worker"]

THREADS: Final = 4
POLL_EVERY: Final = timedelta(seconds=5)
MAINTAIN_EVERY: Final = timedelta(days=1)
RECOVER_AFTER = timedelta(seconds=5)  # the wait after an unexpected error in a cycle; tests make it short

_log = logging.getLogger(__name__)


class Worker:
    """Claims and runs a scheduler's due jobs in threads of its own, in the background (`start`, `stop`) or while the
    calling thread waits (`run`). Use it through `Scheduler.start_worker`, `stop_worker` and `run_worker`."""

    def __init__(self, scheduler: "Scheduler", *, threads: int = THREADS, poll_every: timedelta = POLL_EVERY) -> None:
        if threads < 1:
            raise ValueError("a worker needs at least one thread")
        if poll_every <= timedelta(0):
            raise ValueError("poll_every must be positive")
        self._scheduler = scheduler
        self._size = threads
        self._poll = poll_every.total_seconds()
        self._wake = threading.Event()
        self._stopping = threading.Event()
        self._ended = threading.Event()  # the claiming loop ended
        self._idle = threading.Condition()
        # The jobs claimed and not yet ended, by id and attempt: one that outlives its lease may be claimed again.
        self._running: dict[tuple[uuid.UUID, int], jobs.Claimed] = {}
        self._held = Counter[tuple[str, str]]()  # of those, the jobs of shares, by tenant and share
        self._todo: queue.SimpleQueue[jobs.Claimed | None] = queue.SimpleQueue()
        self._pool: list[threading.Thread] = []
        self._thread: threading.Thread | None = None
        self._maintain_at = 0.0  # `time.monotonic()` of the next pruning: at once
        self._failing: set[str] = set()
        self.left = False
        """Whether a stop didn't wait for all of its jobs."""

    @property
    def ended(self) -> bool:
        """Whether the claiming loop ended: stopped, interrupted, or ended by a `BaseException` such as `SystemExit`."""
        return self._ended.is_set()

    def start(self) -> None:
        """Claim in a thread of its own."""
        self._thread = threading.Thread(target=self._loop_in_thread, name="open-scheduler-worker", daemon=True)
        self._thread.start()

    def _loop_in_thread(self) -> None:
        try:
            self._loop()
        except BaseException:  # SystemExit and the like: a thread has no one to raise them to, and Python ignores them
            _log.critical("the worker stopped claiming jobs: its loop ended", exc_info=True)

    def run(self, *, drain: float | None) -> bool:
        """Claim until `stop()` (from another thread) or a KeyboardInterrupt, then wait up to `drain` seconds (None: as
        long as it takes) for the jobs the pool runs; whether they finished. What else ends the loop is raised.

        The calling thread only waits: a signal's exception is raised in the main thread wherever that is, and in the
        loop it would take claimed jobs with it, or break a lock (see `interrupted`)."""
        done = threading.Lock()
        done.acquire()
        ends: list[BaseException] = []

        def loop() -> None:
            try:
                self._loop()
            except BaseException as error:
                ends.append(error)
            finally:
                done.release()

        thread = threading.Thread(target=loop, name="open-scheduler-worker", daemon=True)
        try:
            thread.start()
            # The lock itself, not `join` or an Event, whose Python code a signal could break. In turns: a signal that
            # another thread is given doesn't wake this one, nor does Ctrl+C on Windows.
            while not done.acquire(timeout=1):
                pass
        except BaseException as error:
            self._stopping.set()  # whatever it was: no one waits for the loop any more, so it must not go on
            self._wake.set()
            if not interrupted(error):
                raise
            _log.info("the worker was interrupted: it waits for the jobs it runs")
            if thread.ident is None:  # it hasn't begun, and may never: there is no loop to wait for
                self._ended.set()
            return self.stop(drain)
        if ends and not isinstance(ends[0], KeyboardInterrupt):
            raise ends[0]
        return self._finish(drain)

    def stop(self, timeout: float | None) -> bool:
        """Claim nothing more, and wait up to `timeout` seconds (None: as long as it takes) for the jobs the pool
        runs; whether they finished. Those still running end in their threads, or with the process."""
        deadline = None if timeout is None else time.monotonic() + timeout
        self._stopping.set()
        self._wake.set()
        try:
            self._ended.wait(timeout)  # a claim under way hands its jobs to the pool first
            return self._finish(None if deadline is None else max(0.0, deadline - time.monotonic()))
        except BaseException:  # another stop, which waits for nothing more
            self._say_left()
            raise

    def _finish(self, timeout: float | None) -> bool:
        finished = self._drain(timeout)
        if not finished:
            self._say_left()
        return finished

    def _say_left(self) -> None:
        """Name the jobs that still run, which end with the process if it ends now. Without the lock: the stop that
        came may have broken off a wait for it."""
        left = [f"{job.kind} {job.id}" for job in list(self._running.values())]
        if left:
            self.left = True
            _log.warning(
                "the worker stopped while %d of its jobs still ran: %s; one the process's end cuts short runs again "
                "within %g minutes",
                len(left), ", ".join(left), jobs.LEASE.total_seconds() / 60,
            )  # fmt: skip

    def _loop(self) -> None:
        remove = self._scheduler.db.add_jobs_listener(self._wake.set)
        try:
            for n in range(self._size):
                thread = threading.Thread(target=self._work, name=f"open-scheduler-job-{n + 1}", daemon=True)
                thread.start()
                self._pool.append(thread)
            while not self._stopping.is_set():
                self._wake.clear()
                try:
                    self._maintain()
                    self._schedule()
                    self._claim()
                except Exception:  # a bug, or worse than a database that's gone: log it, wait, go on (M4 spec §4.3)
                    wait = RECOVER_AFTER.total_seconds()
                    _log.exception("the worker's cycle failed; it goes on in %g seconds", wait)
                    self._stopping.wait(wait)
                    continue
                self._wake.wait(self._poll)
        finally:
            remove()
            for _ in self._pool:
                self._todo.put(None)  # each thread ends after the jobs claimed before
            self._ended.set()

    def _claim(self) -> None:
        with self._idle:
            free = self._size - len(self._running)
            held = dict(self._held)
        if free <= 0 or self._stopping.is_set():
            return
        scheduler = self._scheduler
        kinds = scheduler.kinds
        shares = jobs.Shares(kinds=jobs.shares_of(kinds), most=max(1, self._size // 2), held=held)
        try:
            claimed = jobs.claim(
                scheduler.db, scheduler.clock(), limit=free, kinds=kinds, limits=scheduler.job_limits, shares=shares
            )
        except Exception as error:
            self._trouble("could not claim jobs", error)
            return
        self._fine("could not claim jobs")
        with self._idle:
            for job in claimed:
                self._running[job.id, job.attempt] = job
                if (share := self._share(job)) is not None:
                    self._held[share] += 1
        for job in claimed:
            self._todo.put(job)

    def _share(self, job: jobs.Claimed) -> tuple[str, str] | None:
        """The tenant and share the job counts for, if its kind is in one."""
        kind = self._scheduler.kinds.get(job.kind)
        return None if kind is None or kind.share is None else (job.tenant_id, kind.share)

    def _schedule(self) -> None:
        """Queue the periodic schedules' jobs whose slot came (M8 spec §4.1)."""
        try:
            self._scheduler.queue_schedules(self._scheduler.clock())
        except Exception as error:
            self._trouble("could not queue the periodic schedules", error)
            return
        self._fine("could not queue the periodic schedules")

    def _maintain(self) -> None:
        """Prune events (M3 spec §5.4), notices (M7 spec §2.6), jobs (§7.1) and webhook attempts (§7.5), fail the jobs
        no worker has known for 30 days (M4 spec §4.3), and seal the webhook secrets kept as shown (M9 spec §2.5), when
        it's time: at start, then daily."""
        if time.monotonic() < self._maintain_at:
            return
        scheduler = self._scheduler
        try:
            events = scheduler.prune_events()
            notices = scheduler.prune_notices()
            pruned_jobs = jobs.prune(scheduler.db, scheduler.clock())
            attempts = delivery.prune_attempts(scheduler.db, scheduler.clock())
            unknown = jobs.fail_unknown(scheduler.db, scheduler.clock(), scheduler.kinds)
            sealed = webhooks.seal_kept_secrets(scheduler.db, scheduler.secrets) if scheduler.secrets else 0
        except Exception as error:
            self._trouble("could not prune", error)
            return
        self._fine("could not prune")
        self._maintain_at = time.monotonic() + MAINTAIN_EVERY.total_seconds()
        _log.info(
            "the worker pruned %d events, %d notices, %d jobs and %d webhook attempts",
            events.deleted, notices, pruned_jobs, attempts,
        )  # fmt: skip
        if unknown:
            _log.warning("the worker failed %d jobs whose kind no worker has known for 30 days", unknown)
        if sealed:
            _log.info("the worker sealed %d webhook secrets with the host's key", sealed)
        if not scheduler.notices:
            self._say_notices_wait()

    def _say_notices_wait(self) -> None:
        """A worker without `get_user` (`open-scheduler worker`) never runs notice jobs (M7 spec §2.6): say so when
        some wait, so a host with `run_jobs=False` learns that a process with its hooks must run them."""
        try:
            waiting = notices.waiting(self._scheduler.db.engine)
        except Exception:
            _log.exception("the worker could not count the notice jobs that wait")
            return
        if waiting:
            _log.warning(
                "%d notice jobs wait for a worker whose hooks have get_user: this one has none, so it leaves them; run "
                "jobs in a process with your hooks (scheduler_of(app).start_worker() or run_worker())",
                waiting,
            )

    def _work(self) -> None:
        while (job := self._todo.get()) is not None:
            try:
                jobs.run(self._scheduler, job)
            except BaseException:  # the outcome wasn't recorded: the claim holds until its lease runs out
                _log.exception("the worker could not record how job %s went; it runs again after its lease", job.id)
            finally:
                with self._idle:
                    del self._running[job.id, job.attempt]
                    if (share := self._share(job)) is not None:
                        self._held[share] -= 1
                        if self._held[share] <= 0:
                            del self._held[share]
                    self._idle.notify_all()
                self._wake.set()  # a thread is free

    def _drain(self, timeout: float | None) -> bool:
        with self._idle:
            return self._idle.wait_for(lambda: not self._running, timeout)

    def _trouble(self, what: str, error: Exception) -> None:
        """Log a failure (a database that's gone, mostly): with its traceback the first time in a row, then quietly. A
        SQLite database that another write holds, such as a large import, is no fault: one line, without a traceback."""
        if what in self._failing:
            _log.debug("the worker failed again", exc_info=True)
            return
        self._failing.add(what)
        if database_busy(error):
            _log.warning("the worker %s: another write holds the database; it tries again", what)
        else:
            _log.exception("the worker %s; it tries again in %g seconds", what, self._poll)

    def _fine(self, what: str) -> None:
        if what in self._failing:
            self._failing.discard(what)
            _log.info("the worker works again (it %s before)", what)
