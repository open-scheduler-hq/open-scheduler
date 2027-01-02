"""A Gantt plan's history through its routes (M12 spec §4.6): undo and redo, also beside other people's changes, what
changed since a revision, the list for people, and what is dropped after half a year."""

import json
import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any
from weakref import WeakSet

import pytest
from sqlalchemy import event, select, update

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.gantt import apply as gantt_apply
from open_scheduler_products.gantt import changes as gantt_changes
from open_scheduler_products.gantt import history as gantt_history
from open_scheduler_products.models import GanttChangeRow, GanttPlanRow

from .gantt_chart import Chart, adding, linking, new_id
from .gantt_helpers import BASICS, GANTT, PLANS, Gantt, GanttHooks, activate_gantt
from .helpers import NOW, OWNER
from .people_helpers import place_at

Operation = dict[str, Any]


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    gantt.seat(made.id, "mona", "manager")
    gantt.seat(made.id, "edda", "editor")
    return made


def _back(plan: Chart, kind: str, *, user: str = "pia", status: int = 200, id: str | None = None) -> Any:
    return plan.gantt.call("POST", f"{PLANS}/{plan.id}/{kind}", {"id": id or new_id()}, status=status, user=user)


def undo(plan: Chart, **kw: Any) -> Any:
    return _back(plan, "undo", **kw)


def redo(plan: Chart, **kw: Any) -> Any:
    return _back(plan, "redo", **kw)


def since(plan: Chart, revision: int, *, status: int = 200, user: str = "pia") -> Any:
    return plan.gantt.call("GET", f"{PLANS}/{plan.id}/changes", status=status, user=user, params={"since": revision})


def history(plan: Chart, *, user: str = "pia", **params: Any) -> Any:
    return plan.gantt.call("GET", f"{PLANS}/{plan.id}/history", status=200, user=user, params=params)


def told(field: str, before: Any, after: Any) -> Any:
    """The change of a value that speaks for itself."""
    labels = dict.fromkeys(("label", "before_label", "after_label"))
    return {"field": field, "before": before, "after": after, **labels}


def change(id: str, version: int = 1, **said: Any) -> Operation:
    return {"op": "task.change", "id": id, "version": version, **said}


def place(id: str, version: int = 1, **said: Any) -> Operation:
    return {"op": "task.place", "id": id, "version": version, **said}


def move(id: str, parent: str | None, after: str | None, version: int = 1) -> Operation:
    return {"op": "task.move", "id": id, "version": version, "parent_id": parent, "after_id": after}


def delete(id: str, version: int = 1) -> Operation:
    return {"op": "task.delete", "id": id, "version": version}


def order(plan: Chart) -> list[str]:
    return [task["name"] for task in plan.read()["tasks"]]


def stored(plan: Chart) -> Any:
    """The plan without the numbers that only count."""
    whole = plan.read()
    tasks = [{k: v for k, v in task.items() if k not in ("version", "position")} for task in whole["tasks"]]
    return tasks, whole["links"], [whole[key] for key in ("direction", "anchor", "start", "end", "progress")]


# --- one person -------------------------------------------------------------------------------------------------------


def test_undo_and_redo_go_back_and_forth(plan: Chart) -> None:
    a = plan.add("Dig")
    named = [plan.change(change(a, n + 1, name=name))["revision"] for n, name in enumerate(("A", "B"))]
    assert named == [2, 3]
    steps = [("undo", "A", 3), ("undo", "Dig", 2), ("redo", "A", 5), ("redo", "B", 4), ("undo", "A", 7)]
    for n, (kind, name, undone) in enumerate(steps):
        answer = _back(plan, kind)
        assert (answer["revision"], answer["undone"]["revision"]) == (4 + n, undone)
        assert [task["name"] for task in answer["tasks"]] == [name] == order(plan)
        assert answer["notes"] == []
    redo(plan)
    refused = redo(plan, status=409)
    assert refused["code"] == "products.gantt_nothing_to_redo"


def test_a_parked_task_that_is_fixed_again_has_no_day_yet(plan: Chart) -> None:
    """It was added so, before it ever stood anywhere: where it stood meanwhile says nothing."""
    a, b = plan.add("Dig", 2), adding("Pour", 1)
    plan.change(b, change(b["id"], 1, parked=True, fixed=True), linking(a, b["id"]))
    plan.change(change(b["id"], 1, parked=False, fixed=False))
    assert plan.task(b["id"])["start"] == "2027-03-03"
    undo(plan)
    plan.change(change(a, 1, duration=4))
    plan.change(change(b["id"], 3, parked=False))
    assert plan.task(b["id"])["start"] == "2027-03-05"


def test_an_edit_after_an_undo_ends_what_can_be_redone(plan: Chart) -> None:
    a = plan.add("Dig")
    plan.change(change(a, 1, name="A"))
    undo(plan)
    plan.change(change(a, 3, name="C"))
    assert redo(plan, status=409)["code"] == "products.gantt_nothing_to_redo"
    assert order(plan) == ["C"]
    undo(plan)
    assert order(plan) == ["Dig"]
    undo(plan)
    assert order(plan) == []
    assert undo(plan, status=409)["code"] == "products.gantt_nothing_to_undo"


def test_the_order_of_undo_and_redo(plan: Chart) -> None:
    """The rule, step by step: what each takes back by its revision, None where it's refused, and the plan after it."""
    steps: list[tuple[str, int | None, str]] = [
        ("A", None, "A"),  # 1
        ("B", None, "AB"),
        ("undo", 2, "A"),  # 3
        ("undo", 1, ""),
        ("redo", 4, "A"),  # 5
        ("redo", 3, "AB"),
        ("redo", None, "AB"),
        ("undo", 6, "A"),  # 7
        ("C", None, "AC"),
        ("redo", None, "AC"),
        ("undo", 8, "A"),  # 9
        ("undo", 5, ""),
        ("undo", None, ""),
    ]
    for kind, undone, left in steps:
        if kind not in ("undo", "redo"):
            plan.add(kind)
        elif undone is None:
            assert _back(plan, kind, status=409)["code"] == f"products.gantt_nothing_to_{kind}"
        else:
            assert _back(plan, kind)["undone"]["revision"] == undone
        assert "".join(order(plan)) == left


def test_a_change_of_nothing_is_passed_over(plan: Chart) -> None:
    a = plan.add("Dig")
    plan.change(change(a, 1, name="A"))
    assert plan.change(change(a, 2, name="A"))["tasks"] == []
    undo(plan)
    plan.change(change(a, 3, name="Dig"))  # it's called so
    plan.change(change(a, 3, name="X"), dry_run=True)
    redo(plan)
    assert order(plan) == ["A"]
    assert [entry["revision"] for entry in history(plan)["items"]] == [6, 4, 2, 1]


def test_an_undo_sent_again_takes_back_nothing_more(plan: Chart) -> None:
    a = plan.add("Dig")
    plan.change(change(a, 1, name="A"))
    id = new_id()
    first = undo(plan, id=id)
    assert undo(plan, id=id) == first and plan.read()["revision"] == 3
    assert redo(plan, id=id, status=409)["code"] == "products.gantt_change_reused"
    sent = plan.body(change(a, 3, name="B"))
    assert plan.send({**sent, "id": id}, status=409)["code"] == "products.gantt_change_reused"
    plan.send(sent)
    assert undo(plan, id=sent["id"], status=409)["code"] == "products.gantt_change_reused"
    plan.gantt.call("PATCH", f"{PLANS}/{plan.id}", {"archived": True}, status=200, user="pia")
    again = undo(plan, id=id)
    assert (again["undone"], [t["name"] for t in again["tasks"]]) == (first["undone"], ["B"])  # as it is now
    for kind in ("undo", "redo"):
        assert _back(plan, kind, status=409)["code"] == "products.gantt_archived"


def test_a_deleted_group_comes_back_whole(plan: Chart) -> None:
    first, group, last = plan.add("First"), plan.add("Phase"), plan.add("Last")
    inner = plan.add("Inner", parent=group)
    a, b = plan.add("Dig", 3, inner, start="2027-03-04"), plan.add("Pour", 2, inner)
    gate = plan.add("Gate", parent=group, milestone=True)
    plan.change(linking(a, b, lag=1), linking(b, gate), linking(gate, last, "ss"), linking(first, group))
    plan.change(change(a, 1, progress=40, note="Mind the pipes", color="#112233", deadline="2027-03-08"))
    was, versions = stored(plan), {task["id"]: task["version"] for task in plan.read()["tasks"]}
    gone = plan.change(delete(group, versions[group]))
    assert len(gone["deleted_tasks"]) == 5 and order(plan) == ["First", "Last"]
    back = undo(plan)
    assert {task["id"] for task in back["tasks"]} >= {group, inner, a, b, gate} and len(back["links"]) == 4
    assert stored(plan) == was
    now = {task["id"]: task["version"] for task in plan.read()["tasks"]}
    assert all(now[id] > versions[id] for id in (group, inner, a, b, gate))  # nobody's old version fits
    redo(plan)
    assert order(plan) == ["First", "Last"]


def test_two_neighbours_moved_together_go_back_to_their_places(plan: Chart) -> None:
    a, b, _, d = (plan.add(name) for name in "ABCD")
    plan.change(move(a, None, d), move(b, None, a))
    assert order(plan) == ["C", "D", "A", "B"]
    undo(plan)
    assert order(plan) == ["A", "B", "C", "D"]


def test_undoing_tells_who_looks_at_the_plan(plan: Chart) -> None:
    plan.add("Dig")
    undo(plan)
    with plan.gantt.place.scheduler.session("acme", User(id="max")) as session:
        sent = session.live.changes(session.live.open(uuid.UUID(plan.gantt.workspace)), 0).items
    found = [op for _, ops in sent if not isinstance(ops, str) for op in ops if op.op == "plugin"]
    assert found[-1].data == {"revision": 2}


# --- beside other people ----------------------------------------------------------------------------------------------


def test_each_undoes_their_own_changes_alone(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change(change(a, 1, name="Dug"))
    plan.change(change(a, 2, note="Deep"), user="mona")
    plan.change(place(a, 3, duration=5), user="edda")
    answer = undo(plan)
    (task,) = plan.read()["tasks"]
    assert answer["tasks"] == [task]
    assert (task["name"], task["note"], task["duration"]) == ("Dig", "Deep", 5)
    undo(plan, user="mona")
    assert undo(plan, user="mona", status=409)["code"] == "products.gantt_nothing_to_undo"
    assert undo(plan, user=OWNER, status=409)["code"] == "products.gantt_nothing_to_undo"
    redo(plan)
    (task,) = plan.read()["tasks"]
    assert (task["name"], task["note"], task["duration"]) == ("Dug", "", 5)


def refused(plan: Chart, kind: str = "undo", code: str = "undo_changed", **kw: Any) -> dict[str, Any]:
    """An undo that is refused with 409 and leaves everything as it is; its values."""
    before = plan.read()
    answer = _back(plan, kind, status=409, **kw)
    assert answer["code"] == f"products.gantt_{code}"
    assert plan.read() == before
    params = dict(answer["params"])
    uuid.UUID(params.pop("change"))
    return params


def test_a_value_somebody_changed_since_is_theirs(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change(change(a, 1, name="Dug", color="#112233"))
    plan.change(change(a, 2, name="Excavate"), user="mona")
    assert refused(plan) == {"name": "Excavate", "person": "Mona", "who": "person"}
    plan.change(change(a, 3, name="Dug"), user="edda")  # what it was after Pia's change, but Edda's word now
    assert refused(plan)["person"] == "Edda"
    plan.change(change(a, 4, name="Dig"), user="mona")  # what Pia's undo would do
    undo(plan)
    (task,) = plan.read()["tasks"]
    assert (task["name"], task["color"]) == ("Dig", None)
    undo(plan, user="mona")  # the redo doesn't touch the name, which wasn't undone
    redo(plan)
    (task,) = plan.read()["tasks"]
    assert (task["name"], task["color"]) == ("Dug", "#112233")


def test_what_others_took_back_themselves_is_in_nobodys_way(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change(change(a, 1, name="Dug"))
    plan.change(change(a, 2, name="Excavate"), user="mona")
    undo(plan, user="mona")
    undo(plan)
    assert order(plan) == ["Dig"]


def test_a_redo_is_refused_as_an_undo_is(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change(change(a, 1, name="Dug"))
    undo(plan)
    plan.change(change(a, 3, name="Excavate"), user="mona")
    assert refused(plan, "redo")["name"] == "Excavate"


def test_a_former_user_has_no_name(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change(change(a, 1, name="Dug"))
    plan.change(change(a, 2, name="Excavate"), user="edda")
    plan.gantt.place.scheduler.purge_user("acme", "edda")
    assert refused(plan) == {"name": "Excavate", "person": None, "who": "former"}
    assert (history(plan)["items"][0]["user_name"], history(plan)["items"][0]["user_id"]) == (None, None)


def _edited(plan: Chart, task: str) -> Operation:
    return change(task, 1, note="Deep")


def _given_a_child(plan: Chart, task: str) -> Operation:
    return adding("Theirs", parent=task)


def _linked(plan: Chart, task: str) -> Operation:
    return linking(plan.tasks()["Before"]["id"], task)


@pytest.mark.parametrize("doing", [_edited, _given_a_child, _linked])
def test_a_new_task_others_worked_on_stays(plan: Chart, doing: Any) -> None:
    plan.add("Before")
    a = plan.add("Dig", 3)
    plan.change(doing(plan, a), user="mona")
    assert refused(plan) == {"name": "Dig", "person": "Mona", "who": "person"}


def test_a_new_group_with_somebodys_task_in_it_stays(plan: Chart) -> None:
    group, child = adding("Phase"), adding("Dig")
    plan.change(group, {**child, "parent_id": group["id"]})
    plan.change(adding("Theirs", parent=group["id"]), user="mona")  # which doesn't touch the group itself
    assert refused(plan) == {"name": "Phase", "person": "Mona", "who": "person"}


def test_a_new_task_somebody_deleted_is_gone_already(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change(delete(a), user="mona")
    assert undo(plan)["tasks"] == []
    assert undo(plan, user="mona")["tasks"][0]["name"] == "Dig"  # hers to take back


def test_a_task_whose_group_is_gone_cannot_come_back(plan: Chart) -> None:
    group = plan.add("Phase")
    a, _ = plan.add("Dig", 3, group), plan.add("Pour", 3, group)
    plan.change(delete(a))
    plan.change(delete(group, plan.task(group)["version"]), user="mona")
    assert refused(plan, code="undo_parent_gone") == {"name": "Dig", "person": "Mona", "who": "person"}


def test_a_changed_task_somebody_deleted_is_named(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change(change(a, 1, name="Dug"))
    plan.change(delete(a, 2), user="mona")
    assert refused(plan) == {"name": "Dug", "person": "Mona", "who": "person"}


def test_a_link_whose_task_is_gone_cannot_come_back(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    (link,) = plan.read()["links"]
    plan.change({"op": "link.delete", "id": link["id"]})
    plan.change(delete(b), user="mona")
    assert refused(plan) == {"name": "Pour", "person": "Mona", "who": "person"}
    assert [task["id"] for task in plan.read()["tasks"]] == [a]


def test_a_links_values_are_compared_too(plan: Chart) -> None:
    plan.chain(("Dig", 3), ("Pour", 2))
    (link,) = plan.read()["links"]
    plan.change({"op": "link.change", "id": link["id"], "lag": 2})
    plan.change({"op": "link.change", "id": link["id"], "type": "ss"}, user="mona")
    undo(plan)
    (now,) = plan.read()["links"]
    assert (now["lag"], now["type"]) == (0, "ss")
    redo(plan)
    plan.change({"op": "link.change", "id": link["id"], "lag": 4}, user="mona")
    assert refused(plan) == {"name": "Dig → Pour", "person": "Mona", "who": "person"}


def test_a_date_somebody_gave_a_task_is_not_hidden(plan: Chart) -> None:
    """Taken back, Pia's change would fix the task where it was, and Mona's drag would count for nothing."""
    a = plan.add("Dig", 3)
    plan.change(change(a, 1, fixed=True))
    plan.change(change(a, 2, fixed=False))
    plan.change(place(a, 3, start="2027-03-10"), user="mona")
    assert refused(plan)["person"] == "Mona"


def test_a_moved_task_goes_back_beside_its_old_neighbours(plan: Chart) -> None:
    _, b, c, d = (plan.add(name) for name in "ABCD")
    plan.change(move(c, None, d))
    plan.change(move(b, None, d), user="mona")  # the one it stood behind
    assert order(plan) == ["A", "D", "B", "C"]
    undo(plan)
    assert order(plan) == ["A", "C", "D", "B"]


def test_a_deleted_task_goes_back_between_what_is_left(plan: Chart) -> None:
    _, b, c, d, _ = (plan.add(name) for name in "ABCDE")
    plan.change(delete(b), delete(d))
    plan.change(delete(c), adding("New", after_id=None), user="mona")
    undo(plan)
    assert order(plan) == ["New", "A", "B", "D", "E"]


def test_a_task_moved_by_two_stays_where_the_last_one_put_it(plan: Chart) -> None:
    a, _, c = (plan.add(name) for name in "ABC")
    plan.change(move(a, None, c))
    plan.change(move(a, None, None, 2), user="mona")
    assert refused(plan)["name"] == "A"


def invalid(plan: Chart) -> tuple[str, dict[str, Any]]:
    before = plan.read()
    answer = undo(plan, status=422)
    assert plan.read() == before
    (issue,) = answer["errors"]
    assert issue["path"] == []
    params = dict(issue["params"])
    uuid.UUID(params.pop("change"))
    return issue["code"].removeprefix("products.gantt_"), params


def test_what_cannot_be_any_more_is_refused_with_its_reason(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    (link,) = plan.read()["links"]
    plan.change({"op": "link.delete", "id": link["id"]})
    other = linking(b, a)
    plan.change(other, user="mona")
    code, said = invalid(plan)
    assert code == "link_circle" and said["names"] in ("Dig → Pour → Dig", "Pour → Dig → Pour")
    plan.change({"op": "link.delete", "id": other["id"]}, linking(a, b, "ss"), user="mona")
    assert invalid(plan) == ("link_exists", {"source": "Dig", "target": "Pour"})


def test_a_group_put_into_the_task_that_would_go_back_into_it(plan: Chart) -> None:
    group = plan.add("Phase")
    a, _ = plan.add("Dig", parent=group), plan.add("Pour", parent=group)
    plan.change(move(a, None, None))
    plan.change(move(group, a, None, plan.task(group)["version"]), user="mona")
    assert invalid(plan) == ("move_into_itself", {"name": "Dig"})


def test_a_link_that_a_group_cannot_have(plan: Chart) -> None:
    a, b = plan.add("Dig"), plan.add("Pour")
    link = linking(a, b, "ff")
    plan.change(link)
    plan.change({"op": "link.delete", "id": link["id"]})
    plan.change(adding("Inner", parent=b), user="mona")
    assert invalid(plan)[0] == "link_group_type"


def test_the_plans_own_dates(plan: Chart) -> None:
    a = plan.add("Dig", 3, start="2027-03-04")
    plan.change({"op": "plan.change", "direction": "backward", "end": "2027-04-01"})
    plan.change(change(a, 2, name="Dug"), user="mona")
    undo(plan)
    whole = plan.read()
    assert (whole["direction"], whole["anchor"], whole["tasks"][0]["bound"]) == ("forward", "2027-03-01", "2027-03-04")
    redo(plan)
    plan.change({"op": "plan.change", "end": "2027-05-01"}, user="mona")
    assert refused(plan, code="undo_plan_changed") == {"person": "Mona", "who": "person"}


def test_a_date_given_since_keeps_the_plans_direction(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.change({"op": "plan.change", "direction": "backward", "end": "2027-04-01"})
    plan.change(place(a, 1, start="2027-03-10"), user="mona")  # "not after" its end
    assert refused(plan)["name"] == "Dig"


def test_a_task_comes_back_into_a_plan_that_runs_the_other_way(plan: Chart) -> None:
    plan.add("Dig", 3)
    b = plan.add("Pour", 2, start="2027-03-10")
    plan.change(delete(b))
    plan.change({"op": "plan.change", "direction": "backward", "end": "2027-04-01"}, user="mona")
    undo(plan)
    task = plan.task(b)
    assert (task["start"], task["bound"]) == ("2027-03-10", "2027-03-12")


# --- since a revision -------------------------------------------------------------------------------------------------


def test_what_changed_since_brings_any_old_copy_up_to_date(plan: Chart) -> None:
    copies = [plan.read(user="max")]
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    copies.append(plan.read())
    c = plan.add("Build")
    copies.append(plan.read())
    plan.change(linking(b, c), place(a, 1, start="2027-03-04"), user="mona")
    copies.append(plan.read())
    plan.change(delete(b))
    copies.append(plan.read())
    undo(plan)
    whole = plan.read()
    for revision, copy in enumerate(copies):
        said = since(plan, revision, user="max")
        assert said["revision"] == whole["revision"] == 5 and said["notes"] == []
        for kind in ("tasks", "links"):
            mine = {each["id"]: each for each in copy[kind]} | {each["id"]: each for each in said[kind]}
            left = {id: each for id, each in mine.items() if id not in said[f"deleted_{kind}"]}
            assert left == {each["id"]: each for each in whole[kind]}, (revision, kind)
        assert said["plan"] == {key: whole[key] for key in said["plan"]}
    now = since(plan, 5)
    assert (now["tasks"], now["links"], now["deleted_tasks"], now["deleted_links"]) == ([], [], [], [])


def test_what_the_history_cannot_tell(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    (issue,) = since(plan, 1, status=422)["errors"]
    assert (issue["code"], issue["path"][-1], issue["params"]["max"]) == ("value.invalid", "since", 0)
    for wrong in (-1, 2**31):
        since(plan, wrong, status=422)
    monkeypatch.setattr(gantt_changes, "MAX_LISTED", 1)
    a, *_ = plan.chain(("Dig", 3), ("Pour", 2), ("Build", 2))
    plan.change(place(a, 1, start="2027-03-04"))  # it moved two, which is too many to list
    plan.change(change(a, 2, name="Dug"))
    assert since(plan, 1, status=410)["code"] == "products.gantt_changes_gone"
    assert [task["name"] for task in since(plan, 2)["tasks"]] == ["Dug"]
    monkeypatch.setattr(gantt_history, "MAX_BEHIND", 1)
    assert since(plan, 0, status=410)["code"] == "products.gantt_changes_gone"


# --- the list ---------------------------------------------------------------------------------------------------------


def test_the_history_says_who_changed_what(plan: Chart) -> None:
    group = plan.add("Phase")
    a, b = plan.add("Dig", 3, group), plan.add("Pour", 2)
    plan.change(
        change(a, 1, name="Dug", note="x" * 300, deadline="2027-03-10", status="doing"),
        place(a, 1, start="2027-03-04"),
        move(b, group, None),
        user="edda",
    )
    link = linking(a, b, lag=1)
    plan.change(link, {"op": "plan.change", "start": "2027-02-01"})
    undo(plan)
    back, linked, edited, *added = history(plan)["items"]
    assert [entry["revision"] for entry in (back, linked, edited, *added)] == [6, 5, 4, 3, 2, 1]
    assert (edited["user_name"], edited["user_id"], edited["own"], edited["kind"]) == ("Edda", "edda", False, "edit")
    assert edited["task_count"] == 2 and edited["undoes"] is None and edited["plan"] == []
    assert datetime.fromisoformat(edited["created_at"]) == NOW
    tasks = {task["id"]: task for task in edited["tasks"]}
    assert (tasks[a]["name"], tasks[a]["change"], tasks[a]["moved"]) == ("Dug", "changed", False)
    assert {field["field"]: (field["before"], field["after"]) for field in tasks[a]["fields"]} == {
        "name": ("Dig", "Dug"),
        "note": ("", "x" * 200 + "…"),
        "deadline": (None, "2027-03-10"),
        "status": ("todo", "doing"),
        "not_before": (None, "2027-03-04"),
    }
    assert tasks[b]["moved"] is True
    assert tasks[b]["fields"] == [told("parent", None, {"id": group, "name": "Phase"})]
    assert [each for each in tasks[a]["fields"] if each["after_label"]] == [
        {**told("status", "todo", "doing"), "before_label": "To do", "after_label": "In progress"}
    ]
    (said,) = linked["links"]
    assert said == {
        "id": link["id"],
        "source": {"id": a, "name": "Dug"},
        "target": {"id": b, "name": "Pour"},
        "change": "added",
        "fields": [],
    }
    assert linked["plan"] == [told("start", "2027-03-01", "2027-02-01")] and linked["own"]
    assert (back["kind"], back["undoes"]) == ("undo", {"id": linked["id"], "revision": 5})
    assert back["links"][0]["change"] == "deleted"
    made = next(task for task in added[1]["tasks"] if task["id"] == a)
    assert (made["name"], made["change"], made["fields"]) == ("Dig", "added", [])


def test_a_task_that_becomes_a_group_says_only_that(plan: Chart) -> None:
    group = plan.add("Phase", 3)
    plan.add("Dig", 3, group)
    (entry, *_) = history(plan)["items"]
    became = next(task for task in entry["tasks"] if task["id"] == group)
    assert became["fields"] == [told("group", False, True)]


def test_a_plan_that_runs_the_other_way(plan: Chart) -> None:
    a = plan.add("Dig", 3, start="2027-03-04")
    plan.change({"op": "plan.change", "direction": "backward", "end": "2027-04-01"})
    plan.change(place(a, 2, start="2027-03-10"))
    dragged, turned, _ = history(plan)["items"]
    assert turned["tasks"] == [] and turned["plan"] == [
        told("direction", "forward", "backward"),
        told("start", "2027-03-01", None),
        told("last_day", None, "2027-03-31"),
    ]
    assert dragged["tasks"][0]["fields"] == [told("not_after", "2027-03-06", "2027-03-12")]


def test_only_managers_learn_the_accounts(plan: Chart) -> None:
    plan.add("Dig")
    for user, id in (("mona", "pia"), (OWNER, "pia"), ("edda", None), ("max", None)):
        (entry,) = history(plan, user=user)["items"]
        assert (entry["user_id"], entry["user_name"], entry["own"]) == (id, "Pia", False), user


def test_the_history_of_one_task(plan: Chart) -> None:
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    c = plan.add("Build", after_id=a)  # beside it
    plan.change(change(b, 1, name="Poured"))
    plan.change(linking(c, b))
    plan.change(change(a, 1, note="Deep"), change(c, 1, note="High"))
    plan.change(delete(b, 2))
    found = history(plan, task=a)["items"]
    assert [(entry["revision"], [t["id"] for t in entry["tasks"]], entry["task_count"]) for entry in found] == [
        (6, [], 1),  # its link went with the other task
        (5, [a], 2),
        (1, [a], 2),
    ]
    assert found[0]["links"][0]["target"] == {"id": b, "name": "Poured"} and found[0]["link_count"] == 2
    assert [entry["revision"] for entry in history(plan, task=b)["items"]] == [6, 4, 3, 1]
    assert history(plan, task=new_id())["items"] == []


def test_pages_of_the_history(plan: Chart) -> None:
    for n in range(7):
        plan.add(f"T{n}")
    first = history(plan, limit=3)
    assert [entry["revision"] for entry in first["items"]] == [7, 6, 5]
    plan.add("New")
    second = history(plan, limit=3, cursor=first["next_cursor"])
    third = history(plan, limit=3, cursor=second["next_cursor"])
    assert [entry["revision"] for page in (second, third) for entry in page["items"]] == [4, 3, 2, 1]
    assert third["next_cursor"] is None
    for wrong in ("x", "-1", "9" * 30, "٣"):
        path = f"{PLANS}/{plan.id}/history"
        plan.gantt.call("GET", path, status=422, user="pia", params={"cursor": wrong})


def test_the_history_reads_one_change_at_a_time(plan: Chart) -> None:
    """One that deleted a large group is large itself, and a page of them together would fill the memory."""
    for n in range(8):
        plan.change(adding(f"T{n}"), user="edda" if n else "pia")
    alive: WeakSet[GanttChangeRow] = WeakSet()
    most: list[int] = []

    def loaded(row: GanttChangeRow, _: Any) -> None:
        alive.add(row)
        most.append(len(alive))

    event.listen(GanttChangeRow, "load", loaded)
    try:
        assert len(history(plan)["items"]) == 8
        assert len(most) >= 8 and max(most) <= 2  # the one before is let go as the next one is taken up
        most.clear()
        undo(plan)  # looks at the seven of Edda's after it
        assert len(most) >= 7 and max(most) <= 4  # with the one that goes back, and the new one
    finally:
        event.remove(GanttChangeRow, "load", loaded)


def test_what_is_gone_has_the_name_a_change_of_the_page_knew(plan: Chart) -> None:
    _, b = plan.chain(("Dig", 3), ("Pour", 2))
    plan.change(change(b, 1, name="Cast"))
    plan.change(delete(b, 2))
    for entry in history(plan)["items"]:
        for link in entry["links"]:
            assert (link["source"]["name"], link["target"]["name"]) == ("Dig", "Cast")


def test_the_history_names_no_task_of_another_plan(gantt: Gantt, plan: Chart) -> None:
    """Somebody made one there with the id of one that was deleted here."""
    _, b = plan.chain(("Dig", 3), ("Pour", 2))
    plan.change(delete(b))
    secret = Chart(gantt, gantt.plan("Secret", access="restricted")["id"])
    secret.change({**adding("Takeover"), "id": b})
    assert "Takeover" not in json.dumps(history(plan, user="edda"))


def test_an_entry_lists_only_so_many_tasks(plan: Chart) -> None:
    sent = [adding(f"T{n}") for n in range(60)]
    plan.change(*sent)
    (entry,) = history(plan)["items"]
    assert (len(entry["tasks"]), entry["task_count"]) == (50, 60)
    assert [task["name"] for task in entry["tasks"]] == [f"T{n}" for n in range(50)]
    (entry,) = history(plan, task=sent[-1]["id"])["items"]
    assert [task["name"] for task in entry["tasks"]] == ["T59"]


# --- what is dropped --------------------------------------------------------------------------------------------------


def _age(gantt: Gantt, plan: str, days: int, upto: int) -> None:
    with gantt.place.scheduler.db.engine.begin() as connection:
        rows = GanttChangeRow
        old = update(rows).where(rows.plan_id == uuid.UUID(plan), rows.revision <= upto)
        connection.execute(old.values(created_at=NOW - timedelta(days=days)))


def _kept(gantt: Gantt, plan: str) -> list[int]:
    with gantt.place.scheduler.db.engine.connect() as connection:
        rows = GanttChangeRow.__table__.c
        found = select(rows.revision).where(rows.plan_id == uuid.UUID(plan)).order_by(rows.revision)
        return list(connection.scalars(found))


def _prune(gantt: Gantt, tenant: str = "acme") -> None:
    with gantt.place.scheduler.session(tenant, User(id=OWNER)) as session:
        gantt_history.prune(session)


def test_old_changes_go_but_never_the_last_ones(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gantt_history, "KEPT_AT_LEAST", 4)
    monkeypatch.setattr(gantt_history, "_SOME", 2)
    gantt = plan.gantt
    ids = [plan.add(f"T{n}") for n in range(9)]
    other = Chart(gantt, gantt.plan("Other")["id"])
    other.add("Old")
    _age(gantt, other.id, 400, 9)
    _prune(gantt)
    assert _kept(gantt, plan.id) == list(range(1, 10))
    _age(gantt, plan.id, 179, 9)
    _age(gantt, plan.id, 181, 3)
    _prune(gantt)
    assert _kept(gantt, plan.id) == list(range(4, 10))  # the younger ones stay, however many
    _age(gantt, plan.id, 181, 9)
    _prune(gantt)
    assert _kept(gantt, plan.id) == [6, 7, 8, 9]
    assert _kept(gantt, other.id) == [1]
    assert since(plan, 4, status=410)["code"] == "products.gantt_changes_gone"
    assert [task["id"] for task in since(plan, 5)["tasks"]] == ids[5:]
    for _ in range(4):
        undo(plan)
    assert undo(plan, status=409)["code"] == "products.gantt_nothing_to_undo"
    _age(gantt, plan.id, 181, 9)
    _prune(gantt)
    assert history(plan)["items"][-1]["undoes"]["revision"] is None
    redo(plan)
    assert order(plan) == [f"T{n}" for n in range(6)]


def test_every_organizations_history_is_pruned_each_day(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gantt_history, "KEPT_AT_LEAST", 1)
    now = [NOW]
    with place_at(db, clock=lambda: now[0], hooks=GanttHooks()) as world:
        gantt = activate_gantt(world)
        with world.scheduler.session("globex", User(id=OWNER)) as session:
            session.products.activate(GANTT, {"first_plan": "Hermes"}, parameters=BASICS)
        world.run_jobs()
        (made,) = gantt.call("GET", PLANS, status=200, tenant="globex")["items"]
        plans = [Chart(gantt, gantt.plan()["id"]), Chart(gantt, made["id"], tenant="globex")]
        for plan in plans:
            for n in range(3):
                plan.change(adding(f"T{n}"), user=OWNER)
        now[0] += timedelta(days=181)
        world.run_jobs()
        world.run_jobs()
        assert [_kept(gantt, plan.id) for plan in plans] == [[3], [3]]


def test_a_restricted_plans_history_names_nobody_to_others(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Secret", access="restricted")["id"])
    plan.add("Merger")
    for path in ("history", "changes?since=0"):
        answer = gantt.call("GET", f"{PLANS}/{plan.id}/{path}", status=404, user="max")
        assert "Secret" not in json.dumps(answer) and "Merger" not in json.dumps(answer)


def test_a_plans_revision_is_never_below_a_tasks_version(plan: Chart) -> None:
    """Undo gives a task that comes back the plan's next revision as its version, which is above all it had."""
    a = plan.add("Dig")
    for n in range(4):
        plan.change(change(a, n + 1, name=f"N{n}"))
    with plan.gantt.place.scheduler.db.engine.connect() as connection:
        revision = connection.scalars(select(GanttPlanRow.__table__.c.revision)).one()
    assert plan.task(a)["version"] <= revision


# --- own dates, statuses, names ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("direction", ["backward", "forward"])
def test_an_own_date_is_taken_back_after_the_plan_was_turned(gantt: Gantt, direction: str) -> None:
    way = {"start": "2027-03-01"} if direction == "backward" else {"direction": "forward", "start": "2027-03-01"}
    if direction == "forward":
        way = {"direction": "backward", "end": "2027-04-01"}
    plan = Chart(gantt, gantt.plan(**way)["id"])
    gantt.seat(plan.id, "mona", "manager")
    a = plan.add("Dig", 2, start="2027-03-10")
    before = plan.task(a)["start"]
    # Dragged back by exactly as long as it is, so that the new date of the other edge is the old one of this edge.
    step = -2 if direction == "backward" else 2
    plan.change(place(a, 1, start=f"2027-03-{10 + step:02}"))
    to = {"direction": "backward", "end": "2027-04-01"}
    if direction == "forward":
        to = {"direction": "forward", "start": "2027-03-01"}
    plan.change({"op": "plan.change", **to}, user="mona")
    answer = undo(plan)
    assert [task["id"] for task in answer["tasks"]] == [a]
    assert plan.task(a)["start"] == before


def _without_status(plan: Chart, key: str) -> None:
    with plan.gantt.place.scheduler.db.engine.begin() as connection:
        mine = GanttPlanRow.id == uuid.UUID(plan.id)
        settings = connection.execute(select(GanttPlanRow.settings).where(mine)).scalar_one()
        left = [status for status in settings["statuses"] if status["key"] != key]
        connection.execute(update(GanttPlanRow).where(mine).values(settings={**settings, "statuses": left}))


@pytest.mark.parametrize("how", ["deleted", "regrouped"])
def test_a_task_does_not_come_back_with_a_status_the_plan_has_no_more(plan: Chart, how: str) -> None:
    a = plan.add("Dig", 2)
    plan.change(change(a, 1, status="doing"))
    plan.change(delete(a, 2) if how == "deleted" else adding("Inner", parent=a))
    _without_status(plan, "doing")
    answer = _back(plan, "undo", status=422)
    assert [fault["code"] for fault in answer["errors"]] == ["products.gantt_status_unknown"]


def test_a_turn_is_not_told_as_new_own_dates(plan: Chart) -> None:
    a = plan.add("Dig", 3, start="2027-03-04")
    plan.change({"op": "plan.change", "direction": "backward", "end": "2027-04-01"}, change(a, 1, name="Dug"))
    (entry, *_) = history(plan)["items"]
    assert [(each["field"]) for task in entry["tasks"] for each in task["fields"]] == ["name"]


def test_a_date_set_with_a_turn_is_told(plan: Chart) -> None:
    a = plan.add("Dig", 3, start="2027-03-04")
    plan.change({"op": "plan.change", "direction": "backward", "end": "2027-04-01"}, place(a, 1, end="2027-03-19"))
    (entry, *_) = history(plan)["items"]
    assert {each["field"] for task in entry["tasks"] for each in task["fields"]} >= {"not_after", "not_before"}


def test_only_an_account_that_is_gone_is_a_former_user(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    hooks = plan.gantt.place.hooks
    a = plan.add("Dig", 3)
    plan.change(change(a, 1, name="Dug"))
    plan.change(change(a, 2, name="Excavate"), user=OWNER)  # who has no person in People

    def named(tenant: str, user_id: str) -> User | None:
        return User(id=user_id)

    def failing(tenant: str, user_id: str) -> User | None:
        raise RuntimeError("the host is down")

    def gone(tenant: str, user_id: str) -> User | None:
        return None

    for answer, who in ((named, "unknown"), (failing, "unknown"), (gone, "former")):
        monkeypatch.setattr(hooks, "get_user", answer)
        assert refused(plan)["who"] == who, answer.__name__


def test_a_pruning_run_ends_and_leaves_the_rest_for_the_next(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gantt_history, "KEPT_AT_LEAST", 1)
    monkeypatch.setattr(gantt_history, "_SOME", 2)
    ticks = [0.0]

    def clock() -> float:
        ticks[0] += 25
        return ticks[0]

    monkeypatch.setattr(gantt_history, "monotonic", clock)
    for n in range(9):
        plan.add(f"T{n}")
    _age(plan.gantt, plan.id, 181, 9)
    _prune(plan.gantt)
    assert _kept(plan.gantt, plan.id) == list(range(5, 10))  # two writes before a minute had passed
    _prune(plan.gantt)
    _prune(plan.gantt)
    assert _kept(plan.gantt, plan.id) == [9]


# --- leaving out what cannot be taken back ----------------------------------------------------------------------------


def _skipping(plan: Chart, skip: str, kind: str = "undo", *, status: int = 200, user: str = "pia") -> Any:
    body = {"id": new_id(), "skip": skip}
    return plan.gantt.call("POST", f"{PLANS}/{plan.id}/{kind}", body, status=status, user=user)


def _stuck(plan: Chart) -> tuple[str, str, str]:
    """Pia changed B's note, then A's name, which Mona changed after her; A, B and the change that is stuck."""
    a, b = plan.add("A"), plan.add("B")
    plan.change(change(b, 1, note="mine"))
    plan.change(change(a, 1, name="A1"))
    plan.change(change(a, 2, name="Mona"), user="mona")
    return a, b, _back(plan, "undo", status=409)["params"]["change"]


def test_a_change_that_cannot_be_taken_back_is_left_out(plan: Chart) -> None:
    a, b, stuck = _stuck(plan)
    answer = _skipping(plan, stuck)
    assert (answer["undone"]["revision"], plan.task(b)["note"], plan.task(a)["name"]) == (3, "", "Mona")
    undo(plan)  # and the ones before it, past the skipped one
    assert order(plan) == ["Mona"]
    redo(plan)
    redo(plan)
    assert plan.task(b)["note"] == "mine" and order(plan) == ["Mona", "B"]
    assert redo(plan, status=409)["code"] == "products.gantt_nothing_to_redo"
    assert [entry["revision"] for entry in history(plan)["items"]][-5:] == [5, 4, 3, 2, 1]


def test_a_change_is_left_out_even_if_the_one_before_is_stuck_too(plan: Chart) -> None:
    a = plan.add("A")
    plan.change(change(a, 1, name="A1"))
    plan.change(change(a, 2, color="#112233"))
    plan.change(change(a, 3, name="Mona", color="#445566"), user="mona")
    first = _back(plan, "undo", status=409)["params"]["change"]
    second = _skipping(plan, first, status=409)
    assert second["code"] == "products.gantt_undo_changed" and second["params"]["change"] != first
    assert undo(plan, status=409)["params"]["change"] == second["params"]["change"]
    # The answer was lost and the page asks the same again: it hears the same, not that there is nothing to undo.
    assert _skipping(plan, first, status=409)["params"] == second["params"]
    # But once she has changed something else, the old question must not take that back.
    plan.add("B")
    assert _skipping(plan, first, status=409)["code"] == "products.gantt_nothing_to_undo"
    assert order(plan) == ["Mona", "B"]


def test_skipping_the_last_one_leaves_nothing(plan: Chart) -> None:
    plan.gantt.seat(plan.id, "max", "editor")
    a = plan.add("A")
    plan.change(change(a, 1, name="Max"), user="max")
    plan.change(change(a, 2, name="Mona"), user="mona")
    stuck = _back(plan, "undo", status=409, user="max")["params"]["change"]
    assert _skipping(plan, stuck, user="max", status=409)["code"] == "products.gantt_nothing_to_undo"
    assert plan.read(user="max")["can_undo"] is False


def test_what_was_skipped_stays_when_an_older_change_is_taken_back(plan: Chart) -> None:
    a, b = plan.add("A"), plan.add("B")
    plan.change(change(b, 1, note="first"))
    plan.change(change(b, 2, note="second"), change(a, 1, name="A1"))
    plan.change(change(a, 2, name="Mona"), user="mona")
    stuck = _back(plan, "undo", status=409)["params"]["change"]
    refusal = _skipping(plan, stuck, status=409)
    assert (refusal["code"], refusal["params"]["person"]) == ("products.gantt_undo_changed", "Pia")
    assert plan.task(b)["note"] == "second"


def test_a_change_the_plan_cannot_take_back_is_named_too(plan: Chart) -> None:
    a = plan.add("Dig", 2)
    plan.change(change(a, 1, status="doing"))
    plan.change(delete(a, 2))
    _without_status(plan, "doing")
    (fault,) = undo(plan, status=422)["errors"]
    _skipping(plan, fault["params"]["change"], status=409)  # the one before deleted nothing that is here


def test_an_id_that_was_used_elsewhere_since_names_the_change_to_skip(gantt: Gantt, plan: Chart) -> None:
    a = plan.add("Dig", 2)
    b = plan.add("Pour", 2)
    plan.change(delete(b))
    Chart(gantt, gantt.plan("Other")["id"]).change({**adding("Elsewhere"), "id": b})
    answer = undo(plan, status=409)
    assert answer["code"] == "products.gantt_id_taken"
    assert answer["params"] == {"change": history(plan)["items"][0]["id"]}
    _skipping(plan, answer["params"]["change"])
    assert order(plan) == ["Dig"] and plan.task(a)


@pytest.mark.parametrize(
    ("limit", "code"), [("MAX_TASKS", "plan_full"), ("MAX_LINKS", "too_many_links"), ("MAX_NOTES", "notes_full")]
)
def test_an_undo_does_not_overfill_a_plan(plan: Chart, monkeypatch: pytest.MonkeyPatch, limit: str, code: str) -> None:
    """What was deleted made room, which somebody has used since."""
    monkeypatch.setattr(gantt_apply, limit, {"MAX_TASKS": 4, "MAX_LINKS": 1, "MAX_NOTES": 5}[limit])
    a, b = plan.chain(("Dig", 3), ("Pour", 2))
    plan.change(change(b, 1, note="wet"))
    plan.change(delete(b, 2))
    c, d, more = adding("C", 1), adding("D", 1), [adding("E", 1)] if limit == "MAX_TASKS" else []
    plan.change(c, d, *more, linking(c["id"], d["id"]), user="edda")
    plan.change(change(c["id"], 1, note="dry"), user="edda")
    (fault,) = undo(plan, status=422)["errors"]
    assert fault["code"] == f"products.gantt_{code}"
    assert fault["params"]["change"] and fault["params"]["max"]
    assert b not in {task["id"] for task in plan.read()["tasks"]} and plan.task(a)


def test_only_the_next_change_of_the_caller_can_be_skipped(gantt: Gantt, plan: Chart) -> None:
    a = plan.add("Dig")
    first = plan.change(change(a, 1, name="A"))
    plan.change(change(a, 2, name="B"))
    plan.change(change(a, 3, name="Mona"), user="mona")
    stuck = _back(plan, "undo", status=409)["params"]["change"]
    history_ids = [entry["id"] for entry in history(plan)["items"]]
    other = Chart(gantt, gantt.plan("Other")["id"])
    other.add("Theirs")
    wrong = [history_ids[0], history_ids[-1], history(other)["items"][0]["id"], new_id()]
    assert first["revision"] == 2
    for skip in wrong:
        assert _skipping(plan, skip, status=409)["code"] == "products.gantt_nothing_to_undo"
    # Nobody else can skip Pia's change, nor can she skip one as a redo.
    assert _skipping(plan, stuck, user="edda", status=409)["code"] == "products.gantt_nothing_to_undo"
    assert _skipping(plan, stuck, "redo", status=409)["code"] == "products.gantt_nothing_to_redo"
    assert _back(plan, "undo", status=409)["params"]["change"] == stuck


def test_a_redo_can_be_skipped(plan: Chart) -> None:
    a, b = plan.add("A"), plan.add("B")
    plan.change(change(b, 1, note="mine"))
    plan.change(change(a, 1, name="A1"))
    undo(plan)
    undo(plan)
    plan.change(change(b, 3, note="Mona's"), user="mona")
    stuck = _back(plan, "redo", status=409)["params"]["change"]
    _skipping(plan, stuck, "redo")
    assert (plan.task(a)["name"], plan.task(b)["note"]) == ("A1", "Mona's")


# --- whether there is something to take back --------------------------------------------------------------------------


def _can(answer: Any) -> tuple[bool, bool]:
    return answer["can_undo"], answer["can_redo"]


def test_answers_say_whether_there_is_something_to_take_back(plan: Chart) -> None:
    plan.gantt.seat(plan.id, "max", "viewer")
    assert _can(plan.read()) == (False, False)
    made = adding("Dig")
    sent = plan.body(made)
    assert _can(plan.send(sent)) == (True, False)
    assert _can(plan.send(sent)) == (True, False)
    assert [_can(plan.read(user=user)) for user in ("mona", "max")] == [(False, False)] * 2
    assert _can(since(plan, 0)) == (True, False) and _can(since(plan, 0, user="mona")) == (False, False)
    assert _can(plan.change(change(made["id"], 1, name="M"), user="mona")) == (True, False)
    assert _can(plan.read()) == (True, False)
    first = new_id()
    plan.change(change(made["id"], 2, note="x"))
    assert _can(undo(plan, id=first)) == (True, True)
    assert _can(undo(plan, id=first)) == (True, True)
    assert _can(plan.read()) == (True, True)
    assert _can(redo(plan)) == (True, False)


def test_an_archived_plan_has_nothing_to_take_back(plan: Chart) -> None:
    plan.add("Dig")
    plan.gantt.call("PATCH", f"{PLANS}/{plan.id}", {"archived": True}, status=200, user="pia")
    assert _can(plan.read()) == (False, False)
