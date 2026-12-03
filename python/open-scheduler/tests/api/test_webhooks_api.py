"""The webhook routes (M3 spec §7.3–§7.5, §8 row D): tenant admins only; the secret in the answers to create and
rotate only; 422 `webhook.url_invalid` at `url`; a ping is 202 with its message id; attempts newest first."""

import re
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler.storage.models import Job

from .build import call, create, error_items, problem
from .conftest import HeaderHooks

URL = "https://hooks.example.com/open-scheduler"
SECRET = re.compile(r"whsec_[A-Za-z0-9+/]{43}=")
FIELDS = {
    "id",
    "url",
    "events",
    "workspace_ids",
    "include_private",
    "active",
    "description",
    "metadata",
    "external_id",
    "secret_rotated_at",
    "created_at",
    "updated_at",
}


def test_a_webhook_round_trip(client: TestClient, db: Database) -> None:
    workspace = create(client, "/workspaces", {"name": "Lab"})["id"]
    body: dict[str, Any] = {"url": URL, "events": ["booking.*"], "workspace_ids": [workspace], "external_id": "wh-1"}
    made = create(client, "/webhooks", body)
    assert made.keys() == FIELDS | {"secret"}
    assert SECRET.fullmatch(made["secret"])
    assert (made["events"], made["workspace_ids"], made["include_private"], made["active"]) == (
        ["booking.*"],
        [workspace],
        False,
        True,
    )
    webhook = made["id"]
    read = call(client, "GET", f"/webhooks/{webhook}", status=200)
    assert read == {k: v for k, v in made.items() if k != "secret"}
    page = call(client, "GET", "/webhooks", status=200)
    assert [item["id"] for item in page["items"]] == [webhook]
    assert page["items"][0].keys() == FIELDS
    assert call(client, "GET", "/webhooks", status=200, params={"external_id": "wh-2"})["items"] == []

    updated = call(client, "PATCH", f"/webhooks/{webhook}", {"active": False, "description": "Paused"}, status=200)
    assert (updated["active"], updated["description"]) == (False, "Paused")
    assert updated.keys() == FIELDS

    rotated = call(client, "POST", f"/webhooks/{webhook}/rotate-secret", status=200)
    assert rotated.keys() == FIELDS | {"secret"}
    assert SECRET.fullmatch(rotated["secret"]) and rotated["secret"] != made["secret"]
    assert rotated["secret_rotated_at"] is not None

    pinged = client.post(f"/v1/webhooks/{webhook}/ping")
    assert pinged.status_code == 202, pinged.text
    assert pinged.json().keys() == {"message_id"}
    with db.session("any") as s:
        assert [(job.kind, job.payload["message_id"]) for job in s.scalars(select(Job))] == [
            ("webhook.ping", pinged.json()["message_id"])
        ]

    attempts = call(client, "GET", f"/webhooks/{webhook}/attempts", status=200, params={"limit": 10})
    assert attempts == {"items": [], "next_cursor": None}

    assert client.delete(f"/v1/webhooks/{webhook}").status_code == 204
    problem(client.get(f"/v1/webhooks/{webhook}"), 404, "not_found")


def test_a_url_that_isnt_http_or_https_is_422_webhook_url_invalid(client: TestClient) -> None:
    response = client.post("/v1/webhooks", json={"url": "ftp://hooks.example.com/x"})
    problem(response, 422, "validation_failed")
    assert error_items(response) == [("webhook.url_invalid", ["url"])]
    assert response.json()["errors"][0]["params"] == {"reason": "scheme"}
    webhook = create(client, "/webhooks", {"url": URL})["id"]
    response = client.patch(f"/v1/webhooks/{webhook}", json={"url": "https://me:pw@hooks.example.com/x"})
    assert error_items(response) == [("webhook.url_invalid", ["url"])]


def test_patterns_ids_and_nulls_are_checked(client: TestClient) -> None:
    response = client.post("/v1/webhooks", json={"url": URL, "events": ["*", "booking.nothing"]})
    assert error_items(response) == [("value.invalid", ["events", 1])]
    response = client.post("/v1/webhooks", json={"url": URL, "workspace_ids": ["0190d6b8-0000-7000-8000-000000000000"]})
    assert error_items(response) == [("reference.not_found", ["workspace_ids", 0])]
    response = client.post("/v1/webhooks", json={"url": URL, "events": []})
    assert error_items(response)[0][1] == ["events"]
    webhook = create(client, "/webhooks", {"url": URL})["id"]
    for name in ("url", "events", "workspace_ids", "include_private", "active"):
        response = client.patch(f"/v1/webhooks/{webhook}", json={name: None})
        assert error_items(response) == [("value.invalid", [name])], name


def test_only_tenant_admins_reach_the_routes(client: TestClient, hooks: HeaderHooks) -> None:
    webhook = create(client, "/webhooks", {"url": URL})["id"]
    hooks.deny.add("tenant.admin")
    for method, path, body in (
        ("GET", "/webhooks", None),
        ("POST", "/webhooks", {"url": URL}),
        ("GET", f"/webhooks/{webhook}", None),
        ("PATCH", f"/webhooks/{webhook}", {"description": "Mine"}),
        ("DELETE", f"/webhooks/{webhook}", None),
        ("POST", f"/webhooks/{webhook}/rotate-secret", None),
        ("POST", f"/webhooks/{webhook}/ping", None),
        ("GET", f"/webhooks/{webhook}/attempts", None),
    ):
        problem(client.request(method, f"/v1{path}", json=body), 403, "forbidden")


def test_include_private_asks_view_private_for_each_workspace_it_reaches(
    client: TestClient, hooks: HeaderHooks
) -> None:
    lab = create(client, "/workspaces", {"name": "Lab"})["id"]
    garage = create(client, "/workspaces", {"name": "Garage"})["id"]
    hooks.refuse = lambda check: check.action == "workspace.view_private" and str(check.workspace_id) == garage
    made = create(client, "/webhooks", {"url": URL, "workspace_ids": [lab], "include_private": True})
    for body in (
        {"url": URL, "workspace_ids": [garage], "include_private": True},
        {"url": URL, "include_private": True},  # reaches the garage too
    ):
        problem(client.post("/v1/webhooks", json=body), 403, "forbidden")
    problem(client.patch(f"/v1/webhooks/{made['id']}", json={"workspace_ids": [lab, garage]}), 403, "forbidden")
    hooks.checks.clear()
    call(client, "PATCH", f"/webhooks/{made['id']}", {"description": "Lab only"}, status=200)
    assert "workspace.view_private" not in {check.action for check in hooks.checks}
