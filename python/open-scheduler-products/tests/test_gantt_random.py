"""Many random changes of a Gantt plan (M12 spec §4.3): whatever people send, it's applied or refused with a reason, a
plan that was changed bit by bit is the one calculated afresh, and a client that only puts in the answers has the whole
plan. Each seed is one plan's story, so a failure comes back with its number."""

import random
import uuid
from copy import deepcopy
from typing import Any

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.storage import Database
from open_scheduler_products.gantt.apply import apply
from open_scheduler_products.gantt.calculate import calculate
from open_scheduler_products.gantt.changes import recalculate
from open_scheduler_products.gantt.explain import notes
from open_scheduler_products.gantt.ops import ChangeIn
from open_scheduler_products.gantt.state import PlanState
from open_scheduler_products.gantt.store import compare, snapshot
from open_scheduler_products.gantt.units import Unit, number_of, shown

from .gantt_chart import Chart, settings
from .gantt_helpers import GanttHooks, activate_gantt
from .people_helpers import place_at

KINDS = (
    *("task.add", "task.change", "task.place", "task.place", "task.move", "link.add", "link.add"),
    *("link.change", "link.delete", "task.delete", "plan.change", "group.copy"),
)


class Hand:
    """Somebody who does anything that comes to mind with the tasks and links there are."""

    def __init__(self, seed: int, unit: Unit, start: int) -> None:
        self.random = random.Random(seed)
        self.unit: Unit = unit
        self.start = start
        self.step = 1 if unit == "day" else 5

    def id(self) -> str:
        return str(uuid.UUID(int=self.random.getrandbits(128), version=4))

    def some(self, chances: dict[str, Any], chance: float) -> dict[str, Any]:
        return {key: value for key, value in chances.items() if self.random.random() < chance}

    def when(self) -> str | None:
        return shown(self.unit, self.start + self.random.randint(-10, 20) * self.step)

    def length(self, least: int = 0) -> int:
        return self.random.randint(least, 8) * self.step

    def adds(self, tasks: dict[str, int]) -> dict[str, Any]:
        parent = {"parent_id": self.random.choice(list(tasks))} if tasks and self.random.random() < 0.4 else {}
        said: dict[str, Any] = {"duration": self.length(1)}
        if self.random.random() < 0.3:
            status, progress = self.random.choice([("todo", 0), ("doing", 30), ("done", 100), ("done", 30)])
            said |= self.some({"start": self.when(), "end": self.when(), "deadline": self.when()}, 0.3)
            said |= self.some({"status": status, "progress": progress, "color": "#112233"}, 0.6)
        return {"op": "task.add", "id": self.id(), "name": "T", **said, **parent}

    def operation(self, tasks: dict[str, int], links: list[str]) -> dict[str, Any]:
        """`tasks`: the versions by id."""
        pick, kind = self.random.choice, self.random.choice(KINDS)
        if kind == "task.add" or not tasks:
            return self.adds(tasks)
        if kind == "plan.change":
            return {"op": kind, **self.some({"direction": pick(["forward", "backward"])}, 0.6)}
        task, other = pick(list(tasks)), pick(list(tasks))
        if kind == "link.add":
            ends = {"id": self.id(), "source_id": task, "target_id": other}
            return {
                "op": kind,
                **ends,
                "type": pick(["fs", "fs", "ss", "ff", "sf"]),
                "lag": pick([-1, 0, 1]) * self.step,
            }
        if kind.startswith("link"):
            change = {"type": pick(["fs", "ss", "ff"]), "lag": self.length()} if kind == "link.change" else {}
            return {"op": kind, "id": pick(links or [self.id()]), **self.some(change, 0.5)}
        if kind == "group.copy":
            return {"op": kind, "id": task, "new_id": self.id()}
        said: dict[str, Any] = {}
        if kind == "task.place":
            said = self.some({"start": pick([None, self.when()]), "end": self.when(), "duration": self.length()}, 0.45)
        elif kind == "task.move":
            said = self.some({"parent_id": other, "after_id": None}, 0.5)
        elif kind == "task.change":
            yes = self.random.random() < 0.5
            said = {"status": pick(["todo", "doing", "done"]), "progress": pick([0, 30, 100]), "deadline": self.when()}
            said |= {"fixed": yes, "milestone": yes, "parked": yes, "unscheduled": yes, "duration": self.length()}
            said = self.some({**said, "milestone_at": pick(["start", "end"])}, 0.18)
        return {"op": kind, "id": task, "version": tasks[task], **said}


@pytest.mark.parametrize("direction", ["forward", "backward"])
@pytest.mark.parametrize("unit", ["day", "time"])
def test_any_change_is_applied_or_refused(unit: Unit, direction: Any) -> None:
    start = number_of(unit, "2027-03-01" if unit == "day" else "2027-03-01T08:00:00Z", path=())
    done = 0
    for seed in range(25):
        hand = Hand(seed, unit, start)
        state = PlanState(unit=unit, direction=direction, anchor=start, settings=settings())
        for n in range(60):
            tasks = {str(task.id): task.version for task in state.tasks.values()}
            links = [str(id) for id in state.links]
            sent = [hand.adds(tasks) if n < 10 else hand.operation(tasks, links) for _ in range(1 + n % 2)]
            tried = deepcopy(state)
            was = snapshot(tried)
            try:
                applied = apply(tried, ChangeIn.model_validate({"id": hand.id(), "operations": sent}).operations)
                recalculate(tried, applied)
            except ValidationFailed as refused:
                assert all(issue.path[0] == "operations" for issue in refused.issues), seed
                continue
            compare(tried, was, applied.moved)
            notes(tried, applied)
            state, done = tried, done + 1
            _check(state, seed)
    assert done > 600


def _check(state: PlanState, seed: int) -> None:
    rows = {task.id: task.row() for task in state.walk()}
    assert rows.keys() == state.tasks.keys(), seed
    for task in state.tasks.values():
        positions = [child.position or 0 for child in task.children]
        assert sorted(set(positions)) == positions, seed
        assert (task.start is not None and task.start <= task.finish) if task.finish is not None else True, seed
        if task.group:
            assert task.status is None and not (task.fixed or task.unscheduled or task.milestone), seed
        else:
            assert (task.progress == 100) is (task.status == "done"), seed
            assert (task.duration == 0) is task.milestone, seed
    calculate(state)
    assert {task.id: task.row() for task in state.walk()} == rows, seed


@pytest.mark.parametrize("seed", [1, 2])
def test_the_answers_alone_keep_a_client_up_to_date(db: Database, seed: int) -> None:
    with place_at(db, hooks=GanttHooks()) as place:
        gantt = activate_gantt(place)
        plan = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
        hand = Hand(seed, "day", number_of("day", "2027-03-01", path=()))
        mine, links, revision = dict[str, Any](), dict[str, Any](), 0
        for n in range(60):
            tasks = {id: task["version"] for id, task in mine.items()}
            operation = hand.adds(tasks) if n < 10 else hand.operation(tasks, list(links))
            headers = {"X-User": "pia"}
            path = f"/v1/plugins/products/gantt/plans/{plan.id}/changes"
            answer = place.client.post(path, json=plan.body(operation), headers=headers)
            assert answer.status_code in (200, 422), answer.text
            if answer.status_code == 200:
                said = answer.json()
                revision += 1
                assert said["revision"] == revision
                mine |= {task["id"]: task for task in said["tasks"]}
                links |= {link["id"]: link for link in said["links"]}
                mine = {id: task for id, task in mine.items() if id not in said["deleted_tasks"]}
                links = {id: link for id, link in links.items() if id not in said["deleted_links"]}
        whole = plan.read()
        assert {task["id"]: task for task in whole["tasks"]} == mine and revision > 25
        assert {link["id"]: link for link in whole["links"]} == links
