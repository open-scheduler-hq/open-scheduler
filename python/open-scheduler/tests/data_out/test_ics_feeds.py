"""Calendar feeds and their secrets (M4 spec §12.1–§12.3, §12.7): a feed is its owner's; its address holds a secret
that is answered once, when the feed is made or the secret rotated, and stored only as a hash."""

import hashlib
import json
import re
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import Engine, inspect, select
from sqlalchemy.orm import Session

from open_scheduler.api import create_app
from open_scheduler.data_out.ics_feeds import IcsFeed, IcsSecret
from open_scheduler.data_out.ics_plugin import IcsPlugin
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.plugins import Plugins
from open_scheduler.storage import Database, migrate, schema_diff
from open_scheduler.storage.migrate import downgrade_plugin

from ..api.build import call, create, error_items, problem
from ..storage.conftest import empty_engine
from .conftest import HeaderHooks

__all__ = ["empty_engine"]  # a fixture

FEEDS = "/plugins/ics/feeds"
FEED_PATH = re.compile(r"/v1/plugins/ics/f/([A-Za-z0-9_-]{43})\.ics")
BOB = {"X-User": "bob"}
GLOBEX = {"X-Tenant": "globex"}
ICS_TABLES = {"osp_ics_feed", "osp_ics_secret", "osp_ics_alembic_version"}


def secret_of(feed: dict[str, Any]) -> str:
    """The secret in a feed's `path`, which has the form the spec gives (§12.2)."""
    found = FEED_PATH.fullmatch(feed["path"])
    assert found is not None, feed["path"]
    return found.group(1)


def hashed(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def stored_secrets(db: Database) -> list[dict[str, Any]]:
    with db.engine.connect() as connection:
        return [dict(row) for row in connection.execute(select(IcsSecret.__table__)).mappings()]


def stored_feeds(db: Database) -> list[dict[str, Any]]:
    with db.engine.connect() as connection:
        return [dict(row) for row in connection.execute(select(IcsFeed.__table__)).mappings()]


def without_address(feed: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in feed.items() if key not in ("url", "path")}


@pytest.fixture
def lab(client: TestClient) -> str:
    return create(client, "/workspaces", {"name": "Lab"})["id"]


@pytest.fixture
def private_client(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    """A host whose `IcsPlugin` lets feeds include private data (§12.7)."""
    app = create_app(db, hooks, plugins=[IcsPlugin(allow_private=True)], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


class NoLookup:
    """Hooks written for M3: no `get_user`."""

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return User(id="alice")

    def authorize(self, check: AuthCheck) -> bool:
        return True


def test_without_get_user_the_plugin_leaves_itself_out(db: Database) -> None:
    with TestClient(create_app(db, NoLookup(), load_entry_points=False, run_jobs=False)) as c:
        names = {p["name"] for p in call(c, "GET", "/plugins", status=200)}
        assert ("csv" in names, "ics" in names) == (True, False)
        problem(c.get(f"/v1{FEEDS}"), 404, "not_found")
        problem(c.post(f"/v1{FEEDS}", json={"name": "Mine"}), 404, "not_found")


def test_with_get_user_the_plugin_is_listed(client: TestClient) -> None:
    [ics] = [p for p in call(client, "GET", "/plugins", status=200) if p["name"] == "ics"]
    assert (ics["builtin"], ics["routes"]) == (True, True)
    assert ics["messages"]["ics.busy"] == "Busy"
    german = call(client, "GET", "/plugins", status=200, params={"locale": "de"})
    assert next(p for p in german if p["name"] == "ics")["messages"]["ics.busy"] == "Belegt"


def test_creating_a_feed_answers_its_address_once(client: TestClient, db: Database, lab: str) -> None:
    feed = create(client, FEEDS, {"name": "Lab shifts", "workspace_ids": [lab]})
    secret = secret_of(feed)
    assert feed["url"] == f"http://testserver{feed['path']}"
    assert {k: v for k, v in feed.items() if k not in ("id", "created_at", "updated_at", "url", "path")} == {
        "owner": "alice",
        "name": "Lab shifts",
        "workspace_ids": [lab],
        "mine": True,
        "for_me": False,
        "resource_ids": [],
        "booking_type_ids": [],
        "statuses": ["confirmed", "requested"],
        "details": False,
        "include_private": False,
        "locale": "en",
        "last_fetched_at": None,
    }
    read = call(client, "GET", f"{FEEDS}/{feed['id']}", status=200)
    assert read == without_address(feed)
    listed = call(client, "GET", FEEDS, status=200)
    assert listed == {"items": [read], "next_cursor": None}
    assert stored_secrets(db) == [
        {"hash": hashed(secret), "tenant_id": "acme", "feed_id": uuid.UUID(feed["id"]), "owner": "alice"}
    ]
    for answer in (read, listed, stored_feeds(db), stored_secrets(db)):
        assert secret not in json.dumps(answer, default=str)


def test_the_url_is_the_request_s_own_behind_a_mount(db: Database, hooks: HeaderHooks) -> None:
    host = FastAPI()
    host.mount("/scheduler", create_app(db, hooks, load_entry_points=False, run_jobs=False))
    with TestClient(host, base_url="https://calendar.example", headers={"X-User": "alice"}) as c:
        response = c.post(f"/scheduler/v1{FEEDS}", json={"name": "Mine"})
    assert response.status_code == 201, response.text
    feed = response.json()
    secret_of(feed)
    assert feed["url"] == f"https://calendar.example/scheduler{feed['path']}"


def test_each_secret_is_new(client: TestClient) -> None:
    secrets = {secret_of(create(client, FEEDS, {"name": f"Feed {n}"})) for n in range(5)}
    assert len(secrets) == 5


def test_a_feed_takes_its_settings(client: TestClient, lab: str) -> None:
    lab_type = create(client, "/booking-types", {"workspace_id": lab, "name": "Shift", "color": "#336699"})["id"]
    body = {
        "name": "Shifts",
        "workspace_ids": [lab],
        "mine": False,
        "for_me": True,
        "resource_ids": [str(uuid.uuid4())],
        "booking_type_ids": [lab_type],
        "statuses": ["confirmed"],
        "details": True,
        "locale": "de-AT",
    }
    feed = create(client, FEEDS, body)
    assert {key: feed[key] for key in body} == body


@pytest.mark.parametrize(
    ("change", "path"),
    [
        ({"name": ""}, ["name"]),
        ({"name": "x" * 201}, ["name"]),
        ({"statuses": []}, ["statuses"]),
        ({"statuses": ["declined"]}, ["statuses", 0]),
        ({"statuses": ["confirmed", "confirmed"]}, ["statuses", 1]),
        ({"locale": "e"}, ["locale"]),
        ({"locale": "en US"}, ["locale"]),
        ({"resource_ids": ["not-an-id"]}, ["resource_ids", 0]),
        ({"name": "a\x00b"}, ["name"]),
        ({"colour": "red"}, ["colour"]),
    ],
)
def test_a_feed_s_settings_are_checked(client: TestClient, change: dict[str, Any], path: list[Any]) -> None:
    [(_, found)] = error_items(client.post(f"/v1{FEEDS}", json={"name": "Mine", **change}))
    assert found == path
    feed = create(client, FEEDS, {"name": "Mine"})
    [(_, found)] = error_items(client.patch(f"/v1{FEEDS}/{feed['id']}", json=change))
    assert found == path


@pytest.mark.parametrize(
    "field", ["name", "workspace_ids", "mine", "for_me", "statuses", "details", "include_private", "locale"]
)
def test_a_change_can_t_clear_a_setting(client: TestClient, field: str) -> None:
    feed = create(client, FEEDS, {"name": "Mine"})
    assert error_items(client.patch(f"/v1{FEEDS}/{feed['id']}", json={field: None})) == [("value.invalid", [field])]


def test_each_named_workspace_must_exist_once(client: TestClient, lab: str) -> None:
    missing = str(uuid.uuid4())
    response = client.post(f"/v1{FEEDS}", json={"name": "Mine", "workspace_ids": [lab, missing, lab]})
    assert error_items(response) == [
        ("reference.not_found", ["workspace_ids", 1]),
        ("value.invalid", ["workspace_ids", 2]),
    ]


def test_each_named_workspace_needs_workspace_view(client: TestClient, hooks: HeaderHooks, lab: str) -> None:
    office = create(client, "/workspaces", {"name": "Office"})["id"]
    hooks.refuse = lambda check: check.action == "workspace.view" and str(check.workspace_id) == office
    problem(client.post(f"/v1{FEEDS}", json={"name": "Both", "workspace_ids": [lab, office]}), 403, "forbidden")
    feed = create(client, FEEDS, {"name": "Lab", "workspace_ids": [lab]})
    path = f"/v1{FEEDS}/{feed['id']}"
    problem(client.patch(path, json={"workspace_ids": [lab, office]}), 403, "forbidden")
    assert call(client, "PATCH", path[3:], {"name": "Renamed"}, status=200)["workspace_ids"] == [lab]
    every = create(client, FEEDS, {"name": "Every workspace"})  # each fetch reads the ones the owner may view
    assert every["workspace_ids"] == []


def test_a_change_may_keep_a_workspace_deleted_since(client: TestClient, lab: str) -> None:
    office = create(client, "/workspaces", {"name": "Office"})["id"]
    feed = create(client, FEEDS, {"name": "Mine", "workspace_ids": [lab, office]})
    call(client, "DELETE", f"/workspaces/{office}", status=204)
    changed = call(client, "PATCH", f"{FEEDS}/{feed['id']}", {"workspace_ids": [office, lab]}, status=200)
    assert changed["workspace_ids"] == [office, lab]
    response = client.patch(f"/v1{FEEDS}/{feed['id']}", json={"workspace_ids": [office, str(uuid.uuid4())]})
    assert error_items(response) == [("reference.not_found", ["workspace_ids", 1])]


def test_private_data_is_refused_unless_the_plugin_allows_it(client: TestClient, lab: str) -> None:
    response = client.post(f"/v1{FEEDS}", json={"name": "Mine", "workspace_ids": [lab], "include_private": True})
    body = problem(response, 422, "validation_failed")
    assert body["errors"] == [
        {"code": "ics.private_not_allowed", "path": ["include_private"], "params": {}, "overridable": False}
    ]
    feed = create(client, FEEDS, {"name": "Mine", "workspace_ids": [lab]})
    path = f"{FEEDS}/{feed['id']}"
    assert error_items(client.patch(f"/v1{path}", json={"include_private": True})) == [
        ("ics.private_not_allowed", ["include_private"])
    ]
    assert call(client, "PATCH", path, {"include_private": False}, status=200)["include_private"] is False


def test_private_data_needs_view_private_in_each_named_workspace(
    private_client: TestClient, hooks: HeaderHooks
) -> None:
    lab = create(private_client, "/workspaces", {"name": "Lab"})["id"]
    office = create(private_client, "/workspaces", {"name": "Office"})["id"]
    hooks.refuse = lambda check: check.action == "workspace.view_private" and str(check.workspace_id) == office
    body = {"name": "Mine", "include_private": True}
    problem(private_client.post(f"/v1{FEEDS}", json={**body, "workspace_ids": [lab, office]}), 403, "forbidden")
    feed = create(private_client, FEEDS, {**body, "workspace_ids": [lab]})
    assert feed["include_private"] is True
    path = f"/v1{FEEDS}/{feed['id']}"
    problem(private_client.patch(path, json={"workspace_ids": [lab, office]}), 403, "forbidden")
    assert call(private_client, "PATCH", path[3:], {"name": "Renamed"}, status=200)["name"] == "Renamed"
    plain = create(private_client, FEEDS, {"name": "Office", "workspace_ids": [office]})
    problem(private_client.patch(f"/v1{FEEDS}/{plain['id']}", json={"include_private": True}), 403, "forbidden")
    # Of every workspace: each fetch asks in each workspace it reads (§12.4), so nothing is asked now.
    assert create(private_client, FEEDS, body)["include_private"] is True


def test_a_user_has_at_most_50_feeds(client: TestClient) -> None:
    feeds = [create(client, FEEDS, {"name": f"Feed {n}"}) for n in range(50)]
    body = problem(client.post(f"/v1{FEEDS}", json={"name": "One more"}), 422, "validation_failed")
    assert body["errors"] == [{"code": "ics.too_many_feeds", "path": [], "params": {"max": 50}, "overridable": False}]
    call(client, "POST", FEEDS, {"name": "Bob's"}, status=201, headers=BOB)  # each user has their own
    call(client, "POST", FEEDS, {"name": "Globex"}, status=201, headers=GLOBEX)  # and in each tenant
    call(client, "DELETE", f"{FEEDS}/{feeds[0]['id']}", status=204)
    create(client, FEEDS, {"name": "In its place"})


def test_the_limit_is_the_plugin_s(db: Database, hooks: HeaderHooks) -> None:
    app = create_app(db, hooks, plugins=[IcsPlugin(max_feeds_per_user=1)], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        create(c, FEEDS, {"name": "One"})
        assert error_items(c.post(f"/v1{FEEDS}", json={"name": "Two"})) == [("ics.too_many_feeds", [])]


def test_only_the_owner_reads_changes_rotates_and_deletes_a_feed(client: TestClient, hooks: HeaderHooks) -> None:
    hooks.refuse = lambda check: check.user.id == "bob" and check.action == "tenant.admin"
    feed = create(client, FEEDS, {"name": "Mine"})
    path = f"/v1{FEEDS}/{feed['id']}"
    for method, body in (("GET", None), ("PATCH", {"name": "Bob's"}), ("DELETE", None)):
        problem(client.request(method, path, json=body, headers=BOB), 404, "not_found")
    problem(client.post(f"{path}/rotate", headers=BOB), 404, "not_found")
    assert call(client, "GET", FEEDS, status=200, headers=BOB)["items"] == []
    change = {
        "name": "Shifts",
        "mine": False,
        "for_me": True,
        "statuses": ["requested"],
        "details": True,
        "locale": "de",
    }
    changed = call(client, "PATCH", path[3:], change, status=200)
    assert {key: changed[key] for key in change} == change
    assert call(client, "GET", path[3:], status=200) == changed
    call(client, "DELETE", path[3:], status=204)
    problem(client.get(path), 404, "not_found")
    problem(client.get(f"/v1{FEEDS}/{uuid.uuid4()}"), 404, "not_found")


def test_a_tenant_admin_lists_every_feed_and_revokes_any(client: TestClient, db: Database, hooks: HeaderHooks) -> None:
    mine = create(client, FEEDS, {"name": "Alice's"})
    bobs = call(client, "POST", FEEDS, {"name": "Bob's"}, status=201, headers=BOB)
    call(client, "POST", FEEDS, {"name": "Globex"}, status=201, headers=GLOBEX)
    every = call(client, "GET", FEEDS, status=200, params={"all": "true"})["items"]
    assert [(f["name"], f["owner"]) for f in every] == [("Alice's", "alice"), ("Bob's", "bob")]
    assert call(client, "GET", FEEDS, status=200)["items"] == [without_address(mine)]
    first = call(client, "GET", FEEDS, status=200, params={"all": "true", "limit": 1})
    assert [f["name"] for f in first["items"]] == ["Alice's"]
    second = call(client, "GET", FEEDS, status=200, params={"all": "true", "limit": 1, "cursor": first["next_cursor"]})
    assert ([f["name"] for f in second["items"]], second["next_cursor"]) == (["Bob's"], None)
    assert error_items(client.get(f"/v1{FEEDS}", params={"cursor": "%%%"})) == [("value.invalid", ["cursor"])]
    problem(client.get(f"/v1{FEEDS}/{bobs['id']}"), 404, "not_found")  # reading stays the owner's
    call(client, "DELETE", f"{FEEDS}/{bobs['id']}", status=204)  # revoking is an admin's too
    assert sorted((row["tenant_id"], row["owner"]) for row in stored_secrets(db)) == [
        ("acme", "alice"),
        ("globex", "alice"),
    ]
    assert {row["feed_id"] for row in stored_secrets(db)} == {row["id"] for row in stored_feeds(db)}
    hooks.deny = {"tenant.admin"}
    problem(client.get(f"/v1{FEEDS}", params={"all": "true"}), 403, "forbidden")
    problem(client.delete(f"/v1{FEEDS}/{mine['id']}", headers=BOB), 404, "not_found")


def test_rotating_gives_a_new_secret_and_drops_the_old_one(client: TestClient, db: Database) -> None:
    feed = create(client, FEEDS, {"name": "Mine"})
    rotated = call(client, "POST", f"{FEEDS}/{feed['id']}/rotate", status=200)
    assert secret_of(rotated) != secret_of(feed)
    assert rotated["url"] == f"http://testserver{rotated['path']}"
    same = ("id", "owner", "name", "created_at")
    assert {key: rotated[key] for key in same} == {key: feed[key] for key in same}
    assert [row["hash"] for row in stored_secrets(db)] == [hashed(secret_of(rotated))]


def test_deleting_a_feed_deletes_its_secret(client: TestClient, db: Database) -> None:
    feed = create(client, FEEDS, {"name": "Mine"})
    kept = create(client, FEEDS, {"name": "Kept"})
    call(client, "DELETE", f"{FEEDS}/{feed['id']}", status=204)
    assert [row["feed_id"] for row in stored_secrets(db)] == [uuid.UUID(kept["id"])]


@pytest.mark.parametrize(("tenant_id", "ended"), [(None, 3), ("globex", 1), ("initech", 0)])
def test_a_host_ends_a_person_s_addresses_in_every_tenant_or_in_one(
    client: TestClient, db: Database, tenant_id: str | None, ended: int
) -> None:
    """User ids are the host's: where `alice` of one tenant isn't `alice` of another, it names the tenant."""
    create(client, FEEDS, {"name": "Mine"})
    create(client, FEEDS, {"name": "Mine too"})
    call(client, "POST", FEEDS, {"name": "The other Alice's"}, status=201, headers=GLOBEX)
    bobs = call(client, "POST", FEEDS, {"name": "Bob's"}, status=201, headers={**GLOBEX, **BOB})
    with Session(db.engine) as s, s.begin():
        assert IcsPlugin().revoke_addresses(s, "alice", tenant_id=tenant_id) == ended
    left = sorted((row["tenant_id"], row["owner"]) for row in stored_secrets(db))
    mine, others = [("acme", "alice")] * 2, [("globex", "alice")]
    kept = {None: [], "globex": mine, "initech": mine + others}[tenant_id]
    assert left == sorted([*kept, ("globex", "bob")])
    assert len(stored_feeds(db)) == 4  # the feeds stay
    assert client.get(bobs["path"]).status_code == 200


def test_another_tenant_sees_none_of_the_feeds(client: TestClient, lab: str) -> None:
    feed = create(client, FEEDS, {"name": "Acme", "workspace_ids": [lab]})
    path = f"/v1{FEEDS}/{feed['id']}"
    for method, body in (("GET", None), ("PATCH", {"name": "Globex"}), ("DELETE", None)):
        problem(client.request(method, path, json=body, headers=GLOBEX), 404, "not_found")
    problem(client.post(f"{path}/rotate", headers=GLOBEX), 404, "not_found")
    for params in ({}, {"all": "true"}):
        assert call(client, "GET", FEEDS, status=200, headers=GLOBEX, params=params)["items"] == []
    response = client.post(f"/v1{FEEDS}", json={"name": "Globex", "workspace_ids": [lab]}, headers=GLOBEX)
    assert error_items(response) == [("reference.not_found", ["workspace_ids", 0])]
    assert call(client, "GET", path[3:], status=200) == without_address(feed)


@pytest.mark.parametrize(
    "settings",
    [
        {"past_days": 100, "future_days": 301},
        {"past_days": -1},
        {"future_days": -1},
        {"past_days": 0, "future_days": 0},
        {"max_events": 0},
        {"max_feeds_per_user": 0},
    ],
)
def test_settings_out_of_range_are_refused(settings: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        IcsPlugin(**settings)


def test_the_windows_may_add_up_to_400_days() -> None:
    plugin = IcsPlugin(past_days=35, future_days=365)
    assert (plugin.settings.past_days, plugin.settings.future_days, plugin.settings.allow_private) == (35, 365, False)


def test_the_feeds_tables_have_a_history_of_their_own(empty_engine: Engine) -> None:
    migrate(empty_engine, load_entry_points=False)
    assert set(inspect(empty_engine).get_table_names()) >= ICS_TABLES
    assert schema_diff(empty_engine, plugin="ics") == []
    downgrade_plugin(empty_engine, Plugins([], load_entry_points=False), "ics", "base")
    assert not ICS_TABLES & set(inspect(empty_engine).get_table_names())
    assert schema_diff(empty_engine) == []  # the core's tables are as they were
    migrate(empty_engine, load_entry_points=False)
    assert set(inspect(empty_engine).get_table_names()) >= ICS_TABLES
    assert schema_diff(empty_engine, plugin="ics") == []
