"""`GET /v1/principals` (M8 spec §2.1) and `include=users` on `GET /v1/resources`: the request's shapes, the 501
without the host's hook, and tenant isolation."""

from collections.abc import Collection, Mapping, Sequence
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.hooks import FoundPrincipal
from open_scheduler.storage import Database

from .build import call, create, problem
from .conftest import HeaderHooks

DIRECTORY = {"acme": {"u1": "Alice Adams", "bob": "Bob"}, "beta": {"b1": "Beta Person"}}
GROUPS = {"acme": {"g1": "Imaging"}, "beta": {"g9": "Beta group"}}


class SearchHooks(HeaderHooks):
    def search_principals(
        self, tenant_id: str, query: str, kinds: Collection[str], limit: int
    ) -> Sequence[FoundPrincipal]:
        users = [FoundPrincipal("user", id, n) for id, n in DIRECTORY.get(tenant_id, {}).items() if "user" in kinds]
        groups = [FoundPrincipal("group", id, n) for id, n in GROUPS.get(tenant_id, {}).items() if "group" in kinds]
        return [p for p in [*users, *groups] if query.casefold() in p.name.casefold()][:limit]

    def get_groups(self, tenant_id: str, ids: Collection[str]) -> Mapping[str, str]:
        known = GROUPS.get(tenant_id, {})
        return {id: known[id] for id in ids if id in known}


@pytest.fixture
def hooks() -> HeaderHooks:
    return SearchHooks()


def find(client: TestClient, params: Any, *, status: int = 200, tenant: str = "acme") -> Any:
    return call(client, "GET", "/principals", params=params, status=status, headers={"X-Tenant": tenant})


def test_a_search_answers_names(client: TestClient) -> None:
    assert find(client, {"query": "al", "kind": "user"}) == [
        {"kind": "user", "id": "u1", "name": "Alice Adams", "known": True}
    ]
    assert [p["id"] for p in find(client, {"query": "ima"})] == ["g1"]


def test_naming_keeps_unknown_ids(client: TestClient) -> None:
    assert find(client, [("principal", "user:u1"), ("principal", "group:g1"), ("principal", "group:zz")]) == [
        {"kind": "user", "id": "u1", "name": "U1", "known": True},  # users are named by get_user: id, titled here
        {"kind": "group", "id": "g1", "name": "Imaging", "known": True},
        {"kind": "group", "id": "zz", "name": "zz", "known": False},
    ]


@pytest.mark.parametrize(
    "params",
    [
        {"query": "a"},
        {},
        [("query", "al"), ("principal", "user:u1")],
        {"principal": "x"},
        [("principal", f"user:u{i}") for i in range(51)],
        {"query": "al", "kind": "role"},
        {"query": "al", "limit": 21},
    ],
)
def test_bad_requests_are_422(client: TestClient, params: Any) -> None:
    find(client, params, status=422)


def test_only_admins_may_ask(client: TestClient, hooks: HeaderHooks) -> None:
    create(client, "/workspaces", {"name": "Lab"})
    hooks.deny = {"principals.search"}
    problem(client.get("/v1/principals", params={"query": "al"}), 403, "forbidden")
    problem(client.get("/v1/principals", params={"principal": "user:u1"}), 403, "forbidden")


def test_without_the_hook_it_is_501(db: Database) -> None:
    app = create_app(db, HeaderHooks(), load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as plain:
        problem(plain.get("/v1/principals", params={"query": "al"}), 501, "principals.unsupported")
        problem(plain.get("/v1/principals", params={"principal": "user:u1"}), 501, "principals.unsupported")


def test_tenants_are_isolated(client: TestClient) -> None:
    assert find(client, {"query": "beta"}, tenant="acme") == []
    assert find(client, {"principal": "group:g1"}, tenant="beta") == [
        {"kind": "group", "id": "g1", "name": "g1", "known": False}
    ]
    assert [p["id"] for p in find(client, {"query": "beta"}, tenant="beta")] == ["b1", "g9"]


def test_resources_include_users_names_principals(client: TestClient) -> None:
    field = {"key": "qualified", "label": "Qualified", "type": "principals"}
    kind = create(client, "/resource-types", {"name": "Microscope", "field_defs": [field]})
    value = [{"kind": "user", "id": "u1"}, {"kind": "group", "id": "g1"}]
    create(client, "/resources", {"name": "Scope", "resource_type_id": kind["id"], "fields": {"qualified": value}})
    page = call(client, "GET", "/resources", params={"include": "users"}, status=200)
    assert page["users"] == [{"id": "u1", "display_name": "U1"}]  # the test hooks' get_user names by id
    assert page["groups"] == [{"id": "g1", "name": "Imaging"}]
    plain = call(client, "GET", "/resources", status=200)
    assert plain["users"] is None and plain["groups"] is None
    by_id = call(client, "GET", "/resources", params={"id": page["items"][0]["id"], "include": "users"}, status=200)
    assert (by_id["items"], by_id["users"], by_id["groups"]) == (page["items"], page["users"], page["groups"])
    other = call(client, "GET", "/resources", params={"include": "users"}, status=200, headers={"X-Tenant": "beta"})
    assert other == {"items": [], "next_cursor": None, "users": [], "groups": []}
