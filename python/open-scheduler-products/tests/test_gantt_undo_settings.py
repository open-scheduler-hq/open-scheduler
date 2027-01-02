"""A Gantt plan's settings change while a task is deleted or was made a group, and both are taken back (M12 spec §4.6):
in whatever order that happens, the task has every value it had, and in between it's as if it had been there."""

import json
from collections.abc import Iterator
from itertools import product
from typing import Any

import pytest
from sqlalchemy import select, update

from open_scheduler.storage import Database
from open_scheduler_products.models import GanttChangeRow

from .gantt_chart import Chart, adding, changing, deleting, field, linking, status
from .gantt_helpers import Gantt, GanttHooks, activate_gantt
from .people_helpers import place_at

TODO, DOING, DONE = status("todo", "todo"), status("doing", "doing"), status("done", "done")
REVIEW = status("review", "doing")
TOOLS = field("tools", "select", options=["Saw", "Drill", "Rope"], multiple=True)
BEFORE: dict[str, Any] = {
    "fields": [field("budget", "number"), field("why"), TOOLS, field("size")],
    "statuses": [TODO, DOING, REVIEW, DONE],
}
# Without two of the fields and an option of a third, the fourth has numbers, and "review" is gone.
AFTER: dict[str, Any] = {
    "fields": [field("tools", "select", options=["Drill", "Rope"], multiple=True), field("size", "number")],
    "statuses": [TODO, DOING, DONE],
    "replace_statuses": {"review": "todo"},
}
HAD = {"budget": 3, "why": "precious", "tools": ["saw", "drill"], "size": "large"}
ORDERS = [("edda", "mona"), ("mona", "edda")]


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    """Two tasks that have the same: nobody touches the second."""
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    gantt.seat(made.id, "mona", "manager")
    gantt.seat(made.id, "edda", "editor")
    made.settle(**BEFORE)
    for name in ("Dig", "Same"):
        made.add(name, 2, fields=HAD, status="review", progress=40)
    return made


def _own(plan: Chart, name: str = "Dig") -> tuple[Any, ...] | None:
    task = plan.tasks().get(name)
    return None if task is None else (task["fields"], task["status"], task["progress"])


FULL = (HAD, "review", 40)
LESS = ({"tools": ["drill"]}, "todo", 40)


@pytest.mark.parametrize("way", ["deleted", "a group"])
@pytest.mark.parametrize(("first", "back", "again", "last"), list(product(ORDERS, repeat=4)))
def test_in_any_order_of_undo_and_redo_nothing_is_lost(
    plan: Chart, way: str, first: Any, back: Any, again: Any, last: Any
) -> None:
    dig = plan.tasks()["Dig"]["id"]
    inside = adding("Inside", parent=dig)

    def assert_as_it_should_be(done: set[str]) -> None:
        assert _own(plan, "Same") == (LESS if "mona" in done else FULL)
        if "edda" not in done:
            assert _own(plan) == _own(plan, "Same")
        elif way == "deleted":
            assert _own(plan) is None
        else:
            fields, state, _ = _own(plan) or ({}, None, None)
            assert state is None and fields == {
                k: v for k, v in (LESS if "mona" in done else FULL)[0].items() if k != "budget"
            }

    done = set[str]()
    for who in first:
        if who == "mona":
            plan.settle(**AFTER, user="mona")
        else:
            version = plan.task(dig)["version"]
            plan.change(deleting(dig, version) if way == "deleted" else inside, user="edda")
        done.add(who)
        assert_as_it_should_be(done)
    for kind, order in (("undo", back), ("redo", again), ("undo", last)):
        for who in order:
            plan.back(kind, user=who)
            done ^= {who}
            assert_as_it_should_be(done)
    assert _own(plan) == FULL


def test_a_field_made_anew_under_the_same_key_gets_nothing(plan: Chart) -> None:
    dig = plan.tasks()["Dig"]
    plan.change(deleting(dig["id"], dig["version"]), user="edda")
    plan.settle(fields=[], user="mona")
    plan.settle(fields=[field("why")], user="mona")
    plan.back(user="edda")
    assert _own(plan) == ({}, "review", 40)
    plan.back(user="mona")
    assert _own(plan) == ({}, "review", 40)
    plan.back(user="mona")
    assert _own(plan) == FULL


def test_what_somebody_set_after_the_task_came_back_stays(plan: Chart) -> None:
    dig = plan.tasks()["Dig"]
    plan.change(deleting(dig["id"], dig["version"]), user="edda")
    plan.settle(**AFTER, user="mona")
    back = plan.back(user="edda")["tasks"]
    (version,) = [task["version"] for task in back if task["id"] == dig["id"]]
    plan.change(changing(dig["id"], version, status="done", fields={"tools": ["rope"], "size": 7}), user="edda")
    refused = plan.back(user="mona", status=409)  # the seven is no text
    assert (refused["params"]["name"], refused["params"]["person"]) == ("Dig", "Edda")
    plan.change(changing(dig["id"], version + 1, fields={"size": None}), user="edda")
    plan.back(user="mona")
    assert _own(plan) == ({"budget": 3, "why": "precious", "tools": ["rope"]}, "done", 100)


def test_the_history_tells_each_change_as_it_was(plan: Chart) -> None:
    """What the settings would have done to a task that wasn't there is no part of it."""
    dig = plan.tasks()["Dig"]
    plan.change(deleting(dig["id"], dig["version"]), user="edda")
    plan.settle(fields=BEFORE["fields"][:1], user="mona")
    told = plan.history()
    assert [task["name"] for task in told[0]["tasks"]] == ["Same"]
    plan.back(user="edda")
    now = plan.history()
    assert now[1:] == told and [(task["name"], task["change"]) for task in now[0]["tasks"]] == [("Dig", "added")]


def test_a_status_that_is_done_now_brings_its_task_to_the_end_and_back(plan: Chart) -> None:
    dig = plan.tasks()["Dig"]
    plan.change(deleting(dig["id"], dig["version"]), user="edda")
    plan.settle(statuses=[TODO, DOING, {**REVIEW, "category": "done"}], user="mona")
    plan.back(user="edda")
    assert _own(plan) == (HAD, "review", 100)
    plan.back(user="mona")
    assert _own(plan) == FULL


def test_a_value_given_back_beneath_anothers_comes_with_the_undo_of_that(plan: Chart) -> None:
    dig = plan.tasks()["Dig"]
    plan.settle(**AFTER, user="mona")
    plan.change(changing(dig["id"], dig["version"] + 1, status="done", fields={"tools": ["rope"]}), user="edda")
    plan.back(user="mona")
    assert _own(plan) == ({**HAD, "tools": ["rope"]}, "done", 100)  # hers stays
    plan.back(user="edda")
    assert _own(plan) == FULL


@pytest.mark.parametrize("way", ["at once", "one by one", "again"])
def test_a_value_given_back_comes_and_goes_with_the_settings_after_that_too(plan: Chart, way: str) -> None:
    dig = plan.tasks()["Dig"]
    both, had = ("tools", "gear"), ["saw", "drill"]
    plan.settle(fields=[field(key, "select", options=["Saw", "Drill", "Rope"], multiple=True) for key in both])
    plan.change(changing(dig["id"], dig["version"] + 1, fields={key: had for key in both}))
    full = _own(plan)
    less = [field(key, "select", options=["Drill", "Rope"], multiple=True) for key in both]
    plan.settle(fields=less, statuses=AFTER["statuses"], replace_statuses={"review": "todo"}, user="mona")
    left, version = _own(plan), plan.task(dig["id"])["version"]
    said: list[dict[str, Any]] = [{"status": "done"}, *({"fields": {key: ["rope"]}} for key in both)]
    if way != "one by one":
        said = [{"status": "done", "fields": {key: ["rope"] for key in both}}]
    for n, values in enumerate(said):
        plan.change(changing(dig["id"], version + n, **values), user="edda")
    plan.back(user="mona")
    plan.back("redo", user="mona")
    for _ in said:
        plan.back(user="edda")
    if way == "again":
        plan.back("redo", user="edda")
        plan.back(user="edda")
    assert _own(plan) == left != full
    for _ in range(2):
        plan.back(user="mona")
        assert _own(plan) == full
        plan.back("redo", user="mona")
        assert _own(plan) == left


def test_what_settings_did_to_a_task_in_its_time_without_others_below_is_not_done_to_it_again(plan: Chart) -> None:
    """Without the one that Edda put below it, "Dig" was a new task for a while, which the settings changed."""
    dig = plan.tasks()["Dig"]["id"]
    below = adding("Below", 1, dig)
    plan.change(below, user="edda")
    plan.change(deleting(below["id"]), user="mona")
    assert plan.task(dig)["status"] == "todo"
    planned = status("planned", "todo")
    plan.settle(statuses=[planned, DOING, REVIEW, DONE], replace_statuses={"todo": "planned"}, user="mona")
    assert plan.task(dig)["status"] == "planned"
    plan.back(user="mona")
    plan.back(user="mona")
    plan.back(user="edda")
    assert _own(plan) == FULL
    refused = plan.back("redo", user="mona", status=409)  # what she deleted isn't there
    plan.back("redo", skip=refused["params"]["change"], user="mona")
    assert _own(plan) == FULL


# --- what can't be read -----------------------------------------------------------------------------------------------

DAMAGED: list[Any] = [
    "precious",
    ["precious"],
    {"changes": ["precious"]},
    {"tasks": [["precious"]]},
    {"changes": {"precious": [[0, 0]]}, "groups": [[7]], "tasks": [], "steps": []},
    {"changes": {"precious": [[0, 0]]}, "groups": [[0]], "tasks": [["precious", {}]], "steps": [{"status": [0, 1]}]},
    {"changes": {"precious": {"precious": [{"status": "review"}, {"status": "todo"}]}}},
    {
        "changes": {"a": [[0, 0]]},
        "groups": [[0]],
        "tasks": [["b", {"status": [["precious"]]}]],
        "steps": [{"status": [0, 0]}],
    },
]


@pytest.mark.parametrize("damaged", DAMAGED)
def test_an_undo_that_needs_what_cant_be_read_is_refused_and_later_ones_arent(
    plan: Chart, damaged: Any, caplog: pytest.LogCaptureFixture
) -> None:
    dig = plan.tasks()["Dig"]
    plan.change(deleting(dig["id"], dig["version"]), user="edda")
    plan.settle(**AFTER, user="mona")
    back = plan.back(user="edda")
    with plan.gantt.place.scheduler.db.engine.begin() as connection:
        here = GanttChangeRow.revision == back["revision"]
        after = connection.execute(select(GanttChangeRow.after).where(here)).scalar_one()
        assert after["missed"]["changes"]
        connection.execute(update(GanttChangeRow).where(here).values(after={**after, "missed": damaged}))
    whole = plan.read()
    for who, kind in (("mona", "undo"), ("edda", "redo")):
        caplog.clear()
        refused = plan.back(kind, user=who, status=409)
        assert refused["code"] == "products.gantt_undo_settings_changed"
        assert (refused["params"]["person"], refused["params"]["who"]) == (None, "unknown")
        assert "can't be read" in caplog.text and "precious" not in caplog.text
        assert plan.read() == whole
    plan.change(adding("Later", 1), user="mona")
    plan.back(user="mona")
    assert plan.read()["tasks"] == whole["tasks"]
    skipped = plan.back(user="mona", status=409)["params"]["change"]
    assert plan.back(user="mona", status=409, skip=skipped)["code"] == "products.gantt_nothing_to_undo"


# --- how much is kept -------------------------------------------------------------------------------------------------


def _kept(plan: Chart) -> int:
    """How many characters the last change takes in the history."""
    with plan.gantt.place.scheduler.db.engine.connect() as connection:
        query = select(GanttChangeRow.before, GanttChangeRow.after).order_by(GanttChangeRow.revision.desc()).limit(1)
        return len(json.dumps([*connection.execute(query).one()]))


@pytest.mark.parametrize("way", ["new settings", "undo and redo"])
def test_each_value_is_kept_once_however_often_the_settings_went_there_and_back(plan: Chart, way: str) -> None:
    long = [adding(f"Long {n}", 1, fields={"why": f"{n}" * 5_000, "tools": ["saw"]}) for n in range(10, 20)]
    plan.change(*long)
    plan.change(*(deleting(each["id"]) for each in long), user="edda")
    without = {each: BEFORE["fields"][each] for each in (0, 3)}
    plan.settle(fields=[*without.values()], user="mona")
    plan.back(user="mona")
    sizes = list[int]()
    for rounds in (0, 14):
        for _ in range(rounds):
            if way == "new settings":
                plan.settle(fields=[*without.values()], user="mona")
            else:
                plan.back("redo", user="mona")
            plan.back(user="mona")
        plan.back(user="edda")
        sizes.append(_kept(plan))
        assert all(task["fields"]["why"] for name, task in plan.tasks().items() if name.startswith("Long"))
        plan.back("redo", user="edda")
    assert 100_000 < sizes[0] < sizes[1] < 1.03 * sizes[0]
    assert sizes[0] < 2.1 * 100_000  # the task itself, and what the settings did to it
    plan.back("redo", user="mona")
    plan.back(user="edda")
    assert _own(plan, "Long 12") == ({}, "todo", 0)
    plan.back(user="mona")
    assert _own(plan, "Long 12") == ({"why": "12" * 5_000, "tools": ["saw"]}, "todo", 0)


# --- one value, whose field is gone -----------------------------------------------------------------------------------


@pytest.mark.parametrize("was", [None, "first"])
@pytest.mark.parametrize("to", ["gone", "a number", "a new one"])
def test_an_undo_whose_field_is_gone_is_refused_and_still_there(plan: Chart, was: str | None, to: str) -> None:
    dig = plan.add("A", fields={"why": was})
    plan.change(changing(dig, 1, fields={"why": "hers"}), user="edda")
    plan.settle(fields=[field("why", "number")] if to == "a number" else [], user="mona")
    if to == "a new one":
        plan.settle(fields=[field("why")], user="mona")
    refused = plan.back(user="edda", status=409)
    assert refused["code"] == "products.gantt_undo_settings_changed"
    assert refused["params"]["person"] == "Mona"
    while plan.task(dig)["fields"] != {"why": "hers"}:
        plan.back(user="mona")
    plan.back(user="edda")
    assert plan.task(dig)["fields"] == ({} if was is None else {"why": was})
    plan.settle(fields=[], user="mona")
    assert plan.back("redo", user="edda", status=409)["code"] == "products.gantt_undo_settings_changed"


def test_an_undo_whose_status_is_gone_is_refused_and_still_there(plan: Chart) -> None:
    dig = plan.add("A")
    plan.change(changing(dig, 1, status="review"), user="edda")
    plan.settle(statuses=[TODO, DOING, DONE], replace_statuses={"review": "todo"}, user="mona")
    assert plan.back(user="edda", status=409)["code"] == "products.gantt_undo_settings_changed"
    plan.back(user="mona")
    plan.back(user="edda")
    assert plan.task(dig)["status"] == "todo"


# --- longer chains ----------------------------------------------------------------------------------------------------


def _delete(plan: Chart, name: str, user: str = "edda") -> None:
    task = plan.tasks()[name]
    plan.change(deleting(task["id"], task["version"]), user=user)


def test_a_third_persons_settings_in_between(plan: Chart) -> None:
    _delete(plan, "Dig")
    plan.settle(**AFTER, user="mona")
    plan.settle(words={"task": "Step"}, user="pia")  # another part
    plan.back(user="edda")
    assert _own(plan) == LESS
    plan.settle(own_tasks=True, user="pia")
    plan.back(user="mona")
    assert _own(plan) == FULL and _own(plan, "Same") == FULL
    plan.back("redo", user="edda")
    assert _own(plan) is None
    plan.back("redo", user="mona")
    assert _own(plan, "Same") == LESS
    plan.back(user="pia")
    plan.back(user="edda")
    assert _own(plan) == LESS
    plan.back("redo", user="edda")
    plan.back(user="mona")
    plan.back(user="edda")
    assert _own(plan) == FULL
    plan.back("redo", user="mona")
    assert _own(plan) == LESS
    plan.back(user="mona")
    assert _own(plan) == FULL


@pytest.mark.parametrize("order", ORDERS)
@pytest.mark.parametrize("again", [False, True])
def test_a_group_with_its_tasks_and_a_group_inside(plan: Chart, order: Any, again: bool) -> None:
    g = plan.add("G", fields={"why": "group's"})
    for name in ("C1", "C2"):
        plan.add(name, 2, parent=g, fields=HAD, status="review", progress=40)
    sub = plan.add("Sub", parent=g, fields={"size": "subs"})
    plan.add("C3", 1, parent=sub, fields=HAD, status="done", progress=100)

    def all_of() -> Any:
        return {n: _own(plan, n) for n in ("G", "C1", "C2", "Sub", "C3")}

    full = all_of()
    for _ in range(2 if again else 1):
        _delete(plan, "G")
        plan.settle(**AFTER, user="mona")
        for who in order:
            plan.back(user=who)
        assert all_of() == full
    plan.back("redo", user="edda")
    plan.back("redo", user="mona")
    plan.back(user="edda")
    less = all_of()
    assert less["C1"] == LESS and less["G"][:2] == ({}, None)
    plan.back(user="mona")
    assert all_of() == full


def test_a_milestone_in_between(plan: Chart) -> None:
    _delete(plan, "Dig")
    plan.settle(**AFTER, user="mona")
    back = plan.back(user="edda")["tasks"]
    dig = next(task for task in back if task["name"] == "Dig")
    plan.change(changing(dig["id"], dig["version"], milestone=True, progress=0), user="pia")
    plan.back(user="mona")
    assert _own(plan) == (HAD, "todo", 0)  # hers stays, and a milestone is never at 40 %
    plan.back(user="pia")
    assert _own(plan) == FULL


def test_a_status_in_between(plan: Chart) -> None:
    _delete(plan, "Dig")
    plan.settle(**AFTER, user="mona")
    back = plan.back(user="edda")["tasks"]
    dig = next(task for task in back if task["name"] == "Dig")
    plan.change(changing(dig["id"], dig["version"], status="doing"), user="pia")
    plan.back(user="mona")
    assert _own(plan) == (HAD, "doing", 40)
    plan.back(user="pia")
    assert _own(plan) == FULL


def test_a_field_that_went_before_the_deletion_and_came_anew_after_it(plan: Chart) -> None:
    others = [each for each in BEFORE["fields"] if each["key"] != "why"]
    left = {key: value for key, value in HAD.items() if key != "why"}
    plan.settle(fields=others, user="mona")
    _delete(plan, "Dig")
    plan.settle(fields=[*others, field("why")], user="mona")
    plan.back(user="edda")
    assert _own(plan) == (left, "review", 40)
    plan.back(user="mona")
    assert _own(plan) == (left, "review", 40)
    plan.back(user="mona")
    assert _own(plan) == FULL and _own(plan, "Same") == FULL


def test_a_fields_type_there_and_back(plan: Chart) -> None:
    """Text, number, text."""
    others = [each for each in BEFORE["fields"] if each["key"] != "why"]
    _delete(plan, "Dig")
    plan.settle(fields=[*others, field("why", "number")], user="mona")
    plan.settle(fields=[*others, field("why")], user="mona")
    plan.back(user="edda")
    plan.back(user="mona")
    plan.back(user="mona")
    assert _own(plan) == FULL


def test_an_option_that_went_and_came_anew(plan: Chart) -> None:
    rest = [each for each in BEFORE["fields"] if each["key"] != "tools"]
    _delete(plan, "Dig")
    plan.settle(fields=[*rest, field("tools", "select", options=["Drill", "Rope"], multiple=True)], user="mona")
    plan.settle(fields=[*rest, TOOLS], user="mona")
    plan.back(user="edda")
    assert _own(plan) == _own(plan, "Same")
    plan.back(user="mona")
    assert _own(plan) == _own(plan, "Same")
    plan.back(user="mona")
    assert _own(plan) == FULL


def test_two_managers_two_parts_two_deletions(plan: Chart) -> None:
    _delete(plan, "Dig")
    plan.settle(fields=AFTER["fields"], user="mona")
    plan.settle(statuses=AFTER["statuses"], replace_statuses={"review": "todo"}, user="pia")
    _delete(plan, "Same")
    plan.back(user="pia")  # statuses back while both are away
    plan.back(user="edda")  # Same back
    assert _own(plan, "Same") == (LESS[0], "review", 40)
    plan.back(user="mona")
    assert _own(plan, "Same") == FULL
    plan.back(user="edda")  # Dig back
    assert _own(plan) == FULL
    # All again, redone in another order.
    plan.back("redo", user="mona")
    assert _own(plan) == (LESS[0], "review", 40) == _own(plan, "Same")
    plan.back("redo", user="pia")
    assert _own(plan) == LESS == _own(plan, "Same")
    plan.back("redo", user="edda")
    plan.back("redo", user="edda")
    assert _own(plan) is None and _own(plan, "Same") is None
    plan.back(user="mona")
    plan.back(user="edda")
    assert _own(plan, "Same") == (HAD, "todo", 40)
    plan.back(user="edda")
    assert _own(plan) == (HAD, "todo", 40)
    plan.back(user="pia")
    assert _own(plan) == FULL == _own(plan, "Same")


def test_the_undo_of_the_undos_undo(plan: Chart) -> None:
    _delete(plan, "Dig")
    plan.settle(**AFTER, user="mona")
    for _ in range(3):
        plan.back(user="edda")
        assert _own(plan) == LESS
        plan.back("redo", user="edda")
        assert _own(plan) is None
    plan.back(user="edda")
    plan.back(user="mona")
    assert _own(plan) == FULL
    for _ in range(2):
        plan.back("redo", user="mona")
        assert _own(plan) == LESS
        plan.back(user="mona")
        assert _own(plan) == FULL


def test_several_missed_at_once_come_back_one_by_one(plan: Chart) -> None:
    budget, _, tools, size = BEFORE["fields"]
    _delete(plan, "Dig")
    plan.settle(fields=[budget, tools, size], user="mona")
    plan.settle(fields=[tools, size], user="mona")
    plan.settle(statuses=AFTER["statuses"], replace_statuses={"review": "done"}, user="mona")
    plan.settle(fields=[tools, field("size", "number")], user="mona")
    plan.back(user="edda")
    assert _own(plan) == ({"tools": ["saw", "drill"]}, "done", 100) == _own(plan, "Same")
    plan.back(user="mona")
    assert _own(plan) == ({"tools": ["saw", "drill"], "size": "large"}, "done", 100) == _own(plan, "Same")
    plan.back(user="mona")
    assert _own(plan) == ({"tools": ["saw", "drill"], "size": "large"}, "review", 40) == _own(plan, "Same")
    plan.back(user="mona")
    assert _own(plan) == ({"budget": 3, "tools": ["saw", "drill"], "size": "large"}, "review", 40)
    plan.back("redo", user="mona")
    assert _own(plan) == _own(plan, "Same")
    plan.back(user="mona")
    plan.back(user="mona")
    assert _own(plan) == FULL == _own(plan, "Same")


def test_a_task_that_came_back_is_changed_and_deleted_again(plan: Chart) -> None:
    _delete(plan, "Dig")
    plan.settle(**AFTER, user="mona")
    back = plan.back(user="edda")["tasks"]
    dig = next(task for task in back if task["name"] == "Dig")
    plan.change(changing(dig["id"], dig["version"], fields={"tools": ["rope"]}), user="edda")
    _delete(plan, "Dig")
    plan.back(user="mona")  # the settings are back while Dig is away, with a value set after it came back
    plan.back(user="edda")
    assert _own(plan) == ({**HAD, "tools": ["rope"]}, "review", 40)
    plan.back(user="edda")
    assert _own(plan) == FULL


def test_a_task_that_became_a_group_and_was_deleted(plan: Chart) -> None:
    dig = plan.tasks()["Dig"]
    inside = adding("Inside", 1, dig["id"])
    plan.change(inside, user="edda")
    plan.settle(**AFTER, user="mona")
    _delete(plan, "Dig")
    plan.back(user="mona")
    plan.back(user="edda")
    plan.back(user="edda")
    assert _own(plan) == FULL


def test_another_person_deletes_it_again(plan: Chart) -> None:
    _delete(plan, "Dig")
    plan.settle(**AFTER, user="mona")
    plan.back(user="edda")
    _delete(plan, "Dig", user="pia")
    plan.back(user="mona")
    plan.back(user="pia")
    assert _own(plan) == FULL
    plan.back("redo", user="mona")
    assert _own(plan) == LESS == _own(plan, "Same")
    plan.back("redo", user="pia")
    plan.back(user="mona")
    plan.back(user="pia")
    assert _own(plan) == FULL


def test_in_a_group_that_another_person_deletes(plan: Chart) -> None:
    g = plan.add("G")
    c = plan.add("C", 2, parent=g, fields=HAD, status="review", progress=40)
    plan.change(deleting(c, 1), user="edda")
    plan.settle(**AFTER, user="mona")
    plan.back(user="edda")
    assert _own(plan, "C") == LESS
    _delete(plan, "G", user="pia")
    plan.back(user="mona")
    plan.back(user="pia")
    assert _own(plan, "C") == FULL


def test_an_added_task_undone_and_redone_across_the_settings(plan: Chart) -> None:
    new = adding("New", 2, fields=HAD, status="review", progress=40)
    plan.change(new, user="edda")
    plan.back(user="edda")
    plan.settle(**AFTER, user="mona")
    plan.back("redo", user="edda")
    assert _own(plan, "New") == LESS
    plan.back(user="mona")
    assert _own(plan, "New") == FULL
    plan.back("redo", user="mona")
    plan.back(user="edda")
    plan.back(user="mona")
    plan.back("redo", user="edda")
    assert _own(plan, "New") == FULL


@pytest.mark.parametrize("way", ["deleted", "a group"])
@pytest.mark.parametrize("order", ORDERS)
def test_a_finished_task_is_back_where_it_was_done(plan: Chart, way: str, order: Any) -> None:
    """Its link would have it later, and so it is while its status doesn't say done."""
    done = [TODO, DOING, {**REVIEW, "category": "done"}, DONE]
    plan.settle(statuses=done)
    first, last = plan.add("First", 5), plan.add("Last", 2, status="review")
    plan.change(linking(first, last))
    stood = plan.task(last)
    assert (stood["start"], stood["progress"]) == (plan.task(first)["start"], 100)
    for _ in range(2):
        if way == "deleted":
            _delete(plan, "Last")
        else:
            plan.change(adding("Inside", 1, last), user="edda")
        plan.settle(statuses=BEFORE["statuses"], user="mona")
        for who in order:
            plan.back(user=who)
        again = plan.task(last)
        assert (again["start"], again["end"], again["progress"]) == (stood["start"], stood["end"], 100)
    plan.back("redo", user="mona")
    assert plan.task(last)["start"] > stood["start"]
    plan.back(user="mona")
    assert plan.task(last)["start"] == stood["start"]


def test_what_somebody_set_before_a_value_was_given_back_counts_no_more(plan: Chart) -> None:
    """ "Dig" had its large size before it all, and has it again after it all."""
    numbers = [field("size", "number") if each["key"] == "size" else each for each in BEFORE["fields"]]
    plan.settle(fields=numbers, user="mona")
    dig = plan.task(plan.tasks()["Dig"]["id"])
    for n, size in enumerate((7, None, 8)):
        plan.change(changing(dig["id"], dig["version"] + n, fields={"size": size}), user="edda")
    plan.back(user="edda")
    plan.back(user="edda")
    plan.change(changing(dig["id"], plan.task(dig["id"])["version"], fields={"size": None}), user="edda")
    plan.back(user="mona")
    plan.back("redo", user="mona")
    for _ in range(2):
        plan.back(user="edda")
    plan.back(user="mona")
    assert _own(plan) == FULL


def test_of_two_values_given_back_the_later_one_counts(plan: Chart) -> None:
    """The settings took nothing of the first one."""
    dig = plan.tasks()["Dig"]["id"]
    for n, tools in enumerate((["drill"], ["rope"])):
        plan.change(changing(dig, 1 + n, fields={"tools": tools}), user="edda")
    less = field("tools", "select", options=["Drill", "Rope"], multiple=True)
    plan.settle(fields=[less if each["key"] == "tools" else each for each in BEFORE["fields"]], user="mona")
    plan.back(user="edda")
    plan.settle(fields=BEFORE["fields"], user="pia")
    plan.back(user="edda")
    assert _own(plan) == FULL
    plan.back(user="pia")
    assert _own(plan) == ({**HAD, "tools": ["drill"]}, "review", 40) == _own(plan, "Same")
    plan.back(user="mona")
    assert _own(plan) == FULL == _own(plan, "Same")


@pytest.mark.parametrize("away", [False, True])
@pytest.mark.parametrize("what", ["status", "option", "type"])
def test_what_is_put_back_while_it_fits_again_goes_and_comes_with_the_settings(
    plan: Chart, what: str, away: bool
) -> None:
    dig = plan.tasks()["Dig"]["id"]
    tools = field("tools", "select", options=["Drill", "Rope"], multiple=True)
    hers: dict[str, Any] = {"status": "doing"} if what == "status" else {"fields": {"tools": ["rope"]}}
    less: dict[str, Any] = {"fields": [tools if each["key"] == "tools" else each for each in BEFORE["fields"]]}
    left = {**HAD, "tools": ["drill"]}, "review", 40
    if what == "status":
        less, left = {"statuses": AFTER["statuses"], "replace_statuses": {"review": "todo"}}, (HAD, "todo", 40)
    if what == "type":
        hers = {"fields": {"size": None}}
        less = {"fields": [field("size", "number") if each["key"] == "size" else each for each in BEFORE["fields"]]}
        left = {key: value for key, value in HAD.items() if key != "size"}, "review", 40
    plan.change(changing(dig, 1, **hers), user="edda")
    plan.settle(**less, user="mona")
    plan.settle(**{part: BEFORE[part] for part in less if part in BEFORE}, user="mona")
    plan.back(user="edda")
    assert _own(plan) == FULL
    if away:
        _delete(plan, "Dig")
    plan.back(user="mona")
    if away:
        plan.back(user="edda")
    assert _own(plan) == left == _own(plan, "Same")
    plan.back(user="mona")
    assert _own(plan) == FULL == _own(plan, "Same")


def test_a_text_that_numbers_took_comes_back_to_a_group_too(plan: Chart) -> None:
    """It went while "Dig" was deleted, as a task; since then it's a group again, and has texts but no numbers."""
    dig = plan.tasks()["Dig"]["id"]
    numbers = [field("size", "number") if each["key"] == "size" else each for each in BEFORE["fields"]]
    inside = adding("Inside", 1, dig)
    plan.change(inside, user="edda")
    plan.change(deleting(inside["id"]), user="edda")
    _delete(plan, "Dig")
    plan.settle(fields=numbers, user="mona")
    for _ in range(2):
        plan.back(user="edda")
    assert plan.task(dig)["group"]
    plan.back(user="mona")
    assert plan.task(dig)["fields"]["size"] == "large"


def test_a_finished_task_is_back_where_it_was_done_with_its_status_too(plan: Chart) -> None:
    first = plan.add("First", 5)
    done = [TODO, DOING, {**REVIEW, "category": "done"}, DONE]
    plan.settle(statuses=done)
    last = plan.add("Last", 2, status="done")
    plan.change(linking(first, last))
    stood = plan.task(last)
    plan.change(changing(last, stood["version"], status="review"), user="edda")
    plan.settle(statuses=BEFORE["statuses"], user="mona")
    plan.settle(statuses=done, user="mona")
    assert plan.task(last)["progress"] == 100 and plan.task(last)["start"] > stood["start"]
    plan.back(user="edda")
    assert {**plan.task(last), "version": 0} == {**stood, "version": 0}


def test_a_redo_that_brings_a_status_again_gives_it_to_a_task_whose_next_one_is_taken_back(plan: Chart) -> None:
    late = status("late", "todo")
    plan.settle(statuses=[*BEFORE["statuses"], late], user="mona")
    new = adding("New", 1, status="late")
    plan.change(new, user="edda")
    plan.back(user="edda")
    plan.back(user="mona")
    version = plan.back("redo", user="edda")["tasks"][0]["version"]
    assert plan.task(new["id"])["status"] == "todo"
    plan.change(changing(new["id"], version, status="done"), user="edda")
    plan.back("redo", user="mona")
    plan.back(user="edda")
    assert plan.task(new["id"])["status"] == "late"


def _several(several: bool, *labels: str) -> dict[str, Any]:
    """The fields of BEFORE, with these options for the tools, of which a task has one or `several`."""
    tools = field("tools", "select", options=[*labels], multiple=several)
    return {"fields": [tools if each["key"] == "tools" else each for each in BEFORE["fields"]]}


@pytest.mark.parametrize("more", [{}, {"name": "New 2"}])
def test_an_undo_whose_value_has_no_place_is_refused_though_all_is_as_it_was(plan: Chart, more: dict[str, Any]) -> None:
    """Somebody empties a field that had an option of new settings. When those are undone, the field is as empty as the
    option leaves it: the undo would put nothing there, and wouldn't know of what the settings bring later. `more`: what
    they change with it."""
    new = plan.add("New", 1)
    plan.settle(**_several(True, "Saw", "Drill", "Rope", "Axe"), user="mona")
    plan.change(changing(new, 1, fields={"tools": ["axe"]}), user="edda")
    plan.change(changing(new, 2, fields={"tools": None}, **more), user="edda")
    for kind in ("undo", "redo"):
        plan.back(kind, user="mona")
    plan.back(user="edda")
    for kind in ("undo", "redo"):
        plan.back(kind, user="mona")
        assert plan.task(new)["fields"] == ({"tools": ["axe"]} if kind == "redo" else {})
    plan.back("redo", user="edda")
    plan.back(user="mona")
    said = plan.back(user="edda", status=409)
    assert (said["code"], said["params"]["person"]) == ("products.gantt_undo_settings_changed", "Mona")
    plan.back("redo", user="mona")
    plan.back(user="edda")
    assert (plan.task(new)["name"], plan.task(new)["fields"]) == ("New", {"tools": ["axe"]})
    plan.back("redo", user="edda")
    assert (plan.task(new)["name"], plan.task(new)["fields"]) == (more.get("name", "New"), {})


@pytest.mark.parametrize("more", [{}, {"name": "New 2"}])
@pytest.mark.parametrize("first", [False, True])
def test_a_redo_whose_value_has_no_place_is_refused_though_all_is_as_it_was(
    plan: Chart, more: dict[str, Any], first: bool
) -> None:
    """The same for a redo, where the undo of a later change of the settings takes the place away. `first`: the settings
    were changed before the value was given."""
    new = plan.add("New", 1)

    def settle() -> None:
        plan.settle(**_several(False, "Saw", "Drill"), user="mona")
        plan.settle(**_several(True, "Saw", "Drill", "Rope"), user="mona")

    if first:
        settle()
    plan.change(changing(new, 1, fields={"tools": ["saw", "drill"]}, **more), user="edda")
    plan.back(user="edda")
    if not first:
        settle()
        for kind in ("redo", "undo"):
            plan.back(kind, user="edda")
    plan.back(user="mona")
    said = plan.back("redo", user="edda", status=409)
    assert (said["code"], said["params"]["person"]) == ("products.gantt_undo_settings_changed", "Mona")
    assert plan.task(new)["name"] == "New"
    plan.back(user="mona")
    plan.back("redo", user="edda")
    assert plan.task(new)["fields"] == {"tools": ["saw", "drill"]}
    plan.back(user="edda")
    assert (plan.task(new)["name"], plan.task(new)["fields"]) == ("New", {})


@pytest.mark.parametrize("more", [{}, {"name": "New 2"}])
def test_an_undo_whose_status_has_no_place_is_refused_though_all_is_as_it_was(
    plan: Chart, more: dict[str, Any]
) -> None:
    """The same with a status of new settings: once those are undone, the task would go to the one it has already."""
    new = plan.add("New", 1)
    plan.settle(statuses=[*BEFORE["statuses"], status("late", "todo")], user="mona")
    plan.change(changing(new, 1, status="late"), user="edda")
    plan.change(changing(new, 2, status="todo", **more), user="edda")
    for kind in ("undo", "redo"):
        plan.back(kind, user="mona")
    for kind in ("undo", "redo"):
        plan.back(kind, user="edda")
    plan.back(user="mona")
    said = plan.back(user="edda", status=409)
    assert (said["code"], said["params"]["person"]) == ("products.gantt_undo_settings_changed", "Mona")
    plan.back("redo", user="mona")
    plan.back(user="edda")
    assert (plan.task(new)["name"], plan.task(new)["status"]) == ("New", "late")
    plan.back("redo", user="edda")
    assert (plan.task(new)["name"], plan.task(new)["status"]) == (more.get("name", "New"), "todo")
