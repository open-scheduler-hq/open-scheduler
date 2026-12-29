"""The `csv` plugin's resources and balances exports (M4 spec §11.1, §11.4): a workspace's tree in tree order with
each resource's path, or every resource of the tenant; a quota's balances, one row per subject the user may see."""

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from typing import Any

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.data_out.csv_plugin import CsvPlugin
from open_scheduler.hooks import AuthCheck, FoundPrincipal
from open_scheduler.schemas import QuotaSubject
from open_scheduler.storage import Database

from ..api.build import call, create, error_items, problem
from .build import records, table, text
from .conftest import HeaderHooks

RESOURCE_KEYS = [
    "resource_id",
    "name",
    "type",
    "capacity",
    "unit",
    "calendar",
    "user_id",
    "path",
    "description",
    "external_id",
    "field.serial",
    "field.bought",
    "field.note",
    "field.team",
]
RESOURCE_TITLES = [
    "Resource ID",
    "Name",
    "Resource type",
    "Capacity",
    "Unit",
    "Calendar",
    "User ID",
    "Path",
    "Description",
    "External ID",
    "Serial number",
    "Bought",
    "Note",
    "Team",
]
RESOURCE_GERMAN = [
    "Ressourcen-ID",
    "Name",
    "Ressourcentyp",
    "Kapazität",
    "Einheit",
    "Kalender",
    "Benutzer-ID",
    "Pfad",
    "Beschreibung",
    "Externe ID",
    "Serial number",
    "Bought",
    "Note",
    "Team",
]
BALANCE_KEYS = [
    "subject",
    "subject_id",
    "period_start",
    "period_end",
    "allowance",
    "granted",
    "deducted",
    "used",
    "requested",
    "carried_over",
    "used_past",
    "used_future",
    "remaining",
    "unit",
]
BALANCE_TITLES = [
    "Name",
    "Subject ID",
    "Period start",
    "Period end",
    "Allowance",
    "Full allowance",
    "Granted",
    "Deducted",
    "Used",
    "Requested",
    "Carried over",
    "Used (past)",
    "Used (future)",
    "Remaining",
    "Unit",
]
BALANCE_GERMAN = [
    "Name",
    "ID",
    "Zeitraum ab",
    "Zeitraum bis",
    "Anspruch",
    "Voller Anspruch",
    "Gewährt",
    "Abgezogen",
    "Verbraucht",
    "Angefragt",
    "Übertrag",
    "Genommen (vergangen)",
    "Geplant (künftig)",
    "Verbleibend",
    "Einheit",
]


@dataclass(frozen=True)
class Org:
    """Lab's tree: Erlangen › Lab A › Microscope and Camera, then Alice Liddell at the root. Devices use the Office
    calendar, but the Camera has its own (Lab hours); Bob Baker, a person, is in no tree."""

    lab: str
    microscope: dict[str, Any]
    camera: dict[str, Any]
    alice: dict[str, Any]
    bob: dict[str, Any]


def org(client: TestClient) -> Org:
    office = create(client, "/calendars", {"name": "Office", "time_zone": "Europe/Berlin"})["id"]
    lab_hours = create(client, "/calendars", {"name": "Lab hours", "time_zone": "Europe/Berlin"})["id"]
    device = create(
        client,
        "/resource-types",
        {
            "name": "Device",
            "calendar_id": office,
            "field_defs": [
                text("serial", "Serial number"),
                {"key": "bought", "label": "Bought", "type": "date"},
                text("note", "Note", private=True),
            ],
        },
    )["id"]
    person = create(
        client, "/resource-types", {"name": "Person", "capacity_unit": "hours", "field_defs": [text("team", "Team")]}
    )["id"]
    microscope = create(
        client,
        "/resources",
        {
            "resource_type_id": device,
            "name": "Microscope",
            "fields": {"serial": "=SN-1", "bought": "2026-03-01", "note": "secret"},
            "description": "Inverted",
            "external_id": "dev-1",
        },
    )
    camera = create(
        client, "/resources", {"resource_type_id": device, "name": "Camera", "capacity": 2, "calendar_id": lab_hours}
    )
    alice = create(
        client,
        "/resources",
        {
            "resource_type_id": person,
            "name": "Alice Liddell",
            "user_id": "alice",
            "capacity": 8,
            "fields": {"team": "Optics"},
        },
    )
    bob = create(client, "/resources", {"resource_type_id": person, "name": "Bob Baker", "user_id": "bob"})
    lab = create(client, "/workspaces", {"name": "Lab"})["id"]
    erlangen = create(client, f"/workspaces/{lab}/nodes", {"label": "Erlangen"})["id"]
    lab_a = create(client, f"/workspaces/{lab}/nodes", {"label": "Lab A", "parent_id": erlangen})["id"]
    create(client, f"/workspaces/{lab}/nodes", {"resource_id": microscope["id"], "parent_id": lab_a})
    create(client, f"/workspaces/{lab}/nodes", {"resource_id": camera["id"], "parent_id": lab_a})
    create(client, f"/workspaces/{lab}/nodes", {"resource_id": alice["id"]})
    return Org(lab, microscope, camera, alice, bob)


def resources(client: TestClient, **params: Any) -> httpx.Response:
    return client.get("/v1/plugins/csv/resources", params=params)


def test_the_unit_is_in_the_files_language_or_as_stored_for_programs(client: TestClient) -> None:
    unit = {"en": {"one": "seat", "other": "seats"}, "de": {"one": "Platz", "other": "Plätze"}}
    kind = create(client, "/resource-types", {"name": "Room", "capacity_unit": unit})["id"]
    create(client, "/resources", {"resource_type_id": kind, "name": "Room 1", "capacity": 10})

    def units(**params: str) -> set[str]:
        return {row[4] for row in table(resources(client, **params))[1:]}

    assert units(locale="de-AT") == {"Plätze"}
    assert units(locale="fr") == units(headers="keys", locale="de") == {"seats"}


# --- resources -----------------------------------------------------------------------------------------------------


def test_the_workspace_tree_in_tree_order_with_paths(client: TestClient) -> None:
    o = org(client)
    header, *_ = table(resources(client, workspace_id=o.lab))
    assert header == RESOURCE_TITLES  # the fields of the types in the file: Device's, then Person's
    assert records(resources(client, workspace_id=o.lab)) == [
        {
            "Resource ID": o.microscope["id"],
            "Name": "Microscope",
            "Resource type": "Device",
            "Capacity": "1",
            "Unit": "units",
            "Calendar": "Office",  # its type's
            "User ID": "",
            "Path": "Erlangen / Lab A",
            "Description": "Inverted",
            "External ID": "dev-1",
            "Serial number": "'=SN-1",
            "Bought": "2026-03-01",
            "Note": "secret",
            "Team": "",
        },
        {
            "Resource ID": o.camera["id"],
            "Name": "Camera",
            "Resource type": "Device",
            "Capacity": "2",
            "Unit": "units",
            "Calendar": "Lab hours",  # its own
            "User ID": "",
            "Path": "Erlangen / Lab A",
            "Description": "",
            "External ID": "",
            "Serial number": "",
            "Bought": "",
            "Note": "",
            "Team": "",
        },
        {
            "Resource ID": o.alice["id"],
            "Name": "Alice Liddell",
            "Resource type": "Person",
            "Capacity": "8",
            "Unit": "hours",
            "Calendar": "",
            "User ID": "alice",
            "Path": "",
            "Description": "",
            "External ID": "",
            "Serial number": "",
            "Bought": "",
            "Note": "",
            "Team": "Optics",
        },
    ]


def test_keys_and_german_titles(client: TestClient) -> None:
    o = org(client)
    header, first, *_ = table(resources(client, workspace_id=o.lab, headers="keys"))
    assert header == RESOURCE_KEYS
    assert first[RESOURCE_KEYS.index("field.serial")] == "=SN-1"  # no guard for programs
    assert table(resources(client, workspace_id=o.lab, locale="de"))[0] == RESOURCE_GERMAN


def test_without_a_workspace_every_resource_of_the_tenant_by_name(client: TestClient) -> None:
    o = org(client)
    rows = records(resources(client, headers="keys"))
    assert [(row["name"], row["path"]) for row in rows] == [
        ("Alice Liddell", ""),
        ("Bob Baker", ""),
        ("Camera", ""),
        ("Microscope", ""),
    ]
    assert rows[1]["resource_id"] == o.bob["id"]
    response = resources(client)
    assert response.headers["content-disposition"].startswith('attachment; filename="Resources.csv"')
    lab = resources(client, workspace_id=o.lab, locale="de")
    assert lab.headers["content-disposition"].startswith('attachment; filename="Lab Ressourcen.csv"')


def test_a_name_with_an_accent_stands_with_its_letter(client: TestClient) -> None:
    """Not after "Zoe": in the rows of both files, and in the order of the types, which the fields' columns follow."""
    t = team(client)
    made: dict[str, str] = {}
    for kind, key, name in (("Zoo", "z", "Zoe"), ("Ölbad", "o", "Ömer"), ("Person 2", "p", "Omar")):
        type_id = create(client, "/resource-types", {"name": kind, "field_defs": [text(key, kind)]})["id"]
        made[name] = create(client, "/resources", {"resource_type_id": type_id, "name": name})["id"]
        create(client, f"/workspaces/{t.workspace}/nodes", {"resource_id": made[name]})
    header, *rows = table(resources(client, headers="keys"))
    assert [key for key in header if key.startswith("field.")] == ["field.o", "field.p", "field.z"]
    in_order = ["Omar", "Ömer", "Zoe"]
    assert [row[header.index("name")] for row in rows] == ["Alice Liddell", "Bob Baker", *in_order]
    found = records(balances(client, t.annual, subject=[made["Zoe"], made["Ömer"], made["Omar"]]))
    assert [row["Name"] for row in found] == in_order


def test_private_resource_fields_stay_private(client: TestClient, hooks: HeaderHooks) -> None:
    o = org(client)
    hooks.refuse = lambda check: check.user.id == "bob" and check.action == "resource.view_private"
    bob = TestClient(client.app, headers={"X-User": "bob"})
    [microscope, *_] = records(resources(bob, workspace_id=o.lab, headers="keys"))
    assert (microscope["field.serial"], microscope["field.note"]) == ("=SN-1", "")


def test_resource_errors(client: TestClient, hooks: HeaderHooks) -> None:
    o = org(client)
    assert resources(TestClient(client.app), workspace_id=o.lab).status_code == 401
    problem(resources(client, workspace_id=str(uuid.uuid4())), 404, "not_found")
    globex = TestClient(client.app, headers={"X-User": "alice", "X-Tenant": "globex"})
    problem(resources(globex, workspace_id=o.lab), 404, "not_found")
    assert table(resources(globex)) == [RESOURCE_TITLES[:10]]  # none of acme's, and so no fields
    hooks.deny = {"workspace.view"}
    problem(resources(client, workspace_id=o.lab), 403, "forbidden")


def test_the_row_limit_holds_for_resources(db: Database, hooks: HeaderHooks) -> None:
    app = create_app(db, hooks, plugins=[CsvPlugin(max_rows=2)], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as limited:
        o = org(limited)
        body = problem(resources(limited, workspace_id=o.lab), 422, "validation_failed")
        assert body["errors"] == [{"code": "csv.too_many_rows", "path": [], "params": {"max": 2}, "overridable": False}]


# --- balances ------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Team:
    workspace: str
    alice: str
    bob: str
    annual: str
    sick: str


def team(client: TestClient) -> Team:
    """A Berlin team: Bob (15 days from 2027), then Alice (25 days and 3 granted for early 2027, 5 taken in January
    2027), so that their ids sort the other way round from their names; "Sick days" counts the private type Sick
    leave."""
    workspace = create(client, "/workspaces", {"name": "Team", "time_zone": "Europe/Berlin"})["id"]
    hours = [{"start": "09:00", "end": "17:00"}]
    week = {day: hours for day in ("mon", "tue", "wed", "thu", "fri")}
    calendar = create(client, "/calendars", {"name": "Office", "time_zone": "Europe/Berlin", "weeks": [{"days": week}]})
    person = create(client, "/resource-types", {"name": "Person", "calendar_id": calendar["id"]})["id"]
    bob = create(client, "/resources", {"resource_type_id": person, "name": "Bob Baker", "user_id": "bob"})["id"]
    alice = create(client, "/resources", {"resource_type_id": person, "name": "Alice Liddell", "user_id": "alice"})[
        "id"
    ]
    for resource in (bob, alice):
        create(client, f"/workspaces/{workspace}/nodes", {"resource_id": resource})
    vacation = create(client, "/booking-types", {"workspace_id": workspace, "name": "Vacation", "blocks": "everywhere"})
    sick = create(client, "/booking-types", {"workspace_id": workspace, "name": "Sick leave", "privacy": "private"})
    common = {"workspace_id": workspace, "unit": "days", "per": "resource", "period": "year", "allowance": 25}
    annual = create(client, "/quotas", {**common, "name": "Annual leave", "booking_type_ids": [vacation["id"]]})["id"]
    sick_days = create(client, "/quotas", {**common, "name": "Sick days", "booking_type_ids": [sick["id"]]})["id"]
    grant = {"subject": alice, "amount": 3, "valid_from": "2027-01-01", "valid_until": "2027-03-31"}
    create(client, f"/quotas/{annual}/grants", grant)
    create(client, f"/quotas/{annual}/allowances", {"subject": bob, "amount": 15, "valid_from": "2027-01-01"})
    leave = {
        "booking_type_id": vacation["id"],
        "start": "2027-01-04T00:00:00+01:00",
        "end": "2027-01-09T00:00:00+01:00",
        "resources": [{"resource_id": alice}],
    }
    create(client, "/bookings", leave)
    return Team(workspace, alice, bob, annual, sick_days)


def balances(client: TestClient, quota: str, **params: Any) -> httpx.Response:
    return client.get("/v1/plugins/csv/balances", params={"quota_id": quota, **params})


def test_one_row_per_subject_by_name(client: TestClient) -> None:
    t = team(client)
    header, *_ = table(balances(client, t.annual, date="2027-02-01"))
    assert header == BALANCE_TITLES
    assert records(balances(client, t.annual, date="2027-02-01")) == [
        {
            "Name": "Alice Liddell",
            "Subject ID": t.alice,
            "Period start": "2027-01-01",
            "Period end": "2027-12-31",
            "Allowance": "25",
            "Full allowance": "25",
            "Granted": "3",
            "Deducted": "0",
            "Used": "5",
            "Requested": "0",
            "Carried over": "0",
            "Used (past)": "0",
            "Used (future)": "5",
            "Remaining": "23",
            "Unit": "days",
        },
        {
            "Name": "Bob Baker",
            "Subject ID": t.bob,
            "Period start": "2027-01-01",
            "Period end": "2027-12-31",
            "Allowance": "15",
            "Full allowance": "15",
            "Granted": "0",
            "Deducted": "0",
            "Used": "0",
            "Requested": "0",
            "Carried over": "0",
            "Used (past)": "0",
            "Used (future)": "0",
            "Remaining": "15",
            "Unit": "days",
        },
    ]
    response = balances(client, t.annual, date="2027-02-01")
    assert response.headers["content-disposition"].startswith(
        'attachment; filename="Annual leave balances 2027-01-01 2027-12-31.csv"'
    )


def test_the_date_chooses_the_period_and_subjects_filter(client: TestClient) -> None:
    t = team(client)
    rows = records(balances(client, t.annual, date="2026-06-01", headers="keys"))
    assert [(r["subject"], r["period_start"], r["allowance"], r["used"]) for r in rows] == [
        ("Alice Liddell", "2026-01-01", "25", "0"),
        ("Bob Baker", "2026-01-01", "25", "0"),
    ]
    only_bob = records(balances(client, t.annual, date="2027-02-01", subject=[t.bob], headers="keys"))
    assert [r["subject_id"] for r in only_bob] == [t.bob]
    assert error_items(balances(client, t.annual, date="2027-02-31")) == [("value.invalid", ["date"])]


def test_what_is_only_requested_stands_beside_what_is_used_not_in_it(client: TestClient) -> None:
    """As the app's table of balances has it, so the numbers add up. Under the keys, for programs, `used` is the API's,
    which holds both."""
    t = team(client)
    vacation = client.get(f"/v1/quotas/{t.annual}").json()["booking_type_ids"][0]
    call(client, "PATCH", f"/booking-types/{vacation}", {"approval": "required"}, status=200)
    asked = create(
        client,
        "/bookings",
        {
            "booking_type_id": vacation,
            "start": "2027-02-01T00:00:00+01:00",
            "end": "2027-02-03T00:00:00+01:00",
            "resources": [{"resource_id": t.alice}],
        },
    )
    assert asked["status"] == "requested"

    def alice(**params: str) -> dict[str, str]:
        return records(balances(client, t.annual, date="2027-02-01", subject=[t.alice], **params))[0]

    titled = alice()
    parts = ("Allowance", "Granted", "Used", "Requested", "Used (past)", "Used (future)", "Remaining")
    assert [titled[part] for part in parts] == ["25", "3", "5", "2", "0", "5", "21"]
    read = client.get(f"/v1/quotas/{t.annual}/balances", params={"date": "2027-02-01", "subject": t.alice})
    keyed, [given] = alice(headers="keys"), read.json()["items"]
    assert (keyed["used"], keyed["requested"]) == ("7", "2") == (str(given["used"]), str(given["requested"]))


def test_german_titles_and_units(client: TestClient) -> None:
    t = team(client)
    header, alice, _ = table(balances(client, t.annual, date="2027-02-01", locale="de", delimiter="semicolon"), ";")
    assert header == BALANCE_GERMAN
    assert alice[-1] == "Tage"
    response = balances(client, t.annual, date="2027-02-01", locale="de")
    assert response.headers["content-disposition"].startswith('attachment; filename="Annual leave Salden')
    assert table(balances(client, t.annual, date="2027-02-01", headers="keys"))[1][-1] == "days"


def test_a_subject_whose_numbers_the_user_may_not_see_is_left_out(client: TestClient, hooks: HeaderHooks) -> None:
    t = team(client)

    def only_their_own(check: AuthCheck) -> bool:
        target = check.target
        return (
            check.user.id == "bob"
            and check.action == "quota.view_private"
            and isinstance(target, QuotaSubject)
            and target.user_id != "bob"
        )

    hooks.refuse = only_their_own
    bob = TestClient(client.app, headers={"X-User": "bob"})
    assert [r["subject"] for r in records(balances(client, t.sick, headers="keys"))] == ["Alice Liddell", "Bob Baker"]
    assert [r["subject"] for r in records(balances(bob, t.sick, headers="keys"))] == ["Bob Baker"]
    assert [r["subject"] for r in records(balances(bob, t.annual, headers="keys"))] == ["Alice Liddell", "Bob Baker"]


def test_an_own_quota_shows_bob_only_his_row(client: TestClient, hooks: HeaderHooks) -> None:
    """The export asks `quota.view_balance` for a quota with `balances: "own"`."""
    t = team(client)
    call(client, "PATCH", f"/quotas/{t.annual}", {"balances": "own"}, status=200)

    def only_their_own(check: AuthCheck) -> bool:
        target = check.target
        return check.action == "quota.view_balance" and isinstance(target, QuotaSubject) and target.user_id != "bob"

    hooks.refuse = only_their_own
    bob = TestClient(client.app, headers={"X-User": "bob"})
    assert [r["subject"] for r in records(balances(bob, t.annual, headers="keys"))] == ["Bob Baker"]


def test_balance_errors_and_the_row_limit(client: TestClient, db: Database, hooks: HeaderHooks) -> None:
    t = team(client)
    assert balances(TestClient(client.app), t.annual).status_code == 401
    problem(balances(client, str(uuid.uuid4())), 404, "not_found")
    globex = TestClient(client.app, headers={"X-User": "alice", "X-Tenant": "globex"})
    problem(balances(globex, t.annual), 404, "not_found")
    hooks.deny = {"workspace.view"}
    problem(balances(client, t.annual), 403, "forbidden")
    hooks.deny = set()
    app = create_app(db, hooks, plugins=[CsvPlugin(max_rows=1)], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as limited:
        body = problem(balances(limited, t.annual), 422, "validation_failed")
        assert body["errors"] == [{"code": "csv.too_many_rows", "path": [], "params": {"max": 1}, "overridable": False}]
        assert call(limited, "GET", f"/quotas/{t.annual}", status=200)["name"] == "Annual leave"


# --- principals and several values (M8 spec §2.1, §2.2) ------------------------------------------------------------


class GroupHooks(HeaderHooks):
    """The test hooks, naming group g1 too (`PrincipalSearch`)."""

    def search_principals(self, tenant_id: str, query: str, kinds: Any, limit: int) -> list[Any]:
        return []

    def get_groups(self, tenant_id: str, ids: Any) -> dict[str, str]:
        return {id: "Imaging" for id in ids if id == "g1"}


def test_principals_and_multiple_selects_are_joined(db: Database) -> None:
    hooks = GroupHooks()
    hooks.gone = {"x"}  # a user the host doesn't know
    app = create_app(db, hooks, plugins=[CsvPlugin()], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        field_defs = [
            {"key": "qualified", "label": "Qualified", "type": "principals"},
            {
                "key": "skills",
                "label": "Skills",
                "type": "select",
                "multiple": True,
                "options": [{"value": "python", "label": "Python"}, {"value": "go", "label": "Go"}],
            },
        ]
        kind = create(client, "/resource-types", {"name": "Microscope", "field_defs": field_defs})
        fields = {
            "qualified": [{"kind": "user", "id": "alice"}, {"kind": "group", "id": "g1"}, {"kind": "user", "id": "x"}],
            "skills": ["python", "go"],
        }
        create(client, "/resources", {"name": "Scope", "resource_type_id": kind["id"], "fields": fields})
        labelled = records(resources(client))[0]
        assert labelled["Qualified"] == "Alice; Imaging; x"  # x isn't known: its id
        assert labelled["Skills"] == "Python; Go"
        keyed = records(resources(client, headers="keys"))[0]
        assert keyed["field.qualified"] == "user:alice; group:g1; user:x"
        assert keyed["field.skills"] == "python; go"
        hooks.deny = {"tenant.admin", "workspace.admin"}  # names come with what the exporter may see, admin or not
        assert records(resources(client))[0]["Qualified"] == "Alice; Imaging; x"


def test_a_groups_row_has_its_name(client: TestClient, hooks: HeaderHooks, monkeypatch: pytest.MonkeyPatch) -> None:
    """A quota per group (M8 spec §14.9): one row per group it covers, by the name the host gives, or its id."""
    names = {"lab-b": "Alpha lab", "lab-a": "Beta lab"}

    def get_groups(tenant_id: str, ids: Collection[str]) -> dict[str, str]:
        return {id: names[id] for id in ids if id in names}

    def search_principals(tenant_id: str, query: str, kinds: object, limit: int) -> list[FoundPrincipal]:
        return []

    monkeypatch.setattr(hooks, "get_groups", get_groups, raising=False)
    monkeypatch.setattr(hooks, "search_principals", search_principals, raising=False)
    workspace = create(client, "/workspaces", {"name": "Lab"})["id"]
    use = create(client, "/booking-types", {"workspace_id": workspace, "name": "Use"})["id"]
    body = {"workspace_id": workspace, "name": "Hours", "booking_type_ids": [use], "unit": "hours", "period": "week"}
    quota = create(client, "/quotas", {**body, "per": "group", "group_ids": ["lab-a", "lab-b", "x"], "allowance": 4})
    rows = records(balances(client, quota["id"], date="2027-02-01"))
    assert [(row["Name"], row["Subject ID"], row["Remaining"]) for row in rows] == [
        ("Alpha lab", "lab-b", "4"),
        ("Beta lab", "lab-a", "4"),
        ("x", "x", "4"),
    ]
