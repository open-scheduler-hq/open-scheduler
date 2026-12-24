"""A client that goes away in the middle of its request: no error of ours, so nothing for the server to log."""

import asyncio
from pathlib import Path

import pytest
from fastapi import FastAPI
from starlette.types import Message

from open_scheduler.api import create_app
from open_scheduler.files import LocalFiles
from open_scheduler.storage import Database

from .conftest import HeaderHooks


def leave(app: FastAPI, path: str, content_type: str) -> list[Message]:
    """POSTs the first half of a body to `path` and goes away; what the app sent."""
    coming: list[Message] = [
        {"type": "http.request", "body": b'{"na', "more_body": True},
        {"type": "http.disconnect"},
    ]
    sent: list[Message] = []

    async def receive() -> Message:
        return coming.pop(0) if len(coming) > 1 else coming[0]

    async def send(message: Message) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [(b"content-type", content_type.encode()), (b"x-user", b"alice")],
        "client": ("127.0.0.1", 1),
        "server": ("test", 80),
        "state": {},
    }

    async def run() -> None:
        async with app.router.lifespan_context(app):
            await app(scope, receive, send)

    asyncio.run(run())
    return sent


@pytest.mark.parametrize(
    ("path", "content_type"), [("/v1/resource-types", "application/json"), ("/v1/files", "image/png")]
)
def test_a_client_that_goes_away_mid_request_is_no_error(
    db: Database, hooks: HeaderHooks, tmp_path: Path, caplog: pytest.LogCaptureFixture, path: str, content_type: str
) -> None:
    caplog.set_level("DEBUG", logger="open_scheduler")
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False, files=LocalFiles(tmp_path / "files"))
    sent = leave(app, path, content_type)  # raises what the server would log with its traceback
    assert [message.get("status") for message in sent if message["type"] == "http.response.start"] == [499]
    assert [(r.levelname, r.getMessage()) for r in caplog.records if r.name == "open_scheduler.api.problems"] == [
        ("DEBUG", "a client went away before its whole POST request came")
    ]
