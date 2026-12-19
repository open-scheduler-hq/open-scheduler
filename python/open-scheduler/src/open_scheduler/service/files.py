"""Pictures (M8 spec §6.1): a row per file in `os_file`, its bytes in the host's
`FileStore` under `file_key(tenant, id)`.

The row is committed first and the bytes put after it, so the store is never asked inside a transaction; a put that
fails deletes what may have landed, then the row. A row whose bytes never arrived (a crash between the two) reads as
missing until `files.cleanup` removes it, since no field names it. The cleanup removes a row with a `files.delete` job
queued in the same write, then deletes the bytes once that write has committed; the job deletes them again, with
retries, so bytes a failing store kept don't stay for ever."""

import hashlib
import logging
import uuid
from collections.abc import Mapping, Sequence
from datetime import timedelta
from typing import Final

from sqlalchemy import Engine, Table, select

from ..engine.fields import FieldDef, FieldType, Issue, is_file_id
from ..engine.images import sniff_image
from ..errors import NotFound, ServiceUnavailable, TooManyRequests, Unprocessable, Unsupported
from ..files import FileStore, file_key
from ..hooks import Upload, Write
from ..ids import uuid7
from ..plugins.declarations import Schedule
from ..schemas import FileOut
from ..storage import OSSession
from ..storage.models import File, Resource, ResourceType
from . import jobs
from .context import Context
from .schedules import CORE_SCHEDULES

__all__ = [
    "CLEANUP",
    "DEFAULT_MAX_FILE_BYTES",
    "DELETE",
    "MAX_FILE_BYTES",
    "MAX_PIXELS",
    "MAX_SIDE",
    "UNNAMED_LIMIT",
    "Files",
    "canonical_pictures",
    "file_out",
    "named_file_ids",
    "picture_issues",
    "require_store_for",
    "tenants_with_files",
]

_log = logging.getLogger(__name__)

MiB: Final = 1024 * 1024
DEFAULT_MAX_FILE_BYTES: Final = 5 * MiB
MAX_FILE_BYTES: Final = 20 * MiB
"""The most a host may set `max_file_bytes` to (spec §6.1)."""
MAX_SIDE: Final = 8192
MAX_PIXELS: Final = 40_000_000
"""A thumbnail decodes the whole picture: wider, taller or bigger than these is refused (decision 7)."""
UNNAMED_LIMIT: Final = 200
UNNAMED_WINDOW: Final = timedelta(days=1)
"""At most this many files of a tenant made in the window that no field names (decision 7)."""
IMAGE: Final = FieldType.IMAGE.value
CLEANUP: Final = "files.cleanup"
"""The hourly schedule and job kind that remove a tenant's files no field names, a day after their upload."""


def file_out(row: File) -> FileOut:
    return FileOut.model_validate(row, from_attributes=True)


def named_file_ids(s: OSSession) -> set[uuid.UUID]:
    """The ids that resources' `image` fields name, in the session's tenant, compared as UUIDs: a value stored in
    another spelling (upper case, bare hex) still names its file."""
    keys: dict[uuid.UUID, list[str]] = {}
    for type_id, defs in s.execute(select(ResourceType.id, ResourceType.field_defs)):
        images = [str(d["key"]) for d in defs if d.get("type") == IMAGE and "key" in d]
        if images:
            keys[type_id] = images
    if not keys:
        return set()
    named: set[uuid.UUID] = set()
    query = select(Resource.resource_type_id, Resource.fields).where(Resource.resource_type_id.in_(keys))
    for type_id, values in s.execute(query):
        for key in keys[type_id]:
            value = values.get(key)
            if is_file_id(value):
                named.add(uuid.UUID(str(value)))
    return named


def canonical_pictures(defs: Sequence[FieldDef], values: Mapping[str, object]) -> dict[str, object]:
    """`values` with each `image` value in a UUID's canonical spelling, as it's stored."""
    return {
        key: str(uuid.UUID(str(value)))
        if is_file_id(value) and any(d.key == key and d.type == FieldType.IMAGE for d in defs)
        else value
        for key, value in values.items()
    }


def tenants_with_files(engine: Engine) -> list[str]:
    """The tenants with a file: the cleanup schedule's tenants (no job for the others)."""
    table: Table = File.__table__  # pyright: ignore[reportAssignmentType]
    with engine.connect() as connection:
        return sorted(set(connection.scalars(select(table.c.tenant_id).distinct())))


def require_store_for(ctx: Context, stored: Sequence[FieldDef], new: Sequence[FieldDef]) -> None:
    """501 `files.unsupported` when definitions add an `image` field (a key that wasn't one) on a server without a
    store: nothing could ever be uploaded for it. Keeping an `image` field that's there already stays allowed."""
    if ctx.files is not None:
        return
    before = {d.key for d in stored if d.type == FieldType.IMAGE}
    if any(d.type == FieldType.IMAGE and d.key not in before for d in new):
        raise _unsupported()


def picture_issues(
    s: OSSession, defs: Sequence[FieldDef], before: Mapping[str, object], values: Mapping[str, object]
) -> list[Issue]:
    """`field.file_not_found` at `fields.<key>` for each `image` value that changed from `before` and names no file of
    the tenant. The rows it finds stay locked until the write ends, so the cleanup, which locks a row before it looks
    whether a field names it, either sees this write's value or has removed the file first. Values
    of the wrong type are `validate_values`' to refuse."""
    wanted: dict[str, uuid.UUID] = {}
    for definition in defs:
        value = values.get(definition.key)
        if definition.type == FieldType.IMAGE and value != before.get(definition.key) and is_file_id(value):
            wanted[definition.key] = uuid.UUID(str(value))
    if not wanted:
        return []
    found = set(s.scalars(select(File.id).where(File.id.in_(set(wanted.values()))).with_for_update()))
    return [
        Issue("field.file_not_found", ("fields", key), {"id": str(file_id)})
        for key, file_id in wanted.items()
        if file_id not in found
    ]


def _unsupported() -> Unsupported:
    return Unsupported("this server keeps no files: its host gave it no file store", code="files.unsupported")


def _not_found(file_id: uuid.UUID) -> NotFound:
    return NotFound(f"file {file_id} not found", code="files.not_found")


class Files:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def _store(self) -> FileStore:
        if self._ctx.files is None:
            raise _unsupported()
        return self._ctx.files

    def may_upload(self) -> None:
        """Refuses before a byte is read (decision 6): `file.write` (M10 spec §3.1), `tenant.admin` by default; 501
        `files.unsupported` without a store."""
        with self._ctx.read():
            self._ctx.authorize("file.write", Write(op="create", record=None))  # M10 spec §3.1
        self._store()

    def create(self, data: bytes) -> FileOut:
        """Keeps `data` as a picture, told by its bytes (`engine.images`), whatever type it was sent as. 422
        `files.not_an_image` for anything but PNG, JPEG and WebP; 422 `files.dimensions` past 8,192 px a side or 40
        megapixels; 429 `files.too_many` past the tenant's unnamed files of a day; 503 `files.store_failed` when the
        store fails, with nothing left behind."""
        ctx = self._ctx
        store = self._store()
        info = sniff_image(data)
        if info is None:
            raise Unprocessable(
                "this isn't a PNG, JPEG or WebP picture",
                code="files.not_an_image",
                params={"formats": "PNG, JPEG, WebP"},
            )
        if info.width > MAX_SIDE or info.height > MAX_SIDE or info.width * info.height > MAX_PIXELS:
            raise Unprocessable(
                f"the picture is {info.width} × {info.height} px: at most {MAX_SIDE} px a side and {MAX_PIXELS} pixels",
                code="files.dimensions",
                params={"width": info.width, "height": info.height, "max_side": MAX_SIDE, "max_pixels": MAX_PIXELS},
            )
        with ctx.write() as s:
            upload = Upload(info.content_type, len(data), info.width, info.height)
            changes = frozenset({"content_type", "size", "width", "height"})
            ctx.authorize("file.write", Write(op="create", record=None, body=upload, changes=changes))  # M10 spec §3.1
            now = ctx.now()
            limit = ctx.unnamed_file_limit
            young = set(s.scalars(select(File.id).where(File.created_at > now - UNNAMED_WINDOW)))
            if len(young) >= limit and len(young - named_file_ids(s)) >= limit:
                raise TooManyRequests(
                    f"{limit} pictures of the last day are on no resource yet: name them or wait",
                    code="files.too_many",
                    params={"limit": limit},
                )
            row = File(
                id=uuid7(),
                content_type=info.content_type,
                size=len(data),
                width=info.width,
                height=info.height,
                sha256=hashlib.sha256(data).hexdigest(),
                created_by=ctx.user.id,
                created_at=now,
                updated_at=now,
            )
            s.add(row)
            s.flush()
            made = file_out(row)
        key = file_key(ctx.tenant_id, made.id)
        try:
            store.put(key, data, made.content_type)
        except Exception:
            _log.exception("the file store failed to keep file %s", made.id)
            self._undo(store, key, made.id)
            raise ServiceUnavailable("the file store failed; try again", code="files.store_failed") from None
        return made

    def _undo(self, store: FileStore, key: str, file_id: uuid.UUID) -> None:
        try:
            store.delete(key)  # a put that timed out may still have landed
        except Exception:
            _log.exception("the file store failed to delete %s after a failed put", file_id)
        with self._ctx.write() as s:
            row = s.get(File, file_id)
            if row is not None:
                s.delete(row)

    def exists(self, file_id: uuid.UUID) -> bool:
        """Whether the tenant has the file's row; with or without a store."""
        with self._ctx.read() as s:
            return s.get(File, file_id) is not None

    def get(self, file_id: uuid.UUID) -> FileOut:
        """The file's row, for any user of the tenant (resources are readable by every member). 404
        `files.not_found` for another tenant's id or a missing one; 501 `files.unsupported` without a store."""
        self._store()
        with self._ctx.read() as s:
            row = s.get(File, file_id)
            if row is None:
                raise _not_found(file_id)
            return file_out(row)

    def cleanup(self) -> int:
        """Removes the tenant's files that no `image` field names and that were uploaded more than a day ago; returns
        how many went. Each file in a write of its own, its row locked before the names are read again, so a resource
        write that names it either went first (the file stays) or finds it gone. That write removes the row and queues
        a `files.delete` job; the bytes are deleted after it commits, never while it holds the database,
        and the job deletes them again, with retries, if the store failed. Without a store it does nothing."""
        ctx = self._ctx
        store = ctx.files
        if store is None:
            return 0
        with ctx.read() as s:
            old = set(s.scalars(select(File.id).where(File.created_at <= ctx.now() - UNNAMED_WINDOW)))
            if not old:
                return 0
            named = named_file_ids(s)  # once, not once per old file
            candidates = sorted(old - named)
        removed = 0
        for file_id in candidates:
            with ctx.write() as s:
                row = s.scalar(select(File).where(File.id == file_id).with_for_update())
                if row is None or file_id in named_file_ids(s):
                    continue
                s.delete(row)
                jobs.queue(s, DELETE, {"file_id": str(file_id)}, now=ctx.now())
            removed += 1
            _delete_bytes(store, ctx.tenant_id, file_id)
        return removed

    def content(self, made: FileOut) -> bytes:
        """The file's bytes: 404 `files.not_found` if they never arrived, 503 `files.store_failed` if the store
        fails, however it does (an `OSError`, S3's `IncompleteRead`, a host store's own error)."""
        store = self._store()
        try:
            return store.open(file_key(self._ctx.tenant_id, made.id))
        except KeyError:
            raise _not_found(made.id) from None
        except Exception:
            _log.exception("the file store failed to read file %s", made.id)
            raise ServiceUnavailable("the file store failed; try again", code="files.store_failed") from None


_RETRIES: Final = (timedelta(minutes=5), timedelta(minutes=15))
"""A failed cleanup runs again soon; the next hour's run would anyway."""
DELETE: Final = "files.delete"
"""The job kind that deletes a removed file's bytes, queued with the row's removal."""
_DELETE_RETRIES: Final = (timedelta(minutes=5), timedelta(minutes=30), timedelta(hours=2), timedelta(hours=12))


def _delete_bytes(store: FileStore, tenant_id: str, file_id: uuid.UUID) -> bool:
    """Deletes a removed file's bytes; False, logged, when the store fails (its `files.delete` job tries again)."""
    try:
        store.delete(file_key(tenant_id, file_id))
    except Exception:
        _log.exception("the file store failed to delete file %s; its files.delete job tries again", file_id)
        return False
    return True


def _run_cleanup(running: jobs.Running) -> None:
    Files(running.ctx).cleanup()


def _run_delete(running: jobs.Running) -> None:
    store = running.ctx.files
    if store is None:
        raise jobs.GiveUp("this process keeps no files")
    if not _delete_bytes(store, running.ctx.tenant_id, uuid.UUID(str(running.job.payload["file_id"]))):
        raise jobs.Retry("the file store failed")


jobs.KINDS[CLEANUP] = jobs.Kind(_run_cleanup, retries=_RETRIES, jitter=0.1)
jobs.KINDS[DELETE] = jobs.Kind(_run_delete, retries=_DELETE_RETRIES, jitter=0.1)
CORE_SCHEDULES[CLEANUP] = Schedule(CLEANUP, CLEANUP, "PT1H", tenants=tenants_with_files)
