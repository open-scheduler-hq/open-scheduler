"""A full plan with many own fields is changed as quickly as one without (M12 spec §3.9), very many rows that are pasted
are one change, and a full plan is copied and saved as a template. OS_TEST_SPEED_FACTOR gives a slow machine more time:
2 doubles the limits."""

import gc
import os
import random
import time
import uuid
from collections.abc import Generator
from contextlib import contextmanager
from typing import Any

from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_products.gantt.calculate import calculate
from open_scheduler_products.gantt.state import Link, PlanState, Task
from open_scheduler_products.gantt.template_rows import fill
from open_scheduler_products.models import GanttPlanRow

from .gantt_chart import Chart, adding, field, new_id, settings
from .gantt_helpers import API, PLANS, GanttHooks, activate_gantt
from .people_helpers import place_at

FACTOR = float(os.environ.get("OS_TEST_SPEED_FACTOR", "1"))
NUMBERS = [field(f"n{n}", "number") for n in range(50)]  # as many fields as a plan can have, each with a total
TOTALS = {each["key"]: ("sum", "average", "min", "max")[n % 4] for n, each in enumerate(NUMBERS)}
MIXED = [
    *NUMBERS[:25],
    *(field(f"t{n}", "text") for n in range(15)),
    *(field(f"s{n}", "select", options=["A", "B", "C"]) for n in range(10)),
]
TEN = {key: TOTALS[key] for key in list(TOTALS)[:10]}


def _values(chance: random.Random, own: list[dict[str, Any]]) -> dict[str, Any]:
    """A value in every field."""
    words = {"text": "Some words", "select": "b"}
    return {each["key"]: words.get(each["type"]) or chance.choice([1, 0.1, 7.25, 1999.99]) for each in own}


def _full(links: int = 10_000) -> PlanState:
    """50 phases of 9 groups of 10 tasks, each task linked to some of those after it."""
    chance = random.Random(1)

    def put(name: str, parent: Task | None, **more: Any) -> Task:
        task = Task(uuid.UUID(int=chance.getrandbits(128)), name, parent=parent, **more)
        plan.siblings(parent).append(task)
        plan.tasks[task.id] = task
        return task

    plan = PlanState("day", "forward", 740_000, settings(fields=NUMBERS, totals=TOTALS))
    leaves: list[Task] = []
    for n in range(500):
        if n % 10 == 0:
            put("Phase", None)
        else:
            group = put("Group", plan.top[-1])
            for _ in range(10):
                own = {"status": "todo", "fields": _values(chance, NUMBERS)}
                leaves.append(put("Task", group, duration=chance.randint(1, 8), **own))
    pairs = set[tuple[int, int]]()
    while len(plan.links) < links:
        at = chance.randrange(len(leaves) - 1)
        to = min(at + chance.randint(1, 60), len(leaves) - 1)
        if (at, to) in pairs:
            continue
        pairs.add((at, to))
        kind = chance.choice(("fs", "ss", "ff", "sf"))
        plan.add_link(Link(uuid.UUID(int=chance.getrandbits(128)), leaves[at], leaves[to], kind, chance.randint(-2, 4)))
    return plan


@contextmanager
def _undisturbed() -> Generator[None]:
    """What earlier tests left in memory isn't searched meanwhile."""
    gc.freeze()
    try:
        yield
    finally:
        gc.unfreeze()


def test_a_full_plan_with_fifty_totals_is_calculated_in_time() -> None:
    """The best of five counts, so that a moment in which the machine is busy doesn't fail the test."""
    plan, took = _full(), list[float]()
    with _undisturbed():
        for _ in range(5):
            began = time.perf_counter()
            calculate(plan)
            took.append(time.perf_counter() - began)
    assert len(plan.tasks) == 5_000 and plan.totals.keys() == TOTALS.keys() == plan.top[0].totals.keys()
    assert min(took) < 0.3 * FACTOR, [f"{each:.3f}" for each in took]


def test_two_thousand_rows_are_one_change(db: Database) -> None:
    with place_at(db, hooks=GanttHooks()) as place:
        gantt, chance = activate_gantt(place), random.Random(1)
        plan = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
        plan.settle(fields=MIXED, totals=TEN)
        state: dict[str, Any] = {"status": "doing", "progress": 40, "deadline": "2027-03-09", "color": "#112233"}
        rows = [
            adding(f"Row {n}", start="2027-03-02", end="2027-03-05", **state, fields=_values(chance, MIXED))
            for n in range(2_000)
        ]
        for n, row in enumerate(rows):
            if n % 10:
                row["parent_id"] = rows[n - n % 10]["id"]
        with _undisturbed():
            began = time.perf_counter()
            answer = plan.change(*rows)
            took = time.perf_counter() - began
        assert took < 5 * FACTOR
        assert (answer["revision"], len(answer["tasks"])) == (2, 2_000)
        assert answer["plan"]["totals"].keys() == TEN.keys() == answer["tasks"][0]["totals"].keys()
        stood = plan.read()
        assert [task["name"] for task in stood["tasks"]] == [row["name"] for row in rows]
        entry = plan.history()[0]
        assert (entry["task_count"], len(entry["tasks"]), entry["tasks"][0]["change"]) == (2_000, 50, "added")
        gone = plan.back()
        assert len(gone["deleted_tasks"]) == 2_000 and plan.read()["tasks"] == []
        plan.back("redo")
        again = plan.read()
        assert [{**task, "version": 1} for task in again["tasks"]] == stood["tasks"]


def test_a_full_plan_is_copied_in_time(db: Database) -> None:
    """As a plan, as a template and back; and half of one inside itself."""
    with place_at(db, hooks=GanttHooks()) as place:
        gantt = activate_gantt(place)
        plan, state = Chart(gantt, gantt.plan(start="2027-03-01")["id"]), _full()
        calculate(state)
        plan.settle(fields=NUMBERS, totals=TOTALS)
        with place.session("pia") as session, session.write() as s:
            fill(s, s.scalars(select(GanttPlanRow)).one(), state, [])

        def timed(path: str, **body: Any) -> Any:
            began = time.perf_counter()
            made = gantt.call("POST", path, {"name": "New", **body}, status=201, user="pia")
            took[path.rsplit("/", 1)[-1]] = time.perf_counter() - began
            return Chart(gantt, str(made["id"]))

        took: dict[str, float] = {}
        with _undisturbed():
            copy = timed(f"{PLANS}/{plan.id}/copy", start="2028-03-01")
            template = timed(f"{PLANS}/{plan.id}/template")
            again = timed(PLANS, template=template.id)
            began = time.perf_counter()
            gantt.call("GET", f"{API}/plan-templates?workspace_id={gantt.workspace}", status=200, user="pia")
            took["list"] = time.perf_counter() - began
        assert all(each < 6 * FACTOR for each in took.values()) and took["list"] < 0.5 * FACTOR, took
        for made in (copy, again):
            whole = made.read()
            assert (len(whole["tasks"]), len(whole["links"])) == (5_000, 10_000)
        phases, half = [task["id"] for task in whole["tasks"] if task["parent_id"] is None], adding("Half")
        moves = [{"op": "task.move", "id": id, "version": 1, "parent_id": half["id"]} for id in phases[26:]]
        again.change(*({"op": "task.delete", "id": id, "version": 1} for id in phases[:26]), half, *moves)
        there = len(again.read()["tasks"])
        with _undisturbed():
            began = time.perf_counter()
            answer = again.change({"op": "group.copy", "id": half["id"], "new_id": new_id()})
            seconds = time.perf_counter() - began
        assert seconds < 6 * FACTOR and len(answer["tasks"]) >= there > 2_000
