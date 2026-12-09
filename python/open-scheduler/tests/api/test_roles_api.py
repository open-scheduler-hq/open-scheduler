"""The roles and role-assignments endpoints (M3 spec §3.2, §3.6): status codes, problems and the presets; and the
permissions roles can hold, the active plugins' included (M4 spec §5.1)."""

from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from ..plugins.notes import NOTES
from .build import call, create, error_items, problem
from .conftest import HeaderHooks

EVERY_PRESET = ["viewer", "member", "planner", "approver", "admin", "owner"]
CORE_PERMISSIONS = [
    {"name": "tenant.admin", "presets": ["owner"], "plugin": None},
    {"name": "workspace.view", "presets": EVERY_PRESET, "plugin": None},
    {"name": "workspace.admin", "presets": ["admin", "owner"], "plugin": None},
    {"name": "booking.book_own", "presets": EVERY_PRESET[1:], "plugin": None},
    {"name": "booking.book_any", "presets": ["planner", "admin", "owner"], "plugin": None},
    {"name": "booking.approve", "presets": ["approver", "admin", "owner"], "plugin": None},
    {"name": "booking.self_approve", "presets": ["admin", "owner"], "plugin": None},
    {"name": "booking.view_private", "presets": ["owner"], "plugin": None},
    {"name": "booking.override_rules", "presets": ["admin", "owner"], "plugin": None},
    {"name": "booking.handover", "presets": ["approver", "admin", "owner"], "plugin": None},
]


def test_the_permissions_roles_can_hold_are_listed_for_any_signed_in_user(
    client: TestClient, hooks: HeaderHooks
) -> None:
    hooks.deny = {"tenant.admin", "workspace.view"}
    assert call(client, "GET", "/roles/permissions", status=200) == CORE_PERMISSIONS
    problem(client.get("/v1/roles/permissions", headers={"X-User": ""}), 401, "unauthenticated")


def test_the_permissions_include_the_active_plugins(db: Database, hooks: HeaderHooks) -> None:
    app = create_app(db, hooks, plugins=[NOTES], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        assert call(client, "GET", "/roles/permissions", status=200) == [
            *CORE_PERMISSIONS,
            {"name": "notes.add", "presets": EVERY_PRESET[1:], "plugin": "notes"},
        ]


def test_roles_crud_and_presets(client: TestClient) -> None:
    hr = create(client, "/roles", {"name": "HR", "permissions": ["workspace.view", "booking.view_private"]})
    assert (hr["name"], hr["preset"], hr["permissions"]) == ("HR", None, ["workspace.view", "booking.view_private"])
    assert call(client, "GET", f"/roles/{hr['id']}", status=200) == hr
    changed = call(client, "PATCH", f"/roles/{hr['id']}", {"description": "People"}, status=200)
    assert changed["description"] == "People"
    presets = call(client, "POST", "/roles/presets", status=200)
    assert [(r["preset"], r["created"], r["gained"]) for r in presets] == [(p, True, []) for p in EVERY_PRESET]
    again = call(client, "POST", "/roles/presets", status=200)
    assert [(r["id"], r["created"], r["gained"]) for r in again] == [(r["id"], False, []) for r in presets]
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
    preset = next(r for r in call(client, "POST", "/roles/presets", status=200) if r["preset"] == "owner")
    owner = {key: value for key, value in preset.items() if key not in ("created", "gained")}  # the role itself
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
