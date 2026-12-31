"""A write that PostgreSQL ended because of another one runs again, whole (`Context.write_again`): nothing of the try
that failed is kept, and nobody was told of it. The errors here are made up, so both databases run these."""

import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError

from open_scheduler.files import LocalFiles, file_key
from open_scheduler.hooks import User
from open_scheduler.plugins import PurgeContext, hookimpl
from open_scheduler.schemas import WorkspaceIn
from open_scheduler.service import Scheduler, jobs
from open_scheduler.service.context import DEADLOCK, FOREIGN_KEY, Context
from open_scheduler.service.files import DELETE
from open_scheduler.service.jobs import SYSTEM_USER, own_context
from open_scheduler.storage import Database, OSSession
from open_scheduler.storage.models import Job, Workspace


class _Refused(Exception):
    def __init__(self, sqlstate: str, constraint: str | None) -> None:
        super().__init__(sqlstate)
        self.sqlstate = sqlstate
        self.diag = SimpleNamespace(constraint_name=constraint)


def refused(sqlstate: str, constraint: str | None = None) -> DBAPIError:
    return OperationalError("DELETE", {}, _Refused(sqlstate, constraint))


@pytest.fixture
def ctx(scheduler: Scheduler) -> Context:
    return own_context(scheduler, "acme", SYSTEM_USER)


def queued(db: Database) -> list[int]:
    with db.session("acme") as s:
        return sorted(payload["n"] for payload in s.scalars(select(Job.payload).where(Job.tenant_id == "acme")))


def test_a_deadlocked_write_runs_again_from_its_start(ctx: Context, db: Database) -> None:
    told: list[None] = []
    db.add_jobs_listener(lambda: told.append(None))
    tries: list[int] = []

    def work(s: OSSession) -> str:
        tries.append(len(tries))
        jobs.queue(s, DELETE, {"n": len(tries)}, now=ctx.now())
        s.flush()
        if len(tries) < 3:
            assert not told  # of the tries before
            raise refused(DEADLOCK)
        return "done"

    assert ctx.write_again(work) == "done"
    assert (len(tries), queued(db), len(told)) == (3, [3], 1)


@pytest.mark.parametrize(("sqlstate", "times"), [(DEADLOCK, 5), (FOREIGN_KEY, 1)])
def test_it_gives_up_in_the_end_and_at_once_on_any_other_error(ctx: Context, sqlstate: str, times: int) -> None:
    tries: list[None] = []

    def work(s: OSSession) -> None:
        tries.append(None)
        raise refused(sqlstate)

    with pytest.raises(DBAPIError):
        ctx.write_again(work)
    assert len(tries) == times


@pytest.mark.parametrize(
    ("met", "times"),
    [
        (["fk_a", "fk_a"], 2),  # the row is there to stay
        (["fk_a", "fk_b", "fk_a"], 4),  # each time another write's
        (["fk_a", None, "fk_a"], 4),  # a deadlock in between: the try before says nothing of the row
    ],
)
def test_a_row_that_stays_in_the_way_ends_it_at_the_second_try(ctx: Context, met: list[str | None], times: int) -> None:
    tries: list[None] = []

    def work(s: OSSession) -> str:
        tries.append(None)
        if len(tries) > len(met):
            return "done"
        name = met[len(tries) - 1]
        raise refused(DEADLOCK) if name is None else refused(FOREIGN_KEY, name)

    if times <= len(met):
        with pytest.raises(DBAPIError):
            ctx.write_again(work, on=(DEADLOCK, FOREIGN_KEY))
    else:
        assert ctx.write_again(work, on=(DEADLOCK, FOREIGN_KEY)) == "done"
    assert len(tries) == times


def test_a_hosts_own_row_that_points_at_the_tenants_ends_the_deletion_soon(db: Database) -> None:
    asked: list[None] = []

    class Counts:
        OPEN_SCHEDULER_NAME = "counts"
        OPEN_SCHEDULER_REQUIRES = ">=0"

        @hookimpl
        def purge_tenant(self, context: PurgeContext, tenant_id: str) -> int:
            asked.append(None)
            return 0

    scheduler = Scheduler(db, load_entry_points=False, plugins=[Counts()])
    with scheduler.session("acme", User(id="ada")) as session:
        team = session.workspaces.create(WorkspaceIn(name="Team"))
    columns = "tenant_id VARCHAR(64), id CHAR(32)" if db.dialect_name == "sqlite" else "tenant_id VARCHAR(64), id UUID"
    points = "FOREIGN KEY (tenant_id, id) REFERENCES os_workspace (tenant_id, id)"
    with db.engine.begin() as connection:
        connection.execute(text(f"CREATE TABLE host_room ({columns}, CONSTRAINT fk_host_room {points})"))
        connection.execute(text("INSERT INTO host_room SELECT tenant_id, id FROM os_workspace"))
    try:
        with pytest.raises(IntegrityError):
            scheduler.delete_tenant("acme")
        assert len(asked) == (2 if db.dialect_name == "postgresql" else 1)
        with scheduler.session("acme", User(id="ada")) as session:
            assert session.workspaces.get(team.id).name == "Team"  # nothing is half deleted
    finally:
        with db.engine.begin() as connection:
            connection.execute(text("DROP TABLE host_room"))
    scheduler.delete_tenant("acme")


def test_inside_a_write_it_leaves_that_write_to_whoever_began_it(ctx: Context) -> None:
    tries: list[None] = []

    def work(s: OSSession) -> None:
        tries.append(None)
        raise refused(DEADLOCK)

    with pytest.raises(DBAPIError), ctx.write():
        ctx.write_again(work)
    assert len(tries) == 1


@pytest.mark.parametrize("sqlstate", [DEADLOCK, FOREIGN_KEY])
def test_a_tenants_deletion_touches_no_file_before_the_try_that_stays(
    db: Database, tmp_path: Path, sqlstate: str
) -> None:
    store, id = LocalFiles(tmp_path), uuid.uuid4()
    key = file_key("acme", id)
    seen: list[tuple[bool, int]] = []

    class InTheWay:
        OPEN_SCHEDULER_NAME = "intheway"
        OPEN_SCHEDULER_REQUIRES = ">=0"

        @hookimpl
        def purge_tenant(self, context: PurgeContext, tenant_id: str) -> int:
            there = context.session.scalars(select(Workspace.id)).all()
            seen.append((store.open(key) == b"a picture", len(there)))
            context.session.execute(delete(Workspace).where(Workspace.tenant_id == tenant_id))
            if len(seen) == 1:
                raise refused(sqlstate)
            return 0

    scheduler = Scheduler(db, load_entry_points=False, plugins=[InTheWay()], files=store)
    with scheduler.session("acme", User(id="ada")) as session:
        session.workspaces.create(WorkspaceIn(name="Team"))
        with session.write() as s:
            jobs.queue(s, DELETE, {"file_id": str(id)}, now=session.now())
    store.put(key, b"a picture", "image/png")
    report = scheduler.delete_tenant("acme")
    assert seen == [(True, 1), (True, 1)]  # the second try found all the first had deleted
    assert (report.files, report.files_failed) == (1, 0)
