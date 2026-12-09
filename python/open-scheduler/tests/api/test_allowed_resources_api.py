"""`GET /v1/workspaces/{id}/allowed-resources` (M8 spec §2.5): the tree's resources a type's `allowed_users` rules would
refuse a user, with the rule's index, and the permissions it needs."""

from typing import Any

from fastapi.testclient import TestClient

from .build import call, create, problem
from .conftest import HeaderHooks

QUALIFIED = {"key": "qualified", "label": "Qualified", "type": "principals"}


def lab(client: TestClient) -> dict[str, str]:
    workspace = create(client, "/workspaces", {"name": "Lab"})["id"]
    instrument = create(client, "/resource-types", {"name": "Instrument", "field_defs": [QUALIFIED]})["id"]
    named = [{"kind": "user", "id": "alice"}]
    microscope = create(
        client, "/resources", {"name": "Microscope", "resource_type_id": instrument, "fields": {"qualified": named}}
    )["id"]
    spare = create(client, "/resources", {"name": "Spare", "resource_type_id": instrument})["id"]
    for item in (microscope, spare):
        create(client, f"/workspaces/{workspace}/nodes", {"resource_id": item})
    rules = [{"kind": "allowed_users", "field": "qualified"}]
    use = create(client, "/booking-types", {"workspace_id": workspace, "name": "Use", "rules": rules})["id"]
    return {"workspace": workspace, "microscope": microscope, "spare": spare, "use": use}


def allowed(client: TestClient, world: dict[str, str], *, status: int = 200, **params: Any) -> Any:
    path = f"/workspaces/{world['workspace']}/allowed-resources"
    return call(client, "GET", path, params={"booking_type_id": world["use"], **params}, status=status)


def test_carol_is_refused_the_microscope_and_alice_nothing(client: TestClient) -> None:
    world = lab(client)
    assert allowed(client, world, user="carol") == {
        "refused": [{"resource_id": world["microscope"], "rule_index": 0, "reject": True, "overridable": True}]
    }
    assert allowed(client, world) == {"refused": []}  # the caller, Alice
    assert allowed(client, world, user="alice") == {"refused": []}


def test_permissions(client: TestClient, hooks: HeaderHooks) -> None:
    world = lab(client)
    hooks.deny = {"workspace.book_others"}
    allowed(client, world)
    path = f"/v1/workspaces/{world['workspace']}/allowed-resources"
    problem(client.get(path, params={"booking_type_id": world["use"], "user": "carol"}), 403, "forbidden")
    hooks.deny = {"workspace.view"}
    problem(client.get(path, params={"booking_type_id": world["use"]}), 403, "forbidden")


def test_another_workspaces_type(client: TestClient) -> None:
    world, other = lab(client), lab(client)
    path = f"/v1/workspaces/{world['workspace']}/allowed-resources"
    body = problem(client.get(path, params={"booking_type_id": other["use"]}), 422, "validation_failed")
    assert [(i["code"], i["path"]) for i in body["errors"]] == [("reference.not_found", ["booking_type_id"])]
