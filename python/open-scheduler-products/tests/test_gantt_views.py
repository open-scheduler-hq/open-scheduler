"""A Gantt plan's saved views (M12 spec §4.2, §5.1): personal ones and shared ones, who sees and changes which, what
a view may say, and what is left of it once a field is gone."""

import copy
import json
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.storage import Database
from open_scheduler_products.gantt import views as gantt_views
from open_scheduler_products.models import GanttChangeRow, GanttPlanRow, GanttViewRow

from .gantt_chart import Chart, field
from .gantt_helpers import API, NOWHERE, PLANS, Gantt, GanttHooks, activate_gantt, heard
from .helpers import OWNER
from .people_helpers import place_at

VIEWS = f"{API}/views"
EMPTY: dict[str, Any] = {
    "columns": [],
    "filter": {"text": "", "match": "all", "conditions": []},
    "sort": [],
    "groupBy": None,
    "colorBy": "none",
    "zoom": "week",
    "critical": False,
}
FULL: dict[str, Any] = {
    "columns": [{"key": "number", "width": 40}, {"key": "name"}, {"key": "field:cost", "width": 88.5}],
    "filter": {
        "text": "roof",
        "match": "any",
        "conditions": [
            {"key": "status", "op": "is", "value": ["todo", "doing"]},
            {"key": "field:cost", "op": "more", "value": 1000},
            {"key": "start", "op": "before", "value": "2027-04-01"},
            {"key": "late", "op": "is", "value": True},
            {"key": "field:trade", "op": "empty"},
        ],
    },
    "sort": [{"key": "field:cost", "down": True}, {"key": "name", "down": False}],
    "groupBy": "field:trade",
    "colorBy": "field:trade",
    "zoom": "month",
    "critical": True,
}


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda", "vera"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    made.settle(fields=[field("cost", "number"), field("trade", "select", options=["Mason", "Roofer"])])
    for user, role in (("mona", "manager"), ("edda", "editor"), ("vera", "viewer")):
        gantt.seat(made.id, user, role)
    return made


def _make(plan: Chart, name: str = "Mine", *, user: str = "pia", status: int = 201, **more: Any) -> Any:
    body = {"name": name, "settings": EMPTY, **more}
    return plan.gantt.call("POST", f"{PLANS}/{plan.id}/views", body, status=status, user=user)


def _views(plan: Chart, user: str = "pia") -> list[Any]:
    return list(plan.gantt.call("GET", f"{PLANS}/{plan.id}/views", status=200, user=user)["items"])


def _names(plan: Chart, user: str = "pia") -> list[tuple[str, bool]]:
    return [(view["name"], view["shared"]) for view in _views(plan, user)]


def _patch(plan: Chart, view: Any, *, user: str = "pia", status: int = 200, **said: Any) -> Any:
    return plan.gantt.call("PATCH", f"{VIEWS}/{view['id']}", said, status=status, user=user)


def _delete(plan: Chart, view: Any, *, user: str = "pia", status: int = 204) -> Any:
    return plan.gantt.call("DELETE", f"{VIEWS}/{view['id']}", status=status, user=user)


def _with(**parts: Any) -> dict[str, Any]:
    return {**copy.deepcopy(FULL), **parts}


# --- what there is ----------------------------------------------------------------------------------------------------


def test_a_view_is_answered_as_it_was_sent(plan: Chart) -> None:
    made = _make(plan, "  By \n trade ", settings=FULL)
    assert made == {
        "id": made["id"],
        "name": "By trade",
        "shared": False,
        "settings": FULL,
        "mine": True,
        "can_change": True,
    }
    assert _views(plan) == [made]
    changed = _patch(plan, made, settings=EMPTY)
    assert changed == {**made, "settings": EMPTY} and _views(plan) == [changed]
    assert _patch(plan, made, name="Costs") == {**changed, "name": "Costs"}
    assert _patch(plan, made) == {**changed, "name": "Costs"}
    _delete(plan, made)
    assert _views(plan) == []
    assert _patch(plan, made, name="x", status=404)["code"] == "products.not_a_gantt_view"


def test_shared_ones_come_first_and_each_by_its_name(plan: Chart) -> None:
    for name, shared in (("b", False), ("Z", True), ("C", False), ("a", True), ("A", False)):
        _make(plan, name, shared=shared)
    assert _names(plan) == [("a", True), ("Z", True), ("A", False), ("b", False), ("C", False)]


def test_each_plan_has_its_own(gantt: Gantt, plan: Chart) -> None:
    other = Chart(gantt, gantt.plan("Other")["id"])
    _make(plan, shared=True)
    assert _views(other) == []
    _make(other, shared=True)
    gantt.call("DELETE", f"{PLANS}/{plan.id}", status=204, user="pia")
    assert _names(other) == [("Mine", True)]
    with gantt.place.scheduler.db.engine.connect() as connection:
        assert connection.scalar(select(func.count()).select_from(GanttViewRow.__table__)) == 1


# --- whose they are ---------------------------------------------------------------------------------------------------


def test_a_personal_view_is_there_for_nobody_else(plan: Chart) -> None:
    """Not for the plan's managers and the product's admin either."""
    view = _make(plan, user="vera")
    for user in ("pia", "mona", "edda", "max", OWNER):
        assert _views(plan, user) == []
        for refused in (
            _patch(plan, view, user=user, status=404, name="Taken"),
            _patch(plan, view, user=user, status=404, shared=True),
            _delete(plan, view, user=user, status=404),
        ):
            nowhere = _delete(plan, {"id": NOWHERE}, user=user, status=404)
            assert refused["code"] == "products.not_a_gantt_view"
            assert {**refused, "instance": None} == {**nowhere, "instance": None}
    assert _views(plan, "vera") == [view]


def test_a_shared_view_is_used_by_all_and_changed_by_editors(plan: Chart) -> None:
    view = _make(plan, "Costs", user="edda", shared=True)
    assert (view["shared"], view["mine"], view["can_change"]) == (True, False, True)
    for user, may in (("pia", True), ("mona", True), (OWNER, True), ("vera", False), ("max", False)):
        assert _views(plan, user) == [{**view, "can_change": may}]
    for user in ("vera", "max"):
        for refused in (
            _make(plan, "Another", user=user, shared=True, status=403),
            _patch(plan, view, user=user, status=403, name="Taken"),
            _delete(plan, view, user=user, status=403),
        ):
            assert refused["code"] == "products.gantt_not_allowed"
    assert _patch(plan, view, user="mona", name="All costs")["name"] == "All costs"
    _delete(plan, view, user="pia")
    assert _views(plan, "edda") == []


def test_a_personal_view_is_shared_by_an_editor_and_stays_so(plan: Chart) -> None:
    view = _make(plan, "Costs", user="edda", settings=FULL)
    shared = _patch(plan, view, user="edda", shared=True)
    assert shared == {**view, "shared": True, "mine": False}
    assert _views(plan, "max") == [{**shared, "can_change": False}]
    assert _patch(plan, view, user="edda", shared=True) == shared
    back = _patch(plan, view, user="edda", status=409, shared=False)
    assert back["code"] == "products.gantt_view_stays_shared"
    assert _views(plan, "max") == [{**shared, "can_change": False}]

    own = _make(plan, "Mine", user="vera")
    assert _patch(plan, own, user="vera", shared=False) == own
    assert _patch(plan, own, user="vera", status=403, shared=True)["code"] == "products.gantt_not_allowed"
    assert _views(plan, "vera")[-1] == own


def test_who_loses_a_restricted_plan_loses_its_views(gantt: Gantt, plan: Chart) -> None:
    gantt.call("PATCH", f"{PLANS}/{plan.id}", {"access": "restricted"}, status=200, user="pia")
    own, shared = _make(plan, user="edda"), _make(plan, "Ours", user="edda", shared=True)
    gantt.call("DELETE", f"{PLANS}/{plan.id}/members/edda", status=200, user="pia")
    for view in (own, shared):
        assert _patch(plan, view, user="edda", status=404, name="x")["code"] == "products.not_a_gantt_view"
        assert _delete(plan, view, user="edda", status=404)["code"] == "products.not_a_gantt_view"
    gantt.seat(plan.id, "edda", "viewer")
    assert _names(plan, "edda") == [("Ours", True), ("Mine", False)]  # kept for them


def test_who_has_no_role_in_the_product_learns_of_no_view(gantt: Gantt, plan: Chart) -> None:
    own, shared = _make(plan, user="vera"), _make(plan, "Ours", shared=True)
    gantt.close_to_everyone("max")
    nowhere = _delete(plan, {"id": NOWHERE}, user="vera", status=404)
    for view in (own, shared):
        refused = _delete(plan, view, user="vera", status=404)
        assert {**refused, "instance": None} == {**nowhere, "instance": None}


def test_personal_views_go_with_their_persons_account(gantt: Gantt, plan: Chart) -> None:
    _make(plan, user="edda")
    _make(plan, "Ours", user="edda", shared=True)
    _make(plan, user="mona")
    gantt.place.scheduler.purge_user("acme", "edda")
    with gantt.place.scheduler.db.engine.connect() as connection:
        rows = connection.execute(select(GanttViewRow.__table__.c.name, GanttViewRow.__table__.c.owner_id)).all()
    assert sorted(rows, key=str) == [("Mine", "mona"), ("Ours", None)]


# --- names and limits -------------------------------------------------------------------------------------------------


def test_a_name_is_there_once_for_a_person_and_once_among_the_shared(plan: Chart) -> None:
    _make(plan, "Costs", user="edda")
    shared = _make(plan, "COSTS", user="edda", shared=True)  # the others' menu has only this one
    _make(plan, "costs", user="mona")
    for user, more in (("edda", {}), ("edda", {"shared": True}), ("mona", {"shared": True})):
        taken = _make(plan, "cOstS", user=user, status=409, **more)
        assert (taken["code"], taken["params"]) == ("products.gantt_view_name_taken", {"name": "cOstS"})
    other = _make(plan, "Other", user="edda")
    assert _patch(plan, other, user="edda", status=409, name="costs")["code"] == "products.gantt_view_name_taken"
    assert _patch(plan, other, user="edda", name="OTHER")["name"] == "OTHER"  # its own name
    mine = next(view for view in _views(plan, "mona") if not view["shared"])
    assert _patch(plan, mine, user="mona", status=409, shared=True)["code"] == "products.gantt_view_name_taken"
    assert _patch(plan, mine, user="mona", shared=True, name="Hers")["shared"] is True
    _delete(plan, shared)
    _patch(plan, other, user="edda", shared=True, name="Costs")


def test_there_is_a_most_of_a_persons_and_of_the_shared_ones(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    assert gantt_views.MAX_VIEWS == 100
    monkeypatch.setattr(gantt_views, "MAX_VIEWS", 2)
    for shared in (False, True):
        for name in ("A", "B"):
            _make(plan, name, shared=shared)
        full = _make(plan, "C", shared=shared, status=409)
        assert (full["code"], full["params"]) == ("products.gantt_too_many_views", {"max": 2})
    _make(plan, "C", user="edda")
    own = _views(plan, "edda")[-1]
    assert _patch(plan, own, user="edda", status=409, shared=True)["code"] == "products.gantt_too_many_views"
    _patch(plan, own, user="edda", name="D")


@pytest.mark.parametrize("name", ["", "  \n", "x" * 121, "a\x00b", None, 5])
def test_a_view_needs_a_name(plan: Chart, name: Any) -> None:
    assert _make(plan, name, status=422)["errors"][0]["path"] == ["name"]


def test_a_name_has_up_to_120_characters(plan: Chart) -> None:
    assert _make(plan, "x" * 120)["name"] == "x" * 120


# --- what a view may say ----------------------------------------------------------------------------------------------

LONG = 10**15
CONDITION = {"key": "name", "op": "contains", "value": "x"}


def _filter(*conditions: Any, **more: Any) -> dict[str, Any]:
    return {"filter": {"text": "", "match": "all", "conditions": list(conditions), **more}}


@pytest.mark.parametrize(
    "parts",
    [
        {"columns": [{"key": "name"}, {"key": "name"}]},
        {"columns": [{"key": "colour"}]},
        {"columns": [{"key": "field:Cost"}]},
        {"columns": [{"key": "field:"}]},
        {"columns": [{"key": "name\n"}]},
        {"columns": [{"key": "name", "width": 0}]},
        {"columns": [{"key": "name", "width": "wide"}]},
        {"columns": [{"key": "name", "hidden": True}]},
        {"columns": [{}]},
        {"columns": None},
        {"sort": [{"key": "name"}]},
        {"sort": [{"key": "name", "down": 1}]},
        {"sort": [{"key": "name", "down": True}, {"key": "name", "down": False}]},
        {"sort": [{"key": key, "down": True} for key in ("name", "start", "end", "status")]},
        {"groupBy": "name"},
        {"groupBy": ""},
        {"colorBy": None},
        {"colorBy": "late"},
        {"zoom": "minute"},
        {"critical": "yes"},
        {"theme": "dark"},
        _filter({"key": "name", "op": "like", "value": "x"}),
        _filter({"key": "name", "op": "contains", "value": "x" * 256}),
        _filter({"key": "name", "op": "is", "value": ["x"] * 201}),
        _filter({"key": "name", "op": "is", "value": [1]}),
        _filter({"key": "name", "op": "is", "value": {"a": 1}}),
        _filter({"key": "name", "op": "is", "value": "a\x00b"}),
        _filter({"key": "name", "op": "is", "value": ["a\x00b"]}),
        _filter({"key": "duration", "op": "more", "value": LONG + 1}),
        _filter({"key": "duration", "op": "more", "value": -1e300}),
        _filter(*[CONDITION] * 51),
        _filter(match="some"),
        _filter(text="x" * 201),
        _filter(text="\x00"),
        _filter(more=1),
    ],
)
def test_what_a_view_cannot_say(plan: Chart, parts: dict[str, Any]) -> None:
    refused = _make(plan, settings=_with(**parts), status=422)
    (key,) = parts
    found = [e["path"] for e in refused["errors"]]
    assert found and all(path[:2] == ["settings", key] for path in found), found
    assert _views(plan) == []


@pytest.mark.parametrize(
    "value", ["x" * 256, "a\x00b", "\ud800", ["a\x00b"], ["x"] * 201, [1], {"a": 1}, LONG + 1, None]
)
def test_a_wrong_value_is_one_fault_at_the_value(plan: Chart, value: Any) -> None:
    """Not one for each kind of value it could have been."""
    parts = _filter(CONDITION, {"key": "name", "op": "is", "value": value})
    body = json.dumps({"name": "A", "settings": _with(**parts)})  # with escapes, as httpx can't send half a character
    headers = {"X-User": "pia", "Content-Type": "application/json"}
    answer = plan.gantt.place.client.post(f"/v1{PLANS}/{plan.id}/views", content=body, headers=headers)
    assert answer.status_code == 422
    refused = answer.json()
    assert [e["path"] for e in refused["errors"]] == [["settings", "filter", "conditions", 1, "value"]]
    assert [e["code"] for e in refused["errors"]] == ["value.invalid"]


@pytest.mark.parametrize("part", sorted(EMPTY))
def test_every_part_is_sent(plan: Chart, part: str) -> None:
    settings = {key: value for key, value in FULL.items() if key != part}
    assert _make(plan, settings=settings, status=422)["errors"][0]["path"] == ["settings", part]


@pytest.mark.parametrize("number", ["NaN", "Infinity", "-Infinity", "1e999"])
def test_a_number_that_is_none_is_refused(plan: Chart, number: str) -> None:
    settings = json.dumps(_with(**_filter({"key": "duration", "op": "more", "value": "NUMBER"})))
    body = f'{{"name": "A", "settings": {settings.replace(json.dumps("NUMBER"), number)}}}'
    answer = plan.gantt.place.client.post(
        f"/v1{PLANS}/{plan.id}/views", content=body, headers={"X-User": "pia", "Content-Type": "application/json"}
    )
    assert answer.status_code in (400, 422), answer.text


def test_values_keep_their_types(plan: Chart) -> None:
    values: list[Any] = [True, False, 0, 1, -2.5, LONG, "1", "", [], ["1", "2"]]
    parts = _filter(*({"key": "field:x", "op": "is", "value": value} for value in values))
    plan.settle(fields=[field("x")])
    made = _make(plan, settings={**EMPTY, **parts})["settings"]["filter"]["conditions"]
    assert [(type(c["value"]), c["value"]) for c in made] == [(type(value), value) for value in values]


def test_a_view_has_no_end_of_values(plan: Chart) -> None:
    """Each part is short enough, but not all of them together."""
    view = _make(plan)

    def long(more: int) -> dict[str, Any]:
        conditions = [{"key": "name", "op": "is", "value": ["ä" * 250] * 77}, {**CONDITION, "value": "x"}]
        said = {**EMPTY, **_filter(*conditions), "columns": [{"key": "field:" + "a" * 60}]}
        written = len(json.dumps(said, ensure_ascii=False, separators=(",", ":")))
        conditions[1]["value"] = "x" * (1 + 20_000 - written + more)
        assert 0 < len(conditions[1]["value"]) < 255
        return said

    for refused in (_make(plan, "B", settings=long(1), status=422), _patch(plan, view, settings=long(1), status=422)):
        ((path, code, params),) = ((e["path"], e["code"], e["params"]) for e in refused["errors"])
        assert (path, code, params) == (["settings"], "value.invalid", {"reason": "too_long", "max": 20_000})
    _make(plan, "B", settings=long(0))
    assert _patch(plan, view, settings=long(0))["settings"]["columns"] == []  # the plan has no such field


def test_nothing_else_is_taken(plan: Chart) -> None:
    view = _make(plan)
    assert _make(plan, "B", owner_id="max", status=422)["errors"][0]["path"] == ["owner_id"]
    for name, value in (("plan_id", NOWHERE), ("owner_id", "max"), ("shared", "yes")):
        _patch(plan, view, status=422, **{name: value})
    for settings in ({"zoom": "day"}, {**EMPTY, "group_by": "status"}):
        _patch(plan, view, settings=settings, status=422)
    assert _views(plan) == [view]


# --- fields that go ---------------------------------------------------------------------------------------------------


def test_what_names_a_field_that_is_gone_is_dropped_when_read(plan: Chart) -> None:
    made = _make(plan, settings=FULL)
    fields = plan.read()["settings"]["fields"]
    plan.settle(fields=[each for each in fields if each["key"] != "trade"])
    (view,) = _views(plan)
    left = _with(groupBy=None, colorBy="none")
    left["filter"]["conditions"].pop()
    assert view == {**made, "settings": left}
    plan.settle(fields=[])
    (view,) = _views(plan)
    left["columns"].pop()
    del left["filter"]["conditions"][1], left["sort"][0]
    assert view["settings"] == left
    plan.settle(fields=fields)  # it wasn't rewritten
    assert _views(plan) == [made]
    assert _patch(plan, made, name="Costs")["settings"] == FULL


def test_a_field_the_plan_doesnt_have_isnt_refused(plan: Chart) -> None:
    """Somebody may have removed it a moment ago."""
    made = _make(plan, settings=_with(groupBy="field:gone", columns=[{"key": "field:gone"}, {"key": "name"}]))
    assert (made["settings"]["groupBy"], made["settings"]["columns"]) == (None, [{"key": "name"}])


def test_an_older_view_is_filled_up(plan: Chart) -> None:
    """A part that views got later is as in an empty one."""
    _make(plan)
    with plan.gantt.place.session() as session, session.write() as s:
        s.scalars(select(GanttViewRow)).one().settings = {"zoom": "day"}
    assert _views(plan)[0]["settings"] == {**EMPTY, "zoom": "day"}


# --- no change of the plan --------------------------------------------------------------------------------------------


def test_a_view_is_no_change_of_the_plan(plan: Chart) -> None:
    plan.add("Dig")
    before, entries = plan.read(), plan.history()
    for shared in (False, True):
        view = _make(plan, "Costs", shared=shared)
        _patch(plan, view, name="All costs")
        _delete(plan, view)
    assert plan.read() == before and plan.history() == entries
    with plan.gantt.place.scheduler.db.engine.connect() as connection:
        rows = connection.scalar(select(func.count()).select_from(GanttChangeRow.__table__))
        assert rows == connection.scalar(select(GanttPlanRow.__table__.c.revision)) == before["revision"]


def test_others_hear_of_shared_views_alone(plan: Chart) -> None:
    gantt, told = plan.gantt, {"revision": plan.read()["revision"], "views": True}
    before = len(heard(gantt, "max"))
    own = _make(plan, user="edda")
    _patch(plan, own, user="edda", name="Costs")
    assert len(heard(gantt, "max")) == before
    _patch(plan, own, user="edda", shared=True)
    _patch(plan, own, user="edda", name="All costs")
    _patch(plan, own, user="edda", name="All costs", shared=True)  # as it was: nobody hears
    _delete(plan, own, user="edda")
    assert heard(gantt, "max")[before:] == [told] * 3
    _make(plan, shared=True)
    assert heard(gantt, "max")[before:] == [told] * 4 == heard(gantt, "pia")[-4:]


def test_a_restricted_plans_views_are_heard_of_by_its_people_alone(plan: Chart) -> None:
    gantt = plan.gantt
    gantt.call("PATCH", f"{PLANS}/{plan.id}", {"access": "restricted"}, status=200, user="pia")
    before = [len(heard(gantt, user)) for user in ("max", "vera")]
    _make(plan, shared=True)
    assert [len(heard(gantt, user)) - n for user, n in zip(("max", "vera"), before, strict=True)] == [0, 1]


def test_in_an_archived_plan_only_ones_own_views_change(plan: Chart) -> None:
    own, shared = _make(plan), _make(plan, "Ours", shared=True)
    plan.gantt.call("PATCH", f"{PLANS}/{plan.id}", {"archived": True}, status=200, user="pia")
    for refused in (
        _make(plan, "New", shared=True, status=409),
        _patch(plan, shared, status=409, name="x"),
        _patch(plan, own, status=409, shared=True),
        _delete(plan, shared, status=409),
    ):
        assert refused["code"] == "products.gantt_archived"
    assert [view["can_change"] for view in _views(plan)] == [False, True]
    _patch(plan, own, name="Still mine")
    _make(plan, "New")
    _delete(plan, own)
    assert _names(plan) == [("Ours", True), ("New", False)]


def test_an_unknown_view_is_told_apart_from_no_id(plan: Chart) -> None:
    assert _delete(plan, {"id": str(uuid.uuid4())}, status=404)["code"] == "products.not_a_gantt_view"
    _delete(plan, {"id": "mine"}, status=422)
