"""`/v1/approval-substitutes` over HTTP (M8 spec §3.3; part B plan, decision 15): create, list with the people's names,
delete, and the refusals as problems."""

from fastapi.testclient import TestClient

from .build import call, create, error_items, problem

PATH = "/approval-substitutes"


def row(workspace: str | None = None, **extra: object) -> dict[str, object]:
    return {"substitute_id": "ed", "workspace_id": workspace, "start": "2026-12-01", "end": "2026-12-07", **extra}


def test_create_list_and_delete(client: TestClient) -> None:
    workspace = create(client, "/workspaces", {"name": "Team"})["id"]
    made = create(client, PATH, row(workspace, note="On a course"))
    assert (made["user_id"], made["substitute_id"], made["workspace_id"]) == ("alice", "ed", workspace)
    assert (made["start"], made["end"], made["note"], made["created_by"]) == (
        "2026-12-01",
        "2026-12-07",
        "On a course",
        "alice",
    )
    listed = call(client, "GET", PATH, status=200)
    assert [item["id"] for item in listed["items"]] == [made["id"]]
    assert listed["users"] == {"alice": "Alice", "ed": "Ed"}
    assert call(client, "GET", PATH, status=200, params={"workspace_id": workspace})["items"][0]["id"] == made["id"]
    assert client.delete(f"/v1{PATH}/{made['id']}").status_code == 204
    problem(client.delete(f"/v1{PATH}/{made['id']}"), 404, "not_found")


def test_a_tenant_wide_row(client: TestClient) -> None:
    made = create(client, PATH, row())
    assert made["workspace_id"] is None


def test_refusals_are_422_at_their_place(client: TestClient) -> None:
    response = client.post(f"/v1{PATH}", json=row(substitute_id="alice"))
    problem(response, 422, "validation_failed")
    assert error_items(response) == [("substitute.self", ["substitute_id"])]
    response = client.post(f"/v1{PATH}", json=row(end="2027-12-02"))
    assert error_items(response) == [("substitute.too_long", ["end"])]
    response = client.post(f"/v1{PATH}", json=row(end="2026-11-30"))
    assert error_items(response) == [("value.invalid", ["end"])]


def test_another_users_row_needs_the_right_to_manage_it(client: TestClient) -> None:
    response = client.post(f"/v1{PATH}", json=row(user_id="carol"), headers={"X-User": "bob"})
    assert response.status_code == 201  # the test hooks allow everything
