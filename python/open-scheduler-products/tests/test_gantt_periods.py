"""Marked periods of a Gantt plan (M12 spec §3.1): a holiday shutdown, a code freeze. They are changed with the plan's
tasks, in its history and undone as those are, and move no task."""

import random
import uuid
from collections.abc import Iterator
from copy import deepcopy
from typing import Any

import pytest

from open_scheduler.storage import Database
from open_scheduler_products.gantt import apply as gantt_apply
from open_scheduler_products.gantt.calculate import calculate
from open_scheduler_products.gantt.state import Period, PlanState

from .gantt_chart import Chart, adding, marking, new_id
from .gantt_helpers import PLANS, Gantt, GanttHooks, activate_gantt
from .people_helpers import place_at
from .test_gantt_undo_random import Book, Planner


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda", "vera"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    gantt.seat(made.id, "mona", "manager")
    gantt.seat(made.id, "edda", "editor")
    return made


def changing(id: str, **said: Any) -> dict[str, Any]:
    return {"op": "period.change", "id": id, **said}


def deleting(id: str) -> dict[str, Any]:
    return {"op": "period.delete", "id": id}


def test_a_period_is_marked_changed_and_deleted(plan: Chart) -> None:
    sent = marking("  Code   freeze ")
    answer = plan.change(sent)
    marked = {
        "id": sent["id"],
        "name": "Code freeze",
        "color": "#aa3311",
        "start": "2027-03-10",
        "end": "2027-03-13",
        "last_day": "2027-03-12",
    }
    assert answer["periods"] == [marked] == plan.read()["periods"] and answer["deleted_periods"] == []
    assert (answer["revision"], answer["tasks"]) == (1, [])
    answer = plan.change(changing(sent["id"], end="2027-03-11", color="#000000"))
    assert answer["periods"] == [{**marked, "color": "#000000", "end": "2027-03-11", "last_day": "2027-03-10"}]
    answer = plan.change(deleting(sent["id"]))
    assert (answer["periods"], answer["deleted_periods"]) == ([], [sent["id"]])
    assert plan.read()["periods"] == []


def test_periods_stand_in_the_order_of_their_dates(plan: Chart) -> None:
    plan.change(marking("C", "2027-04-01", "2027-04-02"), marking("B"), marking("A"), marking("D", end="2027-03-11"))
    assert [period["name"] for period in plan.read()["periods"]] == ["D", "A", "B", "C"]


def test_a_time_plans_period_has_times(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan(unit="time", start="2027-03-01T08:00:00Z")["id"])
    answer = plan.change(marking(start="2027-03-01T09:00:00+01:00", end="2027-03-01T12:30:00Z"))
    (period,) = answer["periods"]
    assert (period["start"], period["end"], period["last_day"]) == (
        "2027-03-01T08:00:00Z",
        "2027-03-01T12:30:00Z",
        None,
    )


@pytest.mark.parametrize(
    ("wrong", "at", "code"),
    [
        ({"end": "2027-03-10"}, "end", "ends_before_start"),
        ({"start": "10.3.2027"}, "start", "value.invalid"),
        ({"end": "2201-01-01"}, "end", "value.invalid"),
        ({"name": "  "}, "name", "value.invalid"),
        ({"name": "x" * 201}, "name", "value.invalid"),
        ({"color": "red"}, "color", "value.invalid"),
        ({"note": "x"}, "note", "value.invalid"),
    ],
)
def test_a_period_that_cannot_be_is_refused(plan: Chart, wrong: dict[str, Any], at: str, code: str) -> None:
    kept = marking()
    plan.change(kept)
    for operation, kind in ((marking(**wrong), "period.add"), (changing(kept["id"], **wrong), "period.change")):
        ((found, where, _),) = plan.refused(operation)
        assert found == code and where.removeprefix(f"operations.0.{kind}.") in (at, f"operations.0.{at}")
    assert plan.read()["revision"] == 1


def test_a_new_start_after_the_end_is_named_at_the_start(plan: Chart) -> None:
    kept = marking()
    plan.change(kept)
    assert plan.refused(changing(kept["id"], start="2027-03-13")) == [("ends_before_start", "operations.0.start", {})]
    plan.change(changing(kept["id"], start="2027-03-13", end="2027-03-14"))


def test_a_period_needs_all_it_is_drawn_with(plan: Chart) -> None:
    for name in ("name", "start", "end"):
        sent = marking()
        del sent[name]
        assert len(plan.refused(sent)) == 1


def test_a_period_without_a_color_has_the_charts_own(plan: Chart) -> None:
    bare = marking("Bare", color=None)
    short = marking("Short")
    del short["color"]
    grey = marking("Grey", color="#546e7a")  # the one a light chart draws itself: a color like any other
    answer = plan.change(bare, short, grey)
    assert {p["name"]: p["color"] for p in answer["periods"]} == {"Bare": None, "Short": None, "Grey": "#546e7a"}
    assert plan.read()["periods"] == answer["periods"]
    plan.change(changing(grey["id"], name="Gray"), changing(bare["id"], color="#000000"))
    plan.change(changing(grey["id"], color=None), changing(bare["id"], name="Black"))
    assert {p["name"]: p["color"] for p in plan.read()["periods"]} == {"Black": "#000000", "Short": None, "Gray": None}


def test_a_color_that_was_cleared_comes_back_with_an_undo(plan: Chart) -> None:
    sent = marking()
    plan.change(sent)
    plan.change(changing(sent["id"], color=None))
    (entry, _) = plan.history()
    assert entry["periods"][0]["fields"] == [
        {"field": "color", "label": None, "before": "#aa3311", "after": None, "before_label": None, "after_label": None}
    ]
    for kind, color in (("undo", "#aa3311"), ("redo", None)):
        (back,) = plan.back(kind)["periods"]
        assert back["color"] == color
    plan.change(deleting(sent["id"]))
    (back,) = plan.back()["periods"]
    assert back["color"] is None


def test_a_period_that_is_gone_is_named(plan: Chart) -> None:
    for operation in (changing(new_id(), name="X"), deleting(new_id())):
        assert plan.refused(operation) == [("period_gone", "operations.0.id", {})]
    kept = marking()
    plan.change(kept)
    plan.change(deleting(kept["id"]), deleting(kept["id"]))
    assert plan.read()["periods"] == []


def test_only_the_cause_is_named(plan: Chart) -> None:
    wrong = marking(end="2027-03-10")
    assert [where for _, where, _ in plan.refused(wrong, changing(wrong["id"], name="X"))] == ["operations.0.end"]


def test_a_plan_has_only_so_many_periods(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gantt_apply, "MAX_PERIODS", 2)
    plan.change(marking(), marking())
    assert plan.refused(adding("Dig"), marking()) == [("too_many_periods", "operations.1.id", {"max": 2})]
    plan.change(deleting(plan.read()["periods"][0]["id"]), marking())
    assert len(plan.read()["periods"]) == 2


def test_an_id_in_use_is_refused_wherever_it_is(gantt: Gantt, plan: Chart) -> None:
    sent = marking()
    plan.change(sent)
    other = Chart(gantt, gantt.plan("Other")["id"])
    for chart in (plan, other):
        assert chart.change(sent, status=409)["code"] == "products.gantt_id_taken"


def test_editors_mark_periods_and_viewers_do_not(gantt: Gantt, plan: Chart) -> None:
    gantt.seat(plan.id, "vera", "viewer")
    sent = marking()
    for user in ("vera", "max"):
        assert plan.change(sent, user=user, status=403)["code"] == "products.gantt_not_allowed"
    plan.change(sent, user="edda")
    assert [period["id"] for period in plan.read(user="max")["periods"]] == [sent["id"]]
    secret = Chart(gantt, gantt.plan("Secret", access="restricted")["id"])
    assert secret.change(marking(), user="max", status=404)["code"] == "products.not_a_gantt_plan"


def test_an_archived_plans_periods_stay(gantt: Gantt, plan: Chart) -> None:
    gantt.call("PATCH", f"{PLANS}/{plan.id}", {"archived": True}, status=200, user="pia")
    assert plan.change(marking(), status=409)["code"] == "products.gantt_archived"


def test_a_dry_run_and_a_change_sent_again(plan: Chart) -> None:
    sent = plan.body(marking())
    tried = plan.send({**sent, "dry_run": True})
    assert plan.read()["periods"] == []
    first = plan.send(sent)
    assert first == tried
    again = plan.send(sent)
    assert (again["periods"], again["revision"]) == (first["periods"], 1)
    plan.change(deleting(first["periods"][0]["id"]))
    again = plan.send(sent)
    assert (again["periods"], again["deleted_periods"]) == ([], [first["periods"][0]["id"]])


def test_what_changed_since_tells_of_periods(plan: Chart) -> None:
    a, b = marking("A"), marking("B")
    plan.change(a, b)
    plan.change(changing(a["id"], name="C"))
    plan.change(deleting(b["id"]))
    told = plan.since(1)
    assert [period["name"] for period in told["periods"]] == ["C"] and told["deleted_periods"] == [b["id"]]
    assert plan.since(3)["periods"] == plan.since(3)["deleted_periods"] == []


# --- undo and redo ----------------------------------------------------------------------------------------------------


def test_periods_are_undone_and_redone(plan: Chart) -> None:
    sent = marking()
    stood = [plan.read()["periods"]]
    for operation in (sent, changing(sent["id"], name="X", start="2027-03-01"), deleting(sent["id"])):
        plan.change(operation)
        stood.append(plan.read()["periods"])
    for n in (2, 1, 0):
        answer = plan.back()
        assert plan.read()["periods"] == stood[n]
        assert (answer["deleted_periods"] == [sent["id"]]) is (n == 0)
    for n in (1, 2, 3):
        plan.back("redo")
        assert plan.read()["periods"] == stood[n]


def test_a_period_others_changed_since_stays(plan: Chart) -> None:
    sent = marking()
    plan.change(sent)
    plan.change(changing(sent["id"], name="Mine", color="#000000"))
    plan.change(changing(sent["id"], start="2027-03-11"), user="edda")
    plan.back()  # another value of it
    (period,) = plan.read()["periods"]
    assert (period["name"], period["start"]) == ("Freeze", "2027-03-11")
    refused = plan.back(status=409)  # but not the whole
    assert refused["code"] == "products.gantt_undo_changed"
    assert (refused["params"]["name"], refused["params"]["person"]) == ("Freeze", "Edda")
    plan.change(deleting(sent["id"]), user="edda")
    plan.back()
    assert plan.read()["periods"] == []


def test_a_value_others_gave_a_period_since_stays(plan: Chart) -> None:
    sent = marking()
    plan.change(sent)
    plan.change(changing(sent["id"], name="Mine"))
    plan.change(changing(sent["id"], name="Hers"), user="edda")
    assert plan.back(status=409)["params"]["name"] == "Hers"
    plan.change(deleting(sent["id"]), user="edda")
    assert plan.back(status=409)["params"]["name"] == "Hers"


def test_a_period_does_not_go_back_to_end_before_it_starts(plan: Chart) -> None:
    """Two people's dates that don't go together, though each of them set another one."""
    sent = marking(start="2027-03-10", end="2027-03-13")
    plan.change(sent)
    plan.change(changing(sent["id"], start="2027-03-01"))
    plan.change(changing(sent["id"], end="2027-03-05"), user="edda")
    refused = plan.back(status=409)
    assert (refused["code"], refused["params"]["name"]) == ("products.gantt_undo_changed", "Freeze")
    assert refused["params"]["person"] == plan.history()[0]["user_name"]


def test_an_undo_does_not_overfill_a_plan(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gantt_apply, "MAX_PERIODS", 1)
    sent = marking()
    plan.change(sent)
    plan.change(deleting(sent["id"]))
    plan.change(marking("Hers"), user="edda")
    (fault,) = plan.back(status=422)["errors"]
    assert (fault["code"], fault["params"]["max"]) == ("products.gantt_too_many_periods", 1)


# --- the history ------------------------------------------------------------------------------------------------------


def test_the_history_tells_of_periods(plan: Chart) -> None:
    sent = marking()
    plan.change(sent, adding("Dig"))
    plan.change(changing(sent["id"], name="Thaw", end="2027-03-20"))
    plan.change(deleting(sent["id"]))
    deleted, changed, added = plan.history()
    assert [
        (e["periods"][0]["name"], e["periods"][0]["change"], e["period_count"]) for e in (deleted, changed, added)
    ] == [
        ("Thaw", "deleted", 1),
        ("Thaw", "changed", 1),
        ("Freeze", "added", 1),
    ]
    assert [(f["field"], f["before"], f["after"]) for f in changed["periods"][0]["fields"]] == [
        ("name", "Freeze", "Thaw"),
        ("last_day", "2027-03-12", "2027-03-19"),
    ]
    assert changed["tasks"] == [] and added["task_count"] == 1
    # What it said of itself when it came, and when it went: nothing else in the history has its dates.
    assert [(f["field"], f["before"], f["after"]) for f in added["periods"][0]["fields"]] == [
        ("name", None, "Freeze"),
        ("color", None, sent["color"]),
        ("start", None, sent["start"]),
        ("last_day", None, "2027-03-12"),
    ]
    assert [(f["field"], f["before"], f["after"]) for f in deleted["periods"][0]["fields"]] == [
        ("name", "Thaw", None),
        ("color", sent["color"], None),
        ("start", sent["start"], None),
        ("last_day", "2027-03-19", None),
    ]


def test_an_entry_lists_only_so_many_periods(plan: Chart) -> None:
    plan.change(*(marking(f"P{n}") for n in range(60)))
    (entry,) = plan.history()
    assert (len(entry["periods"]), entry["period_count"]) == (50, 60)


# --- they move nothing ------------------------------------------------------------------------------------------------


def _dates(state: PlanState) -> Any:
    return [task.row()[2:] for task in state.walk()], [link.broken for link in state.links.values()]


@pytest.mark.parametrize("unit", ["day", "time"])
def test_a_plan_is_calculated_the_same_with_and_without_periods(unit: Any) -> None:
    start = 740_000 if unit == "day" else 30_000_000
    for seed in range(30):
        planner, book = (
            Planner(seed, unit, start),
            Book(unit, random.Random(seed).choice(["forward", "backward"]), start),
        )
        for _ in range(25):
            book.edit("pia", planner, 1)
        bare, marked = deepcopy(book.state), deepcopy(book.state)
        bare.periods.clear()
        for n in range(20):
            id = uuid.uuid4()
            marked.periods[id] = Period(id, f"P{n}", "#112233", start + n * 5, start + n * 5 + 10)
        calculate(bare)
        calculate(marked)
        assert _dates(bare) == _dates(marked), seed
