"""Values of a Gantt plan's own fields on its tasks (M12 spec §3.7), and their totals on groups and the plan."""

import json
from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.storage import Database
from open_scheduler_products.gantt import apply as gantt_apply

from .gantt_chart import Chart, adding, changing, field
from .gantt_helpers import Gantt, GanttHooks, activate_gantt
from .people_helpers import place_at

FIELDS = [
    field("budget", "number"),
    field("why"),
    field("ok", "boolean"),
    field("by", "date"),
    field("trade", "select", options=["Mason", "Painter"]),
    field("tools", "select", options=["Saw", "Drill"], multiple=True),
    field("where", "peopletest.place"),
]


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    made.settle(fields=FIELDS, totals={"budget": "sum"})
    gantt.seat(made.id, "edda", "editor")
    return made


def test_a_task_has_values_of_the_plans_fields(plan: Chart) -> None:
    given = {"budget": 12.5, "why": "Rain", "ok": False, "by": "2027-03-04", "trade": "mason", "tools": ["saw"]}
    a = plan.add("A", fields=given)
    assert plan.task(a)["fields"] == given
    answer = plan.change(changing(a, 1, fields={"budget": 0, "why": None, "tools": [], "trade": ""}))
    left = {"budget": 0, "ok": False, "by": "2027-03-04"}  # only what was sent changed
    assert answer["tasks"][0]["fields"] == plan.task(a)["fields"] == left
    assert answer["tasks"][0]["version"] == 2
    assert plan.change(changing(a, 2, fields={"budget": 0}))["tasks"] == []


def test_there_is_no_minus_nought(plan: Chart) -> None:
    a = plan.add("A", fields={"budget": 1})
    answer = plan.change(changing(a, 1, fields={"budget": -0.0}))
    assert [repr(each["tasks"][0]["fields"]["budget"]) for each in (answer, plan.read())] == ["0", "0"]
    assert repr(plan.read()["totals"]["budget"]) == "0"
    assert plan.change(changing(a, 2, fields={"budget": 0}))["tasks"] == []


@pytest.mark.parametrize(
    ("given", "code"),
    [
        ({"budget": "12"}, "field.invalid_type"),
        ({"budget": True}, "field.invalid_type"),
        ({"budget": 1e16}, "value.invalid"),
        ({"why": 3}, "field.invalid_type"),
        ({"why": "x" * 10_001}, "value.invalid"),
        ({"why": "a\x00b"}, "value.invalid"),
        ({"ok": "yes"}, "field.invalid_type"),
        ({"by": "4.3.2027"}, "field.invalid_type"),
        ({"trade": "baker"}, "field.invalid_option"),
        ({"tools": "saw"}, "field.invalid_type"),
        ({"tools": ["saw", "saw"]}, "value.invalid"),
        ({"where": "nowhere"}, "products.location_unknown"),
        ({"nothing": 1}, "field.unknown"),
    ],
)
def test_a_value_that_does_not_fit_is_named(plan: Chart, given: dict[str, Any], code: str) -> None:
    a = plan.add("A")
    (key,) = given
    added = plan.refused(adding("B"), adding("C", fields=given))
    changed = plan.refused(changing(a, 1, fields=given))
    at = "fields" if "\x00" in str(given[key]) else f"fields.{key}"
    assert [(c, where) for c, where, _ in added] == [(code, f"operations.1.{at}")]
    assert [(c, where) for c, where, _ in changed] == [(code, f"operations.0.{at}")]
    assert [task["name"] for task in plan.read()["tasks"]] == ["A"]


def test_every_wrong_value_is_named_at_once(plan: Chart) -> None:
    faults = plan.refused(adding("A", fields={"budget": "x", "trade": "y", "why": "z"}))
    assert [where for _, where, _ in faults] == ["operations.0.fields.budget", "operations.0.fields.trade"]


def test_a_value_nested_very_deep_is_refused(plan: Chart) -> None:
    deep: Any = "x"
    for _ in range(400):
        deep = [deep]
    assert plan.refused(adding("A", fields={"why": deep})) == [
        ("value.invalid", "operations.0.fields", {"reason": "too_deep"})
    ]


def test_a_plugins_value_is_checked_by_the_plugin(gantt: Gantt, plan: Chart) -> None:
    (here,) = gantt.call("GET", "/plugins/products/locations", status=200)["items"]
    a = plan.add("A", fields={"where": here["id"]})
    assert plan.task(a)["fields"] == {"where": here["id"]}


def test_an_undo_brings_back_a_place_that_is_gone(gantt: Gantt, plan: Chart) -> None:
    """As it still stands in the tasks that had it all the time."""
    other = gantt.call(
        "POST", "/plugins/products/locations", {"name": "Bonn", "time_zone": "Europe/Berlin"}, status=201
    )
    a = plan.add("A", fields={"where": other["id"]})
    b = plan.add("B", fields={"where": other["id"]})
    plan.change(changing(a, 1, fields={"where": None}), {"op": "task.delete", "id": b, "version": 1})
    gantt.call("DELETE", f"/plugins/products/locations/{other['id']}", status=204)
    assert plan.refused(changing(a, 2, fields={"where": other["id"]}))[0][1] == "operations.0.fields.where"
    plan.back()
    assert [task["fields"] for task in plan.tasks().values()] == [{"where": other["id"]}] * 2


def test_a_group_keeps_what_is_no_number(plan: Chart) -> None:
    a = plan.add("A", fields={"budget": 5, "why": "Rain"})
    plan.add("In A", parent=a, fields={"budget": 7})
    group = plan.task(a)
    assert (group["fields"], group["totals"]) == ({"why": "Rain"}, {"budget": 7})
    assert plan.refused(changing(a, group["version"], fields={"budget": 5, "trade": "mason"})) == [
        ("of_its_tasks", "operations.0.fields.budget", {"name": "A"})
    ]
    plan.change(changing(a, group["version"], fields={"trade": "mason", "why": None, "budget": None}))
    assert plan.task(a)["fields"] == {"trade": "mason"}
    plan.back()
    plan.back()
    assert plan.task(a)["fields"] == {"budget": 5, "why": "Rain"} and plan.task(a)["totals"] == {}
    plan.back("redo")
    assert plan.task(a)["fields"] == {"why": "Rain"}


def test_an_undo_takes_back_one_value_beside_anothers(plan: Chart) -> None:
    a = plan.add("A", fields={"budget": 5})
    plan.change(changing(a, 1, fields={"budget": 6, "trade": "mason"}))
    plan.change(changing(a, 2, fields={"why": "Rain"}), user="edda")
    plan.back()
    assert plan.task(a)["fields"] == {"budget": 5, "why": "Rain"}
    plan.back("redo")
    assert plan.task(a)["fields"] == {"budget": 6, "trade": "mason", "why": "Rain"}
    plan.change(changing(a, 5, fields={"trade": "painter"}), user="edda")
    refused = plan.back(status=409)
    assert (refused["code"], refused["params"]["person"]) == ("products.gantt_undo_changed", "Edda")
    assert plan.task(a)["fields"] == {"budget": 6, "trade": "painter", "why": "Rain"}


def test_a_task_does_not_become_a_group_again_over_a_number_others_gave_it(plan: Chart) -> None:
    a = plan.add("A")
    b = plan.add("In A", parent=a)
    plan.change({"op": "task.delete", "id": b, "version": 1})
    plan.change(changing(a, plan.task(a)["version"], fields={"budget": 3}), user="edda")
    assert plan.back(status=409)["params"]["name"] == "A"
    plan.change(changing(a, plan.task(a)["version"], fields={"budget": None, "why": "Rain"}), user="edda")
    plan.back()
    assert plan.task(a)["group"] and plan.task(a)["fields"] == {"why": "Rain"}


def test_the_history_of_a_task_that_becomes_a_group_says_nothing_of_its_numbers(plan: Chart) -> None:
    a = plan.add("A", fields={"budget": 5, "why": "Rain"})
    plan.change(changing(a, 1, fields={"why": "Snow"}), adding("In A", parent=a, fields={"budget": 5}))
    (became,) = [task for task in plan.history()[0]["tasks"] if task["id"] == a]
    assert [(each["field"], each["after"]) for each in became["fields"]] == [("group", True), ("field:why", "Snow")]


def test_the_texts_of_a_plan_have_a_limit_together(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gantt_apply, "MAX_NOTES", 10)
    a = plan.add("A", fields={"why": "12345", "by": "2027-03-04", "budget": 123456})
    plan.change(changing(a, 1, note="12345"))
    assert plan.refused(adding("B", fields={"why": "1"})) == [("notes_full", "operations.0.fields", {"max": 10})]
    assert plan.refused(changing(a, 2, note="123456")) == [("notes_full", "operations.0.note", {"max": 10})]
    plan.change(changing(a, 2, fields={"why": "1234"}))
    plan.add("B", fields={"why": "1"})


# --- totals -----------------------------------------------------------------------------------------------------------


def _totals(plan: Chart) -> dict[str, Any]:
    whole = plan.read()
    return {task["name"]: task["totals"] for task in whole["tasks"] if task["totals"]} | {"": whole["totals"]}


def test_groups_and_the_plan_show_their_totals(plan: Chart) -> None:
    keys = ("sum", "average", "min", "max")
    plan.settle(fields=[field(key, "number") for key in (*keys, "none")], totals={key: key for key in keys})
    top, inner = adding("Top"), adding("Inner")
    inner["parent_id"] = top["id"]

    def leaf(name: str, parent: str | None, value: float | None) -> dict[str, Any]:
        return adding(name, 1, parent, fields=dict.fromkeys((*keys, "none"), value))

    plan.change(top, inner)
    plan.change(
        *(leaf("A", inner["id"], 0.1), leaf("B", inner["id"], 0.2), leaf("C", inner["id"], None)),
        *(leaf("D", top["id"], 3), leaf("E", None, -1)),
    )
    assert _totals(plan) == {
        "Top": {"sum": 3.3, "average": 1.1, "min": 0.1, "max": 3},
        "Inner": {"sum": 0.3, "average": 0.15, "min": 0.1, "max": 0.2},
        "": {"sum": 2.3, "average": 0.575, "min": -1, "max": 3},
    }


def test_what_is_parked_does_not_count(plan: Chart) -> None:
    phase, other = plan.add("Phase"), plan.add("Other")
    a = plan.add("A", 1, phase, fields={"budget": 1})
    plan.add("B", 1, phase, fields={"budget": 2}, unscheduled=True)
    plan.add("C", 1, other, fields={"budget": 4})
    assert _totals(plan) == {"Phase": {"budget": 3}, "Other": {"budget": 4}, "": {"budget": 7}}
    plan.change(changing(a, 1, parked=True))
    assert _totals(plan) == {"Phase": {"budget": 2}, "Other": {"budget": 4}, "": {"budget": 6}}
    plan.change(changing(other, plan.task(other)["version"], parked=True))  # it still shows its own
    assert _totals(plan) == {"Phase": {"budget": 2}, "Other": {"budget": 4}, "": {"budget": 2}}
    plan.change(changing(phase, plan.task(phase)["version"], parked=True))
    assert plan.read()["totals"] == {}


def test_a_change_answers_the_totals_it_changed(plan: Chart) -> None:
    phase, other = plan.add("Phase"), plan.add("Other")
    a = plan.add("A", 1, phase, fields={"budget": 1})
    plan.add("B", 1, other, fields={"budget": 1})
    versions = {name: task["version"] for name, task in plan.tasks().items()}
    revision = plan.read()["revision"]
    answer = plan.change(changing(a, 1, fields={"budget": 5}))
    assert [(task["name"], task["totals"]) for task in answer["tasks"]] == [("Phase", {"budget": 5}), ("A", {})]
    assert answer["plan"]["totals"] == {"budget": 6} == plan.read()["totals"]
    assert plan.tasks()["Phase"]["version"] == versions["Phase"]  # nobody touched it
    told = plan.since(revision)
    assert [task["name"] for task in told["tasks"]] == ["Phase", "A"]
    assert told["plan"] == answer["plan"] and told["tasks"] == answer["tasks"]


def test_a_new_total_is_answered_for_every_group(plan: Chart) -> None:
    plan.settle(totals={})
    phase = plan.add("Phase")
    plan.add("A", 1, phase, fields={"budget": 2})
    answer = plan.settle(totals={"budget": "average"})
    assert [(task["id"], task["totals"]) for task in answer["tasks"]] == [(phase, {"budget": 2})]
    assert answer["plan"]["totals"] == {"budget": 2}
    assert [task["totals"] for task in plan.back()["tasks"]] == [{}]


def test_whole_totals_are_whole_numbers(plan: Chart) -> None:
    for value in (0.5, 1.5, 10**15, -(10**15)):
        plan.add("A", fields={"budget": value})
    assert json.dumps(plan.read()["totals"]) == '{"budget": 2}'
