"""Tenant isolation of Gantt plans' routes (CLAUDE.md §4.12, mandatory for every endpoint): acme's admin with globex's
plan gets the 404 of a plan that isn't there, lists never cross, an account that is in both organizations has in each
only what it has there, and globex's records stay as they were."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.hooks import User
from open_scheduler.storage import Database

from .gantt_helpers import API, BASICS, GANTT, NOWHERE, PLANS, TABLES, activate_gantt
from .helpers import OWNER
from .people_helpers import PEOPLE, Place, place_at


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        activate_gantt(made)
        yield made


def _theirs(place: Place) -> dict[str, str]:
    """Globex with Gantt plans: an open plan of its owner, with `gina` its viewer."""

    def call(method: str, path: str, body: Any = None, *, status: int) -> Any:
        return place.call(method, path, body, status=status, tenant="globex")

    with place.scheduler.session("globex", User(id=OWNER)) as session:
        session.products.activate(GANTT, {"first_plan": "Hermes"}, parameters=BASICS)
    place.hooks.known.add("gina")
    person = call("POST", PEOPLE, {"name": "Gina"}, status=201)["id"]
    call("POST", f"{PEOPLE}/{person}/link", {"user_id": "gina"}, status=200)
    place.run_jobs()
    (plan,) = call("GET", PLANS, status=200)["items"]
    call("PUT", f"{PLANS}/{plan['id']}/members/gina", {"role": "viewer"}, status=200)
    return {"plan": plan["id"], "user": "gina"}


def _state(place: Place, ids: dict[str, str]) -> list[Any]:
    paths = (API, PLANS, f"{PLANS}/{ids['plan']}", f"{PLANS}/{ids['plan']}/members")
    return [place.call("GET", path, status=200, tenant="globex") for path in paths]


# Each route of one plan. Later parts add theirs.
ROUTES: list[tuple[str, str, Any]] = [
    ("GET", "/plans/{plan}", None),
    ("PATCH", "/plans/{plan}", {"name": "Taken over"}),
    ("DELETE", "/plans/{plan}", None),
    ("GET", "/plans/{plan}/members", None),
    ("PUT", "/plans/{plan}/members/{user}", {"role": "manager"}),
    ("DELETE", "/plans/{plan}/members/{user}", None),
    ("GET", "/plans/{plan}/people", None),
    ("POST", "/plans/{plan}/changes", {"id": NOWHERE, "operations": [{"op": "plan.change", "start": "2027-03-01"}]}),
    ("GET", "/plans/{plan}/changes?since=0", None),
    ("GET", "/plans/{plan}/history", None),
    ("POST", "/plans/{plan}/undo", {"id": NOWHERE}),
    ("POST", "/plans/{plan}/redo", {"id": NOWHERE}),
    ("POST", "/plans/{plan}/undo", {"id": NOWHERE, "skip": NOWHERE}),
    ("POST", "/plans/{plan}/redo", {"id": NOWHERE, "skip": NOWHERE}),
]


def test_gantt_isolation(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place, ids)
    for method, path, body in ROUTES:
        refused = place.call(method, API + path.format(**ids), body, status=404)
        nowhere = place.call(method, API + path.format(**{**ids, "plan": NOWHERE}), body, status=404)
        assert refused["code"] == "products.not_a_gantt_plan"
        assert {**refused, "instance": None} == {**nowhere, "instance": None}, (method, path)
    assert _state(place, ids) == before


def test_lists_never_cross(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place, ids)
    mine = place.call("GET", API, status=200)
    assert mine["workspace_id"] != before[0]["workspace_id"]
    assert place.call("GET", PLANS, status=200)["items"] == []
    assert place.call("GET", PLANS, status=200, params={"q": "hermes"})["items"] == []
    made = place.call("POST", PLANS, {"name": "Hermes"}, status=201)  # only theirs
    assert [p["id"] for p in place.call("GET", PLANS, status=200)["items"]] == [made["id"]]
    offered = place.call("GET", f"{PLANS}/{made['id']}/people", status=200)["items"]
    assert "gina" not in {p["user_id"] for p in offered}
    assert _state(place, ids) == before


def test_their_people_are_nobody_here(place: Place) -> None:
    """The host knows `gina` in both organizations here, but acme's People doesn't."""
    _theirs(place)
    plan = place.call("POST", PLANS, {"name": "Mine"}, status=201)["id"]
    for method, path, body in (
        ("PUT", f"{PLANS}/{plan}/members/gina", {"role": "viewer"}),
        ("PATCH", f"{PLANS}/{plan}", {"owner_id": "gina"}),
    ):
        refused = place.call(method, path, body, status=422)
        assert refused["errors"][0]["code"] == "products.gantt_no_candidate"


def test_a_role_in_one_organization_gives_nothing_in_the_other(place: Place) -> None:
    _theirs(place)
    place.call("POST", PLANS, {"name": "Mine"}, status=403, user="pia", tenant="globex")  # a planner in acme


def test_a_tenant_without_the_product_gets_gantt_missing(place: Place) -> None:
    ids = _theirs(place)
    for method, path, body in (("GET", "", None), ("GET", "/plans", None), ("POST", "/plans", {"name": "X"}), *ROUTES):
        missing = place.call(method, API + path.format(**ids), body, status=409, tenant="initech")
        assert missing["code"] == "products.gantt_missing"


def test_deleting_a_tenant_leaves_no_row(place: Place) -> None:
    _theirs(place)
    place.call("POST", PLANS, {"name": "Mine"}, status=201)
    place.scheduler.delete_tenant("globex")
    with place.scheduler.db.engine.connect() as connection:
        for model in TABLES:
            tenants = connection.execute(select(model.__table__.c.tenant_id, func.count()).group_by("tenant_id"))
            assert "globex" not in {tenant for tenant, _ in tenants}, model.__tablename__
    assert [p["name"] for p in place.call("GET", PLANS, status=200)["items"]] == ["Mine"]
