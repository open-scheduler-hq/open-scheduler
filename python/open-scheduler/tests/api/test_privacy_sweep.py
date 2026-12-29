"""The privacy sweep (M3 spec §4): private values hold a marker, and no answer of any route
to a user who may not see them carries it: reads, write answers, 409 and 422 bodies, dry runs, a series' rejected
and skipped occurrences, balances and the timeline.

Alice may do anything; she fills the tenant. Frank administers the clinic's workspace and may book for anyone there,
but holds neither `booking.view_private` nor `booking.approve`; in the lab he may only view. The ready-made model,
`decide()`, answers his checks. Ann may approve in the clinic, but not see private values either: the approve and
decline probes ask as her too. Each route of the OpenAPI document has a probe in `PROBES`: the requests made there,
each with the status it must get, so that a probe can't pass by missing its target. A route without a probe fails
`test_every_route_has_a_probe`.

The private values: Bob's sick leave (a private type: its description, metadata, external id and fields); Zed's sick
leave on the locum's row, Zed being named only in private data, so that a leaked quota subject shows the marker too;
a private series; the private agenda of Bob's meeting, a public type, and the comment Alice approved it with; the
private topic of Bob's training in the lab; the lab's private checkup on Bob; the private note on Bob's row; a grant
to Zed. Numbers can't hold the marker: the probes check that balances, `usage` and quota findings leave out the
subjects Frank may not see.

A second marker, `whsec_`, starts every webhook secret: no answer holds it but the answers to creating a webhook and
rotating its secret (M3 spec §7.4, §10). Tess administers the tenant without `booking.view_private`: the webhook
probes ask as her too, since Frank may not reach webhooks at all.

Webhooks are readers too (M3 spec §7.4): before anything else, the seed points two at a local receiver, one without
`include_private`, whose deliveries must never carry the marker, and one with it, which shows the marker is there to
leak. Each probe's deliveries are checked after it; the seed's, which are the same for every probe, once. The seed's
own webhook goes to a host that never resolves, so no test reaches the network.
"""

import json
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import delete

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.api.routing import STATE_KEY
from open_scheduler.data_out.ics_plugin import IcsPlugin
from open_scheduler.files import LocalFiles
from open_scheduler.hooks import AuthCheck
from open_scheduler.ids import uuid7
from open_scheduler.permissions import PERMISSIONS, decide
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job, WebhookAttempt

from ..pictures import png
from ..service.receivers import Receiver, Resolver
from .build import at, call, create
from .conftest import HeaderHooks

MARKER = "s3cr3t"
SECRET = "whsec_"  # how every webhook secret starts
HOOK = "https://hooks.example.com/clinic"
NOW = datetime(2026, 12, 1, tzinfo=UTC)  # the server's time: before the seed's bookings, so feeds hold them all
ZED = f"zed-{MARKER}"  # a user only private data names
CLINIC_ADMIN = ["workspace.view", "workspace.admin", "booking.book_own", "booking.book_any"]
AUDITOR = ["tenant.admin", "workspace.view"]  # Tess's, tenant-wide: she reads the event log
WINDOW = {"from": at(0, day=1), "to": at(0, day=31)}
TIMELINE = {"from": at(0), "to": at(0, day=17)}
DRY_RUN = {"dry_run": "true"}
BLOCK_KEYS = {"id", "resources", "start", "end", "label"}
QUOTA_KEPT = {"quota_id", "name", "period_start", "period_end"}


def text(key: str, *, private: bool = False) -> dict[str, Any]:
    return {"key": key, "label": key.title(), "type": "text", "private": private}


@dataclass(frozen=True)
class Seed:
    clinic: str
    lab: str
    person: str
    bob: str
    locum: str
    group: str
    calendar: str
    sick: str
    meeting: str
    standby: str
    bobs_sick: str
    zeds_sick: str
    meeting_booking: str
    private_series: str
    public_series: str
    requests: list[str]  # the public series' two days, waiting for approval
    sick_days: str
    zeds_grant: str
    zeds_allowance: str
    blocked_period: str
    role: str
    assignment: str
    webhook: str  # Alice's, with private data, reaching every workspace
    public_hook: str  # to the receiver's `/public`, without private data
    private_hook: str  # to the receiver's `/private`, with private data
    feed: str  # Alice's calendar feed, in detail, of every workspace


def booking(kind: str, resource: str, start: str, end: str, **extra: Any) -> dict[str, Any]:
    return {"booking_type_id": kind, "start": start, "end": end, "resources": [{"resource_id": resource}], **extra}


def seed(alice: TestClient, inbox: str) -> Seed:
    """The tenant, after two webhooks to the receiver at `inbox`, which get every event of it."""
    public_hook = create(alice, "/webhooks", {"url": f"{inbox}/public"})["id"]
    private_hook = create(alice, "/webhooks", {"url": f"{inbox}/private", "include_private": True})["id"]
    calendar = create(alice, "/calendars", {"name": "Hours", "time_zone": "Europe/Berlin"})["id"]
    clinic = create(alice, "/workspaces", {"name": "Clinic"})["id"]
    lab = create(alice, "/workspaces", {"name": "Lab"})["id"]
    person = create(
        alice, "/resource-types", {"name": "Person", "field_defs": [text("team"), text("note", private=True)]}
    )
    bob = create(
        alice,
        "/resources",
        {"resource_type_id": person["id"], "name": "Bob", "user_id": "bob", "fields": {"team": "A", "note": MARKER}},
    )["id"]
    locum = create(alice, "/resources", {"resource_type_id": person["id"], "name": "Locum", "fields": {"team": "B"}})
    group = create(alice, f"/workspaces/{clinic}/nodes", {"label": "Team"})["id"]
    for workspace, row in ((clinic, bob), (clinic, locum["id"]), (lab, bob)):
        create(alice, f"/workspaces/{workspace}/nodes", {"resource_id": row})

    def kind(workspace: str, name: str, **fields: Any) -> str:
        return create(alice, "/booking-types", {"workspace_id": workspace, "name": name, **fields})["id"]

    absent = {"privacy": "private", "private_label": "Absent", "blocks": "everywhere", "on_conflict": "warn"}
    sick = kind(clinic, "Sick leave", **absent, field_defs=[text("note")])
    meeting = kind(clinic, "Meeting", approval="required", field_defs=[text("agenda", private=True), text("room")])
    overlap = {"kind": "overlap", "booking_type_ids": [sick], "on_violation": "warn"}
    standby = kind(clinic, "Standby", on_conflict="warn", rules=[overlap])
    training = kind(lab, "Training", blocks="everywhere", field_defs=[text("topic", private=True)])
    checkup = kind(lab, "Checkup", privacy="private", blocks="everywhere")

    def quota(name: str, allowance: float, on_exceed: str) -> str:
        counts = {"booking_type_ids": [sick], "unit": "days", "per": "user", "period": "year"}
        body = {"workspace_id": clinic, "name": name, **counts, "allowance": allowance, "on_exceed": on_exceed}
        return create(alice, "/quotas", body)["id"]

    sick_days = quota("Sick days", 10, "reject")
    quota("Sick days to talk about", 0.5, "warn")
    private = {"description": MARKER, "metadata": {"why": MARKER}, "fields": {"note": MARKER}}
    bobs_sick = create(alice, "/bookings", booking(sick, bob, at(8), at(12), external_id=f"{MARKER}-1", **private))
    zeds_sick = create(alice, "/bookings", booking(sick, locum["id"], at(9), at(10), booked_for=ZED, **private))
    agenda = {"agenda": MARKER, "room": "R1"}
    meeting_booking = create(alice, "/bookings", booking(meeting, bob, at(13), at(14), fields=agenda))["id"]
    call(alice, "POST", f"/bookings/{meeting_booking}/approve", {"comment": MARKER}, status=200)
    create(alice, "/bookings", booking(training, bob, at(15), at(16), fields={"topic": MARKER}))
    create(alice, "/bookings", booking(checkup, bob, at(17), at(18), description=MARKER))
    daily = {"rule": "FREQ=DAILY;COUNT=2"}
    template = booking(sick, locum["id"], at(9, day=15), at(10, day=15), booked_for=ZED, **daily, **private)
    private_series = create(alice, "/series", {**template, "external_id": f"{MARKER}-2"})["id"]
    public_series = create(
        alice, "/series", booking(meeting, bob, at(11, day=15), at(12, day=15), fields=agenda, **daily)
    )["id"]
    days = {"workspace_id": clinic, "series_id": public_series, **WINDOW}
    requests = [item["id"] for item in call(alice, "GET", "/bookings", status=200, params=days)["items"]]
    grant = {"subject": ZED, "amount": 2, "valid_from": "2026-01-01", "note": MARKER, "external_id": f"{MARKER}-3"}
    zeds_grant = create(alice, f"/quotas/{sick_days}/grants", {**grant, "metadata": {"why": MARKER}})["id"]
    allowance = {"subject": ZED, "amount": 12, "valid_from": "2026-01-01"}
    zeds_allowance = create(alice, f"/quotas/{sick_days}/allowances", allowance)["id"]
    blocked_period = create(
        alice,
        "/blocked-periods",
        {"workspace_id": clinic, "name": "Closing", "start": at(0, day=24), "end": at(0, day=26)},
    )["id"]
    presets = {role["preset"]: role["id"] for role in call(alice, "POST", "/roles/presets", status=200)}
    role = create(alice, "/roles", {"name": "Clinic admin", "permissions": CLINIC_ADMIN})["id"]
    auditor = create(alice, "/roles", {"name": "Auditor", "permissions": AUDITOR})["id"]
    for user, role_id, workspace in (
        ("frank", role, clinic),
        ("frank", presets["viewer"], lab),
        ("ann", presets["approver"], clinic),
        ("tess", auditor, None),
    ):
        principal = {"kind": "user", "id": user}
        create(alice, "/role-assignments", {"role_id": role_id, "principal": principal, "workspace_id": workspace})
    assignment = create(
        alice,
        "/role-assignments",
        {"role_id": presets["viewer"], "principal": {"kind": "user", "id": "gina"}, "workspace_id": clinic},
    )["id"]
    webhook = create(alice, "/webhooks", {"url": HOOK, "include_private": True})
    assert webhook["secret"].startswith(SECRET)  # what the second marker looks for
    feed = create(alice, "/plugins/ics/feeds", {"name": "Alice's", "details": True})["id"]
    return Seed(
        clinic=clinic,
        lab=lab,
        person=person["id"],
        bob=bob,
        locum=locum["id"],
        group=group,
        calendar=calendar,
        sick=sick,
        meeting=meeting,
        standby=standby,
        bobs_sick=bobs_sick["id"],
        zeds_sick=zeds_sick["id"],
        meeting_booking=meeting_booking,
        private_series=private_series,
        public_series=public_series,
        requests=requests,
        sick_days=sick_days,
        zeds_grant=zeds_grant,
        zeds_allowance=zeds_allowance,
        blocked_period=blocked_period,
        role=role,
        assignment=assignment,
        webhook=webhook["id"],
        public_hook=public_hook,
        private_hook=private_hook,
        feed=feed,
    )


class Decided(HeaderHooks):
    """Alice may do anything; everyone else gets what `decide()` answers from their role assignments."""

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return check.user.id == "alice" or decide(check)


@pytest.fixture
def hooks() -> HeaderHooks:
    return Decided()


@pytest.fixture
def client(db: Database, hooks: HeaderHooks, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[TestClient]:
    """The API, delivering to this machine (the receiver); the host of the seed's own webhook never resolves. Its
    calendar feeds may include private data, the most a server lets them hold (M4 spec §12.7)."""
    Resolver(monkeypatch, {"hooks.example.com": []})
    app = create_app(
        db,
        hooks,
        plugins=[IcsPlugin(allow_private=True)],
        clock=lambda: NOW,
        load_entry_points=False,
        run_jobs=False,
        webhooks_allow_private_networks=True,
        files=LocalFiles(tmp_path / "files"),
    )
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


@pytest.fixture
def receiver() -> Iterator[Receiver]:
    found = Receiver()
    yield found
    found.close()


def deliver(client: TestClient) -> None:
    """Run the deliveries that are due."""
    assert isinstance(client.app, FastAPI)
    scheduler_of(client.app).run_due_jobs()


def drop_deliveries(client: TestClient) -> None:
    """Forget the deliveries queued so far."""
    assert isinstance(client.app, FastAPI)
    with scheduler_of(client.app).db.session("any") as session:
        session.execute(delete(Job))
        session.commit()


def sent(receiver: Receiver, path: str) -> list[str]:
    """The bodies the receiver got at `path`, checking that no delivery holds a webhook secret."""
    assert not any(SECRET.encode() in got.body for got in receiver.received)
    return [got.body.decode() for got in receiver.received if got.path == path]


@pytest.fixture
def frank(client: TestClient) -> Iterator[TestClient]:
    with TestClient(client.app, headers={"X-User": "frank"}) as c:
        yield c


def approver(frank: TestClient) -> TestClient:
    """Ann, who may approve in the clinic."""
    return TestClient(frank.app, headers={"X-User": "ann"})


def ask(
    frank: TestClient,
    method: str,
    path: str,
    body: Any = None,
    *,
    status: int,
    params: dict[str, Any] | None = None,
    secret: bool = False,
) -> Any:
    """Frank's (or Ann's, or Tess's) request: it must get `status`, and its answer must not carry the marker. It holds
    a webhook secret if and only if `secret` (creating a webhook, rotating its secret)."""
    response = frank.request(method, f"/v1{path}", json=body, params=params)
    assert response.status_code == status, response.text
    assert MARKER not in response.text, f"{method} {path} answers a private value: {response.text}"
    assert MARKER not in str(response.headers), f"{method} {path} answers a private value in a header"
    assert (SECRET in response.text) is secret, f"{method} {path}: a webhook secret where none belongs, or none"
    assert SECRET not in str(response.headers), f"{method} {path} answers a webhook secret in a header"
    if not response.content:
        return None
    return response.json() if "json" in response.headers["content-type"] else response.text


def viewer(frank: TestClient) -> TestClient:
    """Gina, who views the clinic and approves nothing."""
    return TestClient(frank.app, headers={"X-User": "gina"})


def auditor(frank: TestClient) -> TestClient:
    """Tess, who administers the tenant without `booking.view_private`."""
    return TestClient(frank.app, headers={"X-User": "tess"})


def ids(page: dict[str, Any]) -> list[str]:
    return [item["id"] for item in page["items"]]


def shown_quota_findings(items: list[dict[str, Any]]) -> None:
    """Quota findings about a subject Frank may not see keep only the quota and the period."""
    for item in items:
        if item["code"] == "quota.exceeded":
            assert item["params"].keys() == QUOTA_KEPT, item


Probe = Callable[[TestClient, Seed], None]
PROBES: dict[tuple[str, str], Probe] = {}


def probe(method: str, path: str) -> Callable[[Probe], Probe]:
    def register(function: Probe) -> Probe:
        PROBES[(method, f"/v1{path}")] = function
        return function

    return register


# --- workspaces and their trees --------------------------------------------------------------------------------


@probe("GET", "/workspaces")
def _(frank: TestClient, s: Seed) -> None:
    assert sorted(ids(ask(frank, "GET", "/workspaces", status=200))) == sorted([s.clinic, s.lab])
    page = ask(frank, "GET", "/workspaces?include=actions", status=200)
    assert sorted(page["actions"]) == sorted([s.clinic, s.lab])


@probe("GET", "/me")
def _(frank: TestClient, s: Seed) -> None:
    assert ask(frank, "GET", "/me", status=200)["user"]["id"] == "frank"  # only who they are


def readers(frank: TestClient, s: Seed) -> list[TestClient]:
    """Frank, and Ann, who is told of the clinic's requests: Alice asks for a meeting with a private agenda for Bob,
    then for Bob's sick leave, of which Ann is told nothing; Frank books a meeting for Bob, whom Alice approves with a
    comment, and Frank is told."""
    alice = TestClient(frank.app, headers={"X-User": "alice"})
    agenda = {"agenda": MARKER, "room": "1"}
    call(alice, "POST", "/bookings", booking(s.meeting, s.bob, at(8, day=20), at(9, day=20), booked_for="bob",
         fields=agenda), status=201)  # fmt: skip
    made = ask(frank, "POST", "/bookings", booking(s.meeting, s.locum, at(10, day=20), at(11, day=20),
               booked_for="bob"), status=201)  # fmt: skip
    call(alice, "POST", f"/bookings/{made['id']}/approve", {"comment": "fine"}, status=200)
    deliver(frank)  # makes the notices
    return [frank, approver(frank)]


@probe("GET", "/notices")
def _(frank: TestClient, s: Seed) -> None:
    told = 0
    for reader in readers(frank, s):
        for locale in ("en", "de"):
            told += len(ask(reader, "GET", "/notices", status=200, params={"limit": 100, "locale": locale})["items"])
    assert told > 0  # so the probe reaches what it looks for


@probe("GET", "/notices/count")
def _(frank: TestClient, s: Seed) -> None:
    assert sum(ask(reader, "GET", "/notices/count", status=200)["unread"] for reader in readers(frank, s)) > 0


@probe("POST", "/notices/read")
def _(frank: TestClient, s: Seed) -> None:
    for reader in readers(frank, s):
        ask(reader, "POST", "/notices/read", {"ids": [str(uuid.uuid4())]}, status=204)
        ask(reader, "POST", "/notices/read", {"all": True}, status=204)


@probe("POST", "/schedules/{name}/run")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", "/schedules/nothing.here/run", status=403)  # whether a name exists isn't told
    ask(frank, "POST", "/schedules/quotas.carry_over/run", status=403)
    ask(auditor(frank), "POST", "/schedules/nothing.here/run", status=404)


@probe("DELETE", "/users")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", "/users?id=bob", status=403)  # tenant admins only
    ask(auditor(frank), "DELETE", "/users?id=bob", status=404)  # the sweep's hooks forget nobody


@probe("POST", "/files")
def _(frank: TestClient, s: Seed) -> None:
    answer = frank.post("/v1/files", content=png(), headers={"Content-Type": "image/png"})
    assert (answer.status_code, answer.json()["code"]) == (403, "forbidden")  # only an admin uploads


@probe("GET", "/files/{file_id}")
def _(frank: TestClient, s: Seed) -> None:
    """A picture is as readable as the resource that shows it, by every member of the tenant (M8 spec §6.1); an
    unknown id is a 404, the same as another tenant's."""
    alice = TestClient(frank.app, headers={"X-User": "alice"})
    made = alice.post("/v1/files", content=png(), headers={"Content-Type": "image/png"})
    assert made.status_code == 201, made.text
    assert frank.get(f"/v1/files/{made.json()['id']}").content == png()
    assert frank.get(f"/v1/files/{uuid.uuid4()}").status_code == 404


@probe("GET", "/principals")
def _(frank: TestClient, s: Seed) -> None:
    # the sweep's hooks find nobody (no `PrincipalSearch`): only names would go out, never private values
    ask(frank, "GET", "/principals?query=ze", status=501)
    ask(frank, "GET", "/principals?principal=user:zed", status=501)


@probe("POST", "/workspaces")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", "/workspaces", {"name": "Mine"}, status=403)


@probe("GET", "/workspaces/{workspace_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/workspaces/{s.clinic}", status=200)


@probe("PATCH", "/workspaces/{workspace_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/workspaces/{s.clinic}", {"name": "Surgery"}, status=200)


@probe("DELETE", "/workspaces/{workspace_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/workspaces/{s.clinic}", status=204)


@probe("GET", "/workspaces/{workspace_id}/nodes")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/workspaces/{s.clinic}/nodes", status=200)


@probe("POST", "/workspaces/{workspace_id}/nodes")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/workspaces/{s.clinic}/nodes", {"label": "Night shift"}, status=201)


@probe("PATCH", "/nodes/{node_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/nodes/{s.group}", {"label": "Day shift"}, status=200)


@probe("DELETE", "/nodes/{node_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/nodes/{s.group}", status=204)


@probe("GET", "/workspaces/{workspace_id}/bridge-days")
def _(frank: TestClient, s: Seed) -> None:
    found = ask(frank, "GET", f"/workspaces/{s.clinic}/bridge-days", status=200, params={"resource": s.bob})
    for item in found["items"]:  # a fact about the calendar: nothing booked shows
        assert item.keys() == {"take", "off", "holidays"}


@probe("GET", "/availability/free")
def _(frank: TestClient, s: Seed) -> None:
    query = {**TIMELINE, "workspace_id": s.clinic, "resource_id": [s.bob, s.locum], "length": "PT1H"}
    found = ask(frank, "GET", "/availability/free", status=200, params=query)
    assert found.keys() == {"slots", "cut", "refused"}  # only times: no booking, type or reason (M9 spec §5.1)
    for slot in found["slots"]:
        assert slot.keys() == {"start", "end", "resources"}
    ask(frank, "GET", "/availability/free", status=200, params={**query, "booking_type_id": s.sick})


@probe("GET", "/workspaces/{workspace_id}/utilization")
def _(frank: TestClient, s: Seed) -> None:
    found = ask(frank, "GET", f"/workspaces/{s.clinic}/utilization", status=200, params=TIMELINE)
    assert found.keys() == {"step", "time_zone", "buckets", "resources"}
    for entry in found["resources"]:
        assert entry.keys() == {"resource_id", "capacity", "capacity_unit", "capacity_unit_texts", "values"}
        for value in entry["values"]:
            # `tentative` counts only this workspace's non-private bookings.
            assert value.keys() == {"state", "present", "available", "booked", "ratio", "peak", "tentative"}
    assert any(value["state"] != "off" for entry in found["resources"] for value in entry["values"])
    # The lab has no shared bookings of its own: the clinic's load on Bob, his sick leave and his meeting alike, is
    # time away there, so it doesn't tell an absence from an allocation.
    lab = ask(frank, "GET", f"/workspaces/{s.lab}/utilization", status=200, params=TIMELINE)
    [bob] = [entry["values"] for entry in lab["resources"] if entry["resource_id"] == s.bob]
    assert all(value["booked"] == 0 for value in bob)
    assert bob[0]["present"] == 17  # 14 December: a day less the clinic's 5 hours on him and the lab's own 2


@probe("GET", "/workspaces/{workspace_id}/timeline")
def _(frank: TestClient, s: Seed) -> None:
    timeline = ask(frank, "GET", f"/workspaces/{s.clinic}/timeline", status=200, params=TIMELINE)
    assert s.meeting_booking in [b["id"] for b in timeline["bookings"]]
    assert len(timeline["private_bookings"]) == 4  # Bob's and Zed's sick leave, the private series' two days
    for block in timeline["private_bookings"]:
        assert block.keys() == BLOCK_KEYS, block
    assert [b["fields"] for b in timeline["others"]] == [{}]  # the training, without its topic
    assert timeline["busy"] != []  # the checkup
    assert set(timeline["allowed"]) == {b["id"] for b in timeline["bookings"]}
    people = {id for b in timeline["bookings"] for id in (b["created_by"], b["booked_for"]) if id is not None}
    assert {user["id"] for user in timeline["users"]} <= people


# --- resource types, resources and calendars: tenant-wide, Frank only reads -------------------------------------


@probe("GET", "/resource-types")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/resource-types", status=200)


@probe("POST", "/resource-types")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", "/resource-types", {"name": "Device"}, status=403)


@probe("GET", "/resource-types/{resource_type_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/resource-types/{s.person}", status=200)


@probe("PATCH", "/resource-types/{resource_type_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/resource-types/{s.person}", {"field_defs": [text("team"), text("note")]}, status=403)


@probe("DELETE", "/resource-types/{resource_type_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/resource-types/{s.person}", status=403)


@probe("GET", "/resources")
def _(frank: TestClient, s: Seed) -> None:
    for params in ({}, {"user_id": "bob"}, {"resource_type_id": s.person}):
        page = ask(frank, "GET", "/resources", status=200, params=params)
        assert s.bob in ids(page), params


@probe("POST", "/resources")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", "/resources", {"resource_type_id": s.person, "name": "Dora"}, status=403)


@probe("GET", "/resources/{resource_id}")
def _(frank: TestClient, s: Seed) -> None:
    assert ask(frank, "GET", f"/resources/{s.bob}", status=200)["fields"] == {"team": "A"}


@probe("PATCH", "/resources/{resource_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/resources/{s.bob}", {"name": "Robert"}, status=403)


@probe("DELETE", "/resources/{resource_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/resources/{s.bob}", status=403)


@probe("POST", "/resources/{resource_id}/anonymize")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/resources/{s.bob}/anonymize", status=403)


@probe("GET", "/calendars")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/calendars", status=200)


@probe("GET", "/event-types")
def _(frank: TestClient, s: Seed) -> None:
    """The library's vocabulary, the same for every tenant."""
    kinds = ask(frank, "GET", "/event-types", status=200)
    assert all(set(kind) == {"kind", "actions"} for kind in kinds)


@probe("GET", "/holidays/countries")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/holidays/countries", status=200)


@probe("GET", "/holidays/countries/{code}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/holidays/countries/DE", status=200)
    ask(frank, "GET", "/holidays/countries/XX", status=404)


@probe("POST", "/calendars")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", "/calendars", {"name": "Mine", "time_zone": "Europe/Berlin"}, status=403)


@probe("GET", "/calendars/{calendar_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/calendars/{s.calendar}", status=200)


@probe("PATCH", "/calendars/{calendar_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/calendars/{s.calendar}", {"name": "Mine"}, status=403)


@probe("DELETE", "/calendars/{calendar_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/calendars/{s.calendar}", status=403)


@probe("GET", "/calendars/{calendar_id}/working-time")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/calendars/{s.calendar}/working-time", status=200, params=TIMELINE)


# --- booking types and blocked periods: the clinic's settings, which Frank administers --------------------------


@probe("GET", "/booking-types")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/booking-types", status=200, params={"workspace_id": s.clinic})


@probe("GET", "/workspaces/{workspace_id}/allowed-resources")
def _(frank: TestClient, s: Seed) -> None:
    # resource ids only, and only the tree's; the sick type has no `allowed_users` rule (M8 spec §2.5)
    params = {"booking_type_id": s.sick}
    assert ask(frank, "GET", f"/workspaces/{s.clinic}/allowed-resources", status=200, params=params) == {"refused": []}


@probe("POST", "/booking-types")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", "/booking-types", {"workspace_id": s.clinic, "name": "Call"}, status=201)


@probe("GET", "/booking-types/{booking_type_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/booking-types/{s.sick}", status=200)


@probe("PATCH", "/booking-types/{booking_type_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/booking-types/{s.sick}", {"privacy": "public"}, status=403)
    published = {"field_defs": [text("agenda"), text("room")]}
    ask(frank, "PATCH", f"/booking-types/{s.meeting}", published, status=403)
    ask(frank, "PATCH", f"/booking-types/{s.sick}", {"private_label": "Away"}, status=200)


@probe("POST", "/booking-types/{booking_type_id}/copy")
def _(frank: TestClient, s: Seed) -> None:
    copied = ask(frank, "POST", f"/booking-types/{s.sick}/copy", {"name": "Sick copy"}, status=201)
    assert copied["privacy"] == "private"  # a copy shows no more than the original (M10 spec §3.6)


@probe("DELETE", "/booking-types/{booking_type_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/booking-types/{s.sick}", status=403)  # the quotas would count no private type
    ask(frank, "DELETE", f"/booking-types/{s.meeting}", status=409)  # bookings still use it


@probe("GET", "/blocked-periods")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/blocked-periods", status=200, params={"workspace_id": s.clinic})


@probe("POST", "/blocked-periods")
def _(frank: TestClient, s: Seed) -> None:
    body = {"workspace_id": s.clinic, "name": "Training day", "start": at(0, day=8), "end": at(0, day=9)}
    ask(frank, "POST", "/blocked-periods", body, status=201)


@probe("GET", "/blocked-periods/{blocked_period_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/blocked-periods/{s.blocked_period}", status=200)


@probe("PATCH", "/blocked-periods/{blocked_period_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/blocked-periods/{s.blocked_period}", {"name": "Holidays"}, status=200)


@probe("DELETE", "/blocked-periods/{blocked_period_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/blocked-periods/{s.blocked_period}", status=204)


# --- bookings ----------------------------------------------------------------------------------------------------


@probe("GET", "/bookings")
def _(frank: TestClient, s: Seed) -> None:
    clinic = ask(frank, "GET", "/bookings", status=200, params={"workspace_id": s.clinic, **WINDOW})
    assert s.meeting_booking in ids(clinic)
    # The names and what Frank may do cover the bookings he sees, and nobody only private data names (Zed).
    named = ask(
        frank, "GET", "/bookings", status=200, params={"workspace_id": s.clinic, **WINDOW, "include": "allowed,users"}
    )
    assert set(named["allowed"]) == set(ids(named))
    assert ZED not in {user["id"] for user in named["users"]}
    assert {s.bobs_sick, s.zeds_sick}.isdisjoint(ids(clinic))
    assert ask(frank, "GET", "/bookings", status=200, params={"workspace_id": s.lab, **WINDOW})["items"] != []
    in_series = {"workspace_id": s.clinic, "series_id": s.private_series, **WINDOW}
    assert ask(frank, "GET", "/bookings", status=200, params=in_series)["items"] == []
    # Across workspaces (M7 spec §3.5): each booking as Frank, or Ann, may see it.
    mine = ask(frank, "GET", "/bookings", status=200, params={"mine": "true", **WINDOW, "include": "allowed,users"})
    assert {s.bobs_sick, s.zeds_sick}.isdisjoint(ids(mine))
    # Frank's `workspace.admin` approves any stage, but never what he can't see.
    for reader in (frank, approver(frank)):
        approvable = ask(
            reader, "GET", "/bookings", status=200, params={"approvable": "true", "include": "allowed,users"}
        )
        assert {s.bobs_sick, s.zeds_sick}.isdisjoint(ids(approvable))
        assert set(s.requests) <= set(ids(approvable))  # their private agenda left out (`ask`'s marker check)


@probe("POST", "/bookings")
def _(frank: TestClient, s: Seed) -> None:
    refused = ask(frank, "POST", "/bookings", booking(s.meeting, s.bob, at(7), at(19)), status=409)
    counted = [(c["private"], c["other_workspaces"]) for c in refused["conflicts"]]
    assert (sum(p for p, _ in counted), sum(o for _, o in counted)) == (1, 1)  # the sick leave; the checkup
    warned = ask(frank, "POST", "/bookings", booking(s.standby, s.bob, at(8), at(12)), status=201)  # both types warn
    over, overlap = warned["warnings"]  # the over-capacity warning names no bookings; the overlap rule counts them
    assert (over["code"], overlap["code"], overlap["params"]["private"]) == (
        "booking.over_capacity",
        "booking.overlap",
        1,
    )
    rehearsed = ask(
        frank, "POST", "/bookings", booking(s.sick, s.bob, at(0, day=21), at(0, day=22)), status=200, params=DRY_RUN
    )
    assert rehearsed["usage"] == []  # Bob's sick days are his
    shown_quota_findings(rehearsed["warnings"])
    assert "quota.exceeded" in {w["code"] for w in rehearsed["warnings"]}
    too_long = ask(frank, "POST", "/bookings", booking(s.sick, s.bob, at(0, day=1), at(0, day=13)), status=422)
    shown_quota_findings(too_long["errors"])
    assert "quota.exceeded" in {e["code"] for e in too_long["errors"]}


@probe("GET", "/bookings/{booking_id}")
def _(frank: TestClient, s: Seed) -> None:
    for private in (s.bobs_sick, s.zeds_sick):
        ask(frank, "GET", f"/bookings/{private}", status=403)
    assert ask(frank, "GET", f"/bookings/{s.meeting_booking}", status=200)["fields"] == {"room": "R1"}


@probe("PATCH", "/bookings/{booking_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/bookings/{s.bobs_sick}", {"description": "Flu"}, status=403)
    path = f"/bookings/{s.meeting_booking}"
    ask(frank, "PATCH", path, {"fields": {"agenda": "Rota", "room": "R1"}}, status=422)
    ask(frank, "PATCH", path, {"start": at(9), "end": at(10)}, status=409)
    for dry_run in (DRY_RUN, None):
        ask(frank, "PATCH", path, {"booked_for": "frank"}, status=403, params=dry_run)  # would show Frank the agenda
    ask(frank, "PATCH", path, {"description": "Moved"}, status=200, params=DRY_RUN)
    assert ask(frank, "PATCH", path, {"description": "Moved"}, status=200)["fields"] == {"room": "R1"}


@probe("DELETE", "/bookings/{booking_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/bookings/{s.bobs_sick}", status=403)
    ask(frank, "DELETE", f"/bookings/{s.meeting_booking}", status=204)


@probe("POST", "/bookings/{booking_id}/approve")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/bookings/{s.bobs_sick}/approve", status=403)
    # Frank's `workspace.admin` approves any stage: Alice's meeting is confirmed already.
    ask(frank, "POST", f"/bookings/{s.meeting_booking}/approve", status=409)
    ann = approver(frank)
    ask(ann, "POST", f"/bookings/{s.bobs_sick}/approve", status=403)
    approved = ask(ann, "POST", f"/bookings/{s.requests[0]}/approve", {"comment": "Fine"}, status=200)
    assert approved["fields"] == {"room": "R1"}


@probe("POST", "/bookings/{booking_id}/decline")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/bookings/{s.bobs_sick}/decline", status=403)
    ask(frank, "POST", f"/bookings/{s.meeting_booking}/decline", status=409)  # decision 3, as above
    ann = approver(frank)
    ask(ann, "POST", f"/bookings/{s.bobs_sick}/decline", status=403)
    declined = ask(ann, "POST", f"/bookings/{s.requests[0]}/decline", {"comment": "No room"}, status=200)
    assert declined["fields"] == {"room": "R1"}


@probe("POST", "/bookings/{booking_id}/cancel")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/bookings/{s.bobs_sick}/cancel", status=403)
    assert ask(frank, "POST", f"/bookings/{s.meeting_booking}/cancel", status=200)["fields"] == {"room": "R1"}


def handing(frank: TestClient, s: Seed) -> TestClient:
    """Ann, with the meeting type switched to staff handover by Alice, and Bob's meeting (with its private agenda)
    moved to the server's day, so it may be checked out now."""
    alice = TestClient(frank.app, headers={"X-User": "alice"})
    call(alice, "PATCH", f"/booking-types/{s.meeting}", {"handover": "staff"}, status=200)
    today = {"start": at(13, day=1), "end": at(14, day=1), "status": "confirmed"}
    call(alice, "PATCH", f"/bookings/{s.meeting_booking}", today, status=200)
    return approver(frank)


@probe("POST", "/bookings/{booking_id}/check-out")
def _(frank: TestClient, s: Seed) -> None:
    ann = approver(frank)
    ask(ann, "POST", f"/bookings/{s.bobs_sick}/check-out", status=403)
    ask(ann, "POST", f"/bookings/{s.meeting_booking}/check-out", status=409)  # `handover.off`
    ann = handing(frank, s)
    out = ask(ann, "POST", f"/bookings/{s.meeting_booking}/check-out", {"comment": "Projector"}, status=200)
    assert out["fields"] == {"room": "R1"} and out["checked_out_by"] == "ann"
    ask(ann, "POST", f"/bookings/{s.meeting_booking}/check-out", status=409)  # `handover.state`


@probe("POST", "/bookings/{booking_id}/return")
def _(frank: TestClient, s: Seed) -> None:
    ann = handing(frank, s)
    ask(ann, "POST", f"/bookings/{s.bobs_sick}/return", status=403)
    ask(ann, "POST", f"/bookings/{s.meeting_booking}/return", status=409)  # not checked out
    ask(ann, "POST", f"/bookings/{s.meeting_booking}/check-out", status=200)
    back = ask(ann, "POST", f"/bookings/{s.meeting_booking}/return", {"release": True}, status=200)
    assert back["fields"] == {"room": "R1"} and back["returned_by"] == "ann"
    ask(ann, "POST", f"/bookings/{s.meeting_booking}/return", {"at": "2099-01-01T00:00:00Z"}, status=422)
    ask(ann, "POST", f"/bookings/{s.meeting_booking}/return", status=409)  # returned already


@probe("GET", "/bookings/{booking_id}/history")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/bookings/{s.bobs_sick}/history", status=403)
    # Frank approves by `workspace.admin` (decision 3), and approvers see the comments (M3 spec §4.4): Gina doesn't.
    history = ask(viewer(frank), "GET", f"/bookings/{s.meeting_booking}/history", status=200)
    assert [entry["comment"] for entry in history["items"]] == [None, None]  # requested, then approved


# --- series ------------------------------------------------------------------------------------------------------


@probe("GET", "/series")
def _(frank: TestClient, s: Seed) -> None:
    page = ask(frank, "GET", "/series", status=200, params={"workspace_id": s.clinic})
    assert [(item["id"], item["fields"]) for item in page["items"]] == [(s.public_series, {"room": "R1"})]
    assert s.private_series not in ids(ask(frank, "GET", "/series", status=200, params={"mine": "true"}))
    ann = approver(frank)
    approvable = ids(ask(ann, "GET", "/series", status=200, params={"approvable": "true"}))
    assert s.private_series not in approvable
    assert s.public_series in approvable  # listed, with its private agenda left out (`ask`'s marker check)


@probe("POST", "/series")
def _(frank: TestClient, s: Seed) -> None:
    body = booking(s.meeting, s.bob, at(8), at(9), rule="FREQ=DAILY;COUNT=2")  # the first day, in Bob's sick leave
    rejected = ask(frank, "POST", "/series", body, status=409)
    [occurrence] = rejected["occurrences"]
    assert [c["private"] for c in occurrence["problem"]["conflicts"]] == [1]
    skipped = ask(frank, "POST", "/series", {**body, "on_conflict": "skip"}, status=201)["skipped"]
    assert [c["private"] for c in skipped[0]["problem"]["conflicts"]] == [1]


@probe("GET", "/series/{series_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/series/{s.private_series}", status=403)
    assert ask(frank, "GET", f"/series/{s.public_series}", status=200)["fields"] == {"room": "R1"}


@probe("PATCH", "/series/{series_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/series/{s.private_series}", {"description": "Flu"}, status=403)
    path = f"/series/{s.public_series}"
    ask(frank, "PATCH", path, {"fields": {"agenda": "Rota", "room": "R1"}}, status=422)
    rescheduled = {"rule": "FREQ=DAILY;COUNT=1", "fields": {"agenda": "Rota", "room": "R1"}}
    ask(frank, "PATCH", path, rescheduled, status=422)
    ask(frank, "PATCH", path, {"booked_for": "frank"}, status=403)
    assert ask(frank, "PATCH", path, {"description": "Moved"}, status=200)["fields"] == {"room": "R1"}


@probe("DELETE", "/series/{series_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/series/{s.private_series}", status=403)
    ask(frank, "DELETE", f"/series/{s.public_series}", status=204)


@probe("POST", "/series/{series_id}/approve")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/series/{s.private_series}/approve", status=403)
    ann = approver(frank)
    ask(ann, "POST", f"/series/{s.private_series}/approve", status=403)
    for reader in (frank, ann):  # Frank by `workspace.admin` (decision 3); the second finds nothing left to approve
        assert ask(reader, "POST", f"/series/{s.public_series}/approve", status=200)["fields"] == {"room": "R1"}


@probe("POST", "/series/{series_id}/decline")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/series/{s.private_series}/decline", status=403)
    ann = approver(frank)
    ask(ann, "POST", f"/series/{s.private_series}/decline", status=403)
    for reader in (frank, ann):  # Frank by `workspace.admin` (decision 3); the second finds nothing left to decline
        assert ask(reader, "POST", f"/series/{s.public_series}/decline", status=200)["fields"] == {"room": "R1"}


@probe("POST", "/series/{series_id}/cancel")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/series/{s.private_series}/cancel", status=403)
    assert ask(frank, "POST", f"/series/{s.public_series}/cancel", status=200)["fields"] == {"room": "R1"}


# --- quotas ------------------------------------------------------------------------------------------------------


@probe("GET", "/quotas")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/quotas", status=200, params={"workspace_id": s.clinic})


@probe("POST", "/quotas")
def _(frank: TestClient, s: Seed) -> None:
    body = {"workspace_id": s.clinic, "name": "Sick hours", "booking_type_ids": [s.sick], "unit": "hours"}
    ask(frank, "POST", "/quotas", {**body, "per": "user", "period": "month", "allowance": 40}, status=201)


@probe("GET", "/quotas/{quota_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/quotas/{s.sick_days}", status=200)


@probe("PATCH", "/quotas/{quota_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/quotas/{s.sick_days}", {"booking_type_ids": [s.meeting]}, status=403)  # shows every subject
    ask(frank, "PATCH", f"/quotas/{s.sick_days}", {"allowance": 12}, status=200)


@probe("DELETE", "/quotas/{quota_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/quotas/{s.sick_days}", status=204)


@probe("GET", "/quotas/{quota_id}/balances")
def _(frank: TestClient, s: Seed) -> None:
    assert ask(frank, "GET", f"/quotas/{s.sick_days}/balances", status=200)["items"] == []
    ask(frank, "GET", f"/quotas/{s.sick_days}/balances", status=403, params={"subject": "bob"})


@probe("POST", "/quotas/{quota_id}/copy")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/quotas/{s.sick_days}/copy", {"booking_type_id": s.sick}, status=422)  # not a prototype


@probe("POST", "/quotas/{quota_id}/recompute")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/quotas/{s.sick_days}/recompute", {"subject": "bob"}, status=403)
    ask(frank, "POST", f"/quotas/{s.sick_days}/recompute", {}, status=200)


@probe("POST", "/quotas/{quota_id}/carry-over")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/quotas/{s.sick_days}/carry-over", {"force": True}, status=409)  # it carries nothing over


@probe("GET", "/quotas/{quota_id}/grants")
def _(frank: TestClient, s: Seed) -> None:
    assert ask(frank, "GET", f"/quotas/{s.sick_days}/grants", status=200)["items"] == []


@probe("POST", "/quotas/{quota_id}/grants")
def _(frank: TestClient, s: Seed) -> None:
    grant = {"subject": "bob", "amount": 1, "valid_from": "2026-12-01"}
    ask(frank, "POST", f"/quotas/{s.sick_days}/grants", grant, status=403)


@probe("GET", "/quotas/{quota_id}/allowances")
def _(frank: TestClient, s: Seed) -> None:
    assert ask(frank, "GET", f"/quotas/{s.sick_days}/allowances", status=200)["items"] == []


@probe("POST", "/quotas/{quota_id}/allowances")
def _(frank: TestClient, s: Seed) -> None:
    allowance = {"subject": "bob", "amount": 1, "valid_from": "2027-01-01"}
    ask(frank, "POST", f"/quotas/{s.sick_days}/allowances", allowance, status=403)


@probe("GET", "/quota-grants/{grant_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/quota-grants/{s.zeds_grant}", status=403)


@probe("PATCH", "/quota-grants/{grant_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/quota-grants/{s.zeds_grant}", {"amount": 3}, status=403)


@probe("DELETE", "/quota-grants/{grant_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/quota-grants/{s.zeds_grant}", status=403)


@probe("GET", "/quota-allowances/{allowance_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/quota-allowances/{s.zeds_allowance}", status=403)


@probe("PATCH", "/quota-allowances/{allowance_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/quota-allowances/{s.zeds_allowance}", {"amount": 3}, status=403)


@probe("DELETE", "/quota-allowances/{allowance_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/quota-allowances/{s.zeds_allowance}", status=403)


# --- roles -------------------------------------------------------------------------------------------------------


@probe("GET", "/roles/permissions")
def _(frank: TestClient, s: Seed) -> None:
    assert [p["name"] for p in ask(frank, "GET", "/roles/permissions", status=200)] == list(PERMISSIONS)


@probe("GET", "/roles")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/roles", status=200)


@probe("POST", "/roles")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", "/roles", {"name": "Mine", "permissions": ["workspace.view"]}, status=403)


@probe("POST", "/roles/presets")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", "/roles/presets", status=403)  # tenant.admin, also when nothing changes (M4 spec §5.2)


@probe("GET", "/roles/{role_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/roles/{s.role}", status=200)


@probe("PATCH", "/roles/{role_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/roles/{s.role}", {"permissions": [*CLINIC_ADMIN, "booking.view_private"]}, status=403)


@probe("DELETE", "/roles/{role_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/roles/{s.role}", status=403)


@probe("GET", "/role-assignments")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/role-assignments", status=200, params={"workspace_id": s.clinic})


@probe("POST", "/role-assignments")
def _(frank: TestClient, s: Seed) -> None:
    body = {"role_id": s.role, "principal": {"kind": "user", "id": "hugo"}, "workspace_id": s.clinic}
    ask(frank, "POST", "/role-assignments", body, status=201)


@probe("GET", "/role-assignments/{role_assignment_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/role-assignments/{s.assignment}", status=200)


@probe("DELETE", "/role-assignments/{role_assignment_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/role-assignments/{s.assignment}", status=204)


# --- approval substitutes (M8 spec §3.3) ------------------------------------------------------------------------


def alices_row(frank: TestClient, s: Seed) -> str:
    """Alice's row in the clinic, with a note only she, her substitute and those managing it may read."""
    alice = TestClient(frank.app, headers={"X-User": "alice"})
    away = {"substitute_id": "ann", "workspace_id": s.clinic, "start": "2026-12-01", "end": "2026-12-07"}
    return create(alice, "/approval-substitutes", {**away, "note": MARKER})["id"]


@probe("GET", "/approval-substitutes")
def _(frank: TestClient, s: Seed) -> None:
    mine = alices_row(frank, s)
    assert mine not in ids(ask(frank, "GET", "/approval-substitutes", status=200))
    ask(frank, "GET", "/approval-substitutes", status=403, params={"user": "alice"})  # no booking.approve


@probe("POST", "/approval-substitutes")
def _(frank: TestClient, s: Seed) -> None:
    away = {"substitute_id": "gina", "workspace_id": s.clinic, "start": "2026-12-01", "end": "2026-12-07"}
    assert ask(frank, "POST", "/approval-substitutes", away, status=201)["user_id"] == "frank"
    ask(frank, "POST", "/approval-substitutes", {**away, "user_id": "alice"}, status=403)


@probe("DELETE", "/approval-substitutes/{approval_substitute_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/approval-substitutes/{alices_row(frank, s)}", status=403)


# --- the event log -----------------------------------------------------------------------------------------------


@probe("GET", "/events")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/events", status=403, params={"after": 0})  # not a tenant admin
    tess = TestClient(frank.app, headers={"X-User": "tess"})  # a tenant admin without booking.view_private
    events = call(tess, "GET", "/events", status=200, params={"after": 0, "limit": 1000})["items"]
    # `decide()` lets tenant admins see resources' private fields: Bob's note shows in his row's event only.
    leaked = [event for event in events if event["subject_kind"] != "resource" and MARKER in json.dumps(event)]
    assert leaked == []
    assert [e["subject_id"] for e in events if MARKER in json.dumps(e)] == [s.bob]
    hidden = {s.bobs_sick, s.zeds_sick, s.private_series, s.zeds_grant, s.zeds_allowance}
    assert {e["subject_id"] for e in events} & hidden == set()
    assert "webhook.created" in {e["type"] for e in events}
    assert SECRET not in json.dumps(events)


@probe("GET", "/workspaces/{workspace_id}/stream")
def _(frank: TestClient, s: Seed) -> None:
    """Every event of the seed, as messages to Frank: of the clinic, which he administers, and of the lab, which he
    views. Alice's streams carry the marker, so the probe can't pass by missing its target."""
    assert isinstance(frank.app, FastAPI)
    scheduler: Scheduler = getattr(frank.app.state, STATE_KEY)
    scheduler.hub.max_age = timedelta(milliseconds=200)  # the stream ends, so the test client can read it whole
    alice = TestClient(frank.app, headers={"X-User": "alice"})
    for workspace in (s.clinic, s.lab):
        path = f"/v1/workspaces/{workspace}/stream"
        sent = frank.get(path, params={"after": 0})
        assert sent.status_code == 200, sent.text
        assert any(frame.startswith("id: ") for frame in sent.text.split("\n\n"))  # ops, not just the ending
        assert MARKER not in sent.text, f"the stream of {workspace} sends Frank a private value: {sent.text}"
        assert SECRET not in sent.text
        assert MARKER in alice.get(path, params={"after": 0}).text


# --- webhooks: tenant admins only; with private data only where they may see it ---------------------------------


@probe("GET", "/plugins")
def _(frank: TestClient, s: Seed) -> None:
    plugins = ask(frank, "GET", "/plugins", status=200)
    assert plugins and all(p["builtin"] for p in plugins)  # the server's own, the same for every user


@probe("GET", "/templates")
def _(frank: TestClient, s: Seed) -> None:
    assert ask(frank, "GET", "/templates", status=200) == []  # packs hold no tenant data; the test server has none


@probe("POST", "/templates/describe")
def _(frank: TestClient, s: Seed) -> None:
    """A whole document needs `tenant.admin`, as applying it does; then the document's own texts, and nothing of any
    tenant."""
    document = {"format": 1, "name": "Mine", "workspace": {"name": "Mine"}}
    ask(frank, "POST", "/templates/describe", {"template": document, "locale": "en"}, status=403)
    answer = ask(auditor(frank), "POST", "/templates/describe", {"template": document, "locale": "en"}, status=200)
    assert answer == {
        "name": "Mine",
        "description": None,
        "parameters": [],
        "defaults": {},
        "preview": {
            "workspace": {"name": "Mine", "time_zone": None, "views": {}},
            "resource_types": [],
            "tree": [],
            "booking_types": [],
            "quotas": [],
            "blocked_periods": [],
            "assignments": [],
            "samples": 0,
        },
    }


@probe("POST", "/templates/apply")
def _(frank: TestClient, s: Seed) -> None:
    document = {"format": 1, "name": "Mine", "workspace": {"name": "Mine"}}
    ask(frank, "POST", "/templates/apply", {"template": document}, status=403)


@probe("GET", "/templates/{template_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/templates/demo.nothing", status=404)


@probe("GET", "/workspaces/{workspace_id}/template")
def _(frank: TestClient, s: Seed) -> None:
    """Frank administers the clinic but may not see resources' private fields: Bob's note isn't in the export."""
    exported = ask(frank, "GET", f"/workspaces/{s.clinic}/template", status=200, params={"resources": "true"})
    assert {r["name"]: r.get("fields") for r in exported["resources"]} == {"Bob": {"team": "A"}, "Locum": {"team": "B"}}
    ask(frank, "GET", f"/workspaces/{s.lab}/template", status=403)  # a viewer there


# --- exports (M4 spec §11.1): the rows a list read gives -----------------------------------------------------------


@probe("GET", "/plugins/csv/bookings")
def _(frank: TestClient, s: Seed) -> None:
    for workspace in (s.clinic, s.lab):
        for headers in ("labels", "keys"):
            params = {"workspace_id": workspace, "headers": headers, **WINDOW}
            exported = ask(frank, "GET", "/plugins/csv/bookings", status=200, params=params)
            assert exported.count("\r\n") > 1, exported  # rows, besides the titles


@probe("POST", "/plugins/csv/bookings")
def _(frank: TestClient, s: Seed) -> None:
    for headers in ("labels", "keys"):
        params = {"workspace_id": s.clinic, "headers": headers, **WINDOW}
        exported = ask(frank, "POST", "/plugins/csv/bookings", {"resource_ids": [s.bob]}, status=200, params=params)
        assert exported.count("\r\n") > 1, exported  # rows, besides the titles


@probe("GET", "/plugins/csv/resources")
def _(frank: TestClient, s: Seed) -> None:
    for params in ({"workspace_id": s.clinic}, {"workspace_id": s.lab}, {}):
        exported = ask(frank, "GET", "/plugins/csv/resources", status=200, params={**params, "headers": "keys"})
        assert exported.count("\r\n") > 1, exported


@probe("GET", "/plugins/csv/balances")
def _(frank: TestClient, s: Seed) -> None:
    exported = ask(frank, "GET", "/plugins/csv/balances", status=200, params={"quota_id": s.sick_days})
    assert exported.count("\r\n") == 1, exported  # the titles only: no subject's numbers
    ask(frank, "GET", "/plugins/csv/balances", status=403, params={"quota_id": s.sick_days, "subject": "bob"})


@probe("POST", "/plugins/csv/resources/import")
def _(frank: TestClient, s: Seed) -> None:
    file = {"csv": "external_id,name\nnew-1,Dora\n", "resource_type_id": s.person, "match": "external_id"}
    for dry_run in (True, False):
        answer = ask(frank, "POST", "/plugins/csv/resources/import", {**file, "dry_run": dry_run}, status=200)
        assert answer["applied"] is False and answer["rows"][0]["errors"][0]["code"] == "forbidden", answer


FEEDS = "/plugins/ics/feeds"


@probe("GET", FEEDS)
def _(frank: TestClient, s: Seed) -> None:
    assert ask(frank, "GET", FEEDS, status=200)["items"] == []  # Alice's is hers
    ask(frank, "GET", FEEDS, status=403, params={"all": "true"})
    assert ids(ask(auditor(frank), "GET", FEEDS, status=200, params={"all": "true"})) == [s.feed]


@probe("POST", FEEDS)
def _(frank: TestClient, s: Seed) -> None:
    body = {"name": "Frank's", "workspace_ids": [s.clinic, s.lab], "details": True}
    ask(frank, "POST", FEEDS, {**body, "include_private": True}, status=403)  # he may see none there
    ask(frank, "POST", FEEDS, body, status=201)


@probe("GET", f"{FEEDS}/{{feed_id}}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"{FEEDS}/{s.feed}", status=404)


@probe("PATCH", f"{FEEDS}/{{feed_id}}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"{FEEDS}/{s.feed}", {"name": "Frank's"}, status=404)


@probe("DELETE", f"{FEEDS}/{{feed_id}}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"{FEEDS}/{s.feed}", status=404)


@probe("POST", f"{FEEDS}/{{feed_id}}/rotate")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"{FEEDS}/{s.feed}/rotate", status=404)


def franks_feeds(frank: TestClient, s: Seed) -> list[str]:
    """The paths of the feeds of Frank's that could tell most: in detail, of every booking he may see; one asks for
    private data with no workspace named, so that only each fetch asks whether he may see it."""
    bodies = (
        {"mine": False, "details": True, "include_private": True},
        {"mine": False, "details": True, "workspace_ids": [s.clinic, s.lab]},
    )
    return [ask(frank, "POST", FEEDS, {"name": "Frank's", **body}, status=201)["path"][3:] for body in bodies]


def unfolded(calendar: str) -> str:
    """A calendar's text with its folded lines joined, so that a value cut at a fold is found whole."""
    return calendar.replace("\r\n ", "")


@probe("GET", "/plugins/ics/f/{secret}.ics")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/plugins/ics/f/{'A' * 43}.ics", status=404)
    for path in franks_feeds(frank, s):
        calendar = ask(frank, "GET", path, status=200)
        assert "BEGIN:VEVENT" in calendar and MARKER not in unfolded(calendar)


@probe("HEAD", "/plugins/ics/f/{secret}.ics")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "HEAD", f"/plugins/ics/f/{'A' * 43}.ics", status=404)
    for path in franks_feeds(frank, s):
        ask(frank, "HEAD", path, status=200)


@probe("GET", "/plugins/{name}/ui.js")
def _(frank: TestClient, s: Seed) -> None:  # installed code, the same for everyone: no data to leak (M7 spec §3.1)
    for name in ("ics", "csv"):
        ask(frank, "GET", f"/plugins/{name}/ui.js", status=404)


@probe("HEAD", "/plugins/{name}/ui.js")
def _(frank: TestClient, s: Seed) -> None:
    for name in ("ics", "csv"):
        ask(frank, "HEAD", f"/plugins/{name}/ui.js", status=404)


@probe("GET", "/webhooks")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", "/webhooks", status=403)
    assert ids(ask(auditor(frank), "GET", "/webhooks", status=200)) == [s.public_hook, s.private_hook, s.webhook]


@probe("POST", "/webhooks")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", "/webhooks", {"url": HOOK}, status=403)
    tess = auditor(frank)
    ask(tess, "POST", "/webhooks", {"url": HOOK, "include_private": True}, status=403)
    ask(tess, "POST", "/webhooks", {"url": HOOK, "workspace_ids": [s.clinic], "include_private": True}, status=403)
    ask(tess, "POST", "/webhooks", {"url": HOOK, "workspace_ids": [s.clinic]}, status=201, secret=True)


@probe("GET", "/webhooks/{webhook_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "GET", f"/webhooks/{s.webhook}", status=403)
    assert ask(auditor(frank), "GET", f"/webhooks/{s.webhook}", status=200)["include_private"] is True


@probe("PATCH", "/webhooks/{webhook_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "PATCH", f"/webhooks/{s.webhook}", {"description": "Mine"}, status=403)
    tess = auditor(frank)
    ask(tess, "PATCH", f"/webhooks/{s.webhook}", {"url": f"{HOOK}/tess"}, status=403)  # private data to her own URL
    ask(tess, "PATCH", f"/webhooks/{s.webhook}", {"description": "Audited"}, status=200)


@probe("DELETE", "/webhooks/{webhook_id}")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "DELETE", f"/webhooks/{s.webhook}", status=403)
    ask(auditor(frank), "DELETE", f"/webhooks/{s.webhook}", status=204)


@probe("POST", "/webhooks/{webhook_id}/rotate-secret")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/webhooks/{s.webhook}/rotate-secret", status=403)
    ask(auditor(frank), "POST", f"/webhooks/{s.webhook}/rotate-secret", status=200, secret=True)


@probe("POST", "/webhooks/{webhook_id}/ping")
def _(frank: TestClient, s: Seed) -> None:
    ask(frank, "POST", f"/webhooks/{s.webhook}/ping", status=403)
    ask(auditor(frank), "POST", f"/webhooks/{s.webhook}/ping", status=202)


@probe("GET", "/webhooks/{webhook_id}/attempts")
def _(frank: TestClient, s: Seed) -> None:
    """A receiver may echo what it was sent (a FastAPI receiver's 422 shows the input): the answer to a delivery that
    held private data shows only to those who may see private data tenant-wide."""
    assert isinstance(frank.app, FastAPI)
    db = scheduler_of(frank.app).db
    with db.session("acme") as session:
        for private, answer in ((True, f'{{"detail": [{{"input": "{MARKER}"}}]}}'), (False, "ok")):
            session.add(
                WebhookAttempt(
                    webhook_id=uuid.UUID(s.webhook),
                    message_id=uuid7(),
                    type="booking.created",
                    attempt=1,
                    attempted_at=datetime(2026, 12, 3, 9, tzinfo=UTC),
                    duration_ms=5,
                    status_code=422,
                    response=answer,
                    succeeded=False,
                    private=private,
                )
            )
        session.commit()
    ask(frank, "GET", f"/webhooks/{s.webhook}/attempts", status=403)
    shown = ask(auditor(frank), "GET", f"/webhooks/{s.webhook}/attempts", status=200)["items"]
    assert sorted((a["private"], a["response"]) for a in shown) == [(False, "ok"), (True, None)]
    alice = TestClient(frank.app, headers={"X-User": "alice"})
    assert MARKER in alice.get(f"/v1/webhooks/{s.webhook}/attempts").text


# --- the sweep ---------------------------------------------------------------------------------------------------


def documented_routes(app: object) -> set[tuple[str, str]]:
    """Every (method, path) of the OpenAPI document."""
    assert isinstance(app, FastAPI)
    paths: dict[str, dict[str, Any]] = app.openapi()["paths"]
    return {(method.upper(), path) for path, operations in paths.items() for method in operations}


def test_every_route_has_a_probe(client: TestClient) -> None:
    routes = documented_routes(client.app)
    assert routes - PROBES.keys() == set(), "add a privacy probe for these routes"
    assert PROBES.keys() - routes == set(), "these probes name routes that don't exist"


def test_alice_finds_the_marker_where_frank_looks(client: TestClient, receiver: Receiver) -> None:
    """The sweep proves something only if the marker is there to leak: Alice, who may see everything, finds it."""
    s = seed(client, receiver.url)
    reads = [
        f"/bookings/{s.bobs_sick}",
        f"/bookings/{s.zeds_sick}",
        f"/bookings/{s.meeting_booking}",
        f"/bookings/{s.meeting_booking}/history",
        f"/series/{s.private_series}",
        f"/series/{s.public_series}",
        f"/resources/{s.bob}",
        f"/quota-grants/{s.zeds_grant}",
        f"/quota-allowances/{s.zeds_allowance}",
        f"/quotas/{s.sick_days}/balances",
    ]
    for path in reads:
        assert MARKER in client.get(f"/v1{path}").text, path
    for workspace in (s.clinic, s.lab):
        assert MARKER in client.get("/v1/plugins/csv/bookings", params={"workspace_id": workspace, **WINDOW}).text
    assert MARKER in client.get("/v1/plugins/csv/resources").text  # the private note on Bob's row
    assert MARKER in client.get("/v1/plugins/csv/balances", params={"quota_id": s.sick_days}).text  # Zed
    feed = create(client, FEEDS, {"name": "All", "mine": False, "details": True, "include_private": True})
    assert MARKER in unfolded(client.get(feed["path"]).text)  # what Frank's feeds would tell, if they could
    timeline = call(client, "GET", f"/workspaces/{s.clinic}/timeline", status=200, params=TIMELINE)
    assert (timeline["private_bookings"], timeline["busy"]) == ([], [])
    assert [b["fields"] for b in timeline["others"]] == [{"topic": MARKER}, {}]  # the training, the checkup


def test_webhooks_get_private_values_only_with_include_private(client: TestClient, receiver: Receiver) -> None:
    """The seed's deliveries: the webhook without `include_private` gets no private value and nothing of a private
    booking, series, grant or allowance, while the one with it gets them all, so the sweep's check of each probe's
    deliveries can't pass by missing its target. Then editing a private booking's note, cancelling it, and approving
    another send the first nothing at all."""
    s = seed(client, receiver.url)
    leave = create(
        client,
        "/booking-types",
        {"workspace_id": s.clinic, "name": "Leave", "privacy": "private", "approval": "required"},
    )["id"]
    request = create(client, "/bookings", booking(leave, s.bob, at(8, day=3), at(12, day=3), description=MARKER))["id"]
    deliver(client)
    public, private = sent(receiver, "/public"), sent(receiver, "/private")
    assert len(public) > 30 and not [body for body in public if MARKER in body]
    assert len([body for body in private if MARKER in body]) > 10
    hidden = {s.bobs_sick, s.zeds_sick, s.private_series, s.zeds_grant, s.zeds_allowance, request}
    assert {json.loads(body)["subject_id"] for body in public} & hidden == set()
    assert hidden <= {json.loads(body)["subject_id"] for body in private}

    receiver.received.clear()
    call(client, "PATCH", f"/bookings/{s.bobs_sick}", {"fields": {"note": f"better-{MARKER}"}}, status=200)
    call(client, "POST", f"/bookings/{s.bobs_sick}/cancel", {"comment": MARKER}, status=200)
    call(client, "POST", f"/bookings/{request}/approve", {"comment": MARKER}, status=200)
    deliver(client)
    assert sent(receiver, "/public") == []
    types = sorted(json.loads(body)["type"] for body in sent(receiver, "/private"))
    assert types == ["booking.approved", "booking.cancelled", "booking.updated"]


@pytest.mark.parametrize("route", sorted(PROBES), ids=lambda route: f"{route[0]} {route[1]}")
def test_no_answer_to_frank_carries_a_private_value(
    client: TestClient, frank: TestClient, receiver: Receiver, route: tuple[str, str]
) -> None:
    s = seed(client, receiver.url)
    drop_deliveries(client)  # the seed's: the same for every probe, checked once above
    PROBES[route](frank, s)
    deliver(client)
    leaked = [body for body in sent(receiver, "/public") if MARKER in body]
    assert leaked == [], f"{route}: a webhook without include_private got a private value"
