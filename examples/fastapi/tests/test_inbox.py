"""The demo's webhook inbox (M3 spec §9 D). POST /demo/inbox receives deliveries; GET /demo/inbox/deliveries lists
them newest first, each with its headers, its body and whether a secret the host keeps signed it; GET /demo/inbox is
the page that shows them. When it starts, the host gives each webhook to its inbox a new secret and keeps it in memory,
since the library shows a secret only when it's made."""

import base64
import hashlib
import hmac
import json
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from open_scheduler.schemas import WebhookIn, WebhookSecretOut
from open_scheduler.service import Scheduler
from open_scheduler.storage.models import Event, Webhook
from sqlalchemy import select

from demo_host import inbox
from demo_host.app import create_host
from demo_host.hooks import TENANT_ID

from .conftest import READER, scheduler_of

INBOX = "http://127.0.0.1:8000/demo/inbox"
BODY = json.dumps({"type": "booking.created", "data": {"description": "Skiing"}}).encode()


def sign(secret: str, body: bytes, message_id: str, timestamp: int | None = None) -> dict[str, str]:
    """The headers of a message signed as the library signs it (Standard Webhooks)."""
    at = str(int(time.time()) if timestamp is None else timestamp)
    key = base64.b64decode(secret.removeprefix("whsec_"))
    digest = hmac.new(key, f"{message_id}.{at}.".encode() + body, hashlib.sha256).digest()
    return {
        "content-type": "application/json",
        "webhook-id": message_id,
        "webhook-timestamp": at,
        "webhook-signature": f"v1,{base64.b64encode(digest).decode()}",
    }


@pytest.fixture
def hooked(scheduler: Scheduler) -> WebhookSecretOut:
    """A webhook to the inbox, as the sample data makes it, with its first secret."""
    with scheduler.session(tenant_id=TENANT_ID, user=READER) as s:
        return s.webhooks.create(WebhookIn(url=INBOX))


@pytest.fixture
def client(database_url: str, elements_dir: Path, hooked: WebhookSecretOut) -> Iterator[TestClient]:
    with TestClient(create_host(database_url, elements_dir=elements_dir, run_jobs=False, inbox_url=INBOX)) as c:
        yield c


def secret_of(scheduler: Scheduler, webhook: WebhookSecretOut) -> str:
    """The webhook's secret as it is now (only its creation and a rotation answer with it)."""
    with scheduler.db.session(TENANT_ID) as session:
        return session.scalars(select(Webhook.secret).where(Webhook.id == webhook.id)).one()


def shown(client: TestClient) -> list[dict[str, Any]]:
    response = client.get("/demo/inbox/deliveries")
    assert response.status_code == 200
    return response.json()["deliveries"]


def test_a_delivery_signed_with_the_new_secret_is_valid_and_the_first_secret_no_longer_signs(
    client: TestClient, scheduler: Scheduler, hooked: WebhookSecretOut
) -> None:
    secret = secret_of(scheduler, hooked)
    assert secret != hooked.secret  # the host gave it a new one
    for key, message_id in ((secret, "msg_new"), (hooked.secret, "msg_first")):
        response = client.post("/demo/inbox", content=BODY, headers=sign(key, BODY, message_id))
        assert response.status_code == 204
    deliveries = shown(client)
    assert [(d["headers"]["webhook-id"], d["type"], d["valid"]) for d in deliveries] == [
        ("msg_first", "booking.created", False),
        ("msg_new", "booking.created", True),
    ]
    assert [d["number"] for d in deliveries] == [2, 1]
    assert json.loads(deliveries[1]["body"]) == json.loads(BODY)
    assert deliveries[1]["headers"]["content-type"] == "application/json"
    assert deliveries[1]["received_at"].endswith("Z")


def test_only_a_recent_signature_over_the_messages_own_id_and_body_is_valid(
    client: TestClient, scheduler: Scheduler, hooked: WebhookSecretOut
) -> None:
    secret = secret_of(scheduler, hooked)
    now = int(time.time())
    good = sign(secret, BODY, "msg_good")
    latin = {name.encode(): value.encode() for name, value in sign(secret, BODY, "msg_latin").items()}
    cases: list[tuple[str, dict[str, str] | dict[bytes, bytes], bool]] = [
        ("one of several", {**good, "webhook-signature": f"v1,bm9wZQ== {good['webhook-signature']}"}, True),
        ("unsigned", {"content-type": "application/json", "webhook-id": "msg_unsigned"}, False),
        ("too old", sign(secret, BODY, "msg_old", now - 600), False),
        ("too new", sign(secret, BODY, "msg_new", now + 600), False),
        ("not a time", {**sign(secret, BODY, "msg_time"), "webhook-timestamp": "soon"}, False),
        ("another id", {**sign(secret, BODY, "msg_one"), "webhook-id": "msg_two"}, False),
        ("another body", sign(secret, b"{}", "msg_body"), False),
        ("not ASCII", {**latin, b"webhook-signature": b"v1,\xfc"}, False),
    ]
    for _, headers, _ in cases:
        assert client.post("/demo/inbox", content=BODY, headers=headers).status_code == 204
    assert [d["valid"] for d in reversed(shown(client))] == [valid for _, _, valid in cases]


def test_the_type_comes_from_a_json_object_and_any_body_is_kept_as_text(client: TestClient) -> None:
    for body in (b"not json", b'["a", "list"]', b'{"type": 3}', b'{"type": "booking.updated"}', b"caf\xe9"):
        assert client.post("/demo/inbox", content=body).status_code == 204
    assert [(d["type"], d["body"]) for d in reversed(shown(client))] == [
        (None, "not json"),
        (None, '["a", "list"]'),
        (None, '{"type": 3}'),
        ("booking.updated", '{"type": "booking.updated"}'),
        (None, "caf�"),
    ]


def test_the_inbox_keeps_the_newest_deliveries(
    monkeypatch: pytest.MonkeyPatch, database_url: str, elements_dir: Path
) -> None:
    monkeypatch.setattr(inbox, "KEEP", 3)
    with TestClient(create_host(database_url, elements_dir=elements_dir, run_jobs=False, inbox_url=INBOX)) as client:
        for n in range(5):
            client.post("/demo/inbox", content=json.dumps({"type": f"test.{n}"}))
        assert [d["type"] for d in shown(client)] == ["test.4", "test.3", "test.2"]


def test_a_body_over_a_mebibyte_is_refused(client: TestClient) -> None:
    response = client.post("/demo/inbox", content=b"x" * (inbox.MAX_BODY + 1))
    assert response.status_code == 413
    assert shown(client) == []
    assert client.post("/demo/inbox", content=b"x" * inbox.MAX_BODY).status_code == 204


def test_the_host_gives_only_the_webhooks_to_its_inbox_a_new_secret(
    scheduler: Scheduler, database_url: str, elements_dir: Path, hooked: WebhookSecretOut
) -> None:
    with scheduler.session(tenant_id=TENANT_ID, user=READER) as s:
        elsewhere = s.webhooks.create(WebhookIn(url="https://hooks.example.com/in"))
    create_host(database_url, elements_dir=elements_dir, run_jobs=False, inbox_url=INBOX)
    assert secret_of(scheduler, elsewhere) == elsewhere.secret
    assert secret_of(scheduler, hooked) != hooked.secret
    with scheduler.db.session(TENANT_ID) as session:
        rotated = session.scalars(select(Event).where(Event.type == "webhook.updated")).all()
    assert [(e.subject_id, e.actor, list(e.changes or {})) for e in rotated] == [
        (hooked.id, "demo-host", ["secret_rotated_at"])
    ]


def test_without_an_inbox_url_the_host_rotates_nothing_and_trusts_nothing(
    scheduler: Scheduler, database_url: str, elements_dir: Path, hooked: WebhookSecretOut
) -> None:
    with TestClient(create_host(database_url, elements_dir=elements_dir, run_jobs=False)) as client:
        assert secret_of(scheduler, hooked) == hooked.secret
        client.post("/demo/inbox", content=BODY, headers=sign(hooked.secret, BODY, "msg_1"))
        assert [d["valid"] for d in shown(client)] == [False]


def test_the_page_shows_the_deliveries(client: TestClient) -> None:
    response = client.get("/demo/inbox")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-store"
    assert "fetch('/demo/inbox/deliveries'" in response.text
    assert "innerHTML" not in response.text  # what a sender wrote goes into the page as text
    assert "not secure" in response.text


def test_the_host_runs_jobs_from_its_start_until_it_stops(database_url: str, elements_dir: Path) -> None:
    """A delivery doesn't wait for someone to open a timeline: the worker starts with the host, not at the API's first
    request, and stops with it."""
    host = create_host(database_url, elements_dir=elements_dir, inbox_url=INBOX)
    scheduler = scheduler_of(host)
    assert scheduler.webhooks_allow_private_networks  # the inbox is on 127.0.0.1
    with TestClient(host):
        assert scheduler.worker_running
    assert not scheduler.worker_running
