"""The committed `openapi.json` is the code's: `just gen-client` writes it, and the web app's types come from it."""

from collections import Counter
from pathlib import Path

from open_scheduler_products.openapi import openapi_document, render_openapi

COMMITTED = Path(__file__).resolve().parents[1] / "openapi.json"


def test_the_committed_document_is_current() -> None:
    assert COMMITTED.read_text(encoding="utf-8") == render_openapi(), "run `just gen-client`"


def test_each_operation_has_a_name_of_its_own() -> None:
    """Two with one name break the TypeScript client, whose types are keyed by it."""
    paths = openapi_document()["paths"]
    names = [operation["operationId"] for path in paths.values() for operation in path.values()]
    assert [name for name, count in Counter(names).items() if count > 1] == []


def test_it_holds_the_plugins_routes_and_what_they_answer() -> None:
    document = openapi_document()
    assert set(document["paths"]) == {
        "/v1/plugins/products/directory",
        "/v1/plugins/products/people",
        "/v1/plugins/products/people/import",
        "/v1/plugins/products/people/check",
        "/v1/plugins/products/people/{person_id}",
        "/v1/plugins/products/people/{person_id}/weeks",
        "/v1/plugins/products/people/{person_id}/remove",
        "/v1/plugins/products/people/{person_id}/link",
        "/v1/plugins/products/people/{person_id}/unlink",
        "/v1/plugins/products/locations",
        "/v1/plugins/products/locations/{location_id}",
        "/v1/plugins/products/leave/defaults",
        "/v1/plugins/products/leave/defaults/{quota_id}/{location_id}",
        "/v1/plugins/products/leave/people/{person_id}/allowances",
        "/v1/plugins/products/leave/people/{person_id}/allowances/{quota_id}",
        "/v1/plugins/products/leave/types",
        "/v1/plugins/products/leave/types/{booking_type_id}/allowance",
        "/v1/plugins/products/leave/year",
        "/v1/plugins/products/equipment",
        "/v1/plugins/products/equipment/categories",
        "/v1/plugins/products/equipment/find",
        "/v1/plugins/products/equipment/categories/{resource_type_id}",
        "/v1/plugins/products/equipment/categories/{resource_type_id}/hours",
        "/v1/plugins/products/equipment/items",
        "/v1/plugins/products/equipment/items/{resource_id}",
        "/v1/plugins/products/equipment/items/{resource_id}/hours",
        "/v1/plugins/products/equipment/categories/{resource_type_id}/rules",
        "/v1/plugins/products/equipment/categories/{resource_type_id}/ids",
        "/v1/plugins/products/equipment/items/{resource_id}/rules",
        "/v1/plugins/products/equipment/items/{resource_id}/out-of-service",
        "/v1/plugins/products/equipment/items/import",
        "/v1/plugins/products/equipment/import",
        "/v1/plugins/products/equipment/groups/{node_id}",
        "/v1/plugins/products/equipment/outages",
        "/v1/plugins/products/equipment/outages/{booking_id}/reopen",
        "/v1/plugins/products/equipment/out-of-service",
        "/v1/plugins/products/equipment/hours",
        "/v1/plugins/products/equipment/qualifications",
        "/v1/plugins/products/equipment/qualifications/mine",
        "/v1/plugins/products/equipment/qualifications/{qualification_id}",
        "/v1/plugins/products/equipment/links",
        "/v1/plugins/products/equipment/links/{link_id}",
        "/v1/plugins/products/equipment/links/{link_id}/new-address",
        "/v1/plugins/products/equipment/visitors",
        "/v1/plugins/products/equipment/visitors/{booking_id}",
        "/v1/plugins/products/planning",
        "/v1/plugins/products/planning/clients",
        "/v1/plugins/products/planning/clients/{client_id}",
        "/v1/plugins/products/planning/hours",
        "/v1/plugins/products/planning/projects",
        "/v1/plugins/products/planning/projects/{booking_type_id}",
        "/v1/plugins/products/planning/roles",
        "/v1/plugins/products/planning/roles/{role_id}",
        "/v1/plugins/products/planning/roles/{role_id}/swap",
        "/v1/plugins/products/planning/settings",
        "/v1/plugins/products/gantt",
        "/v1/plugins/products/gantt/plan-templates",
        "/v1/plugins/products/gantt/plan-templates/{template_id}",
        "/v1/plugins/products/gantt/plans/{plan_id}/copy",
        "/v1/plugins/products/gantt/plans/{plan_id}/template",
        "/v1/plugins/products/gantt/plans/{plan_id}/views",
        "/v1/plugins/products/gantt/views/{view_id}",
        "/v1/plugins/products/gantt/plans",
        "/v1/plugins/products/gantt/plans/{plan_id}",
        "/v1/plugins/products/gantt/plans/{plan_id}/changes",
        "/v1/plugins/products/gantt/plans/{plan_id}/history",
        "/v1/plugins/products/gantt/plans/{plan_id}/members",
        "/v1/plugins/products/gantt/plans/{plan_id}/members/{user_id}",
        "/v1/plugins/products/gantt/plans/{plan_id}/people",
        "/v1/plugins/products/gantt/plans/{plan_id}/redo",
        "/v1/plugins/products/gantt/plans/{plan_id}/settings",
        "/v1/plugins/products/gantt/plans/{plan_id}/undo",
        "/v1/plugins/products/visitors/link",
        "/v1/plugins/products/visitors/items",
        "/v1/plugins/products/visitors/times",
        "/v1/plugins/products/visitors/picture",
        "/v1/plugins/products/visitors/ask",
        "/v1/plugins/products/visitors/visit",
        "/v1/plugins/products/visitors/visit/confirm",
        "/v1/plugins/products/visitors/visit/cancel",
        "/v1/plugins/products/visitors/visit/forget",
    }
    schemas = document["components"]["schemas"]
    assert "email_differs" in schemas["PersonOut"]["properties"]
    assert {"ResourceImportOut", "LocationOut", "DirectoryOut", "PeopleCheckOut"} <= set(schemas)
    assert {"LeaveDefaultPage", "PersonAllowancePage", "PersonAllowanceOut"} <= set(schemas)
