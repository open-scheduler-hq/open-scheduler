"""Quotas per group over HTTP (M8 spec §14.9): `group_ids`, the balances with their groups' names, the refusals, and
the answers when the groups can't be looked up."""

from collections.abc import Collection, Iterator, Mapping, Sequence
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

from open_scheduler.api import create_app
from open_scheduler.hooks import FoundPrincipal, User
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .build import Lab, booking_body, call, create, error_items, lab, problem
from .conftest import HeaderHooks

PEOPLE = {"acme": {"alice": (), "ann": ("lab-a",), "ben": ("lab-a", "lab-b")}, "globex": {"ann": ("lab-b",)}}
NAMES = {"acme": {"lab-a": "Lab A", "lab-b": "Lab B"}, "globex": {"lab-a": "Globex A"}}


class GroupHooks(HeaderHooks):
    """The tests' host, which knows its people's groups by tenant, and can be down."""

    down = False

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        if self.down:
            raise ConnectionError("the directory is down")
        groups = PEOPLE.get(tenant_id, {}).get(user_id)
        return None if groups is None else User(id=user_id, groups=groups)

    def get_current_user(self, request: Request) -> User | None:
        user = request.headers.get("X-User")
        tenant = self.get_tenant_id(request)
        return User(id=user, groups=PEOPLE.get(tenant, {}).get(user, ())) if user else None

    def search_principals(
        self, tenant_id: str, query: str, kinds: Collection[str], limit: int
    ) -> Sequence[FoundPrincipal]:
        return []

    def get_groups(self, tenant_id: str, ids: Collection[str]) -> Mapping[str, str]:
        return {id: NAMES[tenant_id][id] for id in ids if id in NAMES.get(tenant_id, {})}


@pytest.fixture
def hooks() -> GroupHooks:
    return GroupHooks()


@pytest.fixture
def b(client: TestClient) -> Iterator[TestClient]:
    """The same app for another tenant."""
    with TestClient(client.app, headers={"X-Tenant": "globex", "X-User": "ann"}) as other:
        yield other


def quota_body(team: Lab, **extra: Any) -> dict[str, Any]:
    return {
        "workspace_id": team.workspace,
        "name": "Instrument hours",
        "booking_type_ids": [team.booking_type],
        "unit": "hours",
        "per": "group",
        "group_ids": ["lab-a", "lab-b"],
        "period": "week",
        "allowance": 4,
        **extra,
    }


def hours(start: int, end: int) -> tuple[str, str]:
    return f"2026-12-14T{start:02d}:00:00Z", f"2026-12-14T{end:02d}:00:00Z"


def test_a_quota_per_group_from_its_making_to_a_refusal(client: TestClient) -> None:
    team = lab(client, capacity=9)
    quota = create(client, "/quotas", quota_body(team, group_ids=["lab-a", "lab-b", "lab-a"]))
    assert (quota["per"], quota["group_ids"]) == ("group", ["lab-a", "lab-b"])
    create(client, "/bookings", booking_body(team, *hours(8, 11), booked_for="ann"))
    one = booking_body(team, *hours(12, 13), booked_for="ben")
    two = booking_body(team, *hours(12, 14), booked_for="ben")
    dry = client.post("/v1/bookings", params={"dry_run": True}, json=one)
    assert dry.status_code == 200, dry.text
    assert [(line["subject_name"], line["remaining"]) for line in dry.json()["usage"]] == [("Lab A", 0), ("Lab B", 3)]
    refused = problem(client.post("/v1/bookings", json=two), 422, "validation_failed")
    [item] = refused["errors"]
    assert (item["code"], item["path"]) == ("quota.exceeded", [])
    assert item["params"] | {"group_id": "lab-a", "group_name": "Lab A", "used": 5, "available": 4} == item["params"]
    balances = call(client, "GET", f"/quotas/{quota['id']}/balances", status=200, params={"date": "2026-12-14"})
    assert [(b["subject"], b["subject_name"], b["used"], b["remaining"]) for b in balances["items"]] == [
        ("lab-a", "Lab A", 3, 1),
        ("lab-b", "Lab B", 0, 4),
    ]
    changed = call(client, "PATCH", f"/quotas/{quota['id']}", {"group_ids": ["lab-b"]}, status=200)
    assert changed["group_ids"] == ["lab-b"]
    call(client, "POST", f"/quotas/{quota['id']}/recompute", {"subject": "lab-b"}, status=200)
    create(client, "/bookings", two)


def test_other_quotas_name_no_groups_and_their_balances_no_names(client: TestClient) -> None:
    team = lab(client)
    quota = create(client, "/quotas", {**quota_body(team, per="user"), "group_ids": []})
    assert quota["group_ids"] == []
    [balance] = call(client, "GET", f"/quotas/{quota['id']}/balances", status=200, params={"subject": "ann"})["items"]
    assert balance["subject_name"] is None


def reasons(response: Any) -> list[tuple[list[str | int], object]]:
    return [
        (item["path"], item["params"].get("reason")) for item in problem(response, 422, "validation_failed")["errors"]
    ]


def test_what_group_ids_takes(client: TestClient) -> None:
    team = lab(client)
    without = quota_body(team)
    del without["group_ids"]
    for body in (without, quota_body(team, group_ids=[])):
        assert reasons(client.post("/v1/quotas", json=body)) == [(["group_ids"], "groups_required")]
    assert reasons(client.post("/v1/quotas", json=quota_body(team, per="user"))) == [
        (["group_ids"], "groups_only_per_group")
    ]
    create(client, "/quotas", quota_body(team, group_ids=[f"g{n}" for n in range(50)]))
    many = client.post("/v1/quotas", json=quota_body(team, group_ids=[f"g{n}" for n in range(51)]))
    assert [path for _, path in error_items(many)] == [["group_ids"]]
    for wrong in ("", "x" * 256):
        refused = client.post("/v1/quotas", json=quota_body(team, group_ids=[wrong]))
        assert [path for _, path in error_items(refused)] == [["group_ids", 0]]
    quota = create(client, "/quotas", quota_body(team))["id"]
    assert [path for _, path in error_items(client.patch(f"/v1/quotas/{quota}", json={"group_ids": None}))] == [
        ["group_ids"]
    ]
    assert reasons(client.patch(f"/v1/quotas/{quota}", json={"group_ids": []})) == [(["group_ids"], "groups_required")]
    grant = {"subject": "elsewhere", "amount": 1, "valid_from": "2026-01-01"}
    assert reasons(client.post(f"/v1/quotas/{quota}/grants", json=grant)) == [(["subject"], "group_not_covered")]
    assert reasons(client.post(f"/v1/quotas/{quota}/allowances", json=grant)) == [(["subject"], "group_not_covered")]
    assert reasons(client.get(f"/v1/quotas/{quota}/balances", params={"subject": "elsewhere"})) == [
        (["subject", 0], "group_not_covered")
    ]
    assert reasons(client.post(f"/v1/quotas/{quota}/recompute", json={"subject": "elsewhere"})) == [
        (["subject"], "group_not_covered")
    ]


def test_a_failing_lookup_is_a_503_a_person_can_try_again(client: TestClient, hooks: GroupHooks) -> None:
    team = lab(client, capacity=9)
    create(client, "/quotas", quota_body(team))
    create(client, "/bookings", booking_body(team, *hours(12, 13), booked_for="ann"))
    hooks.down = True
    body = booking_body(team, *hours(8, 9), booked_for="ann")
    answer = problem(client.post("/v1/bookings", json=body), 503, "quota.groups_unavailable")
    assert "ann" not in str(answer) and "Instrument" not in str(answer) and "lab-" not in str(answer)
    # A new quota counts what is booked already.
    problem(client.post("/v1/quotas", json=quota_body(team)), 503, "quota.groups_unavailable")
    create(client, "/bookings", booking_body(team, *hours(14, 15)))  # for nobody: nobody is looked up
    hooks.down = False
    create(client, "/bookings", body)


def test_a_host_that_cant_look_people_up_gets_501(db: Database) -> None:
    class Plain:
        def get_tenant_id(self, request: Request) -> str:
            return "acme"

        def get_current_user(self, request: Request) -> User | None:
            return User(id="alice")

        def authorize(self, check: object) -> bool:
            return True

    with TestClient(create_app(db, Plain(), load_entry_points=False, run_jobs=False)) as plain:
        team = lab(plain)
        problem(plain.post("/v1/quotas", json=quota_body(team)), 501, "quota.groups_unsupported")


def test_a_group_id_two_tenants_share_is_counted_apart(client: TestClient, b: TestClient, hooks: GroupHooks) -> None:
    """Both tenants have an `ann` and a `lab-b`: each tenant's groups, names and usage are its own."""
    ours, theirs = lab(client, capacity=9), lab(b, "Globex", capacity=9)
    quota = create(client, "/quotas", quota_body(ours))["id"]
    other = create(b, "/quotas", quota_body(theirs))["id"]
    create(client, "/bookings", booking_body(ours, *hours(8, 12), booked_for="ann"))  # acme's ann is in lab-a

    def used(c: TestClient, id: str) -> list[tuple[str, str, float]]:
        items = call(c, "GET", f"/quotas/{id}/balances", status=200, params={"date": "2026-12-14"})["items"]
        return [(item["subject"], item["subject_name"], item["used"]) for item in items]

    assert used(client, quota) == [("lab-a", "Lab A", 4), ("lab-b", "Lab B", 0)]
    assert used(b, other) == [("lab-a", "Globex A", 0), ("lab-b", "lab-b", 0)]
    create(b, "/bookings", booking_body(theirs, *hours(8, 11), booked_for="ann"))  # globex's in lab-b
    assert used(b, other) == [("lab-a", "Globex A", 0), ("lab-b", "lab-b", 3)]
    assert used(client, quota) == [("lab-a", "Lab A", 4), ("lab-b", "Lab B", 0)]
    grant = {"subject": "lab-a", "amount": 1, "valid_from": "2026-01-01"}
    problem(b.post(f"/v1/quotas/{quota}/grants", json=grant), 404, "not_found")
    problem(b.patch(f"/v1/quotas/{quota}", json={"group_ids": ["lab-b"]}), 404, "not_found")
    problem(b.get(f"/v1/quotas/{quota}/balances", params={"subject": "lab-a"}), 404, "not_found")
    assert call(client, "GET", f"/quotas/{quota}", status=200)["group_ids"] == ["lab-a", "lab-b"]


def test_a_quota_whose_groups_are_all_gone_still_reads(
    client: TestClient, b: TestClient, db: Database, hooks: GroupHooks
) -> None:
    team, theirs = lab(client), lab(b, "Globex")
    quota = create(client, "/quotas", quota_body(team, group_ids=["lab-b"]))["id"]
    other = create(b, "/quotas", quota_body(theirs, group_ids=["lab-b"]))["id"]
    Scheduler(db, hooks, load_entry_points=False).purge_group("acme", "lab-b")  # the host's own call, not a route
    assert call(client, "GET", f"/quotas/{quota}", status=200)["group_ids"] == []
    assert call(client, "GET", f"/quotas/{quota}/balances", status=200)["items"] == []
    assert call(client, "PATCH", f"/quotas/{quota}", {"name": "Old limit"}, status=200)["name"] == "Old limit"
    assert call(b, "GET", f"/quotas/{other}", status=200)["group_ids"] == ["lab-b"]  # the other tenant's stays
