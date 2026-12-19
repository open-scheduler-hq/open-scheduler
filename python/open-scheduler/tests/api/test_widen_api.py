"""Plugins widen decisions over HTTP (M10 spec §3.2): each widenable action, as a holder of the plugin's permission
on a target the plugin widens for, on one it doesn't, and without the permission; the host keeps the last word."""

from collections.abc import Callable, Collection, Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.api import create_app
from open_scheduler.files import LocalFiles
from open_scheduler.hooks import AuthCheck, FoundPrincipal, Write
from open_scheduler.permissions import decide
from open_scheduler.plugins import Permission, hookimpl
from open_scheduler.storage import Database
from open_scheduler.storage.models import WorkspaceNode as Node

from ..pictures import png
from .build import call, create, error_items, problem
from .conftest import HeaderHooks

MIA, NIA = {"X-User": "mia"}, {"X-User": "nia"}  # Mia holds widener.grant tenant-wide; Nia holds nothing
MARK = {"widen": True}
BADGE = {"key": "badge", "label": "Badge", "type": "text", "private": True}
WEEKS = [{"days": {"mon": [{"start": "08:00", "end": "18:00"}]}}]


def marked(item: object) -> bool:
    return getattr(item, "metadata", None) == MARK


class Widening:
    """Widens every widenable action for holders of `widener.grant`: a write on a record or body marked
    `metadata={"widen": true}` (an update only while it keeps the mark), a node only the workspace's first, and
    pictures, principal searches and (with `view_private`) private resource fields without a mark."""

    OPEN_SCHEDULER_NAME = "widener"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self, *, view_private: bool = True) -> None:
        self.view_private = view_private

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [Permission("widener.grant")]

    @hookimpl
    def widen(self, check: AuthCheck, held: frozenset[str], read: Session) -> bool | None:
        if "widener.grant" not in held:
            return None
        if check.action in ("file.write", "principals.search"):
            return True
        if check.action == "resource.view_private":
            return self.view_private
        target = check.target
        if not isinstance(target, Write):
            return None
        if check.action == "node.write":
            nodes = select(Node.id).where(Node.workspace_id == target.workspace_id)
            first = read.scalar(nodes.order_by(Node.created_at, Node.id).limit(1))
            return first is None if target.record is None else getattr(target.record, "id", None) == first
        if target.op == "create":
            return marked(target.body)
        return marked(target.record) and "metadata" not in target.changes


class DecideHooks(HeaderHooks):
    """Alice sets the tenant up and may do anything; everyone else gets what `decide()` answers, widened by the
    plugin, unless `refuse` says no: the host's last word. It searches a small directory."""

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return (check.user.id == "alice" or decide(check)) and not self.refuse(check)

    def search_principals(
        self, tenant_id: str, query: str, kinds: Collection[str], limit: int
    ) -> Sequence[FoundPrincipal]:
        return [FoundPrincipal("user", "u1", "Alice Adams")] if "user" in kinds else []

    def get_groups(self, tenant_id: str, ids: Collection[str]) -> Mapping[str, str]:
        return {}


@pytest.fixture
def hooks() -> HeaderHooks:
    return DecideHooks()


@pytest.fixture
def plugin() -> Widening:
    return Widening()


@pytest.fixture
def client(db: Database, hooks: HeaderHooks, plugin: Widening, tmp_path: Path) -> Iterator[TestClient]:
    files = LocalFiles(tmp_path / "files")
    app = create_app(db, hooks, plugins=[plugin], load_entry_points=False, run_jobs=False, files=files)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        role = create(c, "/roles", {"name": "Wideners", "permissions": ["widener.grant"]})["id"]
        create(c, "/role-assignments", {"role_id": role, "principal": {"kind": "user", "id": "mia"}})
        yield c


@dataclass
class Tenant:
    ws: str  # with a node already
    empty: str  # a workspace without nodes
    first: str  # ws's first node
    second: str
    type_: str  # a resource type, marked
    plain_type: str  # unmarked
    resource: str  # marked, with a private badge
    plain_resource: str
    calendar: str  # marked
    plain_calendar: str
    booking_type: str  # marked
    plain_booking_type: str
    quota: str  # marked
    plain_quota: str


def made(client: TestClient, path: str, body: dict[str, Any], mark: bool) -> str:
    return create(client, path, {**body, **({"metadata": MARK} if mark else {})})["id"]


@pytest.fixture
def tenant(client: TestClient) -> Tenant:
    ws = create(client, "/workspaces", {"name": "Lab"})["id"]
    empty = create(client, "/workspaces", {"name": "Empty"})["id"]
    type_ = made(client, "/resource-types", {"name": "Open", "field_defs": [BADGE]}, True)
    plain_type = made(client, "/resource-types", {"name": "Closed"}, False)
    resource = made(client, "/resources", {"resource_type_id": type_, "name": "R", "fields": {"badge": "007"}}, True)
    plain_resource = made(client, "/resources", {"resource_type_id": plain_type, "name": "P"}, False)
    first = create(client, f"/workspaces/{ws}/nodes", {"resource_id": resource})["id"]
    second = create(client, f"/workspaces/{ws}/nodes", {"label": "Group"})["id"]
    calendar = made(client, "/calendars", {"name": "Open hours", "time_zone": "Europe/Berlin", "weeks": WEEKS}, True)
    plain_calendar = made(client, "/calendars", {"name": "Hours", "time_zone": "Europe/Berlin", "weeks": WEEKS}, False)
    booking_type = made(client, "/booking-types", {"workspace_id": ws, "name": "Open"}, True)
    plain_booking_type = made(client, "/booking-types", {"workspace_id": ws, "name": "Closed"}, False)
    quota = {"workspace_id": ws, "name": "Q", "unit": "bookings", "per": "workspace", "period": "none"}
    marked_quota = made(client, "/quotas", {**quota, "booking_type_ids": [booking_type]}, True)
    plain_quota = made(client, "/quotas", {**quota, "booking_type_ids": [plain_booking_type]}, False)
    return Tenant(
        ws, empty, first, second, type_, plain_type, resource, plain_resource, calendar, plain_calendar,
        booking_type, plain_booking_type, marked_quota, plain_quota,
    )  # fmt: skip


Request = tuple[str, str, Any]  # method, path, JSON body (or b"picture" for an upload)
# For each widenable action: requests on targets the plugin widens for, and requests on targets it doesn't.
Case = Callable[[Tenant], tuple[list[Request], list[Request]]]
CASES: dict[str, Case] = {
    "resource.write": lambda t: (
        [
            ("POST", "/resources", {"resource_type_id": t.type_, "name": "New", "metadata": MARK}),
            ("PATCH", f"/resources/{t.resource}", {"name": "Renamed"}),
        ],
        [
            ("POST", "/resources", {"resource_type_id": t.plain_type, "name": "New"}),
            ("PATCH", f"/resources/{t.plain_resource}", {"name": "Renamed"}),
            ("PATCH", f"/resources/{t.resource}", {"metadata": {}}),  # drops the mark
            ("DELETE", f"/resources/{t.plain_resource}", None),
        ],
    ),
    "resource_type.write": lambda t: (
        [
            ("POST", "/resource-types", {"name": "Another", "metadata": MARK}),
            ("PATCH", f"/resource-types/{t.type_}", {"name": "Still open"}),
        ],
        [
            ("POST", "/resource-types", {"name": "Another"}),
            ("PATCH", f"/resource-types/{t.plain_type}", {"name": "Renamed"}),
            ("DELETE", f"/resource-types/{t.plain_type}", None),
        ],
    ),
    "calendar.write": lambda t: (
        [
            ("POST", "/calendars", {"name": "More", "time_zone": "UTC", "weeks": WEEKS, "metadata": MARK}),
            ("PATCH", f"/calendars/{t.calendar}", {"name": "Longer hours"}),
            ("DELETE", f"/calendars/{t.calendar}", None),
        ],
        [
            ("POST", "/calendars", {"name": "More", "time_zone": "UTC", "weeks": WEEKS}),
            ("PATCH", f"/calendars/{t.plain_calendar}", {"name": "Renamed"}),
            ("DELETE", f"/calendars/{t.plain_calendar}", None),
        ],
    ),
    "file.write": lambda t: ([("POST", "/files", b"picture")], []),
    "node.write": lambda t: (
        [
            ("POST", f"/workspaces/{t.empty}/nodes", {"label": "Top"}),
            ("PATCH", f"/nodes/{t.first}", {"position": 0}),
        ],
        [
            ("POST", f"/workspaces/{t.ws}/nodes", {"label": "Third"}),
            ("PATCH", f"/nodes/{t.second}", {"position": 0}),
            ("DELETE", f"/nodes/{t.second}", None),
        ],
    ),
    "booking_type.write": lambda t: (
        [("PATCH", f"/booking-types/{t.booking_type}", {"name": "Wider"})],
        [("PATCH", f"/booking-types/{t.plain_booking_type}", {"name": "Wider"})],
    ),
    "quota.write": lambda t: (
        [("PATCH", f"/quotas/{t.quota}", {"allowance": 10})],
        [("PATCH", f"/quotas/{t.plain_quota}", {"allowance": 10})],
    ),
    "principals.search": lambda t: ([("GET", "/principals?query=al&kind=user", None)], []),
}


def send(client: TestClient, request: Request, headers: dict[str, str]) -> httpx.Response:
    method, path, body = request
    if body == b"picture":
        return client.post(f"/v1{path}", content=png(), headers={**headers, "Content-Type": "image/png"})
    return client.request(method, f"/v1{path}", json=body, headers=headers)


@pytest.mark.parametrize("action", list(CASES))
def test_a_plugin_widens_an_action_for_its_holders_on_its_targets(
    client: TestClient, tenant: Tenant, action: str
) -> None:
    widened, kept = CASES[action](tenant)
    for request in widened:
        problem(send(client, request, NIA), 403, "forbidden")  # without widener.grant
    for request in kept:
        problem(send(client, request, MIA), 403, "forbidden")
    for request in widened:
        response = send(client, request, MIA)
        assert response.status_code < 300, (request, response.text)


def test_private_fields_show_to_whom_the_plugin_widens_them(client: TestClient, tenant: Tenant) -> None:
    shown = call(client, "GET", f"/resources/{tenant.resource}", status=200, headers=MIA)
    assert shown["fields"]["badge"] == "007"
    hidden = call(client, "GET", f"/resources/{tenant.resource}", status=200, headers=NIA)
    assert "badge" not in hidden["fields"]


@pytest.mark.parametrize("plugin", [Widening(view_private=False)])
def test_a_widened_writer_never_reaches_private_fields(client: TestClient, tenant: Tenant) -> None:
    sent = client.patch(f"/v1/resources/{tenant.resource}", json={"fields": {"badge": "008"}}, headers=MIA)
    problem(sent, 422, "validation_failed")
    assert [code for code, _ in error_items(sent)] == ["field.private"]
    assert call(client, "GET", f"/resources/{tenant.resource}", status=200)["fields"]["badge"] == "007"
    public = {**BADGE, "private": False}
    published = client.patch(f"/v1/resource-types/{tenant.type_}", json={"field_defs": [public]}, headers=MIA)
    problem(published, 403, "forbidden")  # making a private field public asks tenant.admin


def test_the_host_keeps_the_last_word(client: TestClient, tenant: Tenant, hooks: HeaderHooks) -> None:
    hooks.refuse = lambda check: check.action == "resource.write"
    body = {"resource_type_id": tenant.type_, "name": "New", "metadata": MARK}
    problem(client.post("/v1/resources", json=body, headers=MIA), 403, "forbidden")


def test_widened_writes_are_the_users_in_the_event_log(client: TestClient, tenant: Tenant) -> None:
    for action in ("resource.write", "resource_type.write", "calendar.write", "node.write", "quota.write"):
        for request in CASES[action](tenant)[0]:
            assert send(client, request, MIA).status_code < 300
    events = call(client, "GET", "/events", params={"after": 0, "limit": 500}, status=200)["items"]
    mias = [event for event in events if event["actor"] == "mia"]
    assert {event["type"] for event in mias} >= {
        "resource.created",
        "resource_type.created",
        "calendar.created",
        "calendar.deleted",
        "node.created",
        "quota.updated",
    }
    assert {event["via"] for event in mias} == {None}
