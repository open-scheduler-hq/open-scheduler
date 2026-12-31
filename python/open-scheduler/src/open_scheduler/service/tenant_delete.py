"""Deleting a tenant (M10 spec §3.14): every row of it in the library's tables and the active plugins' tables, in one
write, then the bytes of its files."""

import logging
import uuid
from typing import TYPE_CHECKING, Any, cast

from sqlalchemy import CursorResult, Table, delete, select

from ..hooks import SYSTEM_USER_ID, User
from ..plugins import PurgeContext
from ..schemas import TenantDeleteReport
from ..storage.base import Base
from ..storage.models import File, Job
from ..storage.tenant import OSSession
from . import jobs
from .context import DEADLOCK, FOREIGN_KEY, Context
from .files import DELETE, _delete_bytes  # pyright: ignore[reportPrivateUsage]

if TYPE_CHECKING:
    from . import Scheduler

__all__ = ["LIBRARY_PREFIX", "delete_tenant"]

LIBRARY_PREFIX = "os_"
"""The library's own tables; a plugin's are `osp_<plugin>_…`, its `purge_tenant`'s to remove (M10 spec §3.14)."""
_PENDING = ("queued", "running")
_log = logging.getLogger(__name__)


def library_tables() -> list[Table]:
    """The library's tables with a `tenant_id` column, those that point at others first."""
    return [
        table
        for table in reversed(Base.metadata.sorted_tables)
        if table.name.startswith(LIBRARY_PREFIX) and "tenant_id" in table.c
    ]


def delete_tenant(scheduler: "Scheduler", tenant_id: str) -> TenantDeleteReport:
    """Each active plugin's rows of the tenant (`purge_tenant`), then every row of it in the library's tables, in one
    write; after its commit, the bytes of its files, those of `os_file` and those its pending `files.delete` jobs name.
    A file the store fails to delete gets a `files.delete` job of its own, with retries. Tables go those that point at
    others first, each in one statement, so rows that point at rows of the same table go together. Every statement
    names the tenant itself: the tenant filter doesn't cover Core statements nor system tables.

    On PostgreSQL other writes of the tenant may run meanwhile. It can wait for one that waits for it (a deadlock), and
    one that ends after its table was passed leaves rows that point at those it deletes next. The whole write then runs
    again, and finds what the other one left; but not for a row that is there to stay, such as a host's own that points
    at the tenant's: the host deletes those first."""
    ctx = Context(scheduler.db, tenant_id, User(id=SYSTEM_USER_ID), None, scheduler.plugins, scheduler.clock)

    def gone(s: OSSession) -> tuple[set[uuid.UUID], dict[str, int], dict[str, int]]:
        file_ids = set(s.scalars(select(File.id).where(File.tenant_id == tenant_id)))
        pending = s.scalars(
            select(Job.payload).where(Job.tenant_id == tenant_id, Job.kind == DELETE, Job.status.in_(_PENDING))
        )
        file_ids |= {uuid.UUID(str(payload["file_id"])) for payload in pending if "file_id" in payload}
        plugins = scheduler.plugins.purge_tenant(PurgeContext(tenant_id, s, ctx.now()), tenant_id)
        rows: dict[str, int] = {}
        for table in library_tables():
            done = cast(CursorResult[Any], s.execute(delete(table).where(table.c.tenant_id == tenant_id)))
            rows[table.name] = done.rowcount
        return file_ids, plugins, rows

    file_ids, plugins, rows = ctx.write_again(gone, on=(DEADLOCK, FOREIGN_KEY))
    deleted, failed = 0, list[uuid.UUID]()
    store = scheduler.files
    for file_id in sorted(file_ids) if store is not None else ():
        assert store is not None
        if _delete_bytes(store, tenant_id, file_id):
            deleted += 1
        else:
            failed.append(file_id)
    if failed:
        with ctx.write() as s:
            for file_id in failed:
                jobs.queue(s, DELETE, {"file_id": str(file_id)}, now=ctx.now())
    return TenantDeleteReport(
        tenant_id=tenant_id,
        rows=rows,
        files=deleted,
        files_failed=len(failed),
        plugins=plugins,
        skipped=scheduler.plugins.purge_tenant_skipped,
    )
