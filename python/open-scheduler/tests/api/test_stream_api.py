"""`GET /v1/workspaces/{id}/stream` (M3 spec §6.2, §6.5): the stream as Server-Sent Events. What its messages hold
is tested on the service (tests/service/test_live_stream.py); here: the framing, the headers, `Last-Event-ID`, the
OpenAPI document, and the errors that come before a stream starts. Each stream here ends after a moment (`max_age`),
so that the test client, which reads an answer whole, can read it."""

import json
import time
import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta

import httpx2 as httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.api.routing import STATE_KEY
from open_scheduler.service import Scheduler
from open_scheduler.service.stream import Hub, LiveStream, StreamMessage
from open_scheduler.storage import Database

from .build import at, book, call, lab, problem
from .conftest import HeaderHooks


@pytest.fixture
def hub(client: TestClient) -> Hub:
    assert isinstance(client.app, FastAPI)
    scheduler: Scheduler = getattr(client.app.state, STATE_KEY)
    scheduler.hub.max_age = timedelta(milliseconds=200)
    scheduler.hub.ping_every = scheduler.hub.check_every = 60.0
    return scheduler.hub


def frames(response: httpx.Response) -> list[dict[str, str]]:
    """The messages of a Server-Sent Events answer, each as its fields."""
    assert response.text.endswith("\n\n"), response.text
    return [dict(line.split(": ", 1) for line in frame.split("\n")) for frame in response.text[:-2].split("\n\n")]


def now(client: TestClient) -> int:
    return call(client, "GET", "/events", status=200)["last_seq"]


def test_the_stream_is_server_sent_events(client: TestClient, hub: Hub) -> None:
    room = lab(client)
    start = now(client)
    made = book(client, room, at(9), at(10))
    response = client.get(f"/v1/workspaces/{room.workspace}/stream", params={"after": start})
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/event-stream; charset=utf-8"
    assert (response.headers["cache-control"], response.headers["x-accel-buffering"]) == ("no-cache", "no")
    sent = frames(response)
    assert [frame.keys() for frame in sent] == [{"id", "data"}, {"event", "data"}]
    assert sent[0]["id"] == str(start + 1)
    ops = json.loads(sent[0]["data"])["ops"]
    assert [(op["op"], op["booking"]["id"], op["allowed"]) for op in ops] == [
        ("booking", made["id"], ["update", "delete", "cancel", "approve"])
    ]
    assert sent[1] == {"event": "restart", "data": '{"reason":"max_age"}'}


def test_a_ping_names_the_last_seq_looked_at(client: TestClient, hub: Hub, monkeypatch: pytest.MonkeyPatch) -> None:
    """The stream ends after its second ping, not after a time: on a slow machine that could come before the first."""
    hub.ping_every = 0.05
    hub.max_age = timedelta(minutes=1)  # only a failing test takes that long
    messages = LiveStream.messages

    async def until_two_pings(stream: LiveStream) -> AsyncGenerator[StreamMessage]:
        pings = 0
        async for message in messages(stream):
            yield message
            pings += message.kind == "ping"
            if pings == 2:
                hub.close()

    monkeypatch.setattr(LiveStream, "messages", until_two_pings)
    room = lab(client)
    response = client.get(f"/v1/workspaces/{room.workspace}/stream")
    pings = [frame for frame in frames(response) if frame.get("event") == "ping"]
    assert len(pings) == 2
    assert all(frame == {"event": "ping", "id": str(now(client)), "data": "{}"} for frame in pings)


def test_last_event_id_goes_before_after(client: TestClient, hub: Hub) -> None:
    """A browser reconnects to the URL it first opened, `after` included, and sends the last id it got."""
    room = lab(client)
    start = now(client)
    book(client, room, at(9), at(10))
    second = book(client, room, at(11), at(12))
    response = client.get(
        f"/v1/workspaces/{room.workspace}/stream", params={"after": start}, headers={"Last-Event-ID": str(start + 1)}
    )
    sent = [frame for frame in frames(response) if "id" in frame]
    assert [frame["id"] for frame in sent] == [str(start + 2)]
    assert [op["booking"]["id"] for op in json.loads(sent[0]["data"])["ops"]] == [second["id"]]


def test_an_after_outside_the_log_restarts(client: TestClient, hub: Hub) -> None:
    room = lab(client)
    response = client.get(f"/v1/workspaces/{room.workspace}/stream", params={"after": now(client) + 1})
    assert frames(response) == [{"event": "restart", "data": '{"reason":"expired"}'}]


def test_errors_come_before_the_stream_starts(client: TestClient, hooks: HeaderHooks, hub: Hub) -> None:
    room = lab(client)
    problem(client.get(f"/v1/workspaces/{uuid.uuid4()}/stream"), 404, "not_found")
    path = f"/v1/workspaces/{room.workspace}/stream"
    problem(client.get(path, params={"after": -1}), 422, "validation_failed")
    problem(client.get(path, headers={"Last-Event-ID": "seven"}), 422, "validation_failed")
    too_big = str(2**63)  # past a 64-bit integer: SQLite can't bind it
    problem(client.get(path, params={"after": too_big}), 422, "validation_failed")
    problem(client.get(path, headers={"Last-Event-ID": too_big}), 422, "validation_failed")
    hooks.deny = {"workspace.view"}
    problem(client.get(f"/v1/workspaces/{room.workspace}/stream"), 403, "forbidden")
    assert hub.tenants == frozenset()


# --- the caller's credentials and the hub's close (M6 spec §2.8) ------------------------------------------------------


class Expiring(HeaderHooks):
    """A host whose credentials expire at `answer` (`CredentialsExpiry`); an exception is raised instead."""

    def __init__(self, answer: object) -> None:
        super().__init__()
        self.answer = answer
        self.asked: list[str] = []

    def credentials_expire_at(self, request: Request) -> datetime | None:
        self.asked.append(request.url.path)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer  # type: ignore[return-value]


def expiring(db: Database, answer: object, *, raise_server_exceptions: bool = True) -> tuple[TestClient, Expiring]:
    hooks = Expiring(answer)
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False)
    hub = scheduler_of(app).hub
    hub.ping_every = hub.check_every = 60.0
    hub.max_age = timedelta(seconds=10)  # far past what the tests' credentials give, and a failing test ends
    client = TestClient(app, headers={"X-User": "alice"}, raise_server_exceptions=raise_server_exceptions)
    return client, hooks


def test_a_stream_ends_when_the_callers_credentials_expire(db: Database) -> None:
    client, hooks = expiring(db, None)
    room = lab(client)
    hooks.answer = datetime.now(UTC) + timedelta(seconds=1)
    began = time.monotonic()
    response = client.get(f"/v1/workspaces/{room.workspace}/stream")
    assert frames(response) == [{"event": "restart", "data": '{"reason":"max_age"}'}]
    assert 0.8 < time.monotonic() - began < 3.0
    assert hooks.asked[-1] == f"/v1/workspaces/{room.workspace}/stream"


def test_credentials_that_dont_expire_leave_the_hubs_age(db: Database) -> None:
    client, _ = expiring(db, None)
    room = lab(client)
    scheduler_of(client.app).hub.max_age = timedelta(milliseconds=200)  # type: ignore[arg-type]
    response = client.get(f"/v1/workspaces/{room.workspace}/stream")
    assert frames(response) == [{"event": "restart", "data": '{"reason":"max_age"}'}]


@pytest.mark.parametrize(
    "answer",
    [RuntimeError("the token store is down"), datetime(2030, 1, 1, 12), "tomorrow"],  # naive on purpose
    ids=["raises", "naive", "not-a-datetime"],
)
def test_a_broken_expiry_answers_500_before_the_stream_starts(db: Database, answer: object) -> None:
    client, hooks = expiring(db, None)
    room = lab(client)
    path = f"/v1/workspaces/{room.workspace}/stream"
    hooks.answer = answer
    with pytest.raises(RuntimeError, match=r"credentials_expire_at\(\)"):  # what the host's server logs
        client.get(path)
    quiet, quiet_hooks = expiring(db, answer, raise_server_exceptions=False)
    assert quiet.get(path).status_code == 500
    assert quiet_hooks.asked == [path]
    assert scheduler_of(quiet.app).hub.tenants == frozenset()  # type: ignore[arg-type]


def test_a_closed_hub_answers_503(client: TestClient, hub: Hub) -> None:
    room = lab(client)
    hub.close()
    problem(client.get(f"/v1/workspaces/{room.workspace}/stream"), 503, "service_unavailable")
    assert hub.tenants == frozenset()


def test_the_openapi_document_names_the_stream_and_its_ops(client: TestClient) -> None:
    assert isinstance(client.app, FastAPI)
    operation = client.app.openapi()["paths"]["/v1/workspaces/{workspace_id}/stream"]["get"]
    assert operation["responses"]["200"]["content"] == {
        "text/event-stream": {"schema": {"$ref": "#/components/schemas/LiveOps"}}
    }
    assert {(p["name"], p["in"]) for p in operation["parameters"]} == {
        ("workspace_id", "path"),
        ("after", "query"),
        ("Last-Event-ID", "header"),
    }
    assert "503" in operation["responses"]
    assert '{"reason": "closing"}' in operation["responses"]["200"]["description"]
