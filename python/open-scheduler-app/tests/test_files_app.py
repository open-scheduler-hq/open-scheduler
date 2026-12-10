"""Pictures in the app (M8 part E, Task 5): the store is made at the start, in the data directory by default, so
`create_app` still makes nothing; an upload goes through `/api/v1/files` with the session's CSRF token and the
organization, past the app's 1 MiB body limit up to the file limit; the files route keeps its own headers."""

import struct
import zlib
from collections.abc import Iterator
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from open_scheduler.files import LocalFiles
from open_scheduler.storage import Database
from open_scheduler_app import create_app, read_app_settings
from open_scheduler_app.app import app_state
from open_scheduler_app.errors import StartError
from open_scheduler_app.start import finish_start

from .conftest import FakeClock
from .helpers import LOCAL, RecordingOutbox, app_environ, make_organization, make_user, signed_in_client, writes


def png(width: int = 3, height: int = 2, *, padding: int = 0) -> bytes:
    """A PNG; `padding` bytes in an ancillary chunk make it as big as a test needs."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    rows = b"".join(b"\x00" + b"\x80" * 3 * width for _ in range(height))
    extra = chunk(b"prVt", b"\x00" * padding) if padding else b""
    header = chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    body = chunk(b"IDAT", zlib.compress(rows))
    return b"\x89PNG\r\n\x1a\n" + header + extra + body + chunk(b"IEND", b"")


@pytest.fixture
def client(database: Database, clock: FakeClock, tmp_path: Path) -> Iterator[TestClient]:
    settings = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    with TestClient(create_app(settings, clock=clock, outbox=RecordingOutbox()), base_url=LOCAL) as found:
        yield found


def test_the_store_is_made_at_the_start_in_the_data_directory(client: TestClient, tmp_path: Path) -> None:
    files = app_state(client.app).scheduler.files  # type: ignore[arg-type]
    assert isinstance(files, LocalFiles)
    assert files.directory == tmp_path / "data" / "files"


def test_an_upload_through_the_app_keeps_the_files_routes_headers(
    client: TestClient, database: Database, clock: FakeClock
) -> None:
    state = app_state(client.app)  # type: ignore[arg-type]
    alice = make_user(database, clock, "alice@x.example", "Alice")
    acme = make_organization(database, clock, "Acme", alice).id
    state.scheduler.bootstrap_owner(str(acme), str(alice.id))
    session = signed_in_client(client, database, state.settings, clock, alice, acme)
    headers = {**writes(session, acme), "Content-Type": "image/png"}
    refused = client.post("/api/v1/files", content=png(), headers={"Content-Type": "image/png"})
    assert refused.status_code == 403  # no CSRF token
    big = png(padding=2 * 1024 * 1024)  # past the app's 1 MiB body limit, within the 5 MiB file limit
    made = client.post("/api/v1/files", content=big, headers=headers)
    assert made.status_code == 201, made.text
    answer = client.get(f"/api/v1/files/{made.json()['id']}", headers={"X-Open-Scheduler-Organization": str(acme)})
    assert answer.status_code == 200 and answer.content == big
    assert answer.headers["content-security-policy"] == "sandbox"
    assert answer.headers["cache-control"] == "private, max-age=86400"
    too_big = client.post("/api/v1/files", content=png(padding=6 * 1024 * 1024), headers=headers)
    assert (too_big.status_code, too_big.json()["code"]) == (413, "files.too_large")


def test_the_pages_policy_lets_pictures_from_blob_urls_show(client: TestClient) -> None:
    policy = client.get("/").headers["content-security-policy"]
    assert "img-src 'self' data: blob:;" in policy


def test_a_store_that_cant_be_used_stops_the_start(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    taken = tmp_path / "not-a-folder"
    taken.write_text("a file where the folder should be")
    settings = read_app_settings(app_environ(database, tmp_path / "data", FILES_DIR=str(taken)))[0]
    state = app_state(create_app(settings, clock=clock, outbox=RecordingOutbox()))
    try:
        with pytest.raises(StartError, match="OPEN_SCHEDULER_FILES_DIR"):
            finish_start(state)
    finally:
        state.database.engine.dispose()


def test_the_worker_gets_the_store_too(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    settings = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    state = app_state(create_app(settings, clock=clock, outbox=RecordingOutbox()))
    try:
        assert state.scheduler.files is None  # create_app makes nothing
        finish_start(state, setup=False)  # what `open-scheduler app worker` does
        assert isinstance(state.scheduler.files, LocalFiles)
    finally:
        state.database.engine.dispose()
