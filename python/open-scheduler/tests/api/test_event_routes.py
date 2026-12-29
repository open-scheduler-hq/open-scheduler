"""The events each write route appends (M3 spec §5.2): a table from every write route of the OpenAPI document to the
types of the events one call appends, in order, possibly none. A write route missing from the table fails
`test_every_write_route_is_in_the_table`.

Each entry prepares what its call needs, then returns the call; only the events the call appends are compared."""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from open_scheduler.api import create_app
from open_scheduler.files import LocalFiles
from open_scheduler.schemas import EVENT_ACTIONS
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from ..pictures import png
from ..plugins.notes import NOTES
from .build import at, call, create
from .conftest import HeaderHooks

NOW = datetime(2026, 12, 1, tzinfo=UTC)
WRITES = {"POST", "PUT", "PATCH", "DELETE"}
DAILY_2 = "FREQ=DAILY;COUNT=2"
PRESETS = 6  # owner, admin, planner, approver, member, viewer
JOBS = {
    "booking.overdue",  # appended by a job, not a route: the `bookings.overdue` schedule (M8 spec §5.1)
    "booking.reminded",  # by a plugin's job, through `bookings.remind` (M10 spec §5.4)
    "workspace.reminded",  # by a plugin's job, through `workspaces.remind` (M10 spec §3.12)
}
OFFICE = {"name": "Office", "time_zone": "Europe/Berlin"}
HOOK = {"url": "https://hooks.example.com/open-scheduler"}


@dataclass(frozen=True)
class Seed:
    workspace: str
    resource: str  # in the workspace's tree
    session: str  # a booking type that needs no approval
    leave: str  # a booking type that needs approval


@pytest.fixture
def client(db: Database, hooks: HeaderHooks, tmp_path: Path) -> Iterator[TestClient]:
    """The API at a fixed "now", before every booking the entries make; with a store for pictures."""
    files = LocalFiles(tmp_path / "files")
    app = create_app(db, hooks, load_entry_points=False, clock=lambda: NOW, run_jobs=False, files=files)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


@pytest.fixture
def seed(client: TestClient) -> Seed:
    workspace = create(client, "/workspaces", {"name": "Lab"})["id"]
    device = create(client, "/resource-types", {"name": "Device"})["id"]
    resource = create(client, "/resources", {"resource_type_id": device, "name": "Microscope"})["id"]
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": resource})
    session = create(client, "/booking-types", {"workspace_id": workspace, "name": "Session"})["id"]
    leave = create(client, "/booking-types", {"workspace_id": workspace, "name": "Leave", "approval": "required"})["id"]
    return Seed(workspace, resource, session, leave)


def last(db: Database) -> int:
    with db.session("acme") as s:
        return s.scalar(select(func.max(Event.seq))) or 0


def types_since(db: Database, seq: int) -> list[str]:
    with db.session("acme") as s:
        return list(s.scalars(select(Event.type).where(Event.seq > seq).order_by(Event.seq)))


# --- the table --------------------------------------------------------------------------------------------------------

Act = Callable[[], object]
Entry = Callable[[TestClient, Seed], Act]
TABLE: dict[tuple[str, str], tuple[list[str], Entry]] = {}


def route(method: str, path: str, *types: str) -> Callable[[Entry], Entry]:
    def register(entry: Entry) -> Entry:
        TABLE[(method, f"/v1{path}")] = (list(types), entry)
        return entry

    return register


VARIANTS: list[tuple[str, str, list[str], Entry]] = []


def variant(method: str, path: str, *types: str) -> Callable[[Entry], Entry]:
    """A route already in the table, in a case that appends other types (an approve at a stage before the last)."""

    def register(entry: Entry) -> Entry:
        VARIANTS.append((method, f"/v1{path}", list(types), entry))
        return entry

    return register


def post(c: TestClient, path: str, body: Any = None, status: int = 201) -> Act:
    return lambda: call(c, "POST", path, body, status=status)


def patch(c: TestClient, path: str, body: Any) -> Act:
    return lambda: call(c, "PATCH", path, body, status=200)


def remove(c: TestClient, path: str) -> Act:
    return lambda: call(c, "DELETE", path, status=204)


def booking(c: TestClient, a: Seed, type_id: str, day: int) -> str:
    body = {"booking_type_id": type_id, "start": at(9, day=day), "end": at(10, day=day)}
    return create(c, "/bookings", {**body, "resources": [{"resource_id": a.resource}]})["id"]


def series_body(a: Seed, type_id: str, day: int) -> dict[str, Any]:
    body = {"booking_type_id": type_id, "start": at(9, day=day), "end": at(10, day=day), "rule": DAILY_2}
    return {**body, "resources": [{"resource_id": a.resource}]}


def series(c: TestClient, a: Seed, type_id: str, day: int) -> str:
    return create(c, "/series", series_body(a, type_id, day))["id"]


def quota(c: TestClient, a: Seed) -> str:
    body = {"workspace_id": a.workspace, "name": "Leave days", "booking_type_ids": [a.leave], "allowance": 25}
    return create(c, "/quotas", {**body, "unit": "days", "per": "resource", "period": "year"})["id"]


def role(c: TestClient) -> str:
    return create(c, "/roles", {"name": "Helpers", "permissions": ["workspace.view"]})["id"]


def webhook(c: TestClient) -> str:
    return create(c, "/webhooks", HOOK)["id"]


@route("POST", "/workspaces", "workspace.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, "/workspaces", {"name": "Garage"})


@route("PATCH", "/workspaces/{workspace_id}", "workspace.updated")
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"/workspaces/{a.workspace}", {"name": "Labs"})


@route("DELETE", "/workspaces/{workspace_id}", "workspace.deleted")
def _(c: TestClient, a: Seed) -> Act:
    booking(c, a, a.session, 14)  # its bookings, types, tree and the rest go with it, without events of their own
    return remove(c, f"/workspaces/{a.workspace}")


@route("POST", "/resource-types", "resource_type.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, "/resource-types", {"name": "Room"})


@route("PATCH", "/resource-types/{resource_type_id}", "resource_type.updated")
def _(c: TestClient, a: Seed) -> Act:
    room = create(c, "/resource-types", {"name": "Room"})["id"]
    return patch(c, f"/resource-types/{room}", {"name": "Rooms"})


@route("DELETE", "/resource-types/{resource_type_id}", "resource_type.deleted")
def _(c: TestClient, a: Seed) -> Act:
    room = create(c, "/resource-types", {"name": "Room"})["id"]
    return remove(c, f"/resource-types/{room}")


@route("POST", "/resources", "resource.created")
def _(c: TestClient, a: Seed) -> Act:
    device = call(c, "GET", f"/resources/{a.resource}", status=200)["resource_type_id"]
    return post(c, "/resources", {"resource_type_id": device, "name": "Scope"})


@route("PATCH", "/resources/{resource_id}", "resource.updated")
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"/resources/{a.resource}", {"name": "Microscope 2"})


@route("DELETE", "/resources/{resource_id}", "resource.deleted")
def _(c: TestClient, a: Seed) -> Act:
    device = call(c, "GET", f"/resources/{a.resource}", status=200)["resource_type_id"]
    scope = create(c, "/resources", {"resource_type_id": device, "name": "Scope"})["id"]
    create(c, f"/workspaces/{a.workspace}/nodes", {"resource_id": scope})  # its node goes with it
    return remove(c, f"/resources/{scope}")


@route("POST", "/resources/{resource_id}/anonymize", "resource.updated")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/resources/{a.resource}/anonymize", status=200)


@route("POST", "/plugins/csv/resources/import", "resource.created", "resource.updated")
def _(c: TestClient, a: Seed) -> Act:
    device = call(c, "GET", f"/resources/{a.resource}", status=200)["resource_type_id"]
    body = {"csv": "external_id,name\nscope-1,Scope\n", "resource_type_id": device, "match": "external_id"}
    renamed = {**body, "csv": "external_id,name\nscope-1,Scope 2\n"}
    call(c, "POST", "/plugins/csv/resources/import", {**body, "dry_run": True}, status=200)  # a dry run: none

    def act() -> Any:
        call(c, "POST", "/plugins/csv/resources/import", body, status=200)
        return call(c, "POST", "/plugins/csv/resources/import", renamed, status=200)

    return act


@route("POST", "/plugins/csv/bookings")  # an export whose resources go in the body; writes nothing
def _(c: TestClient, a: Seed) -> Act:
    window = {"workspace_id": a.workspace, "from": "2026-12-01T00:00:00Z", "to": "2027-01-01T00:00:00Z"}

    def act() -> Any:
        exported = c.post("/v1/plugins/csv/bookings", params=window, json={"resource_ids": [a.resource]})
        assert exported.status_code == 200, exported.text

    return act


@route("POST", "/calendars", "calendar.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, "/calendars", OFFICE)


@route("PATCH", "/calendars/{calendar_id}", "calendar.updated")
def _(c: TestClient, a: Seed) -> Act:
    office = create(c, "/calendars", OFFICE)["id"]
    return patch(c, f"/calendars/{office}", {"name": "Offices"})


@route("DELETE", "/calendars/{calendar_id}", "calendar.deleted")
def _(c: TestClient, a: Seed) -> Act:
    office = create(c, "/calendars", OFFICE)["id"]
    return remove(c, f"/calendars/{office}")


@route("POST", "/workspaces/{workspace_id}/nodes", "node.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/workspaces/{a.workspace}/nodes", {"label": "Group"})  # last: no sibling moves


@route("PATCH", "/nodes/{node_id}", "node.updated")
def _(c: TestClient, a: Seed) -> Act:
    group = create(c, f"/workspaces/{a.workspace}/nodes", {"label": "Group"})["id"]
    return patch(c, f"/nodes/{group}", {"label": "Groups"})


@route("DELETE", "/nodes/{node_id}", "node.deleted")
def _(c: TestClient, a: Seed) -> Act:
    group = create(c, f"/workspaces/{a.workspace}/nodes", {"label": "Group"})["id"]
    create(c, f"/workspaces/{a.workspace}/nodes", {"label": "Inside", "parent_id": group})  # goes with it
    return remove(c, f"/nodes/{group}")


@route("POST", "/booking-types", "booking_type.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, "/booking-types", {"workspace_id": a.workspace, "name": "Repair"})


@route("PATCH", "/booking-types/{booking_type_id}", "booking_type.updated")
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"/booking-types/{a.session}", {"color": "#22c55e"})


@route("POST", "/booking-types/{booking_type_id}/copy", "booking_type.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/booking-types/{a.session}/copy", {"name": "Session copy"})


@route("DELETE", "/booking-types/{booking_type_id}", "booking_type.deleted")
def _(c: TestClient, a: Seed) -> Act:
    repair = create(c, "/booking-types", {"workspace_id": a.workspace, "name": "Repair"})["id"]
    return remove(c, f"/booking-types/{repair}")


def closing(c: TestClient, a: Seed) -> str:
    body = {"workspace_id": a.workspace, "name": "Closed", "start": at(0, day=24), "end": at(0, day=27)}
    return create(c, "/blocked-periods", body)["id"]


@route("POST", "/blocked-periods", "blocked_period.created")
def _(c: TestClient, a: Seed) -> Act:
    body = {"workspace_id": a.workspace, "name": "Closed", "start": at(0, day=24), "end": at(0, day=27)}
    return post(c, "/blocked-periods", body)


@route("PATCH", "/blocked-periods/{blocked_period_id}", "blocked_period.updated")
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"/blocked-periods/{closing(c, a)}", {"name": "Shut"})


@route("DELETE", "/blocked-periods/{blocked_period_id}", "blocked_period.deleted")
def _(c: TestClient, a: Seed) -> Act:
    return remove(c, f"/blocked-periods/{closing(c, a)}")


@route("POST", "/bookings", "booking.created")
def _(c: TestClient, a: Seed) -> Act:
    body = {"booking_type_id": a.session, "start": at(9), "end": at(10), "resources": [{"resource_id": a.resource}]}
    return post(c, "/bookings", body)


@route("PATCH", "/bookings/{booking_id}", "booking.updated")
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"/bookings/{booking(c, a, a.session, 14)}", {"description": "Calibration"})


@route("DELETE", "/bookings/{booking_id}", "booking.deleted")
def _(c: TestClient, a: Seed) -> Act:
    return remove(c, f"/bookings/{booking(c, a, a.session, 14)}")


@route("POST", "/bookings/{booking_id}/approve", "booking.approved")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/bookings/{booking(c, a, a.leave, 14)}/approve", {"comment": "Enjoy"}, status=200)


def two_stages(c: TestClient, a: Seed) -> str:
    """A type approved in two stages, both by the holders of `booking.approve` (M8 spec §3.1)."""
    stages = [
        {"key": key, "label": key.title(), "approvers": {"permission": "booking.approve"}} for key in ("lead", "hr")
    ]
    body = {"workspace_id": a.workspace, "name": "Two-step", "approval": "required", "approval_stages": stages}
    return create(c, "/booking-types", body)["id"]


@variant("POST", "/bookings/{booking_id}/approve", "booking.stage_approved")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/bookings/{booking(c, a, two_stages(c, a), 14)}/approve", None, status=200)


def lent(c: TestClient, a: Seed) -> str:
    """A booking of a staff-handover type starting this morning, so it may be checked out now (M8 spec §5.1)."""
    body = {"workspace_id": a.workspace, "name": "Loan", "handover": "staff"}
    return booking(c, a, create(c, "/booking-types", body)["id"], 1)


@route("POST", "/bookings/{booking_id}/check-out", "booking.checked_out")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/bookings/{lent(c, a)}/check-out", {"comment": "Charger too"}, status=200)


@route("POST", "/bookings/{booking_id}/return", "booking.returned")
def _(c: TestClient, a: Seed) -> Act:
    lent_id = lent(c, a)
    call(c, "POST", f"/bookings/{lent_id}/check-out", status=200)
    return post(c, f"/bookings/{lent_id}/return", {"release": True}, status=200)


@route("POST", "/bookings/{booking_id}/decline", "booking.declined")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/bookings/{booking(c, a, a.leave, 14)}/decline", {"comment": "Not now"}, status=200)


@route("POST", "/bookings/{booking_id}/cancel", "booking.cancelled")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/bookings/{booking(c, a, a.session, 14)}/cancel", None, status=200)


@route("POST", "/series", "series.created", "booking.created", "booking.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, "/series", series_body(a, a.session, 14))


@route("PATCH", "/series/{series_id}", "series.updated", "booking.updated", "booking.updated")
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"/series/{series(c, a, a.session, 14)}", {"description": "Daily"})


@route("DELETE", "/series/{series_id}", "series.deleted", "booking.deleted", "booking.deleted")
def _(c: TestClient, a: Seed) -> Act:
    return remove(c, f"/series/{series(c, a, a.session, 14)}")


@route("POST", "/series/{series_id}/approve", "series.approved", "booking.approved", "booking.approved")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/series/{series(c, a, a.leave, 14)}/approve", {"comment": "Enjoy"}, status=200)


@variant("POST", "/series/{series_id}/approve", "series.stage_approved", *["booking.stage_approved"] * 2)
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/series/{series(c, a, two_stages(c, a), 14)}/approve", None, status=200)


@route("POST", "/series/{series_id}/decline", "series.declined", "booking.declined", "booking.declined")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/series/{series(c, a, a.leave, 14)}/decline", None, status=200)


@route("POST", "/series/{series_id}/cancel", "series.cancelled", "booking.cancelled", "booking.cancelled")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/series/{series(c, a, a.session, 14)}/cancel", None, status=200)


@route("POST", "/quotas", "quota.created")
def _(c: TestClient, a: Seed) -> Act:
    body = {"workspace_id": a.workspace, "name": "Leave days", "booking_type_ids": [a.leave], "allowance": 25}
    return post(c, "/quotas", {**body, "unit": "days", "per": "resource", "period": "year"})


@route("PATCH", "/quotas/{quota_id}", "quota.updated")
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"/quotas/{quota(c, a)}", {"allowance": 30})


@route("DELETE", "/quotas/{quota_id}", "quota.deleted")
def _(c: TestClient, a: Seed) -> Act:
    days = quota(c, a)
    create(c, f"/quotas/{days}/grants", {"subject": a.resource, "amount": 2, "valid_from": "2026-01-01"})  # goes too
    return remove(c, f"/quotas/{days}")


@route("POST", "/quotas/{quota_id}/copy", "quota.created")
def _(c: TestClient, a: Seed) -> Act:
    pattern = create(
        c, "/booking-types", {"workspace_id": a.workspace, "name": "Pattern", "kind": "k", "prototype": True}
    )
    course = create(c, "/booking-types", {"workspace_id": a.workspace, "name": "Course", "kind": "k"})["id"]
    body = {"workspace_id": a.workspace, "name": "Days", "booking_type_ids": [pattern["id"]], "allowance": 5}
    days = create(c, "/quotas", {**body, "unit": "days", "per": "resource", "period": "year", "prototype": True})["id"]
    return post(c, f"/quotas/{days}/copy", {"booking_type_id": course})


@route("POST", "/quotas/{quota_id}/recompute")  # no event (§5.2)
def _(c: TestClient, a: Seed) -> Act:
    days = quota(c, a)
    booking(c, a, a.leave, 14)
    return post(c, f"/quotas/{days}/recompute", None, status=200)


@route("POST", "/quotas/{quota_id}/carry-over", "quota_grant.created")
def _(c: TestClient, a: Seed) -> Act:
    days = quota(c, a)
    call(c, "PATCH", f"/quotas/{days}", {"carry_over": {"max": 5}}, status=200)
    return post(c, f"/quotas/{days}/carry-over", {"force": True}, status=200)  # last year, before the seed was made


@route("POST", "/quotas/{quota_id}/grants", "quota_grant.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/quotas/{quota(c, a)}/grants", {"subject": a.resource, "amount": 2, "valid_from": "2026-01-01"})


@route("PATCH", "/quota-grants/{grant_id}", "quota_grant.updated")
def _(c: TestClient, a: Seed) -> Act:
    body = {"subject": a.resource, "amount": 2, "valid_from": "2026-01-01"}
    grant = create(c, f"/quotas/{quota(c, a)}/grants", body)["id"]
    return patch(c, f"/quota-grants/{grant}", {"amount": 3})


@route("DELETE", "/quota-grants/{grant_id}", "quota_grant.deleted")
def _(c: TestClient, a: Seed) -> Act:
    body = {"subject": a.resource, "amount": 2, "valid_from": "2026-01-01"}
    return remove(c, f"/quota-grants/{create(c, f'/quotas/{quota(c, a)}/grants', body)['id']}")


@route("POST", "/quotas/{quota_id}/allowances", "quota_allowance.created")
def _(c: TestClient, a: Seed) -> Act:
    body = {"subject": a.resource, "amount": 30, "valid_from": "2026-01-01"}
    return post(c, f"/quotas/{quota(c, a)}/allowances", body)


@route("PATCH", "/quota-allowances/{allowance_id}", "quota_allowance.updated")
def _(c: TestClient, a: Seed) -> Act:
    body = {"subject": a.resource, "amount": 30, "valid_from": "2026-01-01"}
    allowance = create(c, f"/quotas/{quota(c, a)}/allowances", body)["id"]
    return patch(c, f"/quota-allowances/{allowance}", {"amount": 28})


@route("DELETE", "/quota-allowances/{allowance_id}", "quota_allowance.deleted")
def _(c: TestClient, a: Seed) -> Act:
    body = {"subject": a.resource, "amount": 30, "valid_from": "2026-01-01"}
    return remove(c, f"/quota-allowances/{create(c, f'/quotas/{quota(c, a)}/allowances', body)['id']}")


@route("POST", "/roles", "role.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, "/roles", {"name": "Helpers", "permissions": ["workspace.view"]})


@route("POST", "/roles/presets", *["role.created"] * PRESETS)  # one per role it creates (§5.2); catch-ups below
def _(c: TestClient, a: Seed) -> Act:
    return post(c, "/roles/presets", None, status=200)


@route("PATCH", "/roles/{role_id}", "role.updated")
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"/roles/{role(c)}", {"name": "Aides"})


@route("DELETE", "/roles/{role_id}", "role.deleted")
def _(c: TestClient, a: Seed) -> Act:
    return remove(c, f"/roles/{role(c)}")


@route("POST", "/role-assignments", "role_assignment.created")
def _(c: TestClient, a: Seed) -> Act:
    body = {"role_id": role(c), "principal": {"kind": "user", "id": "carol"}, "workspace_id": a.workspace}
    return post(c, "/role-assignments", body)


@route("DELETE", "/role-assignments/{role_assignment_id}", "role_assignment.deleted")
def _(c: TestClient, a: Seed) -> Act:
    body = {"role_id": role(c), "principal": {"kind": "user", "id": "carol"}, "workspace_id": a.workspace}
    return remove(c, f"/role-assignments/{create(c, '/role-assignments', body)['id']}")


AWAY = {"substitute_id": "ed", "start": "2026-12-01", "end": "2026-12-07"}


@route("POST", "/approval-substitutes", "approval_substitute.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, "/approval-substitutes", {**AWAY, "workspace_id": a.workspace})


@route("DELETE", "/approval-substitutes/{approval_substitute_id}", "approval_substitute.deleted")
def _(c: TestClient, a: Seed) -> Act:
    return remove(c, f"/approval-substitutes/{create(c, '/approval-substitutes', AWAY)['id']}")


@route("POST", "/webhooks", "webhook.created")
def _(c: TestClient, a: Seed) -> Act:
    return post(c, "/webhooks", HOOK)


@route("PATCH", "/webhooks/{webhook_id}", "webhook.updated")
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"/webhooks/{webhook(c)}", {"active": False})


@route("DELETE", "/webhooks/{webhook_id}", "webhook.deleted")
def _(c: TestClient, a: Seed) -> Act:
    return remove(c, f"/webhooks/{webhook(c)}")


@route("POST", "/webhooks/{webhook_id}/rotate-secret", "webhook.updated")  # §5.2; the event holds no secret
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/webhooks/{webhook(c)}/rotate-secret", status=200)


@route("POST", "/webhooks/{webhook_id}/ping")  # a ping isn't a change (§5.2, §7.5)
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"/webhooks/{webhook(c)}/ping", status=202)


# --- templates (M4 spec §13.3): each record a template makes, through the same services, appends its event ------------


@route("POST", "/templates/describe")  # reads a document; writes nothing
def _(c: TestClient, a: Seed) -> Act:
    document = {"format": 1, "name": "Mine", "workspace": {"name": "Mine"}}
    return post(c, "/templates/describe", {"template": document, "locale": "en"}, status=200)


@route(
    "POST",
    "/templates/apply",
    "workspace.created",
    "calendar.created",
    "resource_type.created",
    "resource.created",  # Room 1; the seed's Device and Microscope, matched by their ids, append nothing
    "node.created",
    "node.created",
    "node.created",
    "booking_type.created",
    "quota.created",
    "blocked_period.created",
    *["role.created"] * PRESETS,  # the tenant has no preset roles yet: the assignment's preset comes with them
    "role_assignment.created",
    "booking.created",
)
def _(c: TestClient, a: Seed) -> Act:
    meeting = {"$ref": "meeting"}
    device = c.get(f"/v1/resources/{a.resource}").json()["resource_type_id"]
    document = {
        "format": 1,
        "name": "Rooms",
        "workspace": {"name": "Rooms", "time_zone": "Europe/Berlin"},
        "calendars": [{"ref": "hours", "name": "Hours", "time_zone": "Europe/Berlin"}],
        "resource_types": [
            {"ref": "device", "id": device, "name": "Device"},
            {"ref": "room", "name": "Room", "calendar": {"$ref": "hours"}},
        ],
        "resources": [
            {"ref": "microscope", "id": a.resource, "type": {"$ref": "device"}, "name": "Microscope"},
            {"ref": "room_1", "type": {"$ref": "room"}, "name": "Room 1"},
        ],
        "tree": [
            {"label": "Floor", "children": [{"resource": {"$ref": "microscope"}}, {"resource": {"$ref": "room_1"}}]}
        ],
        "booking_types": [{"ref": "meeting", "name": "Meeting"}],
        "quotas": [
            {
                "ref": "hours_a_month",
                "name": "Hours",
                "booking_types": [meeting],
                "unit": "hours",
                "per": "user",
                "period": "month",
                "allowance": 40,
            }
        ],
        "blocked_periods": [
            {"ref": "closed", "name": "Closed", "start": "2030-01-01T00:00:00Z", "end": "2030-01-02T00:00:00Z"}
        ],
        "assignments": [{"preset": "member", "principal": {"kind": "everyone"}}],
        "bookings": [
            {
                "type": meeting,
                "resources": [{"$ref": "room_1"}],
                "start": {"$relative": {"days": 1, "time": "10:00"}},
                "end": {"$relative": {"days": 1, "time": "11:00"}},
            }
        ],
    }
    return post(c, "/templates/apply", {"template": document})


# --- the host's own records: what it forgets, the event log doesn't record (M6 spec §2.5) -----------------------------


@route("DELETE", "/users")  # no event; these hooks keep no users, so the host knows nobody
def _(c: TestClient, a: Seed) -> Act:
    return lambda: call(c, "DELETE", "/users", status=404, params={"id": "bob"})


# --- periodic schedules: running one queues a job; the job's own writes record their events ---------------------------


@route("POST", "/schedules/{name}/run")  # no event
def _(c: TestClient, a: Seed) -> Act:
    return lambda: call(c, "POST", "/schedules/quotas.carry_over/run", status=202)


# --- files: a picture isn't a change of the schedule; the field that names it is (M8 spec §6.1) -----------------------


@route("POST", "/files")  # no event
def _(c: TestClient, a: Seed) -> Act:
    def upload() -> object:
        answer = c.post("/v1/files", content=png(), headers={"Content-Type": "image/png"})
        assert answer.status_code == 201, answer.text
        return answer.json()

    return upload


# --- the inbox: marking notices read changes nothing the log records (M7 spec §2.6) ----------------------------------


@route("POST", "/notices/read")  # no event
def _(c: TestClient, a: Seed) -> Act:
    return lambda: call(c, "POST", "/notices/read", {"all": True}, status=204)


# --- built-in plugins: their own data, which the event log doesn't record (M4 spec §12) ------------------------------

FEEDS = "/plugins/ics/feeds"


@route("POST", FEEDS)  # no event
def _(c: TestClient, a: Seed) -> Act:
    return post(c, FEEDS, {"name": "Mine", "workspace_ids": [a.workspace]})


@route("PATCH", f"{FEEDS}/{{feed_id}}")  # no event
def _(c: TestClient, a: Seed) -> Act:
    return patch(c, f"{FEEDS}/{create(c, FEEDS, {'name': 'Mine'})['id']}", {"details": True})


@route("DELETE", f"{FEEDS}/{{feed_id}}")  # no event
def _(c: TestClient, a: Seed) -> Act:
    return remove(c, f"{FEEDS}/{create(c, FEEDS, {'name': 'Mine'})['id']}")


@route("POST", f"{FEEDS}/{{feed_id}}/rotate")  # no event
def _(c: TestClient, a: Seed) -> Act:
    return post(c, f"{FEEDS}/{create(c, FEEDS, {'name': 'Mine'})['id']}/rotate", None, status=200)


# --- the tests --------------------------------------------------------------------------------------------------------


def test_every_write_route_is_in_the_table(client: TestClient) -> None:
    app = client.app
    assert isinstance(app, FastAPI)
    paths: dict[str, dict[str, Any]] = app.openapi()["paths"]
    writes = {(method.upper(), path) for path, operations in paths.items() for method in operations}
    writes = {key for key in writes if key[0] in WRITES}
    assert writes - TABLE.keys() == set(), "add these routes' events to the table"
    assert TABLE.keys() - writes == set(), "these entries name routes that don't exist"


@pytest.mark.parametrize("key", list(TABLE), ids=" ".join)
def test_a_write_route_appends_its_events(db: Database, client: TestClient, seed: Seed, key: tuple[str, str]) -> None:
    expected, entry = TABLE[key]
    act = entry(client, seed)
    seq = last(db)
    act()
    assert types_since(db, seq) == expected


@pytest.mark.parametrize("index", range(len(VARIANTS)), ids=[" ".join(v[:2]) for v in VARIANTS])
def test_a_variant_appends_its_events(db: Database, client: TestClient, seed: Seed, index: int) -> None:
    method, path, expected, entry = VARIANTS[index]
    assert (method, path) in TABLE
    act = entry(client, seed)
    seq = last(db)
    act()
    assert types_since(db, seq) == expected


def test_webhooks_can_name_every_type_the_routes_append_and_no_other() -> None:
    """A webhook's patterns name the kinds and actions of §5.2 (`EVENT_ACTIONS`), which must be the types appended."""
    named = {f"{kind}.{action}" for kind, actions in EVENT_ACTIONS.items() for action in actions}
    appended = {type_ for types, _ in TABLE.values() for type_ in types}
    appended |= {type_ for _, _, types, _ in VARIANTS for type_ in types}
    appended |= JOBS
    assert appended == named


def test_presets_append_an_update_for_each_role_they_catch_up(db: Database, hooks: HeaderHooks) -> None:
    """`POST /roles/presets` appends `role.created` for each preset it creates, then `role.updated` for each preset
    role that gains a permission (M4 spec §5.2): here on a tenant made without the notes plugin, Planner deleted."""
    with TestClient(create_app(db, hooks, load_entry_points=False, run_jobs=False), headers={"X-User": "alice"}) as c:
        made = {role["preset"]: role["id"] for role in call(c, "POST", "/roles/presets", status=200)}
        call(c, "DELETE", f"/roles/{made['planner']}", status=204)
    app = create_app(db, hooks, plugins=[NOTES], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        seq = last(db)
        answer = call(c, "POST", "/roles/presets", status=200)
    assert types_since(db, seq) == ["role.created", *["role.updated"] * 4]
    assert [(r["preset"], r["created"], r["gained"]) for r in answer] == [
        ("viewer", False, []),
        ("member", False, ["notes.add"]),
        ("planner", True, []),
        ("approver", False, ["notes.add"]),
        ("admin", False, ["notes.add"]),
        ("owner", False, ["notes.add"]),
    ]


def test_a_dry_run_appends_nothing(db: Database, client: TestClient, seed: Seed) -> None:
    times = {"booking_type_id": seed.session, "start": at(9), "end": at(10)}
    body: dict[str, Any] = {**times, "resources": [{"resource_id": seed.resource}]}
    made = create(client, "/bookings", body)["id"]
    seq = last(db)
    call(client, "POST", "/bookings", {**body, "start": at(11), "end": at(12)}, status=200, params={"dry_run": "true"})
    call(client, "PATCH", f"/bookings/{made}", {"description": "Dry"}, status=200, params={"dry_run": "true"})
    assert types_since(db, seq) == []
