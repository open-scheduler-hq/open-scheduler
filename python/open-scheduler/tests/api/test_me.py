"""`GET /v1/me` and `GET /v1/workspaces?include=actions` (M5 spec §3.1–§3.2): who the user is and what a UI may offer
them in each workspace."""

from fastapi.testclient import TestClient

from .build import call, create, error_items, problem
from .conftest import HeaderHooks


def test_me_is_the_current_user_and_whether_they_administer_the_tenant(client: TestClient, hooks: HeaderHooks) -> None:
    assert call(client, "GET", "/me", status=200) == {
        "user": {"id": "alice", "display_name": "Alice", "groups": []},
        "tenant_admin": True,
    }
    hooks.deny.add("tenant.admin")
    assert call(client, "GET", "/me", status=200)["tenant_admin"] is False
    asked = [check for check in hooks.checks if check.action == "tenant.admin"]
    assert asked and all(check.workspace_id is None for check in asked)


def test_me_without_a_user_is_401(client: TestClient) -> None:
    problem(client.get("/v1/me", headers={"X-User": ""}), 401, "unauthenticated")


def test_the_workspace_list_says_what_the_user_may_do_in_each_when_asked(
    client: TestClient, hooks: HeaderHooks
) -> None:
    lab = create(client, "/workspaces", {"name": "Lab"})
    team = create(client, "/workspaces", {"name": "Team"})
    assert call(client, "GET", "/workspaces", status=200)["actions"] is None
    everything = ["book", "book_others", "approve", "override", "admin"]
    page = call(client, "GET", "/workspaces?include=actions", status=200)
    assert page["actions"] == {lab["id"]: everything, team["id"]: everything}
    hooks.refuse = lambda check: (
        check.action == "workspace.override"
        or (check.action == "workspace.approve" and str(getattr(check.target, "id", "")) == lab["id"])
    )
    page = call(client, "GET", "/workspaces?include=actions", status=200)
    assert page["actions"] == {
        lab["id"]: ["book", "book_others", "admin"],
        team["id"]: ["book", "book_others", "approve", "admin"],
    }


def test_actions_cover_only_the_listed_page(client: TestClient) -> None:
    for name in ("A", "B", "C"):
        create(client, "/workspaces", {"name": name})
    page = call(client, "GET", "/workspaces?include=actions&limit=1", status=200)
    assert [item["id"] for item in page["items"]] == list(page["actions"])
    rest = call(client, "GET", f"/workspaces?include=actions&limit=5&cursor={page['next_cursor']}", status=200)
    assert [item["id"] for item in rest["items"]] == list(rest["actions"])
    assert len(rest["items"]) == 2


def test_an_unknown_include_is_422(client: TestClient) -> None:
    assert error_items(client.get("/v1/workspaces?include=actions,secrets")) == [("value.invalid", ["include"])]
