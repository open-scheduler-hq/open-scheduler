"""SQLite lets one write in at a time: while a long one runs (a large import), another waits its time out, and then
the API answers 503 `database.busy` with `Retry-After`, on every route, and nothing of the refused write is kept."""

import logging
import sqlite3
import time
from collections.abc import Generator, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

import open_scheduler.storage.db as storage
from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import create, problem
from .conftest import HeaderHooks


@pytest.fixture
def hasty(sqlite_template: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Database]:
    """A SQLite database whose writers wait for each other a moment only, not half a minute."""
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 20)
    path = tmp_path / "busy.db"
    path.write_bytes(sqlite_template.read_bytes())
    db = Database(f"sqlite:///{path}")
    yield db
    db.engine.dispose()


@pytest.fixture
def app(hasty: Database, hooks: HeaderHooks) -> FastAPI:
    return create_app(hasty, hooks, load_entry_points=False, run_jobs=False)


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, headers={"X-User": "alice"}, raise_server_exceptions=False) as found:
        yield found


@contextmanager
def somebody_writes(db: Database) -> Generator[None]:
    with db.session("another") as s:
        db.begin_write(s)
        yield


def test_a_write_that_waited_too_long_is_a_503_that_says_when_to_try_again(
    client: TestClient, hasty: Database, caplog: pytest.LogCaptureFixture
) -> None:
    lab = create(client, "/workspaces", {"name": "Lab"})
    with somebody_writes(hasty), caplog.at_level(logging.WARNING, logger="open_scheduler"):
        refused = [
            client.post("/v1/workspaces", json={"name": "Office"}),
            client.patch(f"/v1/workspaces/{lab['id']}", json={"name": "Workshop"}),
            client.delete(f"/v1/workspaces/{lab['id']}"),
        ]
        read = client.get("/v1/workspaces")
    for answer in refused:
        body = problem(answer, 503, "database.busy")
        assert answer.headers["Retry-After"] == "60"
        assert "sqlite" not in answer.text.lower() and body["params"] == {}
    assert [w["name"] for w in read.json()["items"]] == ["Lab"]  # reading goes on meanwhile
    assert "another write held the database" in caplog.text  # whoever runs it can see why
    assert create(client, "/workspaces", {"name": "Office"})["name"] == "Office"
    assert [w["name"] for w in client.get("/v1/workspaces").json()["items"]] == ["Lab", "Office"]


@pytest.mark.parametrize("wrapped", [False, True])
def test_only_a_locked_database_is_busy(app: FastAPI, client: TestClient, tmp_path: Path, wrapped: bool) -> None:
    """Another error of the database is one of ours, whether SQLAlchemy raised it or the driver itself."""

    def fail(sql: str) -> None:
        connection = sqlite3.connect(tmp_path / "other.db", timeout=0)
        try:
            connection.execute(sql)
        except sqlite3.OperationalError as error:
            if wrapped:
                raise OperationalError(sql, None, error) from error
            raise
        finally:
            connection.close()

    @app.get("/v1/broken")
    def broken() -> None:  # pyright: ignore[reportUnusedFunction]
        fail("SELECT * FROM nothing")

    @app.get("/v1/locked")
    def locked() -> None:  # pyright: ignore[reportUnusedFunction]
        fail("BEGIN IMMEDIATE")

    problem(client.get("/v1/broken"), 500, "internal_error")
    holder = sqlite3.connect(tmp_path / "other.db", isolation_level=None)
    holder.execute("BEGIN IMMEDIATE")
    problem(client.get("/v1/locked"), 503, "database.busy")
    holder.close()


def test_a_table_we_hold_ourselves_is_a_fault_of_ours(app: FastAPI, client: TestClient, tmp_path: Path) -> None:
    """SQLite calls that "locked" too, but nobody else holds it: trying again would never help, so it's a 500."""

    @app.get("/v1/ours")
    def ours() -> None:  # pyright: ignore[reportUnusedFunction]
        connection = sqlite3.connect(tmp_path / "ours.db", isolation_level=None)
        try:
            connection.execute("CREATE TABLE t (x)")
            connection.execute("INSERT INTO t VALUES (1), (2)")
            reading = connection.execute("SELECT x FROM t")
            reading.fetchone()
            connection.execute("DROP TABLE t")
        finally:
            connection.close()

    problem(client.get("/v1/ours"), 500, "internal_error")


@pytest.mark.parametrize("many", [20, 45])
def test_reads_go_on_however_many_writes_wait(
    sqlite_template: Path, tmp_path: Path, hooks: HeaderHooks, monkeypatch: pytest.MonkeyPatch, many: int
) -> None:
    """More writes than the pool has connections (15), and than the server has threads (40): they mustn't take from the
    reads what those need. Every write is refused as busy, none for want of a connection."""
    wait, sooner = 3.0, 0.5
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", int(wait * 1000))
    monkeypatch.setattr(storage, "_SOONER", sooner)
    path = tmp_path / "busy.db"
    path.write_bytes(sqlite_template.read_bytes())
    db = Database(f"sqlite:///{path}")
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False)
    with (
        TestClient(app, headers={"X-User": "alice"}, raise_server_exceptions=False) as client,
        ThreadPoolExecutor(many) as people,
    ):
        client.get("/v1/workspaces")
        with somebody_writes(db):
            started = time.monotonic()
            writes = [people.submit(client.post, "/v1/workspaces", json={"name": f"Lab {n}"}) for n in range(many)]
            time.sleep(0.2)
            asked = time.monotonic()
            assert client.get("/v1/workspaces").json()["items"] == []
            assert time.monotonic() - asked < sooner + 0.5  # not until the writes have given up
            for write in writes:
                problem(write.result(), 503, "database.busy")
            assert time.monotonic() - started < 2 * wait
        assert create(client, "/workspaces", {"name": "Lab"})["name"] == "Lab"
    db.engine.dispose()


def test_the_document_names_it(app: FastAPI) -> None:
    operation = cast("dict[str, dict[str, dict[str, str]]]", app.openapi()["paths"]["/v1/bookings"]["post"])
    assert "`database.busy`" in operation["responses"]["503"]["description"]
