"""Workspaces, resource types and resources over HTTP (spec §5.2): CRUD, lists, filters, decimals, errors."""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from .build import call, create, error_items, problem
from .conftest import HeaderHooks


def test_workspace_crud(client: TestClient) -> None:
    created = create(client, "/workspaces", {"name": "Lab", "metadata": {"color": "blue"}, "external_id": "lab-1"})
    assert created["name"] == "Lab"
    assert created["created_at"].endswith("Z")
    path = f"/workspaces/{created['id']}"
    assert call(client, "GET", path, status=200) == created
    changed = call(client, "PATCH", path, {"description": "Second floor"}, status=200)
    assert (changed["name"], changed["description"], changed["metadata"]) == ("Lab", "Second floor", {"color": "blue"})
    assert call(client, "PATCH", path, {"description": None}, status=200)["description"] is None
    assert client.delete(f"/v1{path}").status_code == 204
    problem(client.get(f"/v1{path}"), 404, "not_found")
    problem(client.delete(f"/v1{path}"), 404, "not_found")


def test_null_on_a_required_property_is_refused(client: TestClient) -> None:
    created = create(client, "/workspaces", {"name": "Lab"})
    response = client.patch(f"/v1/workspaces/{created['id']}", json={"name": None})
    assert error_items(response) == [("value.invalid", ["name"])]


def test_lists_page_by_cursor_in_creation_order(client: TestClient) -> None:
    ids = [create(client, "/workspaces", {"name": f"W{i}"})["id"] for i in range(5)]
    first = call(client, "GET", "/workspaces", status=200, params={"limit": 2})
    assert [w["id"] for w in first["items"]] == ids[:2]
    second = call(client, "GET", "/workspaces", status=200, params={"limit": 2, "cursor": first["next_cursor"]})
    third = call(client, "GET", "/workspaces", status=200, params={"limit": 2, "cursor": second["next_cursor"]})
    assert [w["id"] for w in second["items"] + third["items"]] == ids[2:]
    assert third["next_cursor"] is None


def test_limit_and_cursor_are_checked(client: TestClient) -> None:
    assert error_items(client.get("/v1/workspaces", params={"limit": 0})) == [("value.invalid", ["limit"])]
    assert error_items(client.get("/v1/workspaces", params={"limit": 1001})) == [("value.invalid", ["limit"])]
    assert error_items(client.get("/v1/workspaces", params={"cursor": "!!"})) == [("value.invalid", ["cursor"])]


def test_external_id_filters_and_must_be_unique(client: TestClient) -> None:
    create(client, "/workspaces", {"name": "A", "external_id": "a"})
    create(client, "/workspaces", {"name": "B", "external_id": "b"})
    found = call(client, "GET", "/workspaces", status=200, params={"external_id": "b"})["items"]
    assert [w["name"] for w in found] == ["B"]
    body = problem(client.post("/v1/workspaces", json={"name": "C", "external_id": "a"}), 409, "external_id.taken")
    assert body["title"] == "Conflict"


def test_the_workspace_list_shows_only_viewable_workspaces(client: TestClient, hooks: HeaderHooks) -> None:
    workspace = create(client, "/workspaces", {"name": "Lab"})
    hooks.deny.add("workspace.view")
    assert call(client, "GET", "/workspaces", status=200)["items"] == []
    problem(client.get(f"/v1/workspaces/{workspace['id']}"), 403, "forbidden")


def test_admin_actions_are_refused_without_rights(client: TestClient, hooks: HeaderHooks) -> None:
    workspace = create(client, "/workspaces", {"name": "Lab"})
    hooks.deny.update({"tenant.admin", "workspace.admin", "resource_type.write"})
    problem(client.post("/v1/workspaces", json={"name": "Other"}), 403, "forbidden")
    problem(client.post("/v1/resource-types", json={"name": "Device"}), 403, "forbidden")
    problem(client.patch(f"/v1/workspaces/{workspace['id']}", json={"name": "X"}), 403, "forbidden")
    problem(client.delete(f"/v1/workspaces/{workspace['id']}"), 403, "forbidden")


def test_resource_type_and_resource_crud_with_decimals_as_numbers(client: TestClient) -> None:
    device = create(
        client,
        "/resource-types",
        {
            "name": "Person",
            "capacity_unit": "hours",
            "default_capacity": 8,
            "field_defs": [{"key": "team", "label": "Team", "type": "text"}],
        },
    )
    assert device["default_capacity"] == 8
    assert isinstance(device["default_capacity"], int)
    alice = create(client, "/resources", {"resource_type_id": device["id"], "name": "Alice", "fields": {"team": "Ops"}})
    assert (alice["capacity"], alice["fields"]) == (8, {"team": "Ops"})
    half = call(client, "PATCH", f"/resources/{alice['id']}", {"capacity": 7.5}, status=200)
    assert half["capacity"] == 7.5
    assert call(client, "GET", f"/resource-types/{device['id']}", status=200) == device
    listed = call(client, "GET", "/resource-types", status=200)["items"]
    assert [t["id"] for t in listed] == [device["id"]]
    problem(client.delete(f"/v1/resource-types/{device['id']}"), 409, "resource_type.in_use")
    assert client.delete(f"/v1/resources/{alice['id']}").status_code == 204
    assert client.delete(f"/v1/resource-types/{device['id']}").status_code == 204


def test_a_capacity_unit_by_language_reads_the_same_for_everyone(client: TestClient) -> None:
    """The API doesn't pick a language: it gives one string and every language's texts, and the UI picks."""
    unit = {"en": {"one": "seat", "other": "seats"}, "de": "Plätze"}
    room = create(client, "/resource-types", {"name": "Room", "capacity_unit": unit})
    texts = {"en": {"one": "seat", "other": "seats"}, "de": {"one": None, "other": "Plätze"}}
    assert (room["capacity_unit"], room["capacity_unit_texts"]) == ("seats", texts)
    desk = create(client, "/resources", {"resource_type_id": room["id"], "name": "Room 1"})["id"]
    workspace = create(client, "/workspaces", {"name": "Rooms"})["id"]
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": desk})
    window = {"from": "2026-12-14T00:00:00Z", "to": "2026-12-15T00:00:00Z"}
    timeline = call(client, "GET", f"/workspaces/{workspace}/timeline", status=200, params=window)
    assert timeline["resource_types"] == [room]
    used = call(client, "GET", f"/workspaces/{workspace}/utilization", status=200, params={**window, "step": "day"})
    assert [(r["capacity_unit"], r["capacity_unit_texts"]) for r in used["resources"]] == [("seats", texts)]
    path = f"/resource-types/{room['id']}"
    wrong = client.patch(f"/v1{path}", json={"capacity_unit": {"de": {"one": "Platz", "other": ""}}})
    assert error_items(wrong) == [("value.invalid", ["capacity_unit", "de", "other"])]
    plain = call(client, "PATCH", path, {"capacity_unit": "Sitze"}, status=200)
    assert (plain["capacity_unit"], plain["capacity_unit_texts"]) == ("Sitze", {})


def test_resource_checks(client: TestClient) -> None:
    device = create(
        client,
        "/resource-types",
        {"name": "Device", "field_defs": [{"key": "serial", "label": "Serial", "type": "text"}]},
    )
    too_precise = client.post(
        "/v1/resources", json={"resource_type_id": device["id"], "name": "Scope", "capacity": 1.00001}
    )
    assert error_items(too_precise) == [("value.invalid", ["capacity"])]
    unknown_field = client.post(
        "/v1/resources", json={"resource_type_id": device["id"], "name": "Scope", "fields": {"colour": "red"}}
    )
    assert error_items(unknown_field) == [("field.unknown", ["fields", "colour"])]
    missing_type = client.post(
        "/v1/resources", json={"resource_type_id": "00000000-0000-7000-8000-000000000000", "name": "Scope"}
    )
    assert error_items(missing_type) == [("reference.not_found", ["resource_type_id"])]


def test_resource_list_filters(client: TestClient) -> None:
    device = create(client, "/resource-types", {"name": "Device"})
    person = create(client, "/resource-types", {"name": "Person"})
    create(client, "/resources", {"resource_type_id": device["id"], "name": "Microscope 1"})
    create(client, "/resources", {"resource_type_id": device["id"], "name": "Centrifuge", "external_id": "c-1"})
    create(client, "/resources", {"resource_type_id": person["id"], "name": "Ana 100%_sure"})

    def names(**params: str) -> list[str]:
        return [r["name"] for r in call(client, "GET", "/resources", status=200, params=params)["items"]]

    assert names(q="micro") == ["Microscope 1"]
    assert names(q="%_") == ["Ana 100%_sure"]
    assert names(resource_type_id=person["id"]) == ["Ana 100%_sure"]
    assert names(external_id="c-1") == ["Centrifuge"]


def test_resources_by_id(client: TestClient) -> None:
    device = create(client, "/resource-types", {"name": "Device"})
    person = create(client, "/resource-types", {"name": "Person"})
    scope = create(client, "/resources", {"resource_type_id": device["id"], "name": "Microscope"})
    create(client, "/resources", {"resource_type_id": device["id"], "name": "Centrifuge"})
    ana = create(client, "/resources", {"resource_type_id": person["id"], "name": "Ana"})
    unknown = "00000000-0000-7000-8000-000000000000"

    def names(params: dict[str, object]) -> list[str]:
        return [r["name"] for r in call(client, "GET", "/resources", status=200, params=params)["items"]]

    # in the list's own order, whatever order the ids come in; an unknown id is left out
    assert names({"id": [ana["id"], unknown, scope["id"]]}) == ["Microscope", "Ana"]
    assert names({"id": [ana["id"], scope["id"]], "resource_type_id": device["id"]}) == ["Microscope"]
    assert names({"id": [scope["id"]], "q": "centri"}) == []
    assert names({"id": [scope["id"], ana["id"]], "limit": 1}) == ["Microscope"]
    hundred = [unknown] * 99 + [scope["id"]]
    assert names({"id": hundred}) == ["Microscope"]
    too_many = client.get("/v1/resources", params={"id": [*hundred, ana["id"]]})
    assert error_items(too_many) == [("value.invalid", ["id"])]
    assert error_items(client.get("/v1/resources", params={"id": "Ana"})) == [("value.invalid", ["id", 0])]


def test_resources_that_are_users(client: TestClient) -> None:
    person = create(client, "/resource-types", {"name": "Person"})
    bob = create(client, "/resources", {"resource_type_id": person["id"], "name": "Bob", "user_id": "bob"})
    assert bob["user_id"] == "bob"
    create(client, "/resources", {"resource_type_id": person["id"], "name": "Ana"})
    found = call(client, "GET", "/resources", status=200, params={"user_id": "bob"})["items"]
    assert [r["id"] for r in found] == [bob["id"]]
    taken = client.post("/v1/resources", json={"resource_type_id": person["id"], "name": "Bobby", "user_id": "bob"})
    assert problem(taken, 409, "resource.user_id_taken")["params"] == {"user_id": "bob"}
    cleared = call(client, "PATCH", f"/resources/{bob['id']}", {"user_id": None}, status=200)
    assert cleared["user_id"] is None
    empty = client.post("/v1/resources", json={"resource_type_id": person["id"], "name": "Eve", "user_id": ""})
    assert error_items(empty) == [("value.invalid", ["user_id"])]


def test_decimals_must_be_json_numbers(client: TestClient) -> None:
    device = create(client, "/resource-types", {"name": "Device"})
    as_text = client.post("/v1/resources", json={"resource_type_id": device["id"], "name": "Scope", "capacity": "2"})
    assert error_items(as_text) == [("value.invalid", ["capacity"])]
    as_bool = client.post("/v1/resources", json={"resource_type_id": device["id"], "name": "Scope", "capacity": True})
    assert error_items(as_bool) == [("value.invalid", ["capacity"])]
    app = client.app
    assert isinstance(app, FastAPI)
    schemas = app.openapi()["components"]["schemas"]
    assert schemas["ResourceIn"]["properties"]["capacity"]["anyOf"][0]["type"] == "number"
    assert all(option.get("type") != "string" for option in schemas["ResourceIn"]["properties"]["capacity"]["anyOf"])
