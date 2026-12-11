"""First requests at once (plan Task 5 Step 4): the counters' upserts and an organization's first settings, from
several threads, on SQLite and PostgreSQL."""

import threading
from collections.abc import Callable

from open_scheduler.storage import Database
from open_scheduler_ai.limits import check_limits
from open_scheduler_ai.models import AiSetting
from open_scheduler_ai.settings import OrganizationChange, update_organization
from open_scheduler_ai.usage import record_usage, tenant_usage

from .helpers import client_for

THREADS = 6


def at_once(work: Callable[[int], None]) -> list[BaseException]:
    failures: list[BaseException] = []
    start = threading.Barrier(THREADS)

    def run(index: int) -> None:
        start.wait()
        try:
            work(index)
        except BaseException as error:
            failures.append(error)

    threads = [threading.Thread(target=run, args=(n,)) for n in range(THREADS)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return failures


def test_counters_count_every_request_at_once(db: Database) -> None:
    with client_for(db) as env:

        def work(index: int) -> None:
            check_limits(env.scheduler, "acme", "bob", "booking", throttle=100, ceiling=10**9)
            record_usage(env.scheduler, "acme", "booking", None, error=False)

        assert at_once(work) == []
        [use] = tenant_usage(env.scheduler, "acme", 1)
        assert use.requests == THREADS
        from open_scheduler_ai.models import AiThrottle

        with env.scheduler.system_read() as s:
            assert s.get(AiThrottle, ("acme", "bob", "booking", _window(env))).count == THREADS  # type: ignore[union-attr]


def _window(env: object) -> object:
    from open_scheduler_ai.limits import WINDOW
    from open_scheduler_ai.limits import _window as window  # pyright: ignore[reportPrivateUsage]

    return window(env.scheduler.clock(), WINDOW)  # type: ignore[attr-defined]


def test_an_organizations_first_settings_at_once_make_one_row(db: Database) -> None:
    with client_for(db) as env:

        def work(index: int) -> None:
            change = OrganizationChange(mode="off", ceiling=1000 + index)
            update_organization(env.scheduler, env.ai, "newco", change, by=f"admin{index}")

        assert at_once(work) == []
        from sqlalchemy import func, select

        with db.session("newco") as s:
            assert s.scalar(select(func.count()).select_from(AiSetting)) == 1
