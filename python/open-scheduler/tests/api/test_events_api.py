"""`GET /v1/events` (M3 spec §5.3, §8): the log through the API. The rules of what each reader sees are tested on the
service (tests/service/test_event_reads.py); here: the parameters, the answer's shape, the 403 and the 410."""

from datetime import timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.api.routing import STATE_KEY
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .build import call, create, error_items, problem
from .conftest import HeaderHooks

EVENT_KEYS = {
    "id",
    "seq",
    "type",
    "occurred_at",
    "actor",
    "workspace_id",
    "subject_kind",
    "subject_id",
    "data",
    "changes",
    "comment",
    "overridden",
    "write",
    "via",  # M10 spec §3.3
}


def test_a_reader_starts_from_now_and_reads_on(client: TestClient) -> None:
    assert call(client, "GET", "/events", status=200) == {"items": [], "last_seq": 0}
    team = create(client, "/workspaces", {"name": "Team"})
    start = call(client, "GET", "/events", status=200)["last_seq"]
    assert start == 1
    renamed = call(client, "PATCH", f"/workspaces/{team['id']}", {"name": "Teams"}, status=200)
    page = call(client, "GET", "/events", status=200, params={"after": start})
    (event,) = page["items"]
    assert event.keys() == EVENT_KEYS  # never the facts
    assert (event["seq"], event["type"], event["actor"], event["subject_id"]) == (
        2,
        "workspace.updated",
        "alice",
        team["id"],
    )
    assert (event["data"], event["changes"]) == (renamed, {"name": "Team"})
    assert page["last_seq"] == 2
    assert call(client, "GET", "/events", status=200, params={"after": 2}) == {"items": [], "last_seq": 2}


def test_limit_bounds_how_far_a_call_looks(client: TestClient) -> None:
    for name in ("Team", "Lab", "Garage"):
        create(client, "/workspaces", {"name": name})
    page = call(client, "GET", "/events", status=200, params={"after": 0, "limit": 2})
    assert ([e["seq"] for e in page["items"]], page["last_seq"]) == ([1, 2], 2)


def test_an_after_past_the_log_is_410(client: TestClient) -> None:
    create(client, "/workspaces", {"name": "Team"})
    body = problem(client.get("/v1/events", params={"after": 5}), 410, "events.expired")
    assert body["title"] == "Gone"


def test_bad_parameters_are_422(client: TestClient) -> None:
    assert error_items(client.get("/v1/events", params={"after": -1})) == [("value.invalid", ["after"])]
    assert error_items(client.get("/v1/events", params={"after": 0, "limit": 0})) == [("value.invalid", ["limit"])]
    too_big = 2**63  # past a 64-bit integer: SQLite can't bind it
    assert error_items(client.get("/v1/events", params={"after": too_big})) == [("value.invalid", ["after"])]


def test_reading_takes_tenant_admin(client: TestClient, hooks: HeaderHooks) -> None:
    hooks.deny.add("tenant.admin")
    problem(client.get("/v1/events"), 403, "forbidden")
    problem(client.get("/v1/events", params={"after": 0}), 403, "forbidden")


def test_the_document_names_the_410(client: TestClient) -> None:
    app = client.app
    assert isinstance(app, FastAPI)
    operation: dict[str, Any] = app.openapi()["paths"]["/v1/events"]["get"]
    assert {"200", "410"} <= operation["responses"].keys()
    assert [p["name"] for p in operation["parameters"]] == ["after", "limit"]


def test_create_app_takes_the_retention(db: Database, hooks: HeaderHooks) -> None:
    with pytest.raises(ValueError, match="at least one hour"):
        create_app(db, hooks, load_entry_points=False, event_retention=timedelta(minutes=30))
    app = create_app(db, hooks, load_entry_points=False, event_retention=timedelta(days=2), run_jobs=False)
    scheduler = getattr(app.state, STATE_KEY)
    assert isinstance(scheduler, Scheduler)
    assert scheduler.event_retention == timedelta(days=2)
