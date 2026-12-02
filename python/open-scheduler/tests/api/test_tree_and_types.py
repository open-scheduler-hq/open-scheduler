"""The workspace tree and booking types over HTTP (spec §5.2)."""

from fastapi.testclient import TestClient

from .build import at, book, call, create, error_items, lab, problem

MISSING = "00000000-0000-7000-8000-000000000000"


def test_tree_create_list_move_and_delete(client: TestClient) -> None:
    room = lab(client)
    nodes_path = f"/workspaces/{room.workspace}/nodes"
    group = create(client, nodes_path, {"label": "Imaging"})
    [resource_node] = [n for n in call(client, "GET", nodes_path, status=200) if n["resource_id"] == room.resource]
    moved = call(client, "PATCH", f"/nodes/{resource_node['id']}", {"parent_id": group["id"]}, status=200)
    assert (moved["parent_id"], moved["position"]) == (group["id"], 0)
    renamed = call(client, "PATCH", f"/nodes/{group['id']}", {"label": "Microscopy"}, status=200)
    assert renamed["label"] == "Microscopy"
    tree = call(client, "GET", nodes_path, status=200)
    assert {(n["label"], n["parent_id"], n["position"]) for n in tree} == {
        ("Microscopy", None, 0),
        (None, group["id"], 0),
    }
    assert client.delete(f"/v1/nodes/{group['id']}").status_code == 204
    assert call(client, "GET", nodes_path, status=200) == []


def test_tree_rules(client: TestClient) -> None:
    room = lab(client)
    nodes_path = f"/workspaces/{room.workspace}/nodes"
    parent = create(client, nodes_path, {"label": "Parent"})
    child = create(client, nodes_path, {"label": "Child", "parent_id": parent["id"]})
    cycle = client.patch(f"/v1/nodes/{parent['id']}", json={"parent_id": child["id"]})
    assert error_items(cycle) == [("node.cycle", ["parent_id"])]
    twice = client.post(f"/v1{nodes_path}", json={"resource_id": room.resource})
    assert error_items(twice) == [("node.duplicate_resource", ["resource_id"])]
    both = client.post(f"/v1{nodes_path}", json={"resource_id": room.resource, "label": "X"})
    assert error_items(both) == [("node.invalid_kind", [])]
    missing_parent = client.post(f"/v1{nodes_path}", json={"label": "X", "parent_id": MISSING})
    assert error_items(missing_parent) == [("reference.not_found", ["parent_id"])]
    problem(client.get(f"/v1/workspaces/{MISSING}/nodes"), 404, "not_found")
    problem(client.patch(f"/v1/nodes/{MISSING}", json={"label": "X"}), 404, "not_found")


def test_a_node_with_bookings_cannot_be_deleted(client: TestClient) -> None:
    room = lab(client)
    book(client, room, at(9), at(10))
    [node] = call(client, "GET", f"/workspaces/{room.workspace}/nodes", status=200)
    problem(client.delete(f"/v1/nodes/{node['id']}"), 409, "node.in_use")


def test_booking_type_crud(client: TestClient) -> None:
    room = lab(client)
    listed = call(client, "GET", "/booking-types", status=200, params={"workspace_id": room.workspace})["items"]
    assert [t["id"] for t in listed] == [room.booking_type]
    created = create(
        client,
        "/booking-types",
        {
            "workspace_id": room.workspace,
            "name": "Allocation",
            "blocks": "shared",
            "on_conflict": "warn",
            "default_amount": 50,
            "color": "#ff0000",
        },
    )
    assert (created["blocks"], created["on_conflict"], created["default_amount"]) == ("shared", "warn", 50)
    changed = call(client, "PATCH", f"/booking-types/{created['id']}", {"default_amount": None}, status=200)
    assert changed["default_amount"] is None
    assert call(client, "GET", f"/booking-types/{created['id']}", status=200) == changed
    assert client.delete(f"/v1/booking-types/{created['id']}").status_code == 204
    book(client, room, at(9), at(10))
    problem(client.delete(f"/v1/booking-types/{room.booking_type}"), 409, "booking_type.in_use")


def test_booking_type_errors(client: TestClient) -> None:
    room = lab(client)
    assert error_items(client.get("/v1/booking-types")) == [("value.invalid", ["workspace_id"])]
    problem(client.get("/v1/booking-types", params={"workspace_id": MISSING}), 404, "not_found")
    unknown = client.post("/v1/booking-types", json={"workspace_id": MISSING, "name": "X"})
    assert error_items(unknown) == [("reference.not_found", ["workspace_id"])]
    bad_enum = client.post("/v1/booking-types", json={"workspace_id": room.workspace, "name": "X", "blocks": "all"})
    assert error_items(bad_enum) == [("value.invalid", ["blocks"])]
    bad_defs = client.post(
        "/v1/booking-types",
        json={
            "workspace_id": room.workspace,
            "name": "X",
            "field_defs": [{"key": "a", "label": "A", "type": "select"}],
        },
    )
    assert [code for code, _ in error_items(bad_defs)] == ["value.invalid"]
