"""Tenant isolation of Gantt plans' routes (CLAUDE.md §4.12, mandatory for every endpoint): acme's admin with globex's
plan gets the 404 of a plan that isn't there, lists never cross, an account that is in both organizations has in each
only what it has there, and globex's records stay as they were."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.hooks import User
from open_scheduler.storage import Database

from .gantt_helpers import API, BASICS, GANTT, NOWHERE, PLANS, TABLES, activate_gantt
from .helpers import OWNER
from .people_helpers import PEOPLE, Place, place_at
from .test_gantt_views import EMPTY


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
    budget = {"key": "budget", "label": "Secret budget", "type": "number"}
    call("PATCH", f"{PLANS}/{plan['id']}/settings", {"fields": [budget], "totals": {"budget": "sum"}}, status=200)
    period, task = str(uuid.uuid4()), str(uuid.uuid4())
    marked = [{**MARK, "id": period}, {"op": "task.add", "id": task, "name": "Dig", "fields": {"budget": 5}}]
    call("POST", f"{PLANS}/{plan['id']}/changes", {"id": str(uuid.uuid4()), "operations": marked}, status=200)
    view = call("POST", f"{PLANS}/{plan['id']}/views", {**VIEW, "name": "Secret view"}, status=201)["id"]
    template = call("POST", f"{PLANS}/{plan['id']}/template", {"name": "Secret template"}, status=201)["id"]
    workspace = call("GET", API, status=200)["workspace_id"]
    ids = {"plan": plan["id"], "period": period, "task": task, "view": view, "template": template}
    return {**ids, "user": "gina", "workspace": workspace}


def _state(place: Place, ids: dict[str, str]) -> list[Any]:
    paths = (API, PLANS, *(f"{PLANS}/{ids['plan']}{part}" for part in ("", "/members", "/views")))
    paths = (*paths, f"{API}/plan-templates?workspace_id={ids['workspace']}")
    return [place.call("GET", path, status=200, tenant="globex") for path in paths]


MARK: Any = {"op": "period.add", "name": "Sprint", "color": "#112233", "start": "2027-03-01", "end": "2027-03-15"}
VIEW: Any = {"name": "Mine", "shared": True, "settings": EMPTY}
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
    ("POST", "/plans/{plan}/changes", {"id": NOWHERE, "operations": [{**MARK, "id": NOWHERE}]}),
    ("GET", "/plans/{plan}/changes?since=0", None),
    ("PATCH", "/plans/{plan}/settings", {"words": {"task": "Taken"}}),
    ("PATCH", "/plans/{plan}/settings?dry_run=true", {"fields": []}),
    ("GET", "/plans/{plan}/history", None),
    ("POST", "/plans/{plan}/undo", {"id": NOWHERE}),
    ("POST", "/plans/{plan}/redo", {"id": NOWHERE}),
    ("POST", "/plans/{plan}/undo", {"id": NOWHERE, "skip": NOWHERE}),
    ("POST", "/plans/{plan}/redo", {"id": NOWHERE, "skip": NOWHERE}),
    ("GET", "/plans/{plan}/views", None),
    ("POST", "/plans/{plan}/views", VIEW),
    ("POST", "/plans/{plan}/views", {**VIEW, "shared": False}),
    ("POST", "/plans/{plan}/template", {"name": "Taken"}),
    ("POST", "/plans/{plan}/copy", {"name": "Taken"}),
]
# Those of something else, with what it is when it isn't there.
OTHERS: list[tuple[str, str, Any, str]] = [
    ("PATCH", "/views/{view}", {"name": "Taken over"}, "products.not_a_gantt_view"),
    ("DELETE", "/views/{view}", None, "products.not_a_gantt_view"),
    ("PATCH", "/plan-templates/{template}", {"name": "Taken over"}, "products.not_a_gantt_template"),
    ("DELETE", "/plan-templates/{template}", None, "products.not_a_gantt_template"),
    ("GET", "/plan-templates?workspace_id={workspace}", None, "not_found"),
]


def test_gantt_isolation(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place, ids)
    known = {"user": ids["user"], **dict.fromkeys(("plan", "view", "template", "workspace"), NOWHERE)}
    for method, path, body, code in (*((*route, "products.not_a_gantt_plan") for route in ROUTES), *OTHERS):
        refused = place.call(method, API + path.format(**ids), body, status=404)
        nowhere = place.call(method, API + path.format(**known), body, status=404)
        assert refused["code"] == code
        told = [{**answer, "instance": None, "detail": None} for answer in (refused, nowhere)]
        assert told[0] == told[1], (method, path)
        assert nowhere["detail"] == refused["detail"].replace(ids["workspace"], NOWHERE)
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


def test_their_template_makes_no_plan_here(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place, ids)
    answers = [
        place.call("POST", PLANS, {"name": "Mine", "template": template}, status=422)
        for template in (ids["template"], NOWHERE)
    ]
    assert answers[0] == answers[1]
    assert answers[0]["errors"][0]["code"] == "products.not_a_gantt_template"
    mine = place.call("GET", API, status=200)["workspace_id"]
    listed = place.call("GET", f"{API}/plan-templates", status=200, params={"workspace_id": mine})["items"]
    assert all(each["built_in"] for each in listed)
    plan = place.call("POST", PLANS, {"name": "Mine"}, status=201)["id"]
    place.call("POST", f"{PLANS}/{plan}/template", {"name": "Secret template"}, status=201)  # only theirs
    assert place.call("GET", f"{PLANS}/{plan}/views", status=200)["items"] == []
    copied = {"op": "group.copy", "id": ids["task"], "new_id": str(uuid.uuid4())}
    gone = place.call("POST", f"{PLANS}/{plan}/changes", {"id": str(uuid.uuid4()), "operations": [copied]}, status=422)
    assert gone["errors"][0]["code"] == "products.gantt_task_gone"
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


def test_what_their_plan_has_is_not_reached_from_one_here(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place, ids)
    mine = place.call("POST", PLANS, {"name": "Mine"}, status=201)["id"]

    def change(operation: Any, status: int) -> Any:
        body = {"id": str(uuid.uuid4()), "operations": [operation]}
        answer = place.call("POST", f"{PLANS}/{mine}/changes", body, status=status)
        return {**answer, "instance": None}

    for kind, operation in (
        ("period", {"op": "period.change", "name": "Taken"}),
        ("period", {"op": "period.delete"}),
        ("task", {"op": "task.change", "version": 1, "fields": {"budget": 1}}),
    ):
        gone = change({**operation, "id": ids[kind]}, 422)
        assert gone == change({**operation, "id": NOWHERE}, 422)
        assert gone["errors"][0]["code"] == f"products.gantt_{kind}_gone"
    assert change({**MARK, "id": ids["period"]}, 409)["code"] == "products.gantt_id_taken"
    assert place.call("GET", f"{PLANS}/{mine}", status=200)["settings"]["fields"] == []
    assert _state(place, ids) == before


def test_a_role_in_one_organization_gives_nothing_in_the_other(place: Place) -> None:
    ids = _theirs(place)
    place.call("POST", PLANS, {"name": "Mine"}, status=403, user="pia", tenant="globex")  # a planner in acme
    templates = f"{API}/plan-templates?workspace_id={ids['workspace']}"
    place.call("GET", templates, status=403, user="pia", tenant="globex")


def test_a_tenant_without_the_product_gets_gantt_missing(place: Place) -> None:
    ids = _theirs(place)
    for method, path, body in (("GET", "", None), ("GET", "/plans", None), ("POST", "/plans", {"name": "X"}), *ROUTES):
        missing = place.call(method, API + path.format(**ids), body, status=409, tenant="initech")
        assert missing["code"] == "products.gantt_missing"
    for method, path, body, code in OTHERS:  # without the product, none of these is there
        missing = place.call(method, API + path.format(**ids), body, status=404, tenant="initech")
        assert missing["code"] == code


def test_deleting_a_tenant_leaves_no_row(place: Place) -> None:
    _theirs(place)
    place.call("POST", PLANS, {"name": "Mine"}, status=201)
    place.scheduler.delete_tenant("globex")
    with place.scheduler.db.engine.connect() as connection:
        for model in TABLES:
            tenants = connection.execute(select(model.__table__.c.tenant_id, func.count()).group_by("tenant_id"))
            assert "globex" not in {tenant for tenant, _ in tenants}, model.__tablename__
    assert [p["name"] for p in place.call("GET", PLANS, status=200)["items"]] == ["Mine"]
