"""Tenant isolation, endpoint by endpoint (CLAUDE.md §4.12, spec §4.3–§4.4).

Tenant "acme" holds one record of every kind. For every route of the app, a request made as tenant "globex" with
acme's ids must behave as if the ids didn't exist (404, `reference.not_found`, or an empty list), and acme's data
must be unchanged afterwards. A route without an entry in `CHECKS` fails `test_every_route_has_an_isolation_check`.
"""

import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any, cast

import httpx2 as httpx
import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute, iter_route_contexts
from fastapi.testclient import TestClient

from open_scheduler.permissions import PERMISSIONS

from ..pictures import png
from .build import at, book, call, create, error_items, lab, problem

SERIES = {"start": at(11), "end": at(12), "rule": "FREQ=DAILY;COUNT=2"}


@dataclass(frozen=True)
class Seed:
    workspace: str
    resource_type: str
    resource: str
    node: str
    group: str
    booking_type: str
    booking: str
    calendar: str
    blocked_period: str
    quota: str
    grant: str
    allowance: str
    series: str
    role: str
    assignment: str
    webhook: str
    feed: str
    notice: str
    substitute: str
    file: str
    pattern: str  # a prototype booking type, kind "course" (M10 spec §3.6)
    pattern_quota: str  # its prototype quota


def prototype_pair(client: TestClient, workspace: str, name: str) -> tuple[str, str]:
    """A `course` prototype booking type in the workspace, and a prototype quota counting it."""
    body = {"workspace_id": workspace, "name": name, "kind": "course", "prototype": True}
    pattern = create(client, "/booking-types", body)["id"]
    quota = {**QUOTA, "workspace_id": workspace, "booking_type_ids": [pattern], "prototype": True}
    return pattern, create(client, "/quotas", quota)["id"]


def seed(client: TestClient) -> Seed:
    workspace = create(client, "/workspaces", {"name": "Acme lab", "external_id": "ws-1"})["id"]
    calendar = create(
        client,
        "/calendars",
        {
            "name": "Acme hours",
            "time_zone": "Europe/Berlin",
            "weeks": [{"days": {"mon": [{"start": "08:00", "end": "18:00"}]}}],
            "holidays": [{"country": "DE"}],
            "external_id": "cal-1",
        },
    )["id"]
    resource_type = create(
        client, "/resource-types", {"name": "Acme device", "calendar_id": calendar, "external_id": "rt-1"}
    )["id"]
    resource = create(
        client, "/resources", {"resource_type_id": resource_type, "name": "Acme microscope", "external_id": "r-1"}
    )["id"]
    node = create(client, f"/workspaces/{workspace}/nodes", {"resource_id": resource})["id"]
    group = create(client, f"/workspaces/{workspace}/nodes", {"label": "Acme group"})["id"]
    booking_type = create(
        client, "/booking-types", {"workspace_id": workspace, "name": "Acme booking", "external_id": "bt-1"}
    )["id"]
    booking = create(
        client,
        "/bookings",
        {
            "booking_type_id": booking_type,
            "start": at(9),
            "end": at(10),
            "resources": [{"resource_id": resource}],
            "external_id": "b-1",
        },
    )["id"]
    blocked_period = create(
        client,
        "/blocked-periods",
        {
            "workspace_id": workspace,
            "name": "Acme closing",
            "start": at(0, day=20),
            "end": at(0, day=22),
            "booking_type_ids": [booking_type],
            "node_ids": [group],
            "external_id": "bp-1",
        },
    )["id"]
    quota = create(
        client,
        "/quotas",
        {
            "workspace_id": workspace,
            "name": "Acme leave",
            "booking_type_ids": [booking_type],
            "unit": "days",
            "per": "resource",
            "period": "year",
            "allowance": 25,
            "external_id": "q-1",
        },
    )["id"]
    grant = create(
        client,
        f"/quotas/{quota}/grants",
        {"subject": resource, "amount": 3, "valid_from": "2026-01-01", "external_id": "g-1"},
    )["id"]
    allowance = create(
        client, f"/quotas/{quota}/allowances", {"subject": resource, "amount": 30, "valid_from": "2026-01-01"}
    )["id"]
    series = create(
        client,
        "/series",
        {**SERIES, "booking_type_id": booking_type, "resources": [{"resource_id": resource}], "external_id": "s-1"},
    )["id"]
    call(client, "POST", "/roles/presets", status=200)
    role = create(
        client, "/roles", {"name": "Acme planner", "permissions": ["workspace.view"], "external_id": "role-1"}
    )["id"]
    assignment = create(
        client,
        "/role-assignments",
        {"role_id": role, "principal": {"kind": "user", "id": "carol"}, "workspace_id": workspace},
    )["id"]
    webhook = create(
        client,
        "/webhooks",
        {"url": "https://hooks.example.com/acme", "workspace_ids": [workspace], "external_id": "wh-1"},
    )["id"]
    feed = create(client, "/plugins/ics/feeds", {"name": "Acme feed", "workspace_ids": [workspace]})["id"]
    # Alice's row names Bob, as globex's Bob is called too: his rows there must still be none.
    away = {"substitute_id": "bob", "workspace_id": workspace, "start": "2026-12-01", "end": "2026-12-31"}
    substitute = create(client, "/approval-substitutes", away)["id"]
    file = client.post("/v1/files", content=png(), headers={"Content-Type": "image/png"}).json()["id"]
    pattern, pattern_quota = prototype_pair(client, workspace, "Acme pattern")
    return Seed(
        workspace,
        resource_type,
        resource,
        node,
        group,
        booking_type,
        booking,
        calendar,
        blocked_period,
        quota,
        grant,
        allowance,
        series,
        role,
        assignment,
        webhook,
        feed,
        seed_notice(client, booking),
        substitute,
        file,
        pattern,
        pattern_quota,
    )


def seed_notice(client: TestClient, booking: str) -> str:
    """An unread notice for alice: the suite runs no jobs, so it's stored as `notices.make` would store it."""
    from datetime import UTC, datetime

    from open_scheduler.api import scheduler_of
    from open_scheduler.storage.models import Notice, NoticeRecipient

    db = scheduler_of(cast(FastAPI, client.app)).db
    now = datetime(2026, 12, 7, tzinfo=UTC)
    with db.session("acme") as s:
        db.begin_write(s)
        notice = Notice(
            kind="booking.approved", workspace_id=None, subject_kind="booking", subject_id=uuid.UUID(booking),
            event_id=uuid.uuid4(), event_seq=1, write_id=None, actor="bob", comment=None, values={},
            created_at=now, updated_at=now,
        )  # fmt: skip
        s.add(notice)
        s.flush()
        s.add(NoticeRecipient(notice_id=notice.id, user_id="alice", inbox=True, created_at=now, updated_at=now))
        s.commit()
        return str(notice.id)


def snapshot(client: TestClient, a: Seed) -> dict[str, Any]:
    """Everything tenant acme can see, read as acme."""

    def get(path: str, **params: Any) -> Any:
        return call(client, "GET", path, status=200, params=params or None)

    window = {"from": at(0), "to": at(23)}
    return {
        "workspaces": get("/workspaces", include="actions"),
        "file": client.get(f"/v1/files/{a.file}").content,
        "workspace": get(f"/workspaces/{a.workspace}"),
        "resource_types": get("/resource-types"),
        "resources": get("/resources"),
        "nodes": get(f"/workspaces/{a.workspace}/nodes"),
        "booking_types": get("/booking-types", workspace_id=a.workspace),
        "bookings": get("/bookings", workspace_id=a.workspace, include="allowed,users", **window),
        "booking": get(f"/bookings/{a.booking}"),
        "timeline": get(f"/workspaces/{a.workspace}/timeline", **window),
        "utilization": get(f"/workspaces/{a.workspace}/utilization", step="week", **window),
        "calendars": get("/calendars"),
        "calendar": get(f"/calendars/{a.calendar}"),
        "working_time": get(f"/calendars/{a.calendar}/working-time", **window),
        "blocked_periods": get("/blocked-periods", workspace_id=a.workspace),
        "blocked_period": get(f"/blocked-periods/{a.blocked_period}"),
        "history": get(f"/bookings/{a.booking}/history"),
        "quotas": get("/quotas", workspace_id=a.workspace),
        "quota": get(f"/quotas/{a.quota}"),
        "balances": get(f"/quotas/{a.quota}/balances", date="2026-12-14"),
        "grants": get(f"/quotas/{a.quota}/grants"),
        "grant": get(f"/quota-grants/{a.grant}"),
        "allowances": get(f"/quotas/{a.quota}/allowances"),
        "allowance": get(f"/quota-allowances/{a.allowance}"),
        "series_list": get("/series", workspace_id=a.workspace),
        "series": get(f"/series/{a.series}"),
        "occurrences": get("/bookings", workspace_id=a.workspace, series_id=a.series),
        "roles": get("/roles"),
        "role": get(f"/roles/{a.role}"),
        "assignments": get("/role-assignments"),
        "assignment": get(f"/role-assignments/{a.assignment}"),
        "webhooks": get("/webhooks"),
        "webhook": get(f"/webhooks/{a.webhook}"),
        "attempts": get(f"/webhooks/{a.webhook}/attempts"),
        "feeds": get("/plugins/ics/feeds", all="true"),
        "feed": get(f"/plugins/ics/feeds/{a.feed}"),
        "notices": get("/notices"),
        "unread": get("/notices/count"),
        "substitutes": get("/approval-substitutes"),
    }


# --- what tenant globex tries, per route ------------------------------------------------------------------------------

Check = Callable[[TestClient, Seed], None]
CHECKS: dict[tuple[str, str], Check] = {}


def check(method: str, path: str) -> Callable[[Check], Check]:
    def register(function: Check) -> Check:
        CHECKS[(method, f"/v1{path}")] = function
        return function

    return register


def ids(response: httpx.Response) -> set[str]:
    assert response.status_code == 200, response.text
    return {item["id"] for item in response.json()["items"]}


def not_found(response: httpx.Response) -> None:
    problem(response, 404, "not_found")


def reference_not_found(response: httpx.Response, *path: str | int) -> None:
    assert error_items(response) == [("reference.not_found", list(path))]


@check("GET", "/workspaces")
def _(b: TestClient, a: Seed) -> None:
    assert ids(b.get("/v1/workspaces")) == set()
    assert ids(b.get("/v1/workspaces", params={"external_id": "ws-1"})) == set()
    assert b.get("/v1/workspaces", params={"include": "actions"}).json()["actions"] == {}


@check("GET", "/me")
def _(b: TestClient, a: Seed) -> None:
    assert call(b, "GET", "/me", status=200)["user"]["id"] == "bob"  # the caller, nothing of acme's
    problem(b.get("/v1/me", params={"workspace_id": a.workspace}), 404, "not_found")


@check("GET", "/notices")
def _(b: TestClient, a: Seed) -> None:
    assert ids(b.get("/v1/notices")) == set()  # test_notices_api.py: acme's notices for a bob of its own


@check("GET", "/notices/count")
def _(b: TestClient, a: Seed) -> None:
    assert call(b, "GET", "/notices/count", status=200) == {"unread": 0}


@check("POST", "/notices/read")
def _(b: TestClient, a: Seed) -> None:
    assert b.post("/v1/notices/read", json={"all": True}).status_code == 204
    assert b.post("/v1/notices/read", json={"ids": [a.notice, *list(vars(a).values())[:3]]}).status_code == 204


@check("DELETE", "/users")
def _(b: TestClient, a: Seed) -> None:
    # The test hooks have no `forget_user`; a host's is asked with the caller's tenant (test_users_route.py).
    problem(b.delete("/v1/users", params={"id": "alice"}), 404, "user.not_found")


@check("POST", "/schedules/{name}/run")
def _(b: TestClient, a: Seed) -> None:
    # Queued for the caller's tenant only: the job is b's, and a's rows are untouched (test_carry_over_api.py).
    assert b.post("/v1/schedules/quotas.carry_over/run").status_code == 202


@check("POST", "/files")
def _(b: TestClient, a: Seed) -> None:
    # Kept for b, under b's own key: a's file is untouched, and b's id reads nowhere else (test_files_api.py).
    made = b.post("/v1/files", content=png(), headers={"Content-Type": "image/png"})
    assert made.status_code == 201, made.text
    assert b.get(f"/v1/files/{made.json()['id']}").status_code == 200


@check("GET", "/files/{file_id}")
def _(b: TestClient, a: Seed) -> None:
    problem(b.get(f"/v1/files/{a.file}"), 404, "files.not_found")


@check("GET", "/principals")
def _(b: TestClient, a: Seed) -> None:
    # The test hooks can't find people: 501. A host's is asked with the caller's tenant (test_principals_api.py).
    problem(b.get("/v1/principals", params={"query": "al"}), 501, "principals.unsupported")


@check("POST", "/workspaces")
def _(b: TestClient, a: Seed) -> None:
    created = create(b, "/workspaces", {"name": "Globex lab", "external_id": "ws-1"})  # unique per tenant only
    assert created["id"] != a.workspace


@check("GET", "/workspaces/{workspace_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/workspaces/{a.workspace}"))


@check("PATCH", "/workspaces/{workspace_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/workspaces/{a.workspace}", json={"name": "Taken over"}))


@check("DELETE", "/workspaces/{workspace_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/workspaces/{a.workspace}"))


@check("GET", "/resource-types")
def _(b: TestClient, a: Seed) -> None:
    assert ids(b.get("/v1/resource-types")) == set()
    assert ids(b.get("/v1/resource-types", params={"external_id": "rt-1"})) == set()


@check("POST", "/resource-types")
def _(b: TestClient, a: Seed) -> None:
    assert create(b, "/resource-types", {"name": "Globex device", "external_id": "rt-1"})["id"] != a.resource_type
    response = b.post("/v1/resource-types", json={"name": "Mine", "calendar_id": a.calendar})
    reference_not_found(response, "calendar_id")


@check("GET", "/resource-types/{resource_type_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/resource-types/{a.resource_type}"))


@check("PATCH", "/resource-types/{resource_type_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/resource-types/{a.resource_type}", json={"name": "Taken over"}))
    own = lab(b, "Globex")
    response = b.patch(f"/v1/resource-types/{own.resource_type}", json={"calendar_id": a.calendar})
    reference_not_found(response, "calendar_id")


@check("DELETE", "/resource-types/{resource_type_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/resource-types/{a.resource_type}"))


@check("GET", "/resources")
def _(b: TestClient, a: Seed) -> None:
    filters = ({}, {"q": "Acme"}, {"resource_type_id": a.resource_type}, {"external_id": "r-1"}, {"id": a.resource})
    for params in filters:
        assert ids(b.get("/v1/resources", params=params)) == set(), params
    own = lab(b, "Globex")
    assert ids(b.get("/v1/resources", params={"id": [a.resource, own.resource]})) == {own.resource}


@check("POST", "/resources")
def _(b: TestClient, a: Seed) -> None:
    response = b.post("/v1/resources", json={"resource_type_id": a.resource_type, "name": "Mine"})
    reference_not_found(response, "resource_type_id")
    own = lab(b, "Globex")
    response = b.post(
        "/v1/resources", json={"resource_type_id": own.resource_type, "name": "Mine", "calendar_id": a.calendar}
    )
    reference_not_found(response, "calendar_id")
    # a `resource` field's value, and the types it lists, are the tenant's (M10 spec §3.4)
    lead = {"key": "lead", "label": "Lead", "type": "resource"}
    listed = {**lead, "resource_type_ids": [a.resource_type]}
    response = b.post("/v1/resource-types", json={"name": "Mine", "field_defs": [listed]})
    reference_not_found(response, "field_defs", 0, "resource_type_ids", 0)
    kind = create(b, "/resource-types", {"name": "Linked", "field_defs": [lead]})["id"]
    response = b.post("/v1/resources", json={"resource_type_id": kind, "name": "Mine", "fields": {"lead": a.resource}})
    reference_not_found(response, "fields", "lead")


@check("GET", "/resources/{resource_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/resources/{a.resource}"))


@check("PATCH", "/resources/{resource_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/resources/{a.resource}", json={"name": "Taken over"}))
    own = lab(b, "Globex")
    response = b.patch(f"/v1/resources/{own.resource}", json={"resource_type_id": a.resource_type})
    reference_not_found(response, "resource_type_id")
    reference_not_found(b.patch(f"/v1/resources/{own.resource}", json={"calendar_id": a.calendar}), "calendar_id")


@check("DELETE", "/resources/{resource_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/resources/{a.resource}"))


@check("POST", "/plugins/csv/resources/import")
def _(b: TestClient, a: Seed) -> None:
    route = "/v1/plugins/csv/resources/import"
    file = {"csv": "external_id,name\nshared-key,Mine\n", "match": "external_id"}
    not_found(b.post(route, json={**file, "resource_type_id": a.resource_type}))
    own = create(b, "/resource-types", {"name": "Globex member"})["id"]
    not_found(b.post(route, json={**file, "resource_type_id": own, "workspace_id": a.workspace}))
    made = b.post(route, json={**file, "resource_type_id": own}).json()  # acme's keys name nothing here
    assert [row["outcome"] for row in made["rows"]] == ["create"], made


@check("POST", "/resources/{resource_id}/anonymize")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/resources/{a.resource}/anonymize"))


@check("GET", "/workspaces/{workspace_id}/nodes")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/workspaces/{a.workspace}/nodes"))


@check("POST", "/workspaces/{workspace_id}/nodes")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/workspaces/{a.workspace}/nodes", json={"label": "Mine"}))
    own = create(b, "/workspaces", {"name": "Globex lab"})["id"]
    reference_not_found(b.post(f"/v1/workspaces/{own}/nodes", json={"resource_id": a.resource}), "resource_id")
    response = b.post(f"/v1/workspaces/{own}/nodes", json={"label": "Mine", "parent_id": a.group})
    reference_not_found(response, "parent_id")


@check("PATCH", "/nodes/{node_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/nodes/{a.group}", json={"label": "Taken over"}))
    own = create(b, "/workspaces", {"name": "Globex lab"})["id"]
    mine = create(b, f"/workspaces/{own}/nodes", {"label": "Mine"})["id"]
    reference_not_found(b.patch(f"/v1/nodes/{mine}", json={"parent_id": a.group}), "parent_id")


@check("DELETE", "/nodes/{node_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/nodes/{a.node}"))
    not_found(b.delete(f"/v1/nodes/{a.group}"))


@check("GET", "/booking-types")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get("/v1/booking-types", params={"workspace_id": a.workspace}))


@check("GET", "/workspaces/{workspace_id}/allowed-resources")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/workspaces/{a.workspace}/allowed-resources", params={"booking_type_id": a.booking_type}))
    own = lab(b, "Globex")  # another tenant's type is no type of its own workspace
    params = {"booking_type_id": a.booking_type}
    reference_not_found(b.get(f"/v1/workspaces/{own.workspace}/allowed-resources", params=params), "booking_type_id")


@check("POST", "/booking-types")
def _(b: TestClient, a: Seed) -> None:
    reference_not_found(b.post("/v1/booking-types", json={"workspace_id": a.workspace, "name": "Mine"}), "workspace_id")
    own = lab(b, "Globex")
    rules = [{"kind": "overlap", "booking_type_ids": [a.booking_type]}]
    response = b.post("/v1/booking-types", json={"workspace_id": own.workspace, "name": "Mine", "rules": rules})
    reference_not_found(response, "rules", 0, "booking_type_ids", 0)
    # the resource types it books and a rule's resources are the tenant's (M10 spec §3.6, §3.7)
    body = {"workspace_id": own.workspace, "name": "Mine", "resource_type_ids": [a.resource_type]}
    reference_not_found(b.post("/v1/booking-types", json=body), "resource_type_ids", 0)
    limited = [{"kind": "notice", "min": "PT1H", "resource_ids": [a.resource]}]
    response = b.post("/v1/booking-types", json={"workspace_id": own.workspace, "name": "Mine", "rules": limited})
    reference_not_found(response, "rules", 0, "resource_ids", 0)


@check("GET", "/booking-types/{booking_type_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/booking-types/{a.booking_type}"))


@check("PATCH", "/booking-types/{booking_type_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/booking-types/{a.booking_type}", json={"name": "Taken over"}))
    own = lab(b, "Globex")
    rules = [{"kind": "overlap", "booking_type_ids": [a.booking_type]}]
    response = b.patch(f"/v1/booking-types/{own.booking_type}", json={"rules": rules})
    reference_not_found(response, "rules", 0, "booking_type_ids", 0)
    response = b.patch(f"/v1/booking-types/{own.booking_type}", json={"resource_type_ids": [a.resource_type]})
    reference_not_found(response, "resource_type_ids", 0)
    limited = [{"kind": "notice", "min": "PT1H", "resource_ids": [a.resource]}]
    response = b.patch(f"/v1/booking-types/{own.booking_type}", json={"rules": limited})
    reference_not_found(response, "rules", 0, "resource_ids", 0)


@check("DELETE", "/booking-types/{booking_type_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/booking-types/{a.booking_type}"))


@check("POST", "/booking-types/{booking_type_id}/copy")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/booking-types/{a.pattern}/copy", json={"name": "Taken over"}))


def another_bobs(b: TestClient) -> tuple[str, str]:
    """A requested booking and a requested series in a third tenant, initech, for its own `bob`, the same id as
    globex's caller, so globex's `mine` and `approvable` would list them without the tenant filter. Initech's Bob does
    see them, so the checks can fail; acme is left as it is, as the suite checks."""
    with TestClient(b.app, headers={"X-User": "bob", "X-Tenant": "initech"}) as initech:
        ws = create(initech, "/workspaces", {"name": "Initech"})["id"]
        people = create(initech, "/resource-types", {"name": "Person"})["id"]
        row = create(initech, "/resources", {"resource_type_id": people, "name": "Bob", "user_id": "bob"})["id"]
        create(initech, f"/workspaces/{ws}/nodes", {"resource_id": row})
        leave = create(initech, "/booking-types", {"workspace_id": ws, "name": "Leave", "approval": "required"})
        on = {"booking_type_id": leave["id"], "resources": [{"resource_id": row}], "booked_for": "bob"}
        booking = create(initech, "/bookings", {**on, "start": at(13), "end": at(14)})["id"]
        series = create(initech, "/series", {**on, **SERIES, "start": at(15), "end": at(16)})["id"]
        window = {"from": at(0), "to": at(23)}
        assert booking in ids(initech.get("/v1/bookings", params={"mine": "true", **window}))
        assert booking in ids(initech.get("/v1/bookings", params={"approvable": "true"}))
        assert series in ids(initech.get("/v1/series", params={"mine": "true"}))
        assert series in ids(initech.get("/v1/series", params={"approvable": "true"}))
    return booking, series


@check("GET", "/bookings")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get("/v1/bookings", params={"workspace_id": a.workspace, "from": at(0), "to": at(23)}))
    not_found(b.get("/v1/bookings", params={"workspace_id": a.workspace, "external_id": "b-1"}))
    not_found(b.get("/v1/bookings", params={"workspace_id": a.workspace, "status": "confirmed"}))
    not_found(b.get("/v1/bookings", params={"workspace_id": a.workspace, "series_id": a.series}))
    included = {"workspace_id": a.workspace, "status": "confirmed", "include": "allowed,users"}
    not_found(b.get("/v1/bookings", params=included))
    own = lab(b, "Globex")
    assert ids(b.get("/v1/bookings", params={"workspace_id": own.workspace, "series_id": a.series})) == set()
    mine = book(b, own, at(9), at(10))
    page = call(b, "GET", "/bookings", status=200, params={**included, "workspace_id": own.workspace})
    assert (list(page["allowed"]), page["users"]) == ([mine["id"]], [{"id": "bob", "display_name": "Bob"}])
    # Across workspaces (M7 spec §3.5): only globex's, though another tenant's Bob, of the same id, has his own.
    another_bobs(b)
    window = {"from": at(0), "to": at(23)}
    assert ids(b.get("/v1/bookings", params={"mine": "true", **window})) == {mine["id"]}
    assert ids(b.get("/v1/bookings", params={"mine": "true", "status": "requested"})) == set()
    assert ids(b.get("/v1/bookings", params={"approvable": "true"})) == set()
    not_found(b.get("/v1/bookings", params={"workspace_id": a.workspace, "mine": "true", **window}))


@check("POST", "/bookings")
def _(b: TestClient, a: Seed) -> None:
    body = {"start": at(9), "end": at(10)}
    response = b.post(
        "/v1/bookings", json={**body, "booking_type_id": a.booking_type, "resources": [{"resource_id": a.resource}]}
    )
    assert error_items(response) == [
        ("reference.not_found", ["booking_type_id"]),
        ("reference.not_found", ["resources", 0, "resource_id"]),
    ]
    own = lab(b, "Globex")
    response = b.post(
        "/v1/bookings", json={**body, "booking_type_id": own.booking_type, "resources": [{"resource_id": a.resource}]}
    )
    reference_not_found(response, "resources", 0, "resource_id")
    create(b, "/bookings", {**body, "booking_type_id": own.booking_type, "resources": [{"resource_id": own.resource}]})


@check("GET", "/bookings/{booking_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/bookings/{a.booking}"))


@check("PATCH", "/bookings/{booking_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/bookings/{a.booking}", json={"end": at(11)}))
    not_found(b.patch(f"/v1/bookings/{a.booking}", json={"end": at(11)}, headers={"If-Match": '"1"'}))
    own = lab(b, "Globex")
    mine = create(
        b,
        "/bookings",
        {
            "booking_type_id": own.booking_type,
            "start": at(9),
            "end": at(10),
            "resources": [{"resource_id": own.resource}],
        },
    )["id"]
    response = b.patch(f"/v1/bookings/{mine}", json={"booking_type_id": a.booking_type})
    reference_not_found(response, "booking_type_id")
    response = b.patch(f"/v1/bookings/{mine}", json={"resources": [{"resource_id": a.resource}]})
    reference_not_found(response, "resources", 0, "resource_id")


@check("DELETE", "/bookings/{booking_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/bookings/{a.booking}"))


@check("GET", "/workspaces/{workspace_id}/bridge-days")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/workspaces/{a.workspace}/bridge-days", params={"resource": a.resource}))
    own = lab(b, "Globex")  # the other tenant's resource isn't in its tree
    not_found(b.get(f"/v1/workspaces/{own.workspace}/bridge-days", params={"resource": a.resource}))


@check("GET", "/workspaces/{workspace_id}/utilization")
def _(b: TestClient, a: Seed) -> None:
    window = {"from": at(0), "to": at(23)}
    not_found(b.get(f"/v1/workspaces/{a.workspace}/utilization", params=window))
    not_found(b.get(f"/v1/workspaces/{a.workspace}/utilization", params={**window, "step": "week", "week_start": 7}))
    own = lab(b, "Globex")  # its own read holds its own resource, with none of the other tenant's loads
    view = b.get(f"/v1/workspaces/{own.workspace}/utilization", params=window).json()
    assert [entry["resource_id"] for entry in view["resources"]] == [own.resource]
    assert [value["booked"] for value in view["resources"][0]["values"]] == [0]


@check("GET", "/availability/free")
def _(b: TestClient, a: Seed) -> None:
    window = {"from": at(0), "to": at(23), "length": "PT1H"}
    not_found(b.get("/v1/availability/free", params={**window, "workspace_id": a.workspace, "resource_id": a.resource}))
    own = lab(b, "Globex")  # the other tenant's resource isn't in its tree, and its type isn't the workspace's
    query = {**window, "workspace_id": own.workspace}
    assert error_items(b.get("/v1/availability/free", params={**query, "resource_id": a.resource})) == [
        ("value.invalid", ["resource_id", 0])
    ]
    assert error_items(
        b.get("/v1/availability/free", params={**query, "resource_id": own.resource, "booking_type_id": a.booking_type})
    ) == [("reference.not_found", ["booking_type_id"])]
    view = b.get("/v1/availability/free", params={**query, "resource_id": own.resource}).json()
    assert view["slots"] and view["refused"] == []  # acme's bookings on its own resource never touch globex's


@check("GET", "/workspaces/{workspace_id}/timeline")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/workspaces/{a.workspace}/timeline", params={"from": at(0), "to": at(23)}))
    not_found(b.get(f"/v1/workspaces/{a.workspace}/timeline", params={"from": at(0), "to": at(23), "locale": "de"}))
    every = {"from": at(0), "to": at(23), "include_inactive": "true"}  # M10 spec §3.15
    not_found(b.get(f"/v1/workspaces/{a.workspace}/timeline", params=every))
    own = lab(b, "Globex")  # its own read lists nothing of the other tenant's, `series_allowed` included
    view = b.get(f"/v1/workspaces/{own.workspace}/timeline", params={"from": at(0), "to": at(23)}).json()
    assert (view["bookings"], view["series_allowed"]) == ([], {})
    view = b.get(
        f"/v1/workspaces/{own.workspace}/timeline", params={**every, "from": at(0, day=27), "to": at(0, day=28)}
    ).json()
    assert {r["id"] for r in view["resources"]} == {own.resource} and view["bookings"] == []


@check("GET", "/calendars")
def _(b: TestClient, a: Seed) -> None:
    assert ids(b.get("/v1/calendars")) == set()
    assert ids(b.get("/v1/calendars", params={"external_id": "cal-1"})) == set()


@check("GET", "/holidays/countries")
def _(b: TestClient, a: Seed) -> None:
    assert {"code": "DE"} in call(b, "GET", "/holidays/countries", status=200)  # no tenant data: the same for all


@check("GET", "/holidays/countries/{code}")
def _(b: TestClient, a: Seed) -> None:
    assert call(b, "GET", "/holidays/countries/DE", status=200)["code"] == "DE"


@check("GET", "/event-types")
def _(b: TestClient, a: Seed) -> None:
    assert call(b, "GET", "/event-types", status=200)[0]["kind"] == "workspace"  # no tenant data: the same for all


@check("POST", "/templates/describe")
def _(b: TestClient, a: Seed) -> None:  # reads only the document it's given: nothing of either tenant
    assert (
        call(
            b,
            "POST",
            "/templates/describe",
            {"template": {"format": 1, "name": "T", "workspace": {"name": "W"}}},
            status=200,
        )["name"]
        == "T"
    )
    # A's resource type and resource named by id: the preview shows the document's names, never A's records.
    document = {
        "format": 1,
        "name": "T",
        "parameters": [{"key": "zone", "label": "Zone", "type": "text", "default": "UTC"}],
        "workspace": {"name": "W", "time_zone": {"$param": "zone"}},
        "resource_types": [{"ref": "t", "id": a.resource_type, "name": "Mine"}],
        "resources": [{"ref": "r", "id": a.resource, "type": {"$ref": "t"}, "name": "Mine too"}],
        "tree": [{"resource": {"$ref": "r"}}],
    }
    preview = call(
        b, "POST", "/templates/describe", {"template": document, "parameters": {"zone": "Asia/Tokyo"}}, status=200
    )["preview"]
    assert preview["workspace"]["time_zone"] == "Asia/Tokyo"
    assert [t["name"] for t in preview["resource_types"]] == ["Mine"]
    assert [n["resource"] for n in preview["tree"]] == ["Mine too"]
    problem(b.post("/v1/templates/describe", json={"template": "nowhere.pack"}), 422, "validation_failed")


@check("POST", "/calendars")
def _(b: TestClient, a: Seed) -> None:
    created = create(b, "/calendars", {"name": "Globex hours", "time_zone": "UTC", "external_id": "cal-1"})
    assert created["id"] != a.calendar  # external ids are unique per tenant only
    reference_not_found(b.post("/v1/calendars", json={"name": "Mine", "parent_id": a.calendar}), "parent_id")


@check("GET", "/calendars/{calendar_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/calendars/{a.calendar}"))


@check("PATCH", "/calendars/{calendar_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/calendars/{a.calendar}", json={"name": "Taken over"}))
    mine = create(b, "/calendars", {"name": "Mine", "time_zone": "UTC"})["id"]
    reference_not_found(b.patch(f"/v1/calendars/{mine}", json={"parent_id": a.calendar}), "parent_id")


@check("DELETE", "/calendars/{calendar_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/calendars/{a.calendar}"))


@check("GET", "/calendars/{calendar_id}/working-time")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/calendars/{a.calendar}/working-time", params={"from": at(0), "to": at(23)}))


@check("GET", "/blocked-periods")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get("/v1/blocked-periods", params={"workspace_id": a.workspace}))
    not_found(b.get("/v1/blocked-periods", params={"workspace_id": a.workspace, "external_id": "bp-1"}))
    not_found(b.get("/v1/blocked-periods", params={"workspace_id": a.workspace, "from": at(0), "to": at(23)}))


@check("POST", "/blocked-periods")
def _(b: TestClient, a: Seed) -> None:
    period = {"name": "Mine", "start": at(0, day=20), "end": at(0, day=22)}
    reference_not_found(b.post("/v1/blocked-periods", json={**period, "workspace_id": a.workspace}), "workspace_id")
    own = lab(b, "Globex")
    response = b.post(
        "/v1/blocked-periods",
        json={
            **period,
            "workspace_id": own.workspace,
            "booking_type_ids": [a.booking_type],
            "node_ids": [a.group, a.node],
        },
    )
    assert error_items(response) == [
        ("reference.not_found", ["booking_type_ids", 0]),
        ("reference.not_found", ["node_ids", 0]),
        ("reference.not_found", ["node_ids", 1]),
    ]
    assert create(b, "/blocked-periods", {**period, "workspace_id": own.workspace, "external_id": "bp-1"})


@check("GET", "/blocked-periods/{blocked_period_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/blocked-periods/{a.blocked_period}"))


@check("PATCH", "/blocked-periods/{blocked_period_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/blocked-periods/{a.blocked_period}", json={"name": "Taken over"}))
    own = lab(b, "Globex")
    mine = create(
        b,
        "/blocked-periods",
        {"workspace_id": own.workspace, "name": "Mine", "start": at(0, day=20), "end": at(0, day=22)},
    )["id"]
    reference_not_found(b.patch(f"/v1/blocked-periods/{mine}", json={"node_ids": [a.group]}), "node_ids", 0)
    response = b.patch(f"/v1/blocked-periods/{mine}", json={"booking_type_ids": [a.booking_type]})
    reference_not_found(response, "booking_type_ids", 0)


@check("DELETE", "/blocked-periods/{blocked_period_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/blocked-periods/{a.blocked_period}"))


@check("POST", "/bookings/{booking_id}/approve")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/bookings/{a.booking}/approve"))
    not_found(b.post(f"/v1/bookings/{a.booking}/approve", json={"comment": "Mine"}, headers={"If-Match": '"1"'}))


@check("POST", "/bookings/{booking_id}/check-out")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/bookings/{a.booking}/check-out"))
    not_found(b.post(f"/v1/bookings/{a.booking}/check-out", json={"comment": "Mine"}, headers={"If-Match": '"1"'}))


@check("POST", "/bookings/{booking_id}/return")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/bookings/{a.booking}/return", json={"release": True}))


@check("POST", "/bookings/{booking_id}/decline")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/bookings/{a.booking}/decline", json={"comment": "Mine"}))


@check("POST", "/bookings/{booking_id}/cancel")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/bookings/{a.booking}/cancel"))


@check("GET", "/bookings/{booking_id}/history")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/bookings/{a.booking}/history"))


@check("GET", "/series")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get("/v1/series", params={"workspace_id": a.workspace}))
    not_found(b.get("/v1/series", params={"workspace_id": a.workspace, "external_id": "s-1"}))
    own = lab(b, "Globex")
    assert ids(b.get("/v1/series", params={"workspace_id": own.workspace, "external_id": "s-1"})) == set()
    another_bobs(b)
    assert ids(b.get("/v1/series", params={"mine": "true"})) == set()
    assert ids(b.get("/v1/series", params={"approvable": "true"})) == set()
    not_found(b.get("/v1/series", params={"workspace_id": a.workspace, "approvable": "true"}))


@check("POST", "/series")
def _(b: TestClient, a: Seed) -> None:
    response = b.post(
        "/v1/series", json={**SERIES, "booking_type_id": a.booking_type, "resources": [{"resource_id": a.resource}]}
    )
    assert error_items(response) == [
        ("reference.not_found", ["booking_type_id"]),
        ("reference.not_found", ["resources", 0, "resource_id"]),
    ]
    dry = b.post(
        "/v1/series",
        params={"dry_run": "true"},
        json={**SERIES, "booking_type_id": a.booking_type, "resources": [{"resource_id": a.resource}]},
    )
    assert error_items(dry) == error_items(response)  # a dry run sees no more of tenant A than the write
    own = lab(b, "Globex")
    response = b.post(
        "/v1/series", json={**SERIES, "booking_type_id": own.booking_type, "resources": [{"resource_id": a.resource}]}
    )
    reference_not_found(response, "resources", 0, "resource_id")
    mine = {**SERIES, "booking_type_id": own.booking_type, "resources": [{"resource_id": own.resource}]}
    assert create(b, "/series", {**mine, "external_id": "s-1"})["id"] != a.series  # unique per tenant only


@check("GET", "/series/{series_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/series/{a.series}"))
    not_found(b.get(f"/v1/series/{a.series}", params={"include": "allowed"}))


@check("PATCH", "/series/{series_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/series/{a.series}", json={"description": "Taken over"}))
    not_found(b.patch(f"/v1/series/{a.series}", params={"dry_run": "true"}, json={"description": "Taken over"}))
    not_found(b.patch(f"/v1/series/{a.series}", json={"rule": "FREQ=DAILY;COUNT=3"}, headers={"If-Match": '"1"'}))
    own = lab(b, "Globex")
    mine = create(
        b, "/series", {**SERIES, "booking_type_id": own.booking_type, "resources": [{"resource_id": own.resource}]}
    )["id"]
    response = b.patch(f"/v1/series/{mine}", json={"resources": [{"resource_id": a.resource}]})
    reference_not_found(response, "resources", 0, "resource_id")


@check("DELETE", "/series/{series_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/series/{a.series}"))
    not_found(b.delete(f"/v1/series/{a.series}", headers={"If-Match": '"1"'}))


@check("POST", "/series/{series_id}/approve")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/series/{a.series}/approve"))
    not_found(b.post(f"/v1/series/{a.series}/approve", json={"comment": "Mine"}, headers={"If-Match": '"1"'}))


@check("POST", "/series/{series_id}/decline")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/series/{a.series}/decline", json={"comment": "Mine"}))


@check("POST", "/series/{series_id}/cancel")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/series/{a.series}/cancel"))


QUOTA = {"name": "Mine", "unit": "days", "per": "resource", "period": "year"}


def own_quota(b: TestClient) -> str:
    own = lab(b, "Globex")
    return create(b, "/quotas", {**QUOTA, "workspace_id": own.workspace, "booking_type_ids": [own.booking_type]})["id"]


@check("GET", "/quotas")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get("/v1/quotas", params={"workspace_id": a.workspace}))
    not_found(b.get("/v1/quotas", params={"workspace_id": a.workspace, "external_id": "q-1"}))


@check("POST", "/quotas")
def _(b: TestClient, a: Seed) -> None:
    response = b.post("/v1/quotas", json={**QUOTA, "workspace_id": a.workspace, "booking_type_ids": [a.booking_type]})
    reference_not_found(response, "workspace_id")
    own = lab(b, "Globex")
    response = b.post("/v1/quotas", json={**QUOTA, "workspace_id": own.workspace, "booking_type_ids": [a.booking_type]})
    reference_not_found(response, "booking_type_ids", 0)
    mine = {**QUOTA, "workspace_id": own.workspace, "booking_type_ids": [own.booking_type], "external_id": "q-1"}
    assert create(b, "/quotas", mine)["id"] != a.quota


@check("GET", "/quotas/{quota_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/quotas/{a.quota}"))


@check("PATCH", "/quotas/{quota_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/quotas/{a.quota}", json={"name": "Taken over"}))
    mine = own_quota(b)
    reference_not_found(
        b.patch(f"/v1/quotas/{mine}", json={"booking_type_ids": [a.booking_type]}), "booking_type_ids", 0
    )


@check("DELETE", "/quotas/{quota_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/quotas/{a.quota}"))


@check("GET", "/quotas/{quota_id}/balances")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/quotas/{a.quota}/balances"))
    reference_not_found(b.get(f"/v1/quotas/{own_quota(b)}/balances", params={"subject": a.resource}), "subject", 0)


@check("POST", "/quotas/{quota_id}/recompute")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/quotas/{a.quota}/recompute"))
    reference_not_found(b.post(f"/v1/quotas/{own_quota(b)}/recompute", json={"subject": a.resource}), "subject")


@check("POST", "/quotas/{quota_id}/copy")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/quotas/{a.pattern_quota}/copy", json={"booking_type_id": a.booking_type}))
    _, own = prototype_pair(b, lab(b, "Globex").workspace, "Globex pattern")
    reference_not_found(b.post(f"/v1/quotas/{own}/copy", json={"booking_type_id": a.booking_type}), "booking_type_id")


@check("POST", "/quotas/{quota_id}/carry-over")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/quotas/{a.quota}/carry-over", json={"force": True}))


@check("GET", "/quotas/{quota_id}/grants")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/quotas/{a.quota}/grants"))
    not_found(b.get(f"/v1/quotas/{a.quota}/grants", params={"subject": a.resource}))


@check("POST", "/quotas/{quota_id}/grants")
def _(b: TestClient, a: Seed) -> None:
    grant = {"subject": a.resource, "amount": 1, "valid_from": "2026-01-01"}
    not_found(b.post(f"/v1/quotas/{a.quota}/grants", json=grant))
    reference_not_found(b.post(f"/v1/quotas/{own_quota(b)}/grants", json=grant), "subject")


@check("GET", "/quota-grants/{grant_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/quota-grants/{a.grant}"))


@check("PATCH", "/quota-grants/{grant_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/quota-grants/{a.grant}", json={"amount": 99}))


@check("DELETE", "/quota-grants/{grant_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/quota-grants/{a.grant}"))


@check("GET", "/quotas/{quota_id}/allowances")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/quotas/{a.quota}/allowances"))


@check("POST", "/quotas/{quota_id}/allowances")
def _(b: TestClient, a: Seed) -> None:
    allowance = {"subject": a.resource, "amount": 1, "valid_from": "2027-01-01"}
    not_found(b.post(f"/v1/quotas/{a.quota}/allowances", json=allowance))
    reference_not_found(b.post(f"/v1/quotas/{own_quota(b)}/allowances", json=allowance), "subject")


@check("GET", "/quota-allowances/{allowance_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/quota-allowances/{a.allowance}"))


@check("PATCH", "/quota-allowances/{allowance_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/quota-allowances/{a.allowance}", json={"amount": 99}))


@check("DELETE", "/quota-allowances/{allowance_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/quota-allowances/{a.allowance}"))


@check("GET", "/roles/permissions")
def _(b: TestClient, a: Seed) -> None:
    response = b.get("/v1/roles/permissions")  # the role model, the same for every tenant: nothing of acme's
    assert response.status_code == 200
    assert [p["name"] for p in response.json()] == list(PERMISSIONS)


@check("GET", "/roles")
def _(b: TestClient, a: Seed) -> None:
    for params in ({}, {"external_id": "role-1"}, {"preset": "owner"}):
        assert ids(b.get("/v1/roles", params=params)) == set(), params


@check("POST", "/roles")
def _(b: TestClient, a: Seed) -> None:
    created = create(b, "/roles", {"name": "Acme planner", "external_id": "role-1"})  # unique per tenant only
    assert created["id"] != a.role


@check("POST", "/roles/presets")
def _(b: TestClient, a: Seed) -> None:
    made = {role["id"] for role in call(b, "POST", "/roles/presets", status=200)}  # acme's six don't count
    assert len(made) == 6
    assert ids(b.get("/v1/roles")) == made


@check("GET", "/roles/{role_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/roles/{a.role}"))


@check("PATCH", "/roles/{role_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/roles/{a.role}", json={"name": "Taken over"}))


@check("DELETE", "/roles/{role_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/roles/{a.role}"))


@check("GET", "/role-assignments")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get("/v1/role-assignments", params={"workspace_id": a.workspace}))
    for params in (
        {},
        {"tenant_wide": "true"},
        {"role_id": a.role},
        {"principal_kind": "user", "principal_id": "carol"},
    ):
        assert ids(b.get("/v1/role-assignments", params=params)) == set(), params


@check("POST", "/role-assignments")
def _(b: TestClient, a: Seed) -> None:
    response = b.post("/v1/role-assignments", json={"role_id": a.role, "principal": {"kind": "user", "id": "bob"}})
    reference_not_found(response, "role_id")
    own = create(b, "/roles", {"name": "Globex role"})["id"]
    everyone = {"role_id": own, "principal": {"kind": "everyone"}, "workspace_id": a.workspace}
    reference_not_found(b.post("/v1/role-assignments", json=everyone), "workspace_id")


@check("GET", "/role-assignments/{role_assignment_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/role-assignments/{a.assignment}"))


@check("DELETE", "/role-assignments/{role_assignment_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/role-assignments/{a.assignment}"))


@check("GET", "/approval-substitutes")
def _(b: TestClient, a: Seed) -> None:
    assert ids(b.get("/v1/approval-substitutes")) == set()  # Bob's of acme aren't globex's Bob's
    assert ids(b.get("/v1/approval-substitutes", params={"user": "alice"})) == set()
    assert ids(b.get("/v1/approval-substitutes", params={"workspace_id": a.workspace})) == set()


@check("POST", "/approval-substitutes")
def _(b: TestClient, a: Seed) -> None:
    away = {"substitute_id": "carol", "workspace_id": a.workspace, "start": "2026-12-01", "end": "2026-12-02"}
    reference_not_found(b.post("/v1/approval-substitutes", json=away), "workspace_id")


@check("DELETE", "/approval-substitutes/{approval_substitute_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/approval-substitutes/{a.substitute}"))  # though Bob is its substitute in acme


@check("GET", "/events")
def _(b: TestClient, a: Seed) -> None:
    acme = set(vars(a).values())
    response = b.get("/v1/events", params={"after": 0})
    assert response.status_code == 200, response.text
    assert {item["subject_id"] for item in response.json()["items"]} & acme == set()
    assert b.get("/v1/events").json()["last_seq"] == 0  # each tenant has its own log


@check("GET", "/workspaces/{workspace_id}/stream")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/workspaces/{a.workspace}/stream"))
    not_found(b.get(f"/v1/workspaces/{a.workspace}/stream", params={"after": 0}))


GLOBEX_HOOK = "https://hooks.example.com/globex"


@check("GET", "/webhooks")
def _(b: TestClient, a: Seed) -> None:
    for params in ({}, {"external_id": "wh-1"}):
        assert ids(b.get("/v1/webhooks", params=params)) == set(), params


@check("POST", "/webhooks")
def _(b: TestClient, a: Seed) -> None:
    created = create(b, "/webhooks", {"url": GLOBEX_HOOK, "external_id": "wh-1"})  # unique per tenant only
    assert created["id"] != a.webhook
    response = b.post("/v1/webhooks", json={"url": GLOBEX_HOOK, "workspace_ids": [a.workspace]})
    reference_not_found(response, "workspace_ids", 0)


@check("GET", "/webhooks/{webhook_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/webhooks/{a.webhook}"))


@check("PATCH", "/webhooks/{webhook_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/webhooks/{a.webhook}", json={"url": GLOBEX_HOOK}))
    own = create(b, "/webhooks", {"url": GLOBEX_HOOK})["id"]
    reference_not_found(b.patch(f"/v1/webhooks/{own}", json={"workspace_ids": [a.workspace]}), "workspace_ids", 0)


@check("DELETE", "/webhooks/{webhook_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/webhooks/{a.webhook}"))


@check("POST", "/webhooks/{webhook_id}/rotate-secret")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/webhooks/{a.webhook}/rotate-secret"))


@check("POST", "/webhooks/{webhook_id}/ping")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/webhooks/{a.webhook}/ping"))


@check("GET", "/webhooks/{webhook_id}/attempts")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/webhooks/{a.webhook}/attempts"))


# --- plugins (M4 spec §2.4) ------------------------------------------------------------------------------------------


@check("GET", "/plugins")
def _(b: TestClient, a: Seed) -> None:
    response = b.get("/v1/plugins")  # the server's plugins, the same for every tenant: nothing of acme's
    assert response.status_code == 200
    assert response.json() and all(p["builtin"] for p in response.json())


@check("GET", "/templates")
def _(b: TestClient, a: Seed) -> None:
    response = b.get("/v1/templates")  # the packs' templates belong to the server: the same for every tenant
    assert response.status_code == 200
    assert response.json() == b.get("/v1/templates", headers={"X-User": "alice", "X-Tenant": "acme"}).json()


@check("POST", "/templates/apply")
def _(b: TestClient, a: Seed) -> None:
    quota = {"name": "Hours", "booking_types": [{"$ref": "meeting"}], "unit": "hours", "per": "resource"}
    quota |= {"period": "month", "allowances": [{"subject": a.resource, "amount": 5, "valid_from": "2027-01-01"}]}
    document = {
        "format": 1,
        "name": "Taken",
        "workspace": {"name": "Globex's"},
        "resource_types": [{"ref": "device", "id": a.resource_type, "external_id": "rt-1", "name": "Device"}],
        "resources": [
            {"ref": "scope", "id": a.resource, "external_id": "r-1", "type": {"$ref": "device"}, "name": "S"}
        ],
        "booking_types": [{"ref": "meeting", "name": "Meeting"}],
        "quotas": [quota],
    }
    response = b.post("/v1/templates/apply", json={"template": document})
    reference_not_found(response, "template", "quotas", 0, "allowances", 0, "subject")
    del document["quotas"]
    applied = b.post("/v1/templates/apply", json={"template": document, "dry_run": True})
    assert applied.status_code == 200
    refs = applied.json()["refs"]  # acme's ids and external ids match nothing in globex: new records, none of acme's
    assert (refs["device"], refs["scope"]) != (a.resource_type, a.resource)
    assert "Acme" not in applied.text


@check("GET", "/templates/{template_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get("/v1/templates/demo.nothing"))  # no pack has it, in any tenant


@check("GET", "/workspaces/{workspace_id}/template")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/workspaces/{a.workspace}/template", params={"resources": "true"}))


@check("GET", "/plugins/csv/bookings")
def _(b: TestClient, a: Seed) -> None:
    window = {"from": "2026-12-01T00:00:00Z", "to": "2027-01-01T00:00:00Z"}
    not_found(b.get("/v1/plugins/csv/bookings", params={"workspace_id": a.workspace, **window}))


@check("POST", "/plugins/csv/bookings")
def _(b: TestClient, a: Seed) -> None:
    route = "/v1/plugins/csv/bookings"
    window = {"from": "2026-12-01T00:00:00Z", "to": "2027-01-01T00:00:00Z"}
    only = {"resource_ids": [a.resource]}
    not_found(b.post(route, params={"workspace_id": a.workspace, **window}, json=only))
    own = lab(b, "Globex")  # acme's resource names nothing in globex's file
    exported = b.post(route, params={"workspace_id": own.workspace, **window}, json=only)
    assert (exported.status_code, len(exported.text.splitlines())) == (200, 1), exported.text
    assert a.resource not in exported.text


@check("GET", "/plugins/csv/resources")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get("/v1/plugins/csv/resources", params={"workspace_id": a.workspace}))
    tenant = b.get("/v1/plugins/csv/resources", params={"headers": "keys"})  # globex's own: none
    assert (tenant.status_code, tenant.text.splitlines()[1:]) == (200, [])
    assert a.resource not in tenant.text


@check("GET", "/plugins/csv/balances")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get("/v1/plugins/csv/balances", params={"quota_id": a.quota}))


@check("GET", "/plugins/ics/feeds")
def _(b: TestClient, a: Seed) -> None:
    for params in ({}, {"all": "true"}):
        assert call(b, "GET", "/plugins/ics/feeds", status=200, params=params)["items"] == []


@check("POST", "/plugins/ics/feeds")
def _(b: TestClient, a: Seed) -> None:
    response = b.post("/v1/plugins/ics/feeds", json={"name": "Globex", "workspace_ids": [a.workspace]})
    reference_not_found(response, "workspace_ids", 0)


@check("GET", "/plugins/ics/feeds/{feed_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/plugins/ics/feeds/{a.feed}"))


@check("PATCH", "/plugins/ics/feeds/{feed_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.patch(f"/v1/plugins/ics/feeds/{a.feed}", json={"name": "Globex"}))


@check("DELETE", "/plugins/ics/feeds/{feed_id}")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.delete(f"/v1/plugins/ics/feeds/{a.feed}"))


@check("POST", "/plugins/ics/feeds/{feed_id}/rotate")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.post(f"/v1/plugins/ics/feeds/{a.feed}/rotate"))


def globex_feed(b: TestClient) -> str:
    """A feed of globex's that would hold most: of every workspace, every booking, in detail."""
    return call(b, "POST", "/plugins/ics/feeds", {"name": "Globex", "mine": False, "details": True}, status=201)["path"]


@check("GET", "/plugins/ics/f/{secret}.ics")
def _(b: TestClient, a: Seed) -> None:
    not_found(b.get(f"/v1/plugins/ics/f/{'A' * 43}.ics"))
    own = b.get(globex_feed(b))  # a feed's address reads its own tenant, whoever asks
    assert own.status_code == 200 and "BEGIN:VEVENT" not in own.text  # globex has no bookings


@check("HEAD", "/plugins/ics/f/{secret}.ics")
def _(b: TestClient, a: Seed) -> None:
    assert b.head(f"/v1/plugins/ics/f/{'A' * 43}.ics").status_code == 404
    own = b.head(globex_feed(b))
    assert own.status_code == 200 and int(own.headers["content-length"]) < 400  # a calendar without events


@check("GET", "/plugins/{name}/ui.js")
def _(b: TestClient, a: Seed) -> None:
    # The shared app has no plugin with a UI module: both tenants get 404. That every tenant gets the same module is
    # in test_plugin_ui.py.
    for name in ("ics", "csv", "nothing"):
        not_found(b.get(f"/v1/plugins/{name}/ui.js"))


@check("HEAD", "/plugins/{name}/ui.js")
def _(b: TestClient, a: Seed) -> None:
    for name in ("ics", "csv", "nothing"):
        assert b.head(f"/v1/plugins/{name}/ui.js").status_code == 404


# --- the tests --------------------------------------------------------------------------------------------------------


@pytest.fixture
def other(client: TestClient) -> Iterator[TestClient]:
    with TestClient(client.app, headers={"X-User": "bob", "X-Tenant": "globex"}) as c:
        yield c


def app_routes(app: object) -> set[tuple[str, str]]:
    assert isinstance(app, FastAPI)
    found: set[tuple[str, str]] = set()
    for context in iter_route_contexts(app.routes):  # included routers stay nested in FastAPI ≥ 0.16x
        route, path = context.original_route, context.path
        if isinstance(route, APIRoute) and path is not None and path.startswith("/v1/"):
            found.update((method, path) for method in route.methods or ())
    return found


def test_every_route_has_an_isolation_check(client: TestClient) -> None:
    routes = app_routes(client.app)
    assert routes - CHECKS.keys() == set(), "add a tenant-isolation check for these routes"
    assert CHECKS.keys() - routes == set(), "these checks name routes that don't exist"


@pytest.mark.parametrize("route", sorted(CHECKS), ids=lambda route: f"{route[0]} {route[1]}")
def test_another_tenant_cannot_see_or_change_anything(
    client: TestClient, other: TestClient, route: tuple[str, str]
) -> None:
    a = seed(client)
    before = snapshot(client, a)
    CHECKS[route](other, a)
    assert snapshot(client, a) == before
