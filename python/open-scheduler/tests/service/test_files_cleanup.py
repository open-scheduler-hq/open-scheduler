"""`files.cleanup` (M8 spec §6.1; part E plan decisions 13, 15; Review Focus 3): every hour, a tenant's files that no
`image` field names and that are more than a day old go, bytes first, then the row; a named one never goes."""

import threading
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import event, select

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import ValidationFailed
from open_scheduler.files import LocalFiles, file_key
from open_scheduler.schemas import FileOut, ResourceIn, ResourcePatch
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.files import tenants_with_files
from open_scheduler.storage import Database
from open_scheduler.storage.models import File, Resource

from ..pictures import png
from .build import resource, resource_type
from .conftest import ALICE

T0 = datetime(2026, 12, 14, 9, tzinfo=UTC)
PHOTO = FieldDef(key="photo", label="Photo", type=FieldType.IMAGE)


class Clock:
    def __init__(self) -> None:
        self.now = T0

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def store(tmp_path: Path) -> LocalFiles:
    return LocalFiles(tmp_path / "files")


@pytest.fixture
def scheduler(db: Database, store: LocalFiles, clock: Clock) -> Scheduler:
    return Scheduler(db, load_entry_points=False, files=store, clock=clock)


def ids(db: Database, tenant: str = "acme") -> set[uuid.UUID]:
    with db.session(tenant) as s:
        return set(s.scalars(select(File.id)))


def has_bytes(store: LocalFiles, made: FileOut, tenant: str = "acme") -> bool:
    try:
        store.open(file_key(tenant, made.id))
    except KeyError:
        return False
    return True


def later(scheduler: Scheduler, clock: Clock, hours: float) -> None:
    clock.now = T0 + timedelta(hours=hours)
    scheduler.run_due_jobs()


def test_a_fresh_unnamed_file_stays(scheduler: Scheduler, s: SchedulerSession, clock: Clock, store: LocalFiles) -> None:
    made = s.files.create(png())
    later(scheduler, clock, 23)
    assert ids(scheduler.db) == {made.id} and has_bytes(store, made)


def test_an_unnamed_file_older_than_a_day_goes(
    scheduler: Scheduler, s: SchedulerSession, clock: Clock, store: LocalFiles
) -> None:
    made = s.files.create(png())
    later(scheduler, clock, 25)
    assert ids(scheduler.db) == set()
    assert not has_bytes(store, made)


def test_a_named_file_never_goes(scheduler: Scheduler, s: SchedulerSession, clock: Clock, store: LocalFiles) -> None:
    made = s.files.create(png())
    resource(s, "Scope 1", type_=resource_type(s, "Microscope", field_defs=[PHOTO]), fields={"photo": str(made.id)})
    later(scheduler, clock, 24 * 30)
    assert ids(scheduler.db) == {made.id} and has_bytes(store, made)


def test_a_named_file_never_goes_however_its_id_is_spelled(
    scheduler: Scheduler, s: SchedulerSession, clock: Clock, store: LocalFiles
) -> None:
    """Review I1: an id any UUID spelling names (upper case, bare hex, braces) is the same file: it's kept as the
    canonical spelling, and the cleanup sees it as named."""
    kind = resource_type(s, "Microscope", field_defs=[PHOTO])
    made = [s.files.create(png()) for _ in range(3)]
    spellings = [str(made[0].id).upper(), made[1].id.hex, "{" + str(made[2].id) + "}"]
    saved = [resource(s, f"Scope {n}", type_=kind, fields={"photo": spelling}) for n, spelling in enumerate(spellings)]
    assert [item.fields["photo"] for item in saved] == [str(item.id) for item in made]
    later(scheduler, clock, 24 * 30)
    assert ids(scheduler.db) == {item.id for item in made}
    assert all(has_bytes(store, item) for item in made)


def test_a_name_stored_in_another_spelling_still_counts(
    db: Database, scheduler: Scheduler, s: SchedulerSession, clock: Clock, store: LocalFiles
) -> None:
    """Review I1, for values stored before they were made canonical: the cleanup compares ids, not text."""
    made = s.files.create(png())
    scope = resource(
        s, "Scope 1", type_=resource_type(s, "Microscope", field_defs=[PHOTO]), fields={"photo": str(made.id)}
    )
    with db.session("acme") as raw, raw.begin():
        row = raw.get(Resource, scope.id)
        assert row is not None
        row.fields = {"photo": str(made.id).upper()}
    later(scheduler, clock, 24 * 30)
    assert ids(db) == {made.id} and has_bytes(store, made)


def test_the_cleanup_reads_the_names_once_whatever_the_number_of_old_files(
    db: Database, scheduler: Scheduler, s: SchedulerSession, clock: Clock
) -> None:
    """Review I2: the names are read once per run and once per file it removes, not once per old file."""
    kind = resource_type(s, "Microscope", field_defs=[PHOTO])
    for n in range(12):
        resource(s, f"Scope {n}", type_=kind, fields={"photo": str(s.files.create(png()).id)})
    reads: list[str] = []

    def count(conn: object, cursor: object, statement: str, *args: object) -> None:
        if "FROM os_resource " in statement or statement.rstrip().endswith("FROM os_resource"):
            reads.append(statement)

    event.listen(db.engine, "before_cursor_execute", count)
    try:
        clock.now = T0 + timedelta(days=2)
        assert s.files.cleanup() == 0
    finally:
        event.remove(db.engine, "before_cursor_execute", count)
    assert len(reads) == 1


class CheckingStore(LocalFiles):
    """Fails the first `fail` deletes; each delete records whether the file's row was already gone for another
    connection, i.e. whether the write that removed it had committed (review I3)."""

    def __init__(self, directory: Path, db: Database, fail: int = 0) -> None:
        super().__init__(directory)
        self.db = db
        self.fail = fail
        self.rows_gone: list[bool] = []

    def delete(self, key: str) -> None:
        file_id = uuid.UUID(key.rsplit("/", 1)[1])
        self.rows_gone.append(file_id not in ids(self.db))
        if self.fail > 0:
            self.fail -= 1
            raise OSError("the store is down")
        super().delete(key)


def test_the_store_is_asked_after_the_rows_write_commits(db: Database, tmp_path: Path, clock: Clock) -> None:
    """Review I3: the store, which may be slow, is never asked while a write holds the database (on SQLite, the
    whole database)."""
    store = CheckingStore(tmp_path / "checked", db)
    scheduler = Scheduler(db, load_entry_points=False, files=store, clock=clock)
    with scheduler.session("acme", ALICE) as s:
        made = s.files.create(png())
    later(scheduler, clock, 25)
    assert ids(db) == set() and not has_bytes(store, made)
    assert store.rows_gone and all(store.rows_gone)  # the cleanup's delete, and its job's, after the commit


def test_bytes_the_store_failed_to_delete_go_on_a_retry(db: Database, tmp_path: Path, clock: Clock) -> None:
    """Review I3: the row goes with a `files.delete` job queued in its write, so bytes a failing store kept are
    deleted on a retry, though no row points at them any more."""
    store = CheckingStore(tmp_path / "flaky", db, fail=2)
    scheduler = Scheduler(db, load_entry_points=False, files=store, clock=clock)
    with scheduler.session("acme", ALICE) as s:
        made = s.files.create(png())
    later(scheduler, clock, 25)
    assert ids(db) == set() and has_bytes(store, made)
    later(scheduler, clock, 25.5)
    assert not has_bytes(store, made)


def test_a_dropped_picture_stays_until_a_day_after_its_upload(
    scheduler: Scheduler, s: SchedulerSession, clock: Clock
) -> None:
    made = s.files.create(png())
    kind = resource_type(s, "Microscope", field_defs=[PHOTO])
    scope = resource(s, "Scope 1", type_=kind, fields={"photo": str(made.id)})
    clock.now = T0 + timedelta(hours=20)
    s.resources.update(scope.id, ResourcePatch(fields={}))
    later(scheduler, clock, 21)
    assert ids(scheduler.db) == {made.id}
    later(scheduler, clock, 25)
    assert ids(scheduler.db) == set()


def test_a_row_whose_bytes_never_arrived_goes_the_same_way(
    scheduler: Scheduler, s: SchedulerSession, clock: Clock, store: LocalFiles
) -> None:
    made = s.files.create(png())
    store.delete(file_key("acme", made.id))
    later(scheduler, clock, 25)
    assert ids(scheduler.db) == set()


def test_only_tenants_with_files_are_swept_each_alone(
    scheduler: Scheduler, s: SchedulerSession, clock: Clock, store: LocalFiles
) -> None:
    with scheduler.session("globex", ALICE) as other:
        theirs = other.files.create(png())
        clock.now = T0 + timedelta(hours=20)
        mine = s.files.create(png())
    assert tenants_with_files(scheduler.db.engine) == ["acme", "globex"]
    later(scheduler, clock, 25)
    assert ids(scheduler.db, "globex") == set() and not has_bytes(store, theirs, "globex")
    assert ids(scheduler.db) == {mine.id} and has_bytes(store, mine)


def test_without_a_store_it_does_nothing(db: Database, scheduler: Scheduler, s: SchedulerSession, clock: Clock) -> None:
    made = s.files.create(png())
    clock.now = T0 + timedelta(days=2)
    bare = Scheduler(db, load_entry_points=False, clock=clock)
    with bare.session("acme", ALICE) as session:
        assert session.files.cleanup() == 0
    assert ids(db) == {made.id}


def test_a_write_and_a_cleanup_never_leave_a_dangling_picture(
    db: Database, scheduler: Scheduler, s: SchedulerSession, clock: Clock, store: LocalFiles
) -> None:
    """Review Focus 3, on two threads: either the write wins and the file stays, or the cleanup wins and the write is
    refused. On SQLite the writes are serialized anyway; PostgreSQL is the case that needs the row locks."""
    kind = resource_type(s, "Microscope", field_defs=[PHOTO])
    for round in range(8):
        clock.now = T0
        made = s.files.create(png())
        clock.now = T0 + timedelta(hours=25)
        start = threading.Barrier(2)
        outcome: dict[str, object] = {}

        def write(
            made: FileOut = made,
            round: int = round,
            start: threading.Barrier = start,
            outcome: dict[str, object] = outcome,
        ) -> None:
            with scheduler.session("acme", ALICE) as mine:
                start.wait()
                try:
                    data = ResourceIn(resource_type_id=kind.id, name=f"Scope {round}", fields={"photo": str(made.id)})
                    outcome["write"] = mine.resources.create(data)
                except ValidationFailed as error:
                    outcome["write"] = error

        def sweep(start: threading.Barrier = start, outcome: dict[str, object] = outcome) -> None:
            with scheduler.session("acme", ALICE) as mine:
                start.wait()
                outcome["swept"] = mine.files.cleanup()

        threads = [threading.Thread(target=write), threading.Thread(target=sweep)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=60)
        if isinstance(outcome["write"], ValidationFailed):
            assert made.id not in ids(db)
            assert outcome["write"].issues[0].code == "field.file_not_found"
        else:
            assert made.id in ids(db) and has_bytes(store, made)


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session
