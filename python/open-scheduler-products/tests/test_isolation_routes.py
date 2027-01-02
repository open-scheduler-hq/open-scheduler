"""Tenant isolation of the plugin's routes the other isolation tests leave out (CLAUDE.md §4.12, M10 spec §1.4 item
12): People's directory, adding a person, the nightly check's report, adding a location or a leave type, and
Equipment's opening hours. Then the registry: every route of the plugin's OpenAPI document has an isolation probe,
so a new route without one fails here."""

import importlib
import uuid
from collections.abc import Iterator
from datetime import date
from typing import Any

import pytest
from sqlalchemy import update

from open_scheduler.hooks import User
from open_scheduler.plugins import queue
from open_scheduler.storage import Database
from open_scheduler.storage.models import Resource
from open_scheduler_products.directory import ensure_directory
from open_scheduler_products.openapi import openapi_document

from .equipment_helpers import BASICS as EQUIPMENT_BASICS
from .equipment_helpers import EQUIPMENT, activate_equipment
from .helpers import OWNER
from .leave_helpers import BASICS as LEAVE_BASICS
from .leave_helpers import LEAVE, activate_leave
from .people_helpers import BERLIN, LOCATIONS, PEOPLE, Place, place_at

PREFIX = "/v1/plugins/products"
LEAVE_API = "/plugins/products/leave"
EQUIPMENT_API = "/plugins/products/equipment"
VIENNA: dict[str, Any] = {"name": "Vienna", "country": "AT", "time_zone": "Europe/Vienna"}
NIGHT: dict[str, Any] = {"weeks": [{"days": {"mon": [{"start": "20:00", "end": "23:00"}]}}]}


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    """Acme and globex, each with People; `hr` manages acme's people and locations, and nothing of globex."""
    with place_at(db) as made:
        made.directory()
        with made.scheduler.session("globex", User(id=OWNER)) as session:
            ensure_directory(session, BERLIN)
        made.call("POST", PEOPLE, {"name": "Gina"}, status=201, tenant="globex")
        made.run_jobs()
        made.grant("hr", "products.people_manage", "products.location_manage")
        yield made


def globex(place: Place, method: str, path: str, body: Any = None, *, status: int, **kw: Any) -> Any:
    return place.call(method, path, body, status=status, tenant="globex", **kw)


# --- People -----------------------------------------------------------------------------------------------------------


def test_the_directory_answers_for_the_callers_organization(place: Place) -> None:
    mine = place.call("GET", "/plugins/products/directory", status=200, user="hr")
    assert mine["ready"] is True and "products.people_write" in mine["can"]
    assert globex(place, "GET", "/plugins/products/directory", status=200)["ready"] is True
    in_globex = place.call("GET", "/plugins/products/directory", status=200, user="hr", tenant="globex")
    assert in_globex["can"] == []  # acme's role gives nothing in globex
    assert place.call("GET", "/plugins/products/directory", status=200, tenant="initech")["ready"] is False


def test_a_person_with_another_organizations_location_or_manager_is_refused(place: Place) -> None:
    [location] = globex(place, "GET", LOCATIONS, status=200)["items"]
    [gina] = globex(place, "GET", PEOPLE, status=200)["items"]
    before = globex(place, "GET", PEOPLE, status=200)
    refused = place.call(
        "POST", PEOPLE, {"name": "Anna", "fields": {"location": location["id"]}}, status=422, user="hr"
    )
    assert [e["code"] for e in refused["errors"]] == ["products.location_unknown"]
    refused = place.call("POST", PEOPLE, {"name": "Anna", "fields": {"manager": gina["id"]}}, status=422, user="hr")
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("reference.not_found", ["fields", "manager"])]
    assert place.call("GET", PEOPLE, status=200, user="hr")["items"] == []
    assert globex(place, "GET", PEOPLE, status=200) == before


def test_the_checks_report_is_the_callers_organizations(place: Place) -> None:
    [gina] = globex(place, "GET", PEOPLE, status=200)["items"]
    before = place.call("GET", f"{PEOPLE}/check", status=200, user="hr")
    with place.scheduler.session("globex", User(id=OWNER)) as session, session.write() as s:
        s.execute(update(Resource).where(Resource.id == uuid.UUID(gina["id"])).values(active_until=date(2030, 1, 1)))
        queue(s, "products.people_check", {})
    place.run_jobs()
    theirs = globex(place, "GET", f"{PEOPLE}/check", status=200)
    assert ("products.active_until", gina["id"]) in {(r["code"], r["resource_id"]) for r in theirs["repaired"]}
    assert place.call("GET", f"{PEOPLE}/check", status=200, user="hr") == before
    assert before["repaired"] == []
    place.call("GET", f"{PEOPLE}/check", status=403, user="hr", tenant="globex")


def test_a_location_added_is_the_callers_organizations_alone(place: Place) -> None:
    for name in ("Paris", "Rome"):
        globex(place, "POST", LOCATIONS, {**VIENNA, "name": name}, status=201)
    before = globex(place, "GET", LOCATIONS, status=200)
    made = place.call("POST", LOCATIONS, VIENNA, status=201, user="hr")
    assert made["position"] == 1  # after acme's one location, whatever globex has
    assert [x["name"] for x in place.call("GET", LOCATIONS, status=200)["items"]] == ["Main office", "Vienna"]
    assert globex(place, "GET", LOCATIONS, status=200) == before
    globex(place, "GET", f"/calendars/{made['id']}", status=404)
    place.call("POST", LOCATIONS, VIENNA, status=403, user="hr", tenant="globex")


# --- Leave and Equipment ----------------------------------------------------------------------------------------------


def _leave_state(place: Place, workspace: str) -> list[Any]:
    """Globex's leave types (their rules with them) and quotas."""
    params = {"workspace_id": workspace}
    return [globex(place, "GET", path, status=200, params=params) for path in ("/booking-types", "/quotas")]


def test_a_leave_type_added_is_the_callers_organizations_alone(place: Place) -> None:
    activate_leave(place)
    with place.scheduler.session("globex", User(id=OWNER)) as session:
        workspace = str(session.products.activate(LEAVE, {}, parameters=LEAVE_BASICS).workspace.id)
    place.run_jobs()
    globex(place, "POST", f"{LEAVE_API}/types", {"name": "Sabbatical"}, status=201)
    before = _leave_state(place, workspace)
    body = {"name": "Sabbatical", "allowance": {"own": {"amount": 5}}}
    made = place.call("POST", f"{LEAVE_API}/types", body, status=201)  # only theirs
    assert made["workspace_id"] != workspace
    quotas = place.call("GET", "/quotas", status=200, params={"workspace_id": made["workspace_id"]})["items"]
    assert [made["id"]] in [quota["booking_type_ids"] for quota in quotas]
    assert _leave_state(place, workspace) == before
    missing = place.call("POST", f"{LEAVE_API}/types", {"name": "X"}, status=409, tenant="initech")
    assert missing["code"] == "products.leave_not_active"


def test_equipments_opening_hours_are_the_callers_organizations(place: Place) -> None:
    activate_equipment(place)
    mine = place.call("GET", f"{EQUIPMENT_API}/hours", status=200)
    with place.scheduler.session("globex", User(id=OWNER)) as session:
        session.products.activate(EQUIPMENT, {}, parameters=EQUIPMENT_BASICS)
    place.run_jobs()
    closed = [{"start_date": "2027-03-15", "end_date": "2027-03-15"}]
    theirs = globex(place, "PUT", f"{EQUIPMENT_API}/hours", {**NIGHT, "exceptions": closed}, status=200)
    assert place.call("GET", f"{EQUIPMENT_API}/hours", status=200) == mine
    assert globex(place, "GET", f"{EQUIPMENT_API}/hours", status=200) == theirs != mine
    missing = place.call("GET", f"{EQUIPMENT_API}/hours", status=409, tenant="initech")
    assert missing["code"] == "products.equipment_not_active"


# --- the registry -----------------------------------------------------------------------------------------------------

# The probes of this file, by route.
HERE: dict[tuple[str, str], str] = {
    ("GET", "/directory"): "test_the_directory_answers_for_the_callers_organization",
    ("POST", "/people"): "test_a_person_with_another_organizations_location_or_manager_is_refused",
    ("GET", "/people/check"): "test_the_checks_report_is_the_callers_organizations",
    ("POST", "/locations"): "test_a_location_added_is_the_callers_organizations_alone",
    ("POST", "/leave/types"): "test_a_leave_type_added_is_the_callers_organizations_alone",
    ("GET", "/equipment/hours"): "test_equipments_opening_hours_are_the_callers_organizations",
}

# Each isolation module's `ROUTES` (method, path, body), its paths' prefix, and its placeholders as the document's.
PARAMETRIZED: dict[str, tuple[str, dict[str, str]]] = {
    "test_people_isolation": (
        "",
        {"people": "/people", "locations": "/locations", "person": "{person_id}", "location": "{location_id}"},
    ),
    "test_leave_isolation": (
        "/leave",
        {"quota": "{quota_id}", "location": "{location_id}", "person": "{person_id}", "type": "{booking_type_id}"},
    ),
    "test_equipment_isolation": (
        "/equipment",
        {
            "kind": "{resource_type_id}",
            "item": "{resource_id}",
            "outage": "{booking_id}",
            "site": "{node_id}",
            "qualification": "{qualification_id}",
        },
    ),
    "test_visitors_isolation": ("/equipment", {"link": "{link_id}", "visitor": "{booking_id}"}),
    "test_planning_isolation": (
        "/planning",
        {"client": "{client_id}", "project": "{booking_type_id}", "role": "{role_id}"},
    ),
    "test_gantt_isolation": ("/gantt", {"plan": "{plan_id}", "user": "{user_id}"}),
}

_VISITORS = "test_visitors_isolation::"
# The routes the isolation modules probe outside their `ROUTES`, and the test that does.
ELSEWHERE: dict[tuple[str, str], str] = {
    ("GET", "/people"): "test_people_isolation::test_lists_reports_and_imports_never_cross",
    ("POST", "/people/import"): "test_people_isolation::test_lists_reports_and_imports_never_cross",
    ("GET", "/locations"): "test_people_isolation::test_lists_reports_and_imports_never_cross",
    ("GET", "/leave/defaults"): "test_leave_isolation::test_leave_isolation",
    ("PUT", "/leave/year"): "test_leave_isolation::test_the_leave_year_is_the_callers_organizations_alone",
    ("GET", "/equipment"): "test_equipment_isolation::test_lists_and_settings_never_cross",
    ("GET", "/equipment/find"): "test_equipment_isolation::test_equipment_isolation",
    ("POST", "/equipment/categories"): "test_equipment_isolation::test_lists_and_settings_never_cross",
    ("POST", "/equipment/items"): "test_equipment_isolation::test_equipment_isolation",
    ("POST", "/equipment/items/import"): "test_equipment_isolation::test_equipment_isolation",
    ("POST", "/equipment/import"): "test_equipment_isolation::test_equipment_isolation",
    ("PUT", "/equipment/hours"): "test_equipment_isolation::test_lists_and_settings_never_cross",
    ("GET", "/equipment/qualifications"): "test_equipment_isolation::test_lists_and_settings_never_cross",
    ("POST", "/equipment/qualifications"): "test_equipment_isolation::test_equipment_isolation",
    ("GET", "/equipment/qualifications/mine"): "test_equipment_isolation::test_lists_and_settings_never_cross",
    ("GET", "/equipment/outages"): "test_equipment_isolation::test_lists_and_settings_never_cross",
    ("GET", "/equipment/out-of-service"): "test_equipment_isolation::test_lists_and_settings_never_cross",
    ("GET", "/equipment/links"): _VISITORS + "test_another_organizations_links_and_visitors_are_out_of_reach",
    ("POST", "/equipment/links"): _VISITORS + "test_another_organizations_links_and_visitors_are_out_of_reach",
    ("GET", "/equipment/visitors"): _VISITORS + "test_another_organizations_links_and_visitors_are_out_of_reach",
    **{
        ("POST", f"/visitors/{path}"): _VISITORS + "test_a_code_opens_its_own_organization_alone"
        for path in ("link", "items", "times", "picture", "ask", "visit")
    },
    **{
        ("POST", f"/visitors/visit/{path}"): _VISITORS + "test_a_links_code_opens_no_visit_and_a_visits_no_link"
        for path in ("confirm", "cancel", "forget")
    },
    ("GET", "/planning"): "test_planning_isolation::test_lists_and_settings_never_cross",
    ("POST", "/planning/clients"): "test_planning_isolation::test_lists_and_settings_never_cross",
    ("POST", "/planning/projects"): "test_planning_isolation::test_planning_isolation",
    ("POST", "/planning/roles"): "test_planning_isolation::test_lists_and_settings_never_cross",
    ("PUT", "/planning/settings"): "test_planning_isolation::test_lists_and_settings_never_cross",
    ("GET", "/gantt"): "test_gantt_isolation::test_lists_never_cross",
    ("GET", "/gantt/plans"): "test_gantt_isolation::test_lists_never_cross",
    ("POST", "/gantt/plans"): "test_gantt_isolation::test_lists_never_cross",
    ("PATCH", "/gantt/views/{view_id}"): "test_gantt_isolation::test_gantt_isolation",
    ("DELETE", "/gantt/views/{view_id}"): "test_gantt_isolation::test_gantt_isolation",
    ("GET", "/gantt/plan-templates"): "test_gantt_isolation::test_gantt_isolation",
    ("PATCH", "/gantt/plan-templates/{template_id}"): "test_gantt_isolation::test_gantt_isolation",
    ("DELETE", "/gantt/plan-templates/{template_id}"): "test_gantt_isolation::test_gantt_isolation",
}


def _module(name: str) -> Any:
    return importlib.import_module(f"{__package__}.{name}")


def probed() -> set[tuple[str, str]]:
    """Every (method, path) an isolation test probes, with the document's path and placeholders."""
    found: set[tuple[str, str]] = set()
    for name, (prefix, names) in PARAMETRIZED.items():
        for method, path, _body in _module(name).ROUTES:
            found.add((method, PREFIX + prefix + path.split("?")[0].format(**names)))
    for routes in (HERE, ELSEWHERE):
        found |= {(method, PREFIX + path) for method, path in routes}
    return found


def document_routes() -> set[tuple[str, str]]:
    document = openapi_document()
    return {(method.upper(), path) for path, operations in document["paths"].items() for method in operations}


def test_every_route_has_an_isolation_probe() -> None:
    routes = document_routes()
    found = probed()
    assert found - routes == set(), "probes of routes that don't exist"
    assert routes - found == set(), "routes without an isolation probe: add one (CLAUDE.md §4.12)"


def test_each_named_probe_is_a_test() -> None:
    for test in HERE.values():
        assert callable(globals().get(test)), test
    for named in ELSEWHERE.values():
        module, test = named.split("::")
        assert callable(getattr(_module(module), test, None)), named
