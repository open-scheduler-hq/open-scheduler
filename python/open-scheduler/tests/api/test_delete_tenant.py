"""Deleting a tenant (M10 spec §3.14): every row of it goes, the library's and each plugin's, then its files' bytes;
another tenant holding the same ids and keys keeps everything."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from open_scheduler.api import scheduler_of
from open_scheduler.files import LocalFiles, file_key
from open_scheduler.plugins import PurgeContext, hookimpl
from open_scheduler.service import Scheduler
from open_scheduler.service import jobs as job_queue
from open_scheduler.storage import Base, Database
from open_scheduler.storage.models import Job

from .build import call
from .test_tenant_isolation import Seed, seed


@pytest.fixture
def globex(client: TestClient) -> Iterator[TestClient]:
    with TestClient(client.app, headers={"X-User": "alice", "X-Tenant": "globex"}) as c:
        yield c


def counts(db: Database, tenant_id: str) -> dict[str, int]:
    """Per table with a `tenant_id` column, the tenant's rows: every table the metadata knows, so one added later is
    covered."""
    found: dict[str, int] = {}
    with db.engine.connect() as connection:
        for table in Base.metadata.sorted_tables:
            if "tenant_id" in table.c:
                query = select(func.count()).select_from(table).where(table.c.tenant_id == tenant_id)
                found[table.name] = connection.scalar(query) or 0
    return found


def scheduler(client: TestClient) -> Scheduler:
    app = client.app
    assert isinstance(app, FastAPI)
    return scheduler_of(app)


def both(client: TestClient, globex: TestClient) -> tuple[Seed, Seed]:
    """The same records in both tenants, globex's with acme's external ids."""
    return seed(client), seed(globex)


def store(tmp_path: Path) -> LocalFiles:
    return LocalFiles(tmp_path / "files")  # the client fixture's store


def has_bytes(files: LocalFiles, tenant_id: str, file_id: str) -> bool:
    try:
        files.open(file_key(tenant_id, uuid.UUID(file_id)))
    except KeyError:
        return False
    return True


def test_every_row_of_the_tenant_goes_and_the_other_keeps_its_own(
    client: TestClient, globex: TestClient, db: Database, tmp_path: Path
) -> None:
    acme, other = both(client, globex)
    before = counts(db, "globex")
    assert all(counts(db, "acme")[name] for name in ("os_workspace", "os_booking", "os_event", "os_job"))
    report = scheduler(client).delete_tenant("acme")
    assert {name: n for name, n in counts(db, "acme").items() if n} == {}
    assert counts(db, "globex") == before
    assert report.rows["os_booking"] >= 1 and report.plugins.get("ics", 0) >= 1
    assert (report.files, report.files_failed, report.skipped) == (1, 0, [])
    files = store(tmp_path)
    assert not has_bytes(files, "acme", acme.file)
    assert has_bytes(files, "globex", other.file)
    assert call(globex, "GET", f"/workspaces/{other.workspace}", status=200)["name"]


def test_running_it_again_finds_nothing(client: TestClient, globex: TestClient) -> None:
    both(client, globex)
    scheduler(client).delete_tenant("acme")
    again = scheduler(client).delete_tenant("acme")
    assert (sum(again.rows.values()), again.files, sum(again.plugins.values())) == (0, 0, 0)


def test_a_tenant_id_that_cant_be_one_is_refused(client: TestClient) -> None:
    for wrong in ("", "x" * 65):
        with pytest.raises(ValueError):
            scheduler(client).delete_tenant(wrong)


def test_a_file_the_store_fails_to_delete_gets_a_job(
    client: TestClient, globex: TestClient, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    both(client, globex)
    found = scheduler(client)
    assert found.files is not None

    def fail(key: str) -> None:
        raise OSError("the store is away")

    monkeypatch.setattr(found.files, "delete", fail)
    report = found.delete_tenant("acme")
    assert (report.files, report.files_failed) == (0, 1)
    with db.engine.connect() as connection:
        left = connection.scalars(select(Job.kind).where(Job.tenant_id == "acme")).all()
    assert left == ["files.delete"]


def test_a_job_claimed_before_the_delete_finishes_without_writing_back(
    client: TestClient, globex: TestClient, db: Database
) -> None:
    both(client, globex)
    found = scheduler(client)
    claimed = [
        job
        for job in job_queue.claim(db, found.clock(), limit=100, kinds=found.kinds, limits=found.job_limits)
        if job.tenant_id == "acme"
    ]
    assert claimed
    found.delete_tenant("acme")
    assert {job_queue.run(found, job) for job in claimed} <= {"lost", "failed", "retried"}
    assert counts(db, "acme")["os_job"] == 0
    assert {name: n for name, n in counts(db, "acme").items() if n} == {}


@dataclass
class Eraser:
    """A plugin with rows of its own: it says how many it removed, or fails."""

    fails: bool = False
    seen: list[tuple[str, str]] = field(default_factory=lambda: [])

    OPEN_SCHEDULER_NAME = "eraser"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def purge_tenant(self, context: PurgeContext, tenant_id: str) -> int:
        self.seen.append((context.tenant_id, tenant_id))
        if self.fails:
            raise RuntimeError("the plugin's purge failed")
        return 3


def test_each_plugin_purges_the_tenant_in_the_same_write(client: TestClient, globex: TestClient, db: Database) -> None:
    both(client, globex)
    eraser = Eraser()
    report = Scheduler(db, load_entry_points=False, plugins=[eraser]).delete_tenant("acme")
    assert (eraser.seen, report.plugins["eraser"]) == ([("acme", "acme")], 3)


def test_a_plugin_that_fails_keeps_the_whole_tenant(client: TestClient, globex: TestClient, db: Database) -> None:
    both(client, globex)
    before = counts(db, "acme")
    with pytest.raises(RuntimeError):
        Scheduler(db, load_entry_points=False, plugins=[Eraser(fails=True)]).delete_tenant("acme")
    assert counts(db, "acme") == before


def test_a_switched_off_plugin_is_named_as_skipped(client: TestClient, db: Database) -> None:
    report = Scheduler(db, load_entry_points=False, disabled_plugins=["ics"]).delete_tenant("acme")
    assert report.skipped == ["ics"]
