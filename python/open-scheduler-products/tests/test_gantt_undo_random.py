"""Random changes of a Gantt plan taken back and made again (M12 spec §4.6). One person alone: undone one by one, they
give the plan they started with exactly, and redone the last one. Two people: an undo keeps whatever the other one set
since, or is refused. Each seed is one plan's story, so a failure comes back with its number."""

import json
import random
import uuid
from collections import Counter
from copy import deepcopy
from dataclasses import replace
from typing import Any

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.storage import Database
from open_scheduler_products.gantt.apply import Applied, apply
from open_scheduler_products.gantt.changes import recalculate
from open_scheduler_products.gantt.ops import ChangeIn
from open_scheduler_products.gantt.reverse import Change, Later, Overtaken, Step, cancelled, latest, take_back
from open_scheduler_products.gantt.state import PlanState, Status, Task, values_of
from open_scheduler_products.gantt.store import Difference, compare, snapshot
from open_scheduler_products.gantt.units import Unit, edges, number_of, shown

from .gantt_chart import Chart
from .gantt_helpers import PLANS, GanttHooks, activate_gantt
from .people_helpers import place_at

SEEDS = 100  # 2,500 and more of each kind found nothing either
KINDS = (
    *("task.add", "task.add", "task.change", "task.change", "task.change", "task.place", "task.place", "task.place"),
    *("task.move", "task.move", "task.move", "link.add", "link.add", "link.change", "link.delete", "task.delete"),
    "plan.change",
)
UNITS = pytest.mark.parametrize("unit", ["day", "time"])
DIRECTIONS = pytest.mark.parametrize("direction", ["forward", "backward"])


class Planner:
    """Somebody who changes a plan in any way there is, from what it looks like now."""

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

    def seat(self, state: PlanState) -> dict[str, Any]:
        """Any place in the tree."""
        parent = self.random.choice([None, *state.tasks.values()])
        after = self.random.choice([None, *state.siblings(parent)])
        ids = {"parent_id": parent and str(parent.id), "after_id": after and str(after.id)}
        return ids if self.random.random() < 0.8 else {"parent_id": ids["parent_id"]}

    def adds(self, state: PlanState) -> dict[str, Any]:
        said: dict[str, Any] = self.random.choice([{}, {"milestone": True}, {"duration": self.length(1)}])
        said |= self.random.choice([{}, {}, {"start": self.when()}, {"unscheduled": True}])
        name = f"T{self.random.randint(0, 999)}"
        return {"op": "task.add", "id": self.id(), "name": name, **said, **self.seat(state)}

    def back_by_its_length(self, state: PlanState, task: Task) -> dict[str, Any]:
        """A drag by exactly the task's length, against the plan's direction: the new date of the bar's other edge is
        then the old one of this edge, should the plan be turned."""
        assert task.bound is not None
        forward = state.direction == "forward"
        to = task.bound - task.duration if forward else task.bound + task.duration
        return {"start" if forward else "end": shown(state.unit, to)}

    def operation(self, state: PlanState) -> dict[str, Any]:
        pick, kind = self.random.choice, self.random.choice(KINDS)
        if kind == "task.add" or not state.tasks:
            return self.adds(state)
        if kind == "plan.change":
            to = pick(["forward", "backward"])
            return {"op": kind, "direction": to, **self.some({"start" if to == "forward" else "end": self.when()}, 0.6)}
        tasks, yes = list(state.tasks.values()), self.random.random() < 0.5
        task, other = pick(tasks), pick(tasks)
        if kind == "link.add":
            ends = {"id": self.id(), "source_id": str(task.id), "target_id": str(other.id)}
            return {
                "op": kind,
                **ends,
                "type": pick(["fs", "fs", "ss", "ff", "sf"]),
                "lag": pick([-1, 0, 1]) * self.step,
            }
        if kind.startswith("link"):
            change = {"type": pick(["fs", "ss", "ff"]), "lag": self.length()} if kind == "link.change" else {}
            return {"op": kind, "id": str(pick(list(state.links) or [uuid.uuid4()])), **self.some(change, 0.5)}
        said: dict[str, Any] = {}
        if kind == "task.place" and task.bound is not None and self.random.random() < 0.4:
            said = self.back_by_its_length(state, task)
        elif kind == "task.place":
            said = self.some({"start": pick([None, self.when()]), "end": self.when(), "duration": self.length()}, 0.45)
        elif kind == "task.move":
            said = self.seat(state)
        elif kind == "task.change":
            said = {"status": pick(["todo", "doing", "done"]), "progress": pick([0, 30, 100]), "deadline": self.when()}
            said |= {"fixed": yes, "milestone": yes, "parked": yes, "unscheduled": yes, "duration": self.length()}
            said |= {
                "name": f"N{self.random.randint(0, 99)}",
                "note": pick(["", "x"]),
                "color": pick([None, "#112233"]),
            }
            said = self.some({**said, "milestone_at": pick(["start", "end"])}, 0.18)
        return {"op": kind, "id": str(task.id), "version": task.version, **said}


class Book:
    """A plan with its history, without a database: what `changes.py` and `history.py` do with it."""

    def __init__(self, unit: Unit, direction: Any, start: int) -> None:
        statuses = [Status(key, key) for key in ("todo", "doing", "done")]
        self.state = PlanState(unit=unit, direction=direction, anchor=start, statuses=statuses)
        self.rows: list[tuple[Change, Step]] = []
        self.ran: dict[uuid.UUID, str] = {}  # the plan's direction before each change

    def _keep(self, tried: PlanState, found: Difference, id: uuid.UUID, by: str, kind: str, undoes: Any) -> None:
        kept: Any = json.loads(json.dumps([found.before, found.after]))
        self.ran[id] = self.state.direction
        change = Change(id, by, kept[0], kept[1], frozenset(str(id) for id in found.seated))
        self.rows.append((change, Step(id, kind, undoes, kept[0] == {"tasks": {}, "links": {}})))
        self.state = tried

    def edit(self, by: str, planner: Planner, count: int) -> bool:
        tried = deepcopy(self.state)
        was = snapshot(tried)
        operations = [planner.operation(self.state) for _ in range(count)]
        try:
            applied = apply(tried, ChangeIn.model_validate({"id": planner.id(), "operations": operations}).operations)
            recalculate(tried, applied)
        except ValidationFailed:
            return False
        self._keep(tried, compare(tried, was, applied.moved), uuid.uuid4(), by, "edit", None)
        return True

    def next(self, by: str, kind: Any) -> int | None:
        """Which change `by` takes back next, as its place in `rows`."""
        mine = [step for change, step in reversed(self.rows) if change.user_id == by]
        step = latest(mine, kind)
        return None if step is None else next(n for n, row in enumerate(self.rows) if row[1] is step)

    def skip(self, by: str, kind: Any) -> None:
        """Leave out what `by` would take back next."""
        at = self.next(by, kind)
        assert at is not None
        change, step = self.rows[at]
        self.rows[at] = replace(change, skipped=True), replace(step, skipped=True)

    def back(self, by: str, kind: Any) -> Change | None:
        """An undo or a redo: the change it took back. Raises what refuses it, and leaves the plan then."""
        at = self.next(by, kind)
        if at is None:
            return None
        tried = deepcopy(self.state)
        was = snapshot(tried)
        change, since = self.rows[at][0], self.rows[at + 1 :]
        later = Later(tried, by, cancelled((step.id, step.undoes_id) for _, step in since))
        for each, _ in reversed(since):
            later.add(each)
        moved = take_back(tried, change, later, version=len(self.rows) + 1)
        recalculate(tried, Applied())
        self._keep(tried, compare(tried, was, moved), uuid.uuid4(), by, kind, change.id)
        return change


def _whole(state: PlanState) -> Any:
    """Everything that is stored of a plan, but for the numbers that only count: versions, and positions, whose order
    `walk` gives."""
    tasks = [(*(row := task.row())[:2], *row[3:18], *row[19:], task.group) for task in state.walk()]
    links = {link.id: (link.values(), link.broken) for link in state.links.values()}
    return tasks, links, (state.direction, state.anchor, state.start, state.finish, state.progress)


def _start(unit: Unit) -> int:
    return number_of(unit, "2027-03-01" if unit == "day" else "2027-03-01T08:00:00Z", path=())


@DIRECTIONS
@UNITS
def test_undone_one_by_one_changes_give_the_plan_before_them(unit: Unit, direction: Any) -> None:
    start = _start(unit)
    for seed in range(60):
        planner, book = Planner(seed, unit, start), Book(unit, direction, start)
        for _ in range(12):
            book.edit("pia", planner, 1)
        book.rows.clear()  # the plan they start with
        stood = [_whole(book.state)]
        while len(stood) < 16:
            if book.edit("pia", planner, planner.random.choice([1, 1, 2, 4])) and not book.rows[-1][1].empty:
                stood.append(_whole(book.state))
        for _ in range(2):  # a redo can be undone as well
            for n in reversed(range(15)):
                assert book.back("pia", "undo") is not None
                assert _whole(book.state) == stood[n], (seed, n)
            assert book.back("pia", "undo") is None
            for n in range(1, 16):
                assert book.back("pia", "redo") is not None
                assert _whole(book.state) == stood[n], (seed, n)
            assert book.back("pia", "redo") is None
        for task in book.state.tasks.values():
            assert task.version <= len(book.rows) + 12


def _values(state: PlanState) -> dict[str, dict[str, Any]]:
    """Every value people set, by the task's or link's id."""
    tasks: list[Task] = list(state.tasks.values())
    found = {str(task.id): values_of(task.row(), group=task.group) for task in tasks}
    found |= {str(link.id): link.values() for link in state.links.values()}
    return found | {"plan": {"direction": state.direction, "anchor": state.anchor}}


def _assert_back(change: Change, before: Any, after: Any, state: PlanState, ran: str, seed: int) -> int:
    """Every value that was still as the change left it is what it was before; how many were looked at. `ran`: the
    plan's direction before the change."""
    looked = 0
    for kind in ("tasks", "links"):
        for id, old in change.before[kind].items():
            new = change.after[kind][id]
            if not old or not new or id not in before or id not in after:
                continue
            every = (old, new, before[id], after[id])
            if "duration" in old and any(values["duration"] is None for values in every):
                continue  # a group's values come from its tasks
            for name in old:
                if name in ("after_id", "parent_id", "start") or old[name] == new[name]:
                    continue
                left, wanted = new[name], old[name]
                if name == "bound" and state.direction != ran:
                    # The plan runs the other way than when the change was made: the date names the bar's other edge.
                    left = _other_edge(state, before[id], left)
                    wanted = _other_edge(state, after[id], wanted)
                if name == "bound" and before[id]["unscheduled"]:
                    continue
                if before[id][name] == left:
                    assert after[id][name] == wanted, (seed, id, name, old, new, before[id], after[id])
                    looked += 1
    return looked


def _other_edge(state: PlanState, values: Any, bound: int | None) -> int | None:
    if bound is None:
        return None
    by = int(state.unit == "day") if values["milestone"] else values["duration"]
    first, last = edges(state.unit)
    return min(max(bound + (by if state.direction == "backward" else -by), first), last)


def _keeps_its_start(values: dict[str, Any]) -> bool:
    return bool(values["fixed"] or values["progress"] or values["unscheduled"])


def _set_since(book: Book, at: int, by: str) -> dict[tuple[str, str], Any]:
    """What `by` set after the change `at` and didn't take back, by id and name, with its last value: read from the
    history in the plainest way, not as the code under test does."""
    found: dict[tuple[str, str], Any] = {}
    rows = book.rows[at + 1 :]
    undone = {step.undoes_id for _, step in rows}
    for change, step in rows:
        if change.user_id != by or step.id in undone or step.kind != "edit":
            continue
        turned = "plan" in change.after and change.after["plan"]["direction"] != change.before["plan"]["direction"]
        for kind in ("tasks", "links"):
            for id, new in change.after[kind].items():
                old = change.before[kind][id]
                changed = [name for name in new or () if old is None or old[name] != new[name]]
                if old and new and "duration" in old and (old["duration"] is None) != (new["duration"] is None):
                    changed = [name for name in changed if name in ("name", "note", "color", "parked", "deadline")]
                if turned and old and new and None not in (old.get("bound"), new.get("bound")):
                    changed = [name for name in changed if name != "bound"]  # the same date, as the bar's other edge
                # A start of None says that the calculation finds it: a task that is started again has one.
                changed = [name for name in changed if name != "after_id" and not (name == "start" and not new[name])]
                found |= {(id, name): new[name] for name in changed}
        if "plan" in change.after:
            found |= {("plan", name): value for name, value in change.after["plan"].items()}
    return found


@DIRECTIONS
@UNITS
def test_an_undo_beside_anothers_changes_keeps_them_or_is_refused(unit: Unit, direction: Any) -> None:
    start, went = _start(unit), Counter[str]()
    for seed in range(SEEDS):
        planner, book = Planner(seed, unit, start), Book(unit, direction, start)
        for _ in range(14):
            book.edit("pia", planner, 1)
        book.rows.clear()
        for _ in range(30):
            by, other = planner.random.choice([("pia", "mona"), ("mona", "pia")])
            kind = planner.random.choice(["edit", "edit", "edit", "undo", "undo", "redo"])
            if kind == "edit":
                while not book.edit(by, planner, planner.random.choice([1, 2])):
                    pass
                continue
            at, before, whole = book.next(by, kind), _values(book.state), _whole(book.state)
            if at is None:
                continue
            theirs = _set_since(book, at, other)
            own = any(change.user_id == by and change.skipped for change, _ in book.rows[at + 1 :])
            anybody = own or any(change.user_id == other for change, _ in book.rows[at + 1 :])
            turned_from = book.ran[book.rows[at][0].id]
            try:
                change = book.back(by, kind)
            except Overtaken as refused:
                assert anybody and refused.known and (refused.by == other or own), seed
                went["overtaken"] += 1
                assert _whole(book.state) == whole
                if planner.random.random() < 0.5:
                    book.skip(by, kind)
                    went["skipped"] += 1
                continue
            except ValidationFailed as refused:
                assert anybody and all(issue.code.startswith("products.gantt_") for issue in refused.issues), seed
                went[refused.issues[0].code] += 1
                if planner.random.random() < 0.5:
                    book.skip(by, kind)
                continue
            assert change is not None
            after = _values(book.state)
            for (id, name), value in theirs.items():
                if id in before and before[id][name] == value:
                    assert id in after and after[id][name] == value, (seed, id, name)
                    if name == "bound" and value is not None and not _keeps_its_start(before[id]):
                        assert not _keeps_its_start(after[id]), (seed, id)  # their date would count for nothing
            for ids in (change.before["tasks"], change.before["links"]):
                for id, old in ids.items():
                    assert (id in after) is (old is not None), (seed, id)
            went["back"] += _assert_back(change, before, after, book.state, turned_from, seed)
            went["beside" if theirs else "alone"] += 1
    assert min(went["beside"], went["overtaken"], went["alone"]) > SEEDS, went


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_the_routes_give_the_plan_before_too(db: Database, seed: int) -> None:
    with place_at(db, hooks=GanttHooks()) as place:
        gantt = activate_gantt(place)
        unit: Unit = "time" if seed == 2 else "day"
        way = {"direction": "backward", "end": "2027-03-01"} if seed == 3 else {}
        start = {} if way else {"start": "2027-03-01" if unit == "day" else "2027-03-01T08:00:00Z"}
        plan = Chart(gantt, gantt.plan(unit=unit, **start, **way)["id"])
        planner, book = Planner(seed, unit, _start(unit)), Book(unit, way.get("direction", "forward"), _start(unit))

        def stored() -> Any:
            whole = plan.read()
            tasks = [{k: v for k, v in t.items() if k not in ("position", "version")} for t in whole["tasks"]]
            keys = ("direction", "anchor", "start", "end", "progress")
            return tasks, whole["links"], [whole[key] for key in keys]

        stood = [stored()]
        path, headers = f"/v1{PLANS}/{plan.id}", {"X-User": "pia"}
        while len(stood) < 16:
            tried = deepcopy(book.state)
            sent = [
                planner.adds(tried) if len(stood) < 6 else planner.operation(tried) for _ in range(len(stood) % 3 + 1)
            ]
            answer = place.client.post(f"{path}/changes", json=plan.body(*sent), headers=headers)
            assert answer.status_code in (200, 422), answer.text
            if answer.status_code == 200:
                was = snapshot(tried)
                applied = apply(tried, ChangeIn.model_validate(plan.body(*sent)).operations)
                recalculate(tried, applied)
                compare(tried, was, applied.moved)
                book.state = tried
                if stored() != stood[-1]:
                    stood.append(stored())
        for n in reversed(range(15)):
            gantt.call("POST", f"{PLANS}/{plan.id}/undo", {"id": planner.id()}, status=200, user="pia")
            assert stored() == stood[n]
        for n in range(1, 16):
            gantt.call("POST", f"{PLANS}/{plan.id}/redo", {"id": planner.id()}, status=200, user="pia")
            assert stored() == stood[n]
