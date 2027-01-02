"""A group or a task of a Gantt plan copied inside the plan (M12 spec §4.5, `group.copy`): what the copy has, where it
stands, and that one undo takes it away."""

import random
import uuid
from collections.abc import Iterator
from copy import deepcopy
from typing import Any

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.storage import Database
from open_scheduler_products.gantt import apply as gantt_apply
from open_scheduler_products.gantt.apply import apply
from open_scheduler_products.gantt.calculate import calculate
from open_scheduler_products.gantt.ops import ChangeIn, IdTaken
from open_scheduler_products.gantt.state import PlanState, Task
from open_scheduler_products.gantt.units import Unit

from .gantt_chart import Chart, adding, changing, deleting, field, linking, new_id, status
from .gantt_helpers import NOWHERE, PLANS, Gantt, GanttHooks, activate_gantt
from .people_helpers import place_at
from .test_gantt_templates import ahead, random_plan
from .test_gantt_undo_random import DIRECTIONS, UNITS


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("edda", "vera"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    made.settle(
        fields=[field("cost", "number")],
        totals={"cost": "sum"},
        statuses=[status("open", "todo"), status("busy", "doing"), status("over", "done")],
    )
    return made


def copying(id: str, new: str | None = None, **more: Any) -> dict[str, Any]:
    return {"op": "group.copy", "id": id, "new_id": new or new_id(), **more}


def _house(plan: Chart) -> dict[str, str]:
    """Two floors after the ground works, and a roof on them."""
    ground, floor, roof = adding("Ground", 4), adding("Floor"), adding("Roof", 3)
    walls, slab = (
        adding("Walls", 5, floor["id"], fields={"cost": 10.5}),
        adding("Slab", 2, floor["id"], color="#112233"),
    )
    cured = adding("Cured", parent=floor["id"], milestone=True, deadline="2027-03-31")
    links = [
        linking(ground["id"], walls["id"]),
        linking(walls["id"], slab["id"], lag=1),
        linking(slab["id"], cured["id"], "ff", 3),
        linking(floor["id"], roof["id"]),
    ]
    plan.change(ground, floor, walls, slab, cured, roof, *links)
    plan.change(changing(walls["id"], progress=100), changing(slab["id"], note="Order early", progress=30))
    return {task["name"]: str(task["id"]) for task in (ground, floor, walls, slab, cured, roof)}


def _seen(plan: Chart) -> list[tuple[str, Any, Any]]:
    return [(task["name"], task["start"], task["end"]) for task in plan.read()["tasks"]]


def test_a_group_is_copied_with_all_that_is_in_it(plan: Chart) -> None:
    ids = _house(plan)
    before = plan.read()
    new = new_id()
    answer = plan.change(copying(ids["Floor"], new, name="  First   floor "))
    after = plan.read()
    assert [task["name"] for task in after["tasks"]] == [
        *("Ground", "Floor", "Walls", "Slab", "Cured", "First floor", "Walls", "Slab", "Cured", "Roof")
    ]
    made = after["tasks"][5:9]
    assert [task["id"] for task in made] == [
        new,
        *(str(uuid.uuid5(uuid.UUID(new), ids[name])) for name in ("Walls", "Slab", "Cured")),
    ]
    assert made[0]["parent_id"] is None and {task["parent_id"] for task in made[1:]} == {new}
    theirs = before["tasks"][1:5]
    for copy, task in zip(made, theirs, strict=True):
        for key in (
            "milestone",
            "milestone_at",
            "duration",
            "deadline",
            "color",
            "fields",
            "note",
            "totals",
            "start",
            "end",
        ):
            assert copy[key] == task[key], (task["name"], key)
        assert (copy["progress"], copy["version"]) == (0, 1)
        assert copy["status"] == (None if task["status"] is None else "open")
    assert [task for task in after["tasks"] if task not in made and task["name"] != "Ground"] == before["tasks"][1:]
    inside = {task["id"] for task in made}
    links = [link for link in after["links"] if link["source_id"] in inside or link["target_id"] in inside]
    assert sorted((link["type"], link["lag"]) for link in links) == [("ff", 3), ("fs", 1)]
    assert all(link["source_id"] in inside and link["target_id"] in inside for link in links)
    assert {link["id"] for link in links} == {
        str(uuid.uuid5(uuid.UUID(new), link["id"])) for link in before["links"] if link["lag"]
    }
    assert after["totals"] == {"cost": 21}
    assert {task["id"] for task in answer["tasks"]} >= inside


def test_a_copy_stands_where_its_task_does_and_not_behind_what_leads_it(plan: Chart) -> None:
    ids = _house(plan)
    plan.change(copying(ids["Floor"], name="First floor"))
    walls, slab = (next(t for t in plan.read()["tasks"][5:] if t["name"] == name) for name in ("Walls", "Slab"))
    assert (walls["bound"], slab["bound"]) == ("2027-03-05", None), "the link that held the walls isn't the copy's"
    plan.change({"op": "task.place", "id": walls["id"], "version": 1, "start": "2027-03-15"})
    assert plan.task(slab["id"])["start"] == "2027-03-21", "the copied link leads on"


def test_one_undo_takes_a_copy_away(plan: Chart) -> None:
    ids = _house(plan)
    before = _seen(plan), plan.read()["links"]
    plan.change(copying(ids["Floor"]))
    after = _seen(plan), plan.read()["links"]
    assert len(plan.history()) == 4
    plan.back()
    assert (_seen(plan), plan.read()["links"]) == before
    plan.back("redo")
    assert (_seen(plan), plan.read()["links"]) == after


def test_one_task_is_copied_too(plan: Chart) -> None:
    ids = _house(plan)
    new = new_id()
    plan.change(copying(ids["Slab"], new))
    tasks = plan.read()["tasks"]
    assert [task["name"] for task in tasks] == ["Ground", "Floor", "Walls", "Slab", "Slab", "Cured", "Roof"]
    assert (tasks[4]["id"], tasks[4]["parent_id"], tasks[4]["start"]) == (new, ids["Floor"], tasks[3]["start"])
    assert len(plan.read()["links"]) == 4


def test_a_copy_can_be_changed_in_the_same_change(plan: Chart) -> None:
    ids = _house(plan)
    new = new_id()
    walls = str(uuid.uuid5(uuid.UUID(new), ids["Walls"]))
    plan.change(
        copying(ids["Floor"], new, name="First floor"),
        {"op": "task.place", "id": new, "version": 1, "start": "2027-04-01"},
        changing(walls, name="Thin walls", duration=3),
        linking(new, ids["Roof"]),
    )
    assert [(name, start) for name, start, _ in _seen(plan)][5:] == [
        *(("First floor", "2027-04-01"), ("Thin walls", "2027-04-01"), ("Slab", "2027-04-05"), ("Cured", "2027-04-09")),
        ("Roof", "2027-04-10"),
    ]


def test_a_copy_comes_first_in_its_change(plan: Chart) -> None:
    """After a link, say, nobody would know yet where the task stands that the copy has to stand at; and a copy inside a
    group may make that one longer."""
    ids = _house(plan)
    late, before = plan.add("Late", 20), plan.read()
    link, copy = linking(late, ids["Roof"]), copying(ids["Roof"], new := new_id(), name="Second roof")
    for first in (link, {"op": "plan.change"}, copying(ids["Slab"])):
        assert plan.refused(first, copy, changing(new, name="Third")) == [("copy_first", "operations.1.op", {})], (
            "what is said of a copy that isn't made isn't a fault of its own"
        )
    assert plan.read() == before
    plan.change(link)
    plan.change(copy)
    assert plan.task(new)["start"] == plan.task(ids["Roof"])["start"] == "2027-03-21"


def test_an_id_that_is_used_is_refused(gantt: Gantt, plan: Chart) -> None:
    ids = _house(plan)
    other = Chart(gantt, gantt.plan("Other")["id"])
    taken = other.add("Theirs")
    new = new_id()
    plan.change(copying(ids["Floor"], new))
    before = plan.read()
    for id in (ids["Floor"], ids["Roof"], new, taken):
        assert plan.change(copying(ids["Floor"], id), status=409)["code"] == "products.gantt_id_taken"
    plan.change({"op": "task.move", "id": before["tasks"][6]["id"], "version": 1, "parent_id": None}, deleting(new))
    plan.change(copying(ids["Floor"], new), status=409)  # one of the last copy is still there
    assert plan.refused(copying(NOWHERE)) == [("task_gone", "operations.0.id", {})]
    assert plan.refused(copying(ids["Floor"], name=""))[0][:2] == ("value.invalid", "operations.0.name")


def test_a_copy_keeps_the_plans_limits(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    ids = _house(plan)
    for name, most, code in (
        ("MAX_TASKS", 9, "plan_full"),
        ("MAX_LINKS", 5, "too_many_links"),
        ("MAX_NOTES", 21, "notes_full"),
    ):
        with monkeypatch.context() as limited:
            limited.setattr(gantt_apply, name, most)
            assert plan.refused(copying(ids["Floor"])) == [(code, "operations.0.id", {"max": most})]
            limited.setattr(gantt_apply, name, most + 1)
            plan.change(copying(ids["Floor"]), dry_run=True)


def test_who_may_copy(gantt: Gantt, plan: Chart) -> None:
    ids = _house(plan)
    gantt.seat(plan.id, "edda", "editor")
    gantt.seat(plan.id, "vera", "viewer")
    plan.change(copying(ids["Floor"]), user="vera", status=403)
    plan.change(copying(ids["Floor"]), user="edda")
    gantt.call("PATCH", f"{PLANS}/{plan.id}", {"archived": True}, status=200, user="pia")
    assert plan.change(copying(ids["Floor"]), status=409)["code"] == "products.gantt_archived"


def test_the_same_copy_sent_again_is_made_once(plan: Chart) -> None:
    ids = _house(plan)
    body = plan.body(copying(ids["Floor"]))
    first, again = (
        {**answer, "links": {link["id"]: link for link in answer["links"]}}
        for answer in (plan.send(body), plan.send(body))
    )
    assert again == first and len(plan.read()["tasks"]) == 10


# --- without a database -----------------------------------------------------------------------------------------------


def _copied(plan: PlanState, task: Task, new: uuid.UUID) -> PlanState:
    """The plan with a copy of the task, calculated."""
    other = deepcopy(plan)
    said = ChangeIn.model_validate({"id": uuid.uuid4(), "operations": [copying(str(task.id), str(new))]})
    apply(other, said.operations)
    calculate(other)
    return other


@DIRECTIONS
@UNITS
def test_every_bar_of_a_copy_is_where_the_first_one_is(unit: Unit, direction: Any) -> None:
    """As for a template, where no link and no edge of the plan is overrun; and no other bar moves."""
    looked = pinned = led = 0
    for seed in range(600):
        plan = random_plan(seed, unit, direction)
        leaves = [task for task in plan.tasks.values() if not task.group and task.finish is not None]
        if not leaves or any(link.broken for link in plan.links.values()) or any(ahead(plan, task) for task in leaves):
            continue
        rng = random.Random(seed)
        any_of = rng.sample([each for each in plan.tasks.values() if each.group] or leaves, k=1)
        largest = max(plan.tasks.values(), key=lambda each: len(list(plan.below([each]))))
        task = largest if rng.random() < 0.7 else any_of[0]
        new = uuid.UUID(int=rng.getrandbits(128), version=4)
        other = _copied(plan, task, new)
        below = list(plan.below([task]))
        for each in plan.tasks.values():
            now = other.tasks[each.id]
            assert (now.start, now.finish) == (each.start, each.finish), (seed, each.name)
        for each in below:
            copy = other.tasks[new if each is task else uuid.uuid5(new, str(each.id))]
            if each.finish is not None:
                assert (copy.start, copy.finish) == (each.start, each.finish), (seed, each.name)
            assert (copy.fixed, copy.parked, copy.unscheduled) == (each.fixed, each.parked, each.unscheduled)
        inside = {each.id for each in below}
        both = [link for link in plan.links.values() if link.source.id in inside and link.target.id in inside]
        assert len(other.tasks) == len(plan.tasks) + len(below) and len(other.links) == len(plan.links) + len(both)
        looked, led = looked + 1, led + len(both)
        pinned += sum(each.progress > 0 and not each.fixed for each in below if not each.group)
    assert looked > 100 and pinned > 15 and led > 20, (looked, pinned, led)


def test_a_link_of_the_group_around_it_leads_the_copy_as_well() -> None:
    """So the copy gets no date of its own, and moves on with the first one."""
    plan = PlanState("day", "forward", 800_000)
    ids = {name: str(uuid.uuid4()) for name in ("Permit", "House", "Floor", "Walls")}
    tasks = [
        {"op": "task.add", "id": ids["Permit"], "name": "Permit", "duration": 10},
        {"op": "task.add", "id": ids["House"], "name": "House"},
        {"op": "task.add", "id": ids["Floor"], "name": "Floor", "parent_id": ids["House"]},
        {"op": "task.add", "id": ids["Walls"], "name": "Walls", "parent_id": ids["Floor"]},
        linking(ids["Permit"], ids["House"]),
    ]
    apply(plan, ChangeIn.model_validate({"id": uuid.uuid4(), "operations": tasks}).operations)
    calculate(plan)
    new = uuid.uuid4()
    other = _copied(plan, plan.tasks[uuid.UUID(ids["Floor"])], new)
    (walls,) = other.tasks[new].children
    assert (walls.start, walls.bound) == (800_010, None)


def test_only_ids_of_their_own_are_taken() -> None:
    plan = PlanState("day", "forward", 800_000)
    task = Task(uuid.uuid4(), "Dig", status="todo")
    plan.tasks[task.id] = task
    plan.top.append(task)
    calculate(plan)
    with pytest.raises(IdTaken):
        _copied(plan, task, task.id)
    with pytest.raises(ValidationFailed):
        _copied(plan, Task(uuid.uuid4(), "Gone"), uuid.uuid4())
