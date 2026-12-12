"""Files over HTTP (M8 spec §6.1; part E plan decisions 5–10, Review Focus 1 and 2): `POST /v1/files` takes a picture as
the raw body, told by its bytes; `GET /v1/files/{id}` serves it as a picture and nothing else."""

import asyncio
import hashlib
import json
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from starlette.types import Message

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.files import FileStore, LocalFiles, file_key
from open_scheduler.storage import Database
from open_scheduler.storage.models import File

from ..pictures import jpeg, png
from .conftest import HeaderHooks

MiB = 1024 * 1024
OCTETS = {"Content-Type": "application/octet-stream"}


class FailingPut:
    """A store whose put fails after it may have landed: what's left must be cleaned up."""

    def __init__(self, inner: FileStore) -> None:
        self.inner = inner
        self.deleted: list[str] = []

    def put(self, key: str, data: bytes, content_type: str) -> None:
        self.inner.put(key, data, content_type)
        raise OSError("timed out")

    def open(self, key: str) -> bytes:
        return self.inner.open(key)

    def delete(self, key: str) -> None:
        self.deleted.append(key)
        self.inner.delete(key)


@pytest.fixture
def store(tmp_path: Path) -> LocalFiles:
    return LocalFiles(tmp_path / "files")


def _app(db: Database, hooks: HeaderHooks, files: FileStore | None, **options: Any) -> FastAPI:
    return create_app(db, hooks, load_entry_points=False, run_jobs=False, files=files, **options)


@pytest.fixture
def client(db: Database, hooks: HeaderHooks, store: LocalFiles) -> Iterator[TestClient]:
    with TestClient(_app(db, hooks, store), headers={"X-User": "alice"}) as c:
        yield c


def upload(client: TestClient, data: bytes, content_type: str = "application/octet-stream", **headers: str) -> Any:
    return client.post("/v1/files", content=data, headers={"Content-Type": content_type, **headers})


def code_of(answer: Any) -> str:
    return answer.json()["code"]


def test_an_admin_uploads_a_png_told_by_its_bytes_and_a_member_reads_it(client: TestClient) -> None:
    picture = png(3, 2)
    made = upload(client, picture)
    assert made.status_code == 201, made.text
    body = made.json()
    assert (body["content_type"], body["width"], body["height"], body["size"]) == ("image/png", 3, 2, len(picture))
    assert body["sha256"] == hashlib.sha256(picture).hexdigest()
    read = client.get(f"/v1/files/{body['id']}", headers={"X-User": "bob"})
    assert read.status_code == 200
    assert read.content == picture
    assert read.headers["content-type"] == "image/png"
    assert read.headers["x-content-type-options"] == "nosniff"
    assert read.headers["content-security-policy"] == "sandbox"
    assert read.headers["content-disposition"] == "inline"
    assert read.headers["cache-control"] == "private, max-age=86400"
    again = client.get(f"/v1/files/{body['id']}", headers={"If-None-Match": read.headers["etag"]})
    assert again.status_code == 304


def test_a_jpeg_sent_as_png_is_stored_as_the_jpeg_it_is(client: TestClient) -> None:
    made = upload(client, jpeg(), "image/png")
    assert made.status_code == 201, made.text
    assert made.json()["content_type"] == "image/jpeg"


def test_a_png_with_html_after_its_end_is_served_as_a_png_in_a_sandbox(client: TestClient) -> None:
    made = upload(client, png() + b"<html><script>alert(1)</script></html>").json()
    read = client.get(f"/v1/files/{made['id']}")
    assert read.headers["content-type"] == "image/png"
    assert (read.headers["x-content-type-options"], read.headers["content-security-policy"]) == ("nosniff", "sandbox")


@pytest.mark.parametrize(
    "data",
    [
        b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        b"<!doctype html><title>x</title>",
        png()[:40],
        b"",
    ],
    ids=["svg", "html renamed .png", "truncated png", "empty"],
)
def test_what_isnt_a_picture_is_refused(client: TestClient, data: bytes) -> None:
    refused = upload(client, data, "image/png")
    assert refused.status_code == 422, refused.text
    assert code_of(refused) == "files.not_an_image"


def test_a_picture_too_wide_is_refused(client: TestClient) -> None:
    refused = upload(client, png(9000, 1))
    assert (refused.status_code, code_of(refused)) == (422, "files.dimensions")


@pytest.mark.parametrize("content_type", ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"])
def test_a_body_a_form_could_send_is_refused(client: TestClient, content_type: str) -> None:
    refused = upload(client, png(), content_type)
    assert (refused.status_code, code_of(refused)) == (415, "files.content_type")


def test_more_than_the_limit_is_refused_declared_or_streamed(client: TestClient) -> None:
    big = png(padding=5 * MiB)
    declared = upload(client, big)
    assert (declared.status_code, code_of(declared)) == (413, "files.too_large")
    assert declared.json()["params"] == {"limit": 5 * MiB}
    assert declared.headers["connection"] == "close"
    streamed = client.post("/v1/files", content=iter([big[:MiB], big[MiB:]]), headers=OCTETS)
    assert (streamed.status_code, code_of(streamed)) == (413, "files.too_large")


def test_a_higher_limit_takes_a_six_mib_png(db: Database, hooks: HeaderHooks, store: LocalFiles) -> None:
    with TestClient(_app(db, hooks, store, max_file_bytes=20 * MiB), headers={"X-User": "alice"}) as c:
        assert upload(c, png(padding=6 * MiB)).status_code == 201


def test_the_limit_is_at_most_twenty_mib(db: Database, hooks: HeaderHooks, store: LocalFiles) -> None:
    with pytest.raises(ValueError, match="max_file_bytes"):
        _app(db, hooks, store, max_file_bytes=20 * MiB + 1)


def test_a_member_who_isnt_an_admin_may_not_upload(client: TestClient, hooks: HeaderHooks) -> None:
    hooks.deny.add("tenant.admin")
    refused = upload(client, png())
    assert refused.status_code == 403, refused.text


def _asgi_post(app: FastAPI, chunks: list[bytes], headers: dict[str, str]) -> tuple[int, dict[str, Any], int]:
    """POST /v1/files straight to the app, sending `chunks` as the body; the status, the problem and how many chunks
    the app asked for."""
    asked = 0
    sent: list[Message] = []

    async def receive() -> Message:
        nonlocal asked
        asked += 1
        if asked > len(chunks):
            return {"type": "http.disconnect"}
        return {"type": "http.request", "body": chunks[asked - 1], "more_body": asked < len(chunks)}

    async def send(message: Message) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/v1/files",
        "raw_path": b"/v1/files",
        "root_path": "",
        "query_string": b"",
        "headers": [(name.lower().encode(), value.encode()) for name, value in headers.items()],
        "client": ("127.0.0.1", 1),
        "server": ("test", 80),
        "state": {},
    }

    async def run() -> None:
        async with app.router.lifespan_context(app):
            await app(scope, receive, send)

    asyncio.run(run())
    status = next(message["status"] for message in sent if message["type"] == "http.response.start")
    body = b"".join(message.get("body", b"") for message in sent if message["type"] == "http.response.body")
    return status, json.loads(body or b"{}"), asked


def test_a_refused_upload_reads_none_of_the_body(db: Database, hooks: HeaderHooks, store: LocalFiles) -> None:
    hooks.deny.add("tenant.admin")
    status, _, asked = _asgi_post(_app(db, hooks, store), [png()], {"X-User": "alice", **OCTETS})
    assert (status, asked) == (403, 0)


def test_a_body_longer_than_it_says_stops_at_the_limit(db: Database, hooks: HeaderHooks, store: LocalFiles) -> None:
    """Review Focus 2: `Content-Length` says 10 bytes; the chunks go on past 5 MiB and the route stops reading."""
    chunks = [png()] + [b"\x00" * MiB] * 8
    status, answer, asked = _asgi_post(
        _app(db, hooks, store), chunks, {"X-User": "alice", "Content-Length": "10", **OCTETS}
    )
    assert (status, answer["code"]) == (413, "files.too_large")
    assert asked < len(chunks)


def test_too_many_files_no_resource_names_yet(client: TestClient) -> None:
    scheduler_of(cast(FastAPI, client.app)).unnamed_file_limit = 2
    assert [upload(client, png()).status_code for _ in range(2)] == [201, 201]
    refused = upload(client, png())
    assert (refused.status_code, code_of(refused)) == (429, "files.too_many")


def test_a_store_that_fails_leaves_nothing_behind(db: Database, hooks: HeaderHooks, store: LocalFiles) -> None:
    failing = FailingPut(store)
    with TestClient(_app(db, hooks, failing), headers={"X-User": "alice"}) as c:
        refused = upload(c, png())
        assert (refused.status_code, code_of(refused)) == (503, "files.store_failed")
        assert len(failing.deleted) == 1
        with pytest.raises(KeyError):
            store.open(failing.deleted[0])
    with db.session("acme") as s:
        assert s.scalars(select(File)).all() == []  # the row went too: no file waits unnamed


def test_a_store_whose_read_fails_in_its_own_way_answers_503(
    db: Database, hooks: HeaderHooks, store: LocalFiles
) -> None:
    """Deferred finding 344: a read error that isn't an `OSError` (S3's `IncompleteRead`, a host store's own) was an
    unhandled 500 with a stack trace."""

    class FailingOpen(FailingPut):
        def put(self, key: str, data: bytes, content_type: str) -> None:
            self.inner.put(key, data, content_type)

        def open(self, key: str) -> bytes:
            raise RuntimeError("the connection broke off")

    with TestClient(_app(db, hooks, FailingOpen(store)), headers={"X-User": "alice"}) as c:
        made = upload(c, png()).json()
        refused = c.get(f"/v1/files/{made['id']}")
        assert (refused.status_code, code_of(refused)) == (503, "files.store_failed")


def test_without_a_store_both_routes_say_so(db: Database, hooks: HeaderHooks) -> None:
    with TestClient(_app(db, hooks, None), headers={"X-User": "alice"}) as c:
        assert code_of(upload(c, png())) == "files.unsupported"
        assert upload(c, png()).status_code == 501
        assert code_of(c.get(f"/v1/files/{uuid.uuid4()}")) == "files.unsupported"


def test_tenants_dont_see_each_others_files(client: TestClient, store: LocalFiles) -> None:
    made = upload(client, png()).json()
    assert client.get(f"/v1/files/{made['id']}", headers={"X-Tenant": "globex"}).status_code == 404
    assert code_of(client.get(f"/v1/files/{made['id']}", headers={"X-Tenant": "globex"})) == "files.not_found"
    file_id = uuid.UUID(made["id"])
    assert store.open(file_key("acme", file_id)) == png()
    with pytest.raises(KeyError):
        store.open(file_key("globex", file_id))


def test_an_unknown_id_is_404(client: TestClient) -> None:
    assert code_of(client.get(f"/v1/files/{uuid.uuid4()}")) == "files.not_found"


def test_a_row_whose_bytes_never_arrived_is_404(client: TestClient, store: LocalFiles) -> None:
    made = upload(client, png()).json()
    store.delete(file_key("acme", uuid.UUID(made["id"])))
    assert code_of(client.get(f"/v1/files/{made['id']}")) == "files.not_found"
