"""The roles and role-assignments endpoints (M3 spec §3.2, §3.6): status codes, problems and the presets."""

from fastapi.testclient import TestClient

from .build import call, create, error_items, problem


def test_roles_crud_and_presets(client: TestClient) -> None:
    hr = create(client, "/roles", {"name": "HR", "permissions": ["workspace.view", "booking.view_private"]})
    assert (hr["name"], hr["preset"], hr["permissions"]) == ("HR", None, ["workspace.view", "booking.view_private"])
    assert call(client, "GET", f"/roles/{hr['id']}", status=200) == hr
    changed = call(client, "PATCH", f"/roles/{hr['id']}", {"description": "People"}, status=200)
    assert changed["description"] == "People"
    presets = call(client, "POST", "/roles/presets", status=200)
    assert [r["preset"] for r in presets] == ["viewer", "member", "planner", "approver", "admin", "owner"]
    assert call(client, "POST", "/roles/presets", status=200) == presets
    listed = call(client, "GET", "/roles", status=200, params={"preset": "owner"})["items"]
    assert [r["id"] for r in listed] == [presets[-1]["id"]]
    assert len(call(client, "GET", "/roles", status=200, params={"limit": 3})["items"]) == 3
    problem(client.post("/v1/roles", json={"name": "HR", "permissions": []}), 409, "role.name_taken")
    unknown = client.post("/v1/roles", json={"name": "Odd", "permissions": ["fly"]})
    assert error_items(unknown) == [("value.invalid", ["permissions", 0])]
    assert error_items(client.post("/v1/roles", json={"name": "Odd", "permissions": [], "preset": "owner"})) == [
        ("value.invalid", ["preset"])
    ]
    assert client.delete(f"/v1/roles/{hr['id']}").status_code == 204
    problem(client.get(f"/v1/roles/{hr['id']}"), 404, "not_found")


def test_role_assignments_crud(client: TestClient) -> None:
    ws = create(client, "/workspaces", {"name": "Team"})["id"]
    owner = next(r for r in call(client, "POST", "/roles/presets", status=200) if r["preset"] == "owner")
    body = {"role_id": owner["id"], "principal": {"kind": "user", "id": "alice"}}
    alices = create(client, "/role-assignments", body)
    assert (alices["principal"], alices["workspace_id"], alices["role"]) == (
        {"kind": "user", "id": "alice"},
        None,
        owner,
    )
    problem(client.post("/v1/role-assignments", json=body), 409, "role_assignment.exists")
    everyone = create(
        client, "/role-assignments", {"role_id": owner["id"], "principal": {"kind": "everyone"}, "workspace_id": ws}
    )
    assert everyone["principal"] == {"kind": "everyone", "id": None}
    assert call(client, "GET", f"/role-assignments/{everyone['id']}", status=200) == everyone
    listed = call(client, "GET", "/role-assignments", status=200, params={"workspace_id": ws})["items"]
    assert [a["id"] for a in listed] == [everyone["id"]]
    tenant_wide = call(client, "GET", "/role-assignments", status=200, params={"tenant_wide": "true"})["items"]
    assert [a["id"] for a in tenant_wide] == [alices["id"]]
    both = client.get("/v1/role-assignments", params={"tenant_wide": "true", "workspace_id": ws})
    assert error_items(both) == [("value.invalid", ["tenant_wide"])]
    missing_id = client.post("/v1/role-assignments", json={"role_id": owner["id"], "principal": {"kind": "group"}})
    assert error_items(missing_id) == [("value.invalid", ["principal", "id"])]
    problem(client.delete(f"/v1/roles/{owner['id']}"), 409, "role.in_use")
    problem(client.delete(f"/v1/role-assignments/{alices['id']}"), 409, "role_assignment.last_admin")
    assert client.delete(f"/v1/role-assignments/{everyone['id']}").status_code == 204
