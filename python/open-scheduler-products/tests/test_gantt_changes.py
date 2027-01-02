"""The one way a Gantt plan's tasks and links change, through its route (M12 spec §4.3): what is saved, answered,
refused, kept in the history and told to those who look at the plan."""

import uuid
from collections.abc import Callable, Iterator
from datetime import date
from itertools import pairwise
from typing import Any

import pytest
from sqlalchemy import delete, select

from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.hooks import User
from open_scheduler.schemas import LivePluginOp
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event
from open_scheduler_products.gantt import apply as gantt_apply
from open_scheduler_products.gantt import changes as gantt_changes
from open_scheduler_products.models import GanttChangeRow, GanttLinkRow, GanttPlanRow, GanttTaskRow

from .gantt_chart import Chart, adding, linking
from .gantt_helpers import BASICS, GANTT, NOWHERE, PLANS, Gantt, GanttHooks, activate_gantt
from .helpers import OWNER
from .people_helpers import Place, place_at


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda", "vera"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    return Chart(gantt, gantt.plan(start="2027-03-01")["id"])


def _starts(answer: Any) -> dict[str, Any]:
    return {task["id"]: task["start"] for task in answer["tasks"]}


def _rows(place: Place) -> dict[str, list[Any]]:
    """Every row of every plan, in all organizations."""
    with place.scheduler.db.engine.connect() as connection:
        return {
            model.__tablename__: [tuple(row) for row in connection.execute(select(model.__table__).order_by("id"))]
            for model in (GanttPlanRow, GanttTaskRow, GanttLinkRow, GanttChangeRow)
        }


def _history(place: Place) -> list[Any]:
    with place.scheduler.db.engine.connect() as connection:
        return list(connection.execute(select(GanttChangeRow.__table__).order_by("revision")).mappings())


def _heard(gantt: Gantt, user: str) -> list[dict[str, Any]]:
    """The data of the plans' events that the user's stream of the product sends, the oldest first."""
    with gantt.place.session(user) as session:
        sent = session.live.changes(session.live.open(uuid.UUID(gantt.workspace)), 0).items
    found = [op for _, ops in sent if not isinstance(ops, str) for op in ops if isinstance(op, LivePluginOp)]
    return [op.data for op in found if op.type == "products.gantt_plan_changed"]


# --- what a change does -----------------------------------------------------------------------------------------------


def test_dragging_the_first_task_moves_the_chain(plan: Chart) -> None:
    a, b, c = plan.chain(("Dig", 3), ("Pour", 2), ("Build", 10))
    answer = plan.change({"op": "task.place", "id": a, "version": 1, "start": "2027-03-04"})
    assert _starts(answer) == {a: "2027-03-04", b: "2027-03-07", c: "2027-03-09"}
    assert answer["plan"]["last_day"] == "2027-03-18"
    assert answer["notes"] == [] and answer["links"] == [] and answer["deleted_tasks"] == []
    whole = plan.read()
    assert whole["tasks"] == answer["tasks"] and whole["revision"] == answer["revision"] == 2
    assert {key: whole[key] for key in answer["plan"]} == answer["plan"]


def test_the_plan_is_answered_whole(plan: Chart) -> None:
    group = plan.add("Phase")
    first = plan.add("Dig", 3, group, start="2027-03-02")
    gate = plan.add("Gate", parent=group, milestone=True)
    plan.change(linking(first, gate, lag=1))
    whole = plan.read(user="max")
    assert [(t["name"], t["parent_id"], t["group"]) for t in whole["tasks"]] == [
        ("Phase", None, True),
        ("Dig", group, False),
        ("Gate", group, False),
    ]
    assert whole["tasks"][1] == {
        "id": first,
        "parent_id": group,
        "position": 1024,
        "name": "Dig",
        "note": "",
        "group": False,
        "milestone": False,
        "milestone_at": "end",
        "duration": 3,
        "start": "2027-03-02",
        "end": "2027-03-05",
        "last_day": "2027-03-04",
        "bound": "2027-03-02",
        "fixed": False,
        "unscheduled": False,
        "parked": False,
        "deadline": None,
        "status": "todo",
        "progress": 0,
        "color": None,
        "slack": 0,
        "critical": True,
        "held_by": "own_date",
        "held_link_id": None,
        "version": 1,
        "fields": {},
        "totals": {},
    }
    (link,) = whole["links"]
    assert link == {**link, "source_id": first, "target_id": gate, "type": "fs", "lag": 1, "broken": False}
    assert whole["tasks"][0]["status"] is None and whole["last_day"] == whole["tasks"][0]["last_day"]


def test_a_drop_before_its_link_allows_lands_at_the_earliest_day_and_says_why(plan: Chart) -> None:
    _, b = plan.chain(("Dig", 3), ("Pour", 2))
    answer = plan.change({"op": "task.place", "id": b, "version": 1, "start": "2027-03-02"})
    (task,) = answer["tasks"]
    assert (task["start"], task["bound"], task["held_by"]) == ("2027-03-04", "2027-03-02", "link")
    held = {"code": "products.gantt_held_by_link", "task_id": b, "params": {"name": "Pour", "by": "Dig"}}
    assert answer["notes"] == [held]


def test_a_drop_before_the_plan_says_so(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    answer = plan.change({"op": "task.place", "id": a, "version": 1, "start": "2027-02-01"})
    assert [n["code"] for n in answer["notes"]] == ["products.gantt_held_by_plan"]


def test_the_last_child_deleted_leaves_a_task_with_the_groups_dates(plan: Chart) -> None:
    group = plan.add("Phase")
    child = plan.add("Dig", 3, group, start="2027-03-05")
    answer = plan.change({"op": "task.delete", "id": child, "version": 1})
    assert answer["deleted_tasks"] == [child]
    (task,) = answer["tasks"]
    assert (task["group"], task["duration"], task["start"], task["bound"]) == (False, 3, "2027-03-05", "2027-03-05")


def test_deleting_a_group_deletes_all_below_and_their_links(plan: Chart) -> None:
    group = plan.add("Phase")
    inner = plan.add("Inner", parent=group)
    child, other = plan.add("Dig", 3, inner), plan.add("Pour", 2)
    link = linking(child, other)
    plan.change(link)
    answer = plan.change({"op": "task.delete", "id": group, "version": 2})
    assert set(answer["deleted_tasks"]) == {group, inner, child} and answer["deleted_links"] == [link["id"]]
    assert _starts(answer) == {other: "2027-03-01"}
    assert [t["id"] for t in plan.read()["tasks"]] == [other]


def test_groups_without_any_dates_have_none(plan: Chart) -> None:
    group = plan.add("Phase")
    plan.add("Later", 3, group, unscheduled=True)
    parked = plan.add("Parked", 3, group)
    answer = plan.change({"op": "task.change", "id": parked, "version": 1, "parked": True})
    assert answer["plan"]["start"] is None and answer["plan"]["last_day"] is None
    assert {(t["start"], t["end"], t["last_day"], t["slack"]) for t in plan.read()["tasks"]} == {(None,) * 4}


def test_a_milestone_stands_on_its_day(plan: Chart) -> None:
    gate = plan.add("Gate", milestone=True, start="2027-03-10")
    task = plan.task(gate)
    assert (task["start"], task["end"], task["last_day"]) == ("2027-03-10", "2027-03-11", "2027-03-10")
    answer = plan.change({"op": "task.change", "id": gate, "version": 1, "milestone_at": "start"})
    (task,) = answer["tasks"]
    assert (task["start"], task["end"], task["last_day"]) == ("2027-03-10", "2027-03-10", "2027-03-10")
    assert answer["plan"]["last_day"] == "2027-03-10"


def test_tasks_keep_the_order_people_give_them(plan: Chart) -> None:
    a, b, c = plan.add("A"), plan.add("B"), plan.add("C")
    answer = plan.change({"op": "task.move", "id": c, "version": 1, "parent_id": None, "after_id": a})
    assert [t["id"] for t in answer["tasks"]] == [c]  # nobody else's row changes
    assert [t["id"] for t in plan.read()["tasks"]] == [a, c, b]
    for n in range(30):  # until there's no room between two
        plan.change(adding(f"New {n}", after_id=a))
    assert [t["name"] for t in plan.read()["tasks"]] == ["A", *(f"New {n}" for n in reversed(range(30))), "C", "B"]


def test_a_new_direction_goes_with_the_plan(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    answer = plan.change({"op": "plan.change", "direction": "backward", "end": "2027-03-20"})
    assert answer["plan"] == {**answer["plan"], "direction": "backward", "anchor": "2027-03-20", "end": "2027-03-20"}
    assert _starts(answer) == {a: "2027-03-15", b: "2027-03-18"}
    assert plan.read()["direction"] == "backward"


# --- a time plan ------------------------------------------------------------------------------------------------------


def test_a_task_across_the_clock_change_lasts_its_hours(gantt: Gantt) -> None:
    """Clocks went from 2:00 to 3:00 on 28 March 2027 in Berlin: four hours from midnight end at 5:00 there."""
    plan = Chart(gantt, gantt.plan(unit="time", start="2027-03-28T00:00:00+01:00")["id"])
    a, b = plan.chain(("Cut over", 240), ("Check", 30))
    first, second = plan.read()["tasks"]
    assert (first["start"], first["end"], first["last_day"]) == ("2027-03-27T23:00:00Z", "2027-03-28T03:00:00Z", None)
    assert first["end"] == second["start"]
    answer = plan.change({"op": "task.place", "id": a, "version": 1, "end": "2027-03-28T05:30:00+02:00"})
    assert {t["id"]: t["duration"] for t in answer["tasks"]} == {a: 270, b: 30}
    assert answer["plan"]["end"] == "2027-03-28T04:00:00Z"


@pytest.mark.parametrize(
    ("wrong", "at", "code"),
    [
        ({"start": "2027-03-28"}, "start", "value.invalid"),
        ({"start": "2027-03-28T09:00:00"}, "start", "time.missing_offset"),
        ({"start": "2027-03-28T09:03:00Z"}, "start", "value.invalid"),
        ({"duration": 7}, "duration", "value.invalid"),
    ],
)
def test_what_a_time_plan_cannot_take(gantt: Gantt, wrong: dict[str, str], at: str, code: str) -> None:
    plan = Chart(gantt, gantt.plan(unit="time", start="2027-03-28T00:00:00Z")["id"])
    task = plan.add("Cut over", 60)
    found = plan.refused({"op": "task.place", "id": task, "version": 1, **wrong})
    assert [(c, p) for c, p, _ in found] == [(code, f"operations.0.{at}")]


# --- refusals ---------------------------------------------------------------------------------------------------------


def test_one_bad_operation_changes_nothing(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    before = plan.read(), _rows(plan.gantt.place)
    found = plan.refused(
        {"op": "task.change", "id": a, "version": 1, "name": "Dig deep"},
        {"op": "task.change", "id": b, "version": 1, "status": "nope"},
        linking(a, NOWHERE),
    )
    assert found == [("status_unknown", "operations.1.status", {}), ("task_gone", "operations.2.target_id", {})]
    assert (plan.read(), _rows(plan.gantt.place)) == before


def test_a_circle_names_the_tasks_on_it(plan: Chart) -> None:
    a, _, c = plan.chain(("Dig", 3), ("Pour", 2), ("Build", 1))
    before = plan.read()
    ((code, path, params),) = plan.refused(linking(c, a))
    assert (code, path) == ("link_circle", "operations.0.target_id")
    names = params["names"].split(" → ")
    assert set(names) == {"Dig", "Pour", "Build"} and names[0] == names[-1] and len(names) == 4
    assert ("Dig", "Pour") in pairwise(names)
    assert plan.read() == before


def test_a_circle_waits_until_its_parked_task_is_back(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    plan.change({"op": "task.change", "id": a, "version": 1, "parked": True})
    plan.change(linking(b, a))
    ((code, path, _),) = plan.refused({"op": "task.change", "id": a, "version": 2, "parked": False})
    assert (code, path) == ("link_circle", "operations.0.parked")


def test_a_long_circle_names_only_the_first_tasks(plan: Chart) -> None:
    ids = plan.chain(*((f"Task {n}", 1) for n in range(30)))
    ((_, _, params),) = plan.refused(linking(ids[-1], ids[0]))
    names = params["names"].split(" → ")
    assert len(names) == 10 and names[8] == "…" and names[0] == names[9]
    assert names[:2] == ["Task 29", "Task 0"]  # from the link that was drawn on


def test_dates_beyond_2199_are_refused_not_saved(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    found = plan.refused({"op": "task.place", "id": a, "version": 1, "start": "2199-12-29"})
    assert found == [("out_of_range", "operations.0.start", {"name": "Pour"})]
    assert (
        plan.change({"op": "task.place", "id": b, "version": 1, "start": "2199-12-30"})["plan"]["end"] == "2200-01-01"
    )


Faulty = Callable[[dict[str, str]], dict[str, Any]]
FAR = "2199-12-30"


def _change(task: str, **what: Any) -> Faulty:
    return lambda ids: {"op": "task.change", "id": ids[task], "version": 1, **what}


def _place(task: str, **where: Any) -> Faulty:
    return lambda ids: {"op": "task.place", "id": ids[task], "version": 1, **where}


def _move(task: str, parent: str) -> Faulty:
    return lambda ids: {"op": "task.move", "id": ids[task], "version": 1, "parent_id": ids[parent]}


def _link(**what: Any) -> Faulty:
    return lambda ids: {"op": "link.change", "id": ids["link"], **what}


def _from_far(_: dict[str, str]) -> dict[str, Any]:
    return {"op": "plan.change", "start": FAR}


def _between(source: str, target: str, type: str = "fs", lag: int = 0) -> Faulty:
    return lambda ids: linking(ids[source], ids[target], type, lag)


def _new(duration: int, parent: str | None = None) -> Faulty:
    return lambda ids: adding("New", duration, ids[parent] if parent is not None else None)


@pytest.mark.parametrize(
    ("cause", "code", "at"),
    [
        (_change("A", duration=80000), "out_of_range", "duration"),
        (_change("Off", unscheduled=False, duration=80000), "out_of_range", "duration"),
        (_place("A", duration=80000), "out_of_range", "duration"),
        (_place("B", start="2030-01-01", duration=80000), "out_of_range", "duration"),
        (_place("A", end="2199-12-31"), "out_of_range", "end"),
        (_place("A", start=FAR), "out_of_range", "start"),
        (_place("Phase", start=FAR), "out_of_range", "start"),
        (_link(lag=80000), "out_of_range", "lag"),
        (_from_far, "out_of_range", "start"),
        (_between("A", "C", lag=80000), "out_of_range", "target_id"),
        (_new(80000), "out_of_range", "duration"),
        (_between("B", "A"), "link_circle", "target_id"),
        (_change("Parked", parked=False), "link_circle", "parked"),
        (_place("Off", start="2027-03-02"), "link_circle", "start"),
        (_move("A", "Phase"), "link_circle", "parent_id"),
        (_link(type="ss"), "link_group_type", "type"),
        (_move("A", "B"), "link_ancestor", "parent_id"),
        (_between("Phase", "In"), "link_ancestor", "target_id"),
        (_between("Phase", "C", "ss"), "link_group_type", "type"),
        (_new(1, "Ends"), "link_group_type", "parent_id"),
    ],
)
@pytest.mark.parametrize("innocent", ["first", "last"])
def test_a_fault_of_the_whole_plan_is_put_at_its_cause(
    plan: Chart, cause: Faulty, code: str, at: str, innocent: str
) -> None:
    names = ("A", "B", "C", "Parked", "Off", "Phase", "Ends")
    tasks = [adding(name, 5) for name in names]
    ids: dict[str, str] = {task["name"]: task["id"] for task in tasks}
    made = linking(ids["A"], ids["B"])
    below = adding("In", 5, ids["Phase"])
    ids |= {"link": made["id"], "In": below["id"]}
    plan.change(*tasks, below, made, linking(ids["C"], ids["Ends"], "ff"))
    for name in ("Parked", "Off"):  # each in a circle with C that doesn't count as long as it's left out
        mark = {name.lower() if name == "Parked" else "unscheduled": True}
        plan.change({"op": "task.change", "id": ids[name], "version": 1, **mark})
        if code == "link_circle":
            plan.change(linking(ids["C"], ids[name]), linking(ids[name], ids["C"]))
    if at == "parent_id" and code == "link_circle":  # A → B → Phase, and A goes into it
        plan.change(linking(ids["B"], ids["Phase"]))
    if code == "link_group_type" and at == "type":
        plan.change(adding("Below", 1, ids["A"]))
    now = {task["id"]: task["version"] for task in plan.read()["tasks"]}
    fault = cause(ids)
    if "version" in fault:
        fault["version"] = now[fault["id"]]
    harmless = [
        {"op": "task.change", "id": ids["In"], "version": now[ids["In"]], "name": "Renamed"},
        {"op": "task.change", "id": ids["A"], "version": now[ids["A"]], "note": "Mind the step"},
        {"op": "task.place", "id": ids["C"], "version": now[ids["C"]], "start": "2027-03-03"},
    ]
    first = innocent == "first"
    found = plan.refused(*(harmless if first else []), fault, *([] if first else harmless))
    assert [(c, path) for c, path, _ in found] == [(code, f"operations.{3 * first}.{at}")]


def test_a_move_along_a_link_that_was_just_changed_is_at_the_move(plan: Chart) -> None:
    a, b = plan.add("A"), plan.add("B")
    made = linking(a, b)
    plan.change(made)
    change = {"op": "link.change", "id": made["id"], "type": "ss", "lag": 2}
    move = {"op": "task.move", "id": a, "version": 1, "parent_id": b}
    found = plan.refused(change, move, {"op": "task.change", "id": b, "version": 1, "name": "B2"})
    assert [(code, path) for code, path, _ in found] == [("link_ancestor", "operations.1.parent_id")]


def test_two_people_on_different_tasks_of_a_chain_both_succeed(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    plan.gantt.seat(plan.id, "edda", "editor")
    plan.change({"op": "task.place", "id": a, "version": 1, "start": "2027-03-04"})
    answer = plan.change({"op": "task.place", "id": b, "version": 1, "duration": 5}, user="edda")  # only moved till now
    assert answer["revision"] == 3
    assert (plan.task(b)["start"], plan.task(b)["duration"], plan.task(b)["version"]) == ("2027-03-07", 5, 2)


def test_two_people_on_the_same_task_the_second_gets_the_current_one(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change({"op": "task.change", "id": a, "version": 1, "name": "Dig deep"})
    before = _rows(plan.gantt.place)
    late = plan.change({"op": "task.change", "id": a, "version": 1, "name": "Dig wide"}, status=409)
    assert late["code"] == "products.gantt_task_changed"
    assert late["params"] == {"name": "Dig deep", "count": 1, "inside": "no", "group": None, "tasks": [plan.task(a)]}
    assert _rows(plan.gantt.place) == before


def test_a_task_somebody_deleted_is_gone_and_said_to_be(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change({"op": "task.delete", "id": a, "version": 1})
    assert plan.refused({"op": "task.change", "id": a, "version": 1, "name": "x"}) == [
        ("task_gone", "operations.0.id", {})
    ]


def _phase(plan: Chart) -> tuple[str, str, int]:
    """A group with a task in it that pia made, and the plan's revision then. Edda may change the plan."""
    plan.gantt.seat(plan.id, "edda", "editor")
    group = plan.add("Phase")
    child = plan.add("Dig", 3, group)
    return group, child, plan.read()["revision"]


def _deleting(plan: Chart, group: str, revision: int | None, *more: dict[str, Any], **kw: Any) -> Any:
    body = plan.body(*more, {"op": "task.delete", "id": group, "version": plan.task(group)["version"]})
    return plan.send({**body, **({} if revision is None else {"revision": revision})}, **kw)


@pytest.mark.parametrize("what", ["added", "changed", "moved", "deeper"])
def test_a_group_is_not_deleted_with_what_somebody_else_did_in_it(plan: Chart, what: str) -> None:
    group, child, seen = _phase(plan)
    outside = plan.add("Outside", 2)
    seen = plan.read()["revision"]
    if what == "added":
        late = adding("Theirs", 3, group)
        touched = late["id"]
    elif what == "moved":
        late = {"op": "task.move", "id": outside, "version": 1, "parent_id": group}
        touched = outside
    elif what == "changed":
        late = {"op": "task.change", "id": child, "version": 1, "note": "Important"}
        touched = child
    else:
        late = adding("Theirs", 3, child)
        touched = late["id"]
    plan.change(late, user="edda")
    plan.add("Mine since", 1, group)
    before = plan.read()
    refused = _deleting(plan, group, seen, status=409)
    assert refused["code"] == "products.gantt_task_changed"
    params = refused["params"]
    assert touched in {task["id"] for task in params["tasks"]} and plan.task(touched) in params["tasks"]
    assert (params["inside"], params["group"], params["count"]) == ("yes", "Phase", len(params["tasks"]))
    assert "Mine since" not in {task["name"] for task in params["tasks"]}
    assert plan.read() == before
    assert touched in _deleting(plan, group, before["revision"])["deleted_tasks"]  # once it was seen


def test_without_the_revision_a_group_goes_with_everything(plan: Chart) -> None:
    group, _, _ = _phase(plan)
    plan.change(adding("Theirs", 3, group), user="edda")
    assert len(_deleting(plan, group, None)["deleted_tasks"]) == 3


def test_what_else_others_do_does_not_keep_a_group(plan: Chart) -> None:
    group, child, _ = _phase(plan)
    outside = plan.add("Outside", 2)
    seen = plan.read()["revision"]
    plan.change({"op": "task.change", "id": outside, "version": 1, "name": "Theirs"}, user="edda")
    plan.change({"op": "plan.change", "start": "2027-03-05"}, user="edda")  # which moves the group's tasks
    plan.change({"op": "task.change", "id": child, "version": 1, "note": "My own"})
    assert set(_deleting(plan, group, seen)["deleted_tasks"]) == {group, child}


def test_what_is_taken_out_of_a_group_first_does_not_keep_it(plan: Chart) -> None:
    group, _, seen = _phase(plan)
    inner = plan.add("Inner", 1)
    late = adding("Theirs", 3, inner)
    plan.change(late, user="edda")
    plan.change({"op": "task.move", "id": inner, "version": 2, "parent_id": group})
    out = {"op": "task.move", "id": inner, "version": 3, "parent_id": None}
    assert late["id"] not in _deleting(plan, group, seen, out)["deleted_tasks"]


def test_a_group_stays_where_the_history_does_not_reach_back(plan: Chart) -> None:
    group, child, seen = _phase(plan)
    plan.change({"op": "task.change", "id": child, "version": 1, "note": "My own"})
    plan.add("Outside")
    with plan.gantt.place.session() as session, session.write() as s:
        s.execute(delete(GanttChangeRow).where(GanttChangeRow.revision <= seen + 1))
    late = _deleting(plan, group, seen, status=409)
    assert (late["code"], [t["id"] for t in late["params"]["tasks"]]) == ("products.gantt_task_changed", [group])
    assert _deleting(plan, group, seen + 9, status=409)["code"] == late["code"]  # no such revision yet
    new = adding("New")
    into = {"op": "task.move", "id": group, "version": plan.task(group)["version"], "parent_id": new["id"]}
    body = plan.body(new, into, {"op": "task.delete", "id": new["id"], "version": 1})
    around = plan.send({**body, "revision": seen}, status=409)  # the group goes with a new one
    assert [task["id"] for task in around["params"]["tasks"]] == [child]
    assert group in _deleting(plan, group, seen + 1)["deleted_tasks"]


def test_a_viewer_is_refused_and_an_outsider_finds_nothing(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Secret", access="restricted", start="2027-03-01")["id"])
    a = plan.add("Dig", 3)
    gantt.seat(plan.id, "vera", "viewer")
    operation = {"op": "task.change", "id": a, "version": 7, "name": "x"}
    viewer = plan.change(operation, status=403, user="vera")
    outsider = plan.change(operation, status=404, user="max")
    assert (viewer["code"], outsider["code"]) == ("products.gantt_not_allowed", "products.not_a_gantt_plan")
    for answer in (viewer, outsider):
        assert "Dig" not in str(answer) and "Secret" not in str(answer)


def test_an_archived_plan_takes_no_changes(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    sent = plan.body({"op": "task.change", "id": a, "version": 1, "name": "x"})
    plan.send(sent)
    plan.gantt.call("PATCH", f"{PLANS}/{plan.id}", {"archived": True}, status=200)
    late = plan.change({"op": "task.change", "id": a, "version": 2, "name": "y"}, status=409)
    assert late["code"] == "products.gantt_archived"
    plan.send(sent)  # that was saved before, and its answer got lost


def test_a_plan_of_5000_tasks_takes_no_5001st(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    first = [adding(f"T{n}") for n in range(2_000)]
    plan.change(*first)
    plan.change(*(adding(f"U{n}") for n in range(2_000)))
    plan.change(*(adding(f"V{n}") for n in range(1_000)))
    assert plan.refused(adding("One more")) == [("plan_full", "operations.0.id", {"max": 5_000})]
    gone = {"op": "task.delete", "id": first[0]["id"], "version": 1}
    plan.change(gone, adding("Another"))
    assert len(plan.read()["tasks"]) == 5_000
    monkeypatch.setattr(gantt_apply, "MAX_LINKS", 1)
    a, b, c = (task["id"] for task in first[1:4])
    plan.change(linking(a, b))
    assert plan.refused(linking(b, c)) == [("too_many_links", "operations.0.id", {"max": 1})]


def test_the_notes_of_a_plan_have_a_limit_together(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    """The plan is read whole, and its history keeps them whole."""
    monkeypatch.setattr(gantt_apply, "MAX_NOTES", 10)
    a, b = plan.add("Dig", 1), plan.add("Pour", 1)
    plan.change({"op": "task.change", "id": a, "version": 1, "note": "sixsix"})
    longer = {"op": "task.change", "id": b, "version": 1, "note": "fives"}
    rename = {"op": "task.change", "id": a, "version": 2, "name": "Dug"}
    assert plan.refused(longer, rename) == [("notes_full", "operations.0.note", {"max": 10})]
    plan.change({**longer, "note": "four"}, rename)


@pytest.mark.parametrize(
    "operation",
    [
        {"op": "task.paint", "id": NOWHERE},
        {"op": "task.change", "id": NOWHERE, "version": 1, "colour": "#112233"},
        {"op": "task.change", "id": NOWHERE, "version": 1, "slack": 3},
        {"op": "task.change", "id": NOWHERE, "version": 1, "status": "x" * 65},
        {"op": "task.change", "id": NOWHERE, "version": 1, "name": "a\x00"},
        {"op": "task.change", "id": NOWHERE, "name": "x"},
        {"op": "task.add", "id": NOWHERE, "name": "  "},
        {"op": "task.add", "id": NOWHERE, "name": "x", "duration": 2**40},
        {"op": "link.add", "id": NOWHERE, "source_id": NOWHERE, "target_id": NOWHERE, "type": "xx"},
    ],
)
def test_what_no_operation_may_say(plan: Chart, operation: dict[str, Any]) -> None:
    assert all(path.startswith("operations.0") for _, path, _ in plan.refused(operation))
    plan.change(status=422)  # no operation at all


# --- the same change again, and ids -----------------------------------------------------------------------------------


def test_the_same_change_twice_is_saved_once(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    sent = plan.body({"op": "task.place", "id": a, "version": 1, "start": "2027-03-04"})
    first = plan.send(sent)
    rows = _rows(plan.gantt.place)
    again = plan.send(sent)
    assert again == first and _rows(plan.gantt.place) == rows
    plan.change({"op": "task.change", "id": a, "version": 2, "name": "Dig deep"})
    later = plan.send(sent)  # as things are now
    assert later["revision"] == 3 and {t["id"]: t["name"] for t in later["tasks"]} == {a: "Dig deep", b: "Pour"}


def test_a_repeated_change_tells_what_is_gone(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    sent = plan.body({"op": "task.delete", "id": a, "version": 1})
    first = plan.send(sent)
    assert first["deleted_tasks"] == [a] and len(first["deleted_links"]) == 1
    assert plan.send(sent) == first
    plan.change({"op": "task.delete", "id": b, "version": 1})
    later = plan.send(sent)
    assert sorted(later["deleted_tasks"]) == sorted([a, b]) and later["tasks"] == []


def test_a_repeated_change_that_moved_very_many_answers_with_the_plan(
    plan: Chart, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(gantt_changes, "MAX_LISTED", 1)
    a, b, c = plan.chain(("Dig", 3), ("Pour", 2), ("Build", 1))
    other = plan.add("Paint", 1)
    sent = plan.body({"op": "task.place", "id": a, "version": 1, "start": "2027-03-04"})
    assert set(_starts(plan.send(sent))) == {a, b, c, other}  # Paint's spare time grew
    assert _history(plan.gantt.place)[-1]["summary"]["moved"] is None
    assert set(_starts(plan.send(sent))) == {a, b, c, other}


def test_a_change_id_is_for_one_change(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    sent = plan.body({"op": "task.change", "id": a, "version": 1, "name": "x"})
    plan.send(sent)
    other = {**sent, "operations": [{"op": "task.change", "id": a, "version": 1, "name": "y"}]}
    assert plan.send(other, status=409)["code"] == "products.gantt_change_reused"


def test_an_id_in_use_is_refused_the_same_wherever_it_is(plan: Chart) -> None:
    gantt = plan.gantt
    with gantt.place.scheduler.session("globex", User(id=OWNER)) as session:
        session.products.activate(GANTT, {"first_plan": "Hermes"}, parameters=BASICS)
    (theirs,) = gantt.call("GET", PLANS, status=200, tenant="globex")["items"]
    others = [Chart(gantt, gantt.plan("Second")["id"]), Chart(gantt, theirs["id"], tenant="globex"), plan]
    answers = list[Any]()
    for other in others:
        a, b, c = adding("Dig"), adding("Pour"), adding("Build")
        link = linking(a["id"], b["id"])
        sent = other.body(a, b, link)
        other.send(sent, user=OWNER)
        plan_a, plan_b = adding("P"), adding("Q")
        before = _rows(gantt.place)
        answers.append(plan.change({**c, "id": a["id"]}, status=409))
        answers.append(
            plan.change(plan_a, plan_b, {**linking(plan_a["id"], plan_b["id"]), "id": link["id"]}, status=409)
        )
        if other is not plan:
            answers.append(plan.change(c, id=sent["id"], status=409))
            answers.append(plan.change(c, id=sent["id"], status=409, dry_run=True))
        assert _rows(gantt.place) == before
    for answer in answers:
        assert {**answer, "request_id": None, "instance": None} == {**answers[0], "request_id": None, "instance": None}
    assert answers[0]["code"] == "products.gantt_id_taken"


# --- a dry run --------------------------------------------------------------------------------------------------------


def test_a_dry_run_saves_and_announces_nothing(plan: Chart) -> None:
    a, _ = plan.chain(("Dig", 3), ("Pour", 2))
    before, heard = _rows(plan.gantt.place), _heard(plan.gantt, "pia")
    operation = {"op": "task.place", "id": a, "version": 1, "start": "2027-03-04"}
    tried = plan.change(operation, dry_run=True)
    assert _rows(plan.gantt.place) == before and _heard(plan.gantt, "pia") == heard
    assert plan.change(operation) == tried


# --- the history ------------------------------------------------------------------------------------------------------


def test_the_history_keeps_what_undoing_needs(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    group = plan.add("Phase")
    (link,) = plan.read()["links"]
    plan.change(
        {"op": "task.change", "id": a, "version": 1, "note": "Mind the pipes", "color": "#112233"},
        {"op": "task.move", "id": a, "version": 1, "parent_id": group, "after_id": None},
        {"op": "link.change", "id": link["id"], "lag": 2},
        {"op": "plan.change", "start": "2027-03-02"},
    )
    rows = _history(plan.gantt.place)
    assert [(r["revision"], r["kind"], r["user_id"]) for r in rows] == [(n, "edit", "pia") for n in (1, 2, 3)]
    row = rows[-1]
    assert set(row["before"]["tasks"]) == set(row["after"]["tasks"]) == set(row["summary"]["tasks"]) == {a, group}
    was, now = row["before"]["tasks"][a], row["after"]["tasks"][a]
    assert was.keys() == now.keys()
    assert {key: (was[key], now[key]) for key in was if was[key] != now[key]} == {
        "parent_id": (None, group),
        "note": ("", "Mind the pipes"),
        "color": (None, "#112233"),
    }
    assert row["before"]["links"][link["id"]] == {**row["after"]["links"][link["id"]], "lag": 0}
    assert row["before"]["plan"] == {"direction": "forward", "anchor": date(2027, 3, 1).toordinal()}
    assert row["summary"]["plan"] is True and row["summary"]["links"] == [link["id"]]
    assert row["summary"]["moved"] == [b]


def test_added_and_deleted_ones_are_kept_whole(plan: Chart) -> None:
    a = plan.add("Dig", 3, start="2027-03-04")
    plan.change({"op": "task.delete", "id": a, "version": 1})
    added, deleted = _history(plan.gantt.place)
    assert added["before"]["tasks"] == {a: None} and deleted["after"]["tasks"] == {a: None}
    assert added["after"]["tasks"] == deleted["before"]["tasks"]
    assert added["after"]["tasks"][a]["bound"] == date(2027, 3, 4).toordinal()


def test_moved_tasks_keep_their_version(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    plan.change({"op": "task.place", "id": a, "version": 1, "start": "2027-03-04"})
    assert (plan.task(a)["version"], plan.task(b)["version"]) == (2, 1)


# --- who hears of it --------------------------------------------------------------------------------------------------


def test_who_sees_the_plan_hears_of_its_changes(plan: Chart) -> None:
    plan.add("Dig", 3)
    for user in ("pia", "max", OWNER):
        assert _heard(plan.gantt, user) == [{"revision": 1}]


def test_a_restricted_plan_is_heard_of_by_its_people_alone(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Secret", access="restricted")["id"])
    plan.add("Dig", 3)
    gantt.seat(plan.id, "vera", "viewer")
    gantt.place.hooks.known.add("adam")
    gantt.place.grant("adam", "workspace.view", "tenant.admin")
    assert [len(_heard(gantt, user)) for user in ("pia", "vera", "adam", "max")] == [2, 2, 2, 0]
    with gantt.place.scheduler.db.engine.connect() as connection:
        facts = connection.scalars(select(Event.facts).where(Event.type == "products.gantt_plan_changed"))
        assert list(facts) == [{"private": True}] * 2  # so no webhook gets it unless it's made for private ones


def test_what_else_changes_in_a_plan_is_announced_too(plan: Chart) -> None:
    path = f"{PLANS}/{plan.id}"
    plan.add("Dig", 3)
    for method, where, body, status in (
        ("PATCH", path, {"name": "Renamed"}, 200),
        ("PATCH", path, {"name": "Renamed"}, 200),  # as it was: nobody hears
        ("PUT", f"{path}/members/vera", {"role": "editor"}, 200),
        ("PUT", f"{path}/members/vera", {"role": "editor"}, 200),
        ("DELETE", f"{path}/members/vera", None, 200),
        ("PATCH", path, {"archived": True}, 200),
    ):
        plan.gantt.call(method, where, body, status=status)
    for user in ("pia", "max"):
        assert _heard(plan.gantt, user) == [{"revision": 1}] * 5
    plan.gantt.call("DELETE", path, status=204)
    assert _heard(plan.gantt, "max") == [{"revision": 1, "open": True}]


def test_who_loses_a_plan_hears_that_once(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Secret", access="restricted")["id"])
    for user in ("vera", "edda"):
        gantt.seat(plan.id, user, "viewer")
    heard = len(_heard(gantt, "pia"))
    gantt.call("DELETE", f"{PLANS}/{plan.id}/members/vera", status=200, user="pia")
    plan.add("Dig")
    assert _heard(gantt, "vera")[-1] == {"revision": 0, "user": "vera"} and len(_heard(gantt, "vera")) == 1
    assert len(_heard(gantt, "pia")) == heard + 2
    gantt.call("DELETE", f"{PLANS}/{plan.id}", status=204, user="pia")
    assert _heard(gantt, "edda")[-1] == {"revision": 1, "user": "edda"}
    assert _heard(gantt, "max") == []


def test_closing_a_plan_is_the_last_that_everyone_hears(plan: Chart) -> None:
    plan.gantt.call("PATCH", f"{PLANS}/{plan.id}", {"access": "restricted"}, status=200)
    plan.add("Dig")
    assert _heard(plan.gantt, "max") == [{"revision": 0, "open": True}]
    assert len(_heard(plan.gantt, "pia")) == 2


def test_nobody_without_the_product_hears(plan: Chart) -> None:
    plan.add("Dig")
    plan.gantt.close_to_everyone("max")
    with pytest.raises((Forbidden, NotFound)):
        _heard(plan.gantt, "mona")
    assert len(_heard(plan.gantt, "max")) == 1


def test_a_change_leaves_one_event(plan: Chart) -> None:
    plan.chain(*((f"T{n}", 1) for n in range(50)))
    assert len(_heard(plan.gantt, "pia")) == 1


def test_only_what_changed_is_written(plan: Chart) -> None:
    """Three rows of 200 tasks: the rest aren't even touched."""
    plan.change(*(adding(f"T{n}", 1) for n in range(200)))
    a, _ = plan.chain(("Dig", 3), ("Pour", 2))
    plan.add("Long", 300)  # so that nobody's spare time changes
    before = {row[0]: row for row in _rows(plan.gantt.place)["osp_products_gantt_task"]}
    plan.change({"op": "task.place", "id": a, "version": 1, "start": "2027-03-04"})
    after = {row[0]: row for row in _rows(plan.gantt.place)["osp_products_gantt_task"]}
    assert sum(before[id] != after[id] for id in after) == 2


@pytest.mark.parametrize("harmless", ["type", "parked"])
def test_an_operation_that_changes_nothing_is_not_blamed(plan: Chart, harmless: str) -> None:
    a, b = plan.chain(("A", 1), ("B", 1))
    (link,) = plan.read()["links"]
    version = plan.task(a)["version"]
    after = (
        {"op": "link.change", "id": link["id"], "type": "fs"}
        if harmless == "type"
        else {"op": "task.change", "id": a, "version": version, "parked": False}
    )
    ((code, path, _),) = plan.refused(linking(b, a), after)
    assert (code, path) == ("link_circle", "operations.0.target_id")


def test_a_refused_date_names_a_field_that_was_sent(plan: Chart) -> None:
    a, _ = plan.chain(("Dig", 1), ("Pour", 30))
    version = plan.task(a)["version"]
    move = {"op": "task.place", "id": a, "version": version, "start": "2027-03-01", "end": "2199-12-20"}
    ((code, path, _),) = plan.refused(move)
    assert code == "out_of_range" and path in ("operations.0.start", "operations.0.end")


def test_a_refused_new_task_without_a_length_is_named_as_a_whole(plan: Chart) -> None:
    a = plan.add("Dig", 1, start="2199-12-31")
    made = adding("Pour")
    ((code, path, _),) = plan.refused(made, linking(a, made["id"]))
    assert (code, path) == ("out_of_range", "operations.0.op")
