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
from open_scheduler_products.gantt.missed import pack, unpack
from open_scheduler_products.gantt.ops import ChangeIn
from open_scheduler_products.gantt.refit import Refit
from open_scheduler_products.gantt.reverse import (
    Change,
    Later,
    Overtaken,
    Step,
    latest,
    take_back,
)
from open_scheduler_products.gantt.settings import FieldTypes, SettingsPatch, resolve
from open_scheduler_products.gantt.state import PlanState, Task, values_of
from open_scheduler_products.gantt.store import Difference, compare, snapshot
from open_scheduler_products.gantt.units import Unit, edges, number_of, shown

from .gantt_chart import Chart, field, settings, status
from .gantt_helpers import PLANS, GanttHooks, activate_gantt
from .people_helpers import place_at

SEEDS = 100  # 2,500 and more of each kind found nothing either
# Some that did: a task that was a group twice, and values that settings had changed which were taken back in between.
BESIDE = (7_002_557, 7_006_391, 7_009_808, 7_013_970, 8_101_386, 8_400_046)
# And with three people: what a group had as a task, when it was one several times, and a date that a turn knew.
EVERYBODY = (1_915, 10_731, 20_503, 21_949, 23_689, 24_368, 8_900_140, 9_504_746)
KINDS = (
    *("task.add", "task.add", "task.change", "task.change", "task.change", "task.place", "task.place", "task.place"),
    *("task.move", "task.move", "task.move", "link.add", "link.add", "link.change", "link.delete", "task.delete"),
    *("plan.change", "period.add", "period.change", "period.delete", "group.copy"),
)
OWN = {  # "x" is a number in some settings and a text in others
    "n": [field("n", "number")],
    "m": [field("m", "number")],
    "t": [field("t", "text")],
    "s": [
        field("s", "select", options=["A", "B", "C"], multiple=True),
        field("s", "select", options=["B", "C"], multiple=True),
        field("s", "select", options=["A", "B"]),
    ],
    "x": [field("x", "number"), field("x", "text")],
}
NUMBERS = frozenset(("n", "m", "x"))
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
        said |= self.random.choice([{}, {}, {"start": self.when()}, {"end": self.when()}, {"unscheduled": True}])
        if self.random.random() < 0.3:
            status = self.random.choice(state.settings.statuses)
            finished = status.category == "done" or said.get("milestone")
            progress = {"progress": 100 if status.category == "done" else 0 if finished else 40}
            said |= self.some({"status": status.key, **progress, "deadline": self.when(), "color": "#445566"}, 0.7)
        name = f"T{self.random.randint(0, 999)}"
        own = {"fields": self.own(state)}
        return {"op": "task.add", "id": self.id(), "name": name, **said, **own, **self.seat(state)}

    def own(self, state: PlanState) -> dict[str, Any]:
        """Values for some of the plan's own fields."""
        pick, found = self.random.choice, dict[str, Any]()
        for each in state.settings.fields:
            values: list[Any] = [None, "a", "b"]
            if each.type == "number":
                values = [None, 2, 7, 7] if each.key == "m" else [None, 2, 0.1, 7.25]
            elif each.type == "select":
                keys = [option.value for option in each.options or ()]
                values = [None, keys[:2], keys[1:]] if each.multiple else [None, *keys]
            if self.random.random() < 0.35:
                found[each.key] = pick(values)
        return found

    def period(self, kind: str, state: PlanState) -> dict[str, Any]:
        start = self.start + self.random.randint(-10, 20) * self.step
        ends = {"start": shown(self.unit, start), "end": shown(self.unit, start + self.length(1))}
        said = {"name": f"P{self.random.randint(0, 99)}", "color": self.random.choice([None, "#112233"]), **ends}
        if kind == "period.add":
            return {"op": kind, "id": self.id(), **said}
        id = str(self.random.choice(list(state.periods) or [uuid.uuid4()]))
        return {"op": kind, "id": id, **(self.some(said, 0.4) if kind == "period.change" else {})}

    def settles(self, state: PlanState) -> dict[str, Any]:
        """Some parts of other settings, and for each status that goes one that takes its place."""
        pick, now = self.random.choice, state.settings.stored()
        fields = [pick(OWN[key]) for key in self.random.sample(list(OWN), self.random.randint(2, len(OWN)))]
        keys = ["todo", "done", *self.some({"doing": 1, "review": 1, "late": 1}, 0.5)]
        either = {"todo": ["todo"], "done": ["done"], "doing": ["doing"], "review": ["doing", "todo"]}
        statuses = [status(key, pick(either.get(key, ["todo", "done"]))) for key in self.random.sample(keys, len(keys))]
        said = self.some({"fields": fields, "statuses": statuses, "own_tasks": pick([True, False])}, 0.5)
        said |= self.some({"words": pick([{}, {"task": "Step"}])}, 0.3)
        there = [each["key"] for each in said.get("fields", now["fields"]) if each["type"] == "number"]
        said |= self.some({"totals": {key: pick(["sum", "average", "min", "max"]) for key in there}}, 0.4)
        stay = [each["key"] for each in said.get("statuses", now["statuses"])]
        gone = [each.key for each in state.settings.statuses if each.key not in stay]
        return {**said, "replace_statuses": {key: pick(stay) for key in gone}}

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
        if kind.startswith("period"):
            return self.period(kind, state)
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
        if kind == "group.copy":
            return {"op": kind, "id": str(task.id), "new_id": self.id(), **self.some({"name": "Copy"}, 0.3)}
        said: dict[str, Any] = {}
        if kind == "task.place" and task.bound is not None and self.random.random() < 0.4:
            said = self.back_by_its_length(state, task)
        elif kind == "task.place":
            said = self.some({"start": pick([None, self.when()]), "end": self.when(), "duration": self.length()}, 0.45)
        elif kind == "task.move":
            said = self.seat(state)
        elif kind == "task.change":
            status = pick(state.settings.statuses).key
            said = {"status": status, "progress": pick([0, 30, 100]), "deadline": self.when()}
            said |= {"fixed": yes, "milestone": yes, "parked": yes, "unscheduled": yes, "duration": self.length()}
            said |= {
                "name": f"N{self.random.randint(0, 99)}",
                "note": pick(["", "x"]),
                "color": pick([None, "#112233"]),
            }
            said = self.some({**said, "milestone_at": pick(["start", "end"])}, 0.18)
            said |= self.some({"fields": self.own(state)}, 0.5)
        return {"op": kind, "id": str(task.id), "version": task.version, **said}


class Book:
    """A plan with its history, without a database: what `changes.py` and `history.py` do with it."""

    def __init__(self, unit: Unit, direction: Any, start: int) -> None:
        own = settings(fields=[each[0] for each in OWN.values()], totals={"n": "sum", "x": "average"})
        self.state = PlanState(unit=unit, direction=direction, anchor=start, settings=own)
        self.rows: list[tuple[Change, Step]] = []
        self.ran: dict[uuid.UUID, str] = {}  # the plan's direction before each change

    def _keep(
        self, tried: PlanState, found: Difference, id: uuid.UUID, by: str, kind: str, undoes: Any, **more: Any
    ) -> None:
        missed = more.pop("missed", {})
        kept: Any = json.loads(json.dumps([found.before, found.after, pack(missed)]))
        self.ran[id] = self.state.direction
        seated = frozenset(str(id) for id in found.seated)
        more |= {"undoes": undoes, "redo": kind == "redo", "missed": unpack(kept[2])}
        change = Change(id, by, kept[0], kept[1], seated, **more)
        self.rows.append((change, Step(id, kind, undoes, kept[0] == {"tasks": {}, "links": {}})))
        self.state = tried

    def edit(self, by: str, planner: Planner, count: int) -> bool:
        return self.changes(by, planner, [planner.operation(self.state) for _ in range(count)])

    def changes(self, by: str, planner: Planner, operations: list[dict[str, Any]]) -> bool:
        tried = deepcopy(self.state)
        was = snapshot(tried)
        try:
            applied = apply(tried, ChangeIn.model_validate({"id": planner.id(), "operations": operations}).operations)
            recalculate(tried, applied)
        except ValidationFailed:
            return False
        self._keep(tried, compare(tried, was, applied.moved), uuid.uuid4(), by, "edit", None)
        return True

    def touch(self, by: str, planner: Planner) -> bool:
        """Delete a task, put a new one into it, or give it other values; whether that worked."""
        if not self.state.tasks:
            return False
        pick = planner.random.choice
        task, kind = pick(list(self.state.tasks.values())), pick(["task.delete", "task.add", "task.change"])
        said: dict[str, Any] = {"id": str(task.id), "version": task.version}
        if kind == "task.add":
            said = {"id": planner.id(), "name": "New", "parent_id": str(task.id)}
        elif kind == "task.change":
            said |= {"fields": planner.own(self.state)}
            if not task.group and pick([True, False]):
                said["status"] = pick(self.state.settings.statuses).key
        return self.changes(by, planner, [{"op": kind, **said}])

    def put(self, by: str, planner: Planner, theirs: set[str]) -> bool:
        """Put a new task into another, delete one of their own, or give a task a value that none ever had."""
        pick = planner.random.choice
        tasks = list(self.state.tasks.values())
        kind, task = pick(["add", "add", "delete", "change", "change"]), pick(tasks)
        if kind == "add":
            theirs.add(id := planner.id())
            return self.changes(by, planner, [{"op": "task.add", "id": id, "name": "New", "parent_id": str(task.id)}])
        if kind == "delete" and (own := [task for task in tasks if str(task.id) in theirs]):
            said = pick([{"op": "task.delete", "id": str(task.id), "version": task.version} for task in own])
            return self.changes(by, planner, [said])
        value = 100 + len(self.rows)
        values = [{"fields": {"t": str(value)}}]
        if not task.group:
            values += [{"fields": {"n": value}}, {"duration": value * planner.step}]
        operation = {"op": "task.change", "id": str(task.id), "version": task.version, **pick(values)}
        return self.changes(by, planner, [operation])

    def settle(self, by: str, data: dict[str, Any]) -> bool:
        """Change the plan's settings; whether they are others now."""
        tried = deepcopy(self.state)
        was, said, types = snapshot(tried), SettingsPatch.model_validate(data), FieldTypes()
        new = resolve(tried.settings, said, {})
        if new == tried.settings:
            return False
        Refit(tried, new, types).put(said.replace_statuses)
        recalculate(tried, Applied())
        found = compare(tried, was, set())
        self._keep(tried, found, uuid.uuid4(), by, "edit", None, instead=said.replace_statuses)
        return True

    def anything(self, by: str, planner: Planner, counts: list[int]) -> bool:
        """An edit or, now and then, other settings."""
        if planner.random.random() < 0.12:
            return self.settle(by, planner.settles(self.state))
        return self.edit(by, planner, planner.random.choice(counts))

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

    def _later(self, state: PlanState, at: int, by: str) -> Later:
        """What happened after the change `at`."""
        change, since = self.rows[at][0], self.rows[at + 1 :]

        def back_to(id: uuid.UUID | None) -> list[Change]:
            first = 0 if id is None else next(n for n, row in enumerate(self.rows) if row[0].id == id)
            return [each for each, _ in reversed(self.rows[first:at])]

        def since_then(id: uuid.UUID) -> Later:
            return self._later(state, next(n for n, row in enumerate(self.rows) if row[0].id == id), "")

        pairs = [(step.id, step.undoes_id) for _, step in since]
        known = next((each.missed for each, _ in self.rows if each.id == change.undoes), None)
        later = Later(state, by, pairs, change, back_to, since_then, known)
        for each, _ in reversed(since):
            later.add(each)
        return later

    def back(self, by: str, kind: Any) -> Change | None:
        """An undo or a redo: the change it took back. Raises what refuses it, and leaves the plan then."""
        at = self.next(by, kind)
        if at is None:
            return None
        tried = deepcopy(self.state)
        was = snapshot(tried)
        change, later = self.rows[at][0], self._later(tried, at, by)
        moved = take_back(tried, change, later, version=len(self.rows) + 1)
        recalculate(tried, Applied())
        self._keep(tried, compare(tried, was, moved), uuid.uuid4(), by, kind, change.id, missed=later.missed)
        return change


def _whole(state: PlanState) -> Any:
    """Everything that is stored of a plan, but for the numbers that only count: versions, and positions, whose order
    `walk` gives."""
    tasks = [(*(row := task.row())[:2], *row[3:18], *row[19:], task.group) for task in state.walk()]
    links = {link.id: (link.values(), link.broken) for link in state.links.values()}
    more = {period.id: period.values() for period in state.periods.values()}, state.settings.stored(), state.totals
    groups = [task.totals for task in state.walk()]
    return tasks, links, *more, groups, (state.direction, state.anchor, state.start, state.finish, state.progress)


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
            if book.anything("pia", planner, [1, 1, 2, 4]) and not book.rows[-1][1].empty:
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


_STATUS = ("status", "progress")
"""They go together."""


class Flat(dict[str, Any]):
    """Values with those of the own fields beside the others; None for a field without one."""

    def __init__(self, values: dict[str, Any]) -> None:
        own = {f"field:{key}": value for key, value in values.get("fields", {}).items()}
        super().__init__({name: value for name, value in values.items() if name != "fields"} | own)

    def __missing__(self, name: str) -> Any:
        assert name.startswith("field:"), name
        return None


def _names(old: Flat, new: Flat) -> list[str]:
    return list({**old, **new})


def _values(state: PlanState) -> dict[str, dict[str, Any]]:
    """Every value people set, by the task's, link's or period's id."""
    tasks: list[Task] = list(state.tasks.values())
    found: dict[str, dict[str, Any]] = {str(t.id): Flat(values_of(t.row(), group=t.group)) for t in tasks}
    found |= {str(link.id): link.values() for link in state.links.values()}
    found |= {str(period.id): period.values() for period in state.periods.values()}
    found["settings"] = state.settings.stored()
    return found | {"plan": {"direction": state.direction, "anchor": state.anchor}}


def _assert_back(
    change: Change, before: Any, after: Any, state: PlanState, ran: str, seed: int, theirs: Any, gone: list[Change]
) -> int:
    """Every value that was still as the change left it is what it was before; how many were looked at. `ran`: the
    plan's direction before the change. `theirs`: what others set since; a status goes back with its progress or not at
    all where the plan's settings go back. `gone`: see `_gone_since`."""
    looked = 0
    for part, old in change.before.get("settings", {}).items():
        assert after["settings"][part] == old, (seed, part)
    for kind in ("tasks", "links", "periods"):
        for id, old in change.before.get(kind, {}).items():
            new = change.after[kind][id]
            if not old or not new or id not in before or id not in after:
                continue
            if kind == "tasks":
                old, new = Flat(old), Flat(new)
            every = (old, new, before[id], after[id])
            if "duration" in old and any(values["duration"] is None for values in every):
                continue  # a group's values come from its tasks
            if kind == "tasks" and "settings" not in change.before:
                old = _without(gone, id, old, new)
            for name in _names(old, new) if kind == "tasks" else old:
                if name in ("after_id", "parent_id", "start") or old[name] == new[name]:
                    continue
                pair = (id, "status") in theirs or (id, "progress") in theirs
                # Somebody may also have taken back what gave it the status that the change found.
                pair = pair or any(before[id][each] != new[each] for each in _STATUS if each in new)
                if "settings" in change.before and name in _STATUS and pair:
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


def _gone_since(book: Book, at: int) -> list[Change]:
    """The changes of the settings from before the change `at` that stood when it was made and were taken back after it,
    the newest first."""
    by = {step.undoes_id: step.id for _, step in book.rows[at + 1 :] if step.undoes_id is not None}
    found: list[Change] = []
    for change, step in reversed(book.rows[:at]):
        id, times = step.id, 0
        while id in by:
            id, times = by[id], times + 1
        if times % 2 and "settings" in change.before:
            found.append(change)
    return found


def _without(gone: list[Change], id: str, old: Flat, new: Flat) -> Flat:
    """What a change took of a task, `old`, as it would have been without the settings that are `gone`: its status with
    its progress, and each own field."""
    found = Flat(old)
    for names in (_STATUS, *((name,) for name in _names(old, new) if name.startswith("field:"))):
        if all(old[name] == new[name] for name in names):
            continue
        for change in gone:
            was, now = (side["tasks"].get(id) for side in (change.before, change.after))
            if was and now and all(Flat(now)[name] == found[name] for name in names):
                found.update({name: Flat(was)[name] for name in names})
    return found


def _other_edge(state: PlanState, values: Any, bound: int | None) -> int | None:
    if bound is None:
        return None
    by = int(state.unit == "day") if values["milestone"] else values["duration"]
    first, last = edges(state.unit)
    return min(max(bound + (by if state.direction == "backward" else -by), first), last)


def _keeps_its_start(values: dict[str, Any]) -> bool:
    return bool(values["fixed"] or values["progress"] or values["unscheduled"])


def _set_since(book: Book, at: int, by: str) -> tuple[dict[tuple[str, str], Any], set[str], set[tuple[str, str]]]:
    """What `by` set after the change `at` and didn't take back, by id and name, with its last value: read from the
    history in the plainest way, not as the code under test does. And the tasks that `by` changed themselves, not only
    by other settings, and which of the values these did."""
    found: dict[tuple[str, str], Any] = {}
    touched: set[str] = set()
    of_settings: set[tuple[str, str]] = set()
    rows = book.rows[at + 1 :]
    undone = {step.undoes_id for _, step in rows}
    for change, step in rows:
        if change.user_id != by or step.id in undone or step.kind != "edit":
            continue
        turned = "plan" in change.after and change.after["plan"]["direction"] != change.before["plan"]["direction"]
        for kind in ("tasks", "links", "periods"):
            for id, new in change.after.get(kind, {}).items():
                old = change.before[kind][id]
                if kind == "tasks":
                    old, new = old and Flat(old), new and Flat(new)
                names = _names(old or Flat({}), new) if new and kind == "tasks" else new or ()
                changed = [name for name in names if old is None or old[name] != new[name]]
                if "settings" not in change.after and not (turned and {*changed} <= {"bound", "after_id"}):
                    touched.add(id)
                if old and new and "duration" in old and (old["duration"] is None) != (new["duration"] is None):
                    kept = ("name", "note", "color", "parked", "deadline", "field:t", "field:s")
                    changed = [name for name in changed if name in kept]
                if turned and old and new and None not in (old.get("bound"), new.get("bound")):
                    changed = [name for name in changed if name != "bound"]  # the same date, as the bar's other edge
                # A start of None says that the calculation finds it: a task that is started again has one.
                changed = [name for name in changed if name != "after_id" and not (name == "start" and not new[name])]
                found |= {(id, name): new[name] for name in changed}
                these = {(id, name) for name in changed}
                of_settings = of_settings | these if "settings" in change.after else of_settings - these
        if "plan" in change.after:
            found |= {("plan", name): value for name, value in change.after["plan"].items()}
        if "settings" in change.after:
            found |= {("settings", name): value for name, value in change.after["settings"].items()}
    return found, touched, of_settings


@DIRECTIONS
@UNITS
def test_an_undo_beside_anothers_changes_keeps_them_or_is_refused(unit: Unit, direction: Any) -> None:
    start, went = _start(unit), Counter[str]()
    for seed in (*range(SEEDS), *BESIDE):
        planner, book = Planner(seed, unit, start), Book(unit, direction, start)
        for _ in range(14):
            book.edit("pia", planner, 1)
        book.rows.clear()
        for _ in range(30):
            by, other = planner.random.choice([("pia", "mona"), ("mona", "pia")])
            kind = planner.random.choice(["edit", "edit", "edit", "undo", "undo", "redo"])
            if kind == "edit":
                while not book.anything(by, planner, [1, 2]):
                    pass
                continue
            at, before, whole = book.next(by, kind), _values(book.state), _whole(book.state)
            if at is None:
                continue
            theirs, touched, of_settings = _set_since(book, at, other)
            own = any(change.user_id == by and change.skipped for change, _ in book.rows[at + 1 :])
            anybody = own or any(change.user_id == other for change, _ in book.rows[at + 1 :])
            turned_from, gone = book.ran[book.rows[at][0].id], _gone_since(book, at)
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
                    if id not in after and id not in touched:
                        continue  # a task that only had its status changed with the settings, say
                    assert id in after, (seed, id, name)
                    if (id, name) in of_settings and after[id].get("duration", 1) is None and after[id][name] is None:
                        continue  # it's a group again, which has none; once it's a task again, they give it that again
                    assert after[id][name] == value, (seed, id, name)
                    if name == "bound" and value is not None and not _keeps_its_start(before[id]):
                        assert not _keeps_its_start(after[id]), (seed, id)  # their date would count for nothing
            for kind_of in ("tasks", "links", "periods"):
                for id, old in change.before.get(kind_of, {}).items():
                    if "settings" not in change.before or id in before:
                        assert (id in after) is (old is not None), (seed, id)
            went["back"] += _assert_back(change, before, after, book.state, turned_from, seed, theirs, gone)
            went["settings"] += "settings" in change.before
            went["beside" if theirs else "alone"] += 1
    assert min(went["beside"], went["overtaken"], went["alone"]) > SEEDS < 10 * went["settings"], went


class Both:
    """Two people's changes of a plan: which of them stand, and what the plan was like when just these stood."""

    def __init__(self, book: Book) -> None:
        self.book = book
        self.went = Counter[str]()
        self.standing: dict[str, tuple[uuid.UUID, ...]] = {"edda": (), "mona": ()}
        self._stuck = set[Any]()
        self._edits = Counter[str]()
        self._sets: dict[uuid.UUID, set[str]] = {}  # the fields that an edit is about, and whether the statuses
        self._after: dict[uuid.UUID, tuple[uuid.UUID, ...]] = {}  # the settings it was made under, or made again
        self._about: dict[uuid.UUID, uuid.UUID] = {}  # of an undo or a redo, the edit
        self._seen: dict[Any, Any] = {((), (), frozenset[Any]()): _whole(book.state)}

    def edited(self, by: str) -> None:
        change, step = self.book.rows[-1]
        if not step.empty:
            self.standing[by] = (*self.standing[by], change.id)
            self._edits[by] += 1
            self._sets[change.id], self._after[change.id] = _sets(change), self.standing["mona"]

    def back(self, by: str, kind: str) -> bool:
        try:
            change = self.book.back(by, kind)
        except Overtaken:
            self.went["refused"] += 1
            return False
        if change is None:
            return False
        edit = self._about[self.book.rows[-1][0].id] = self._about.get(change.id, change.id)
        left = tuple(each for each in self.standing[by] if each != edit)
        self.standing[by] = left if len(left) < len(self.standing[by]) else (*left, edit)
        self.went[kind] += 1
        self._after[edit] = self.standing["mona"]
        return True

    def let_through(self, seed: int) -> bool:
        """One needs a status, say, whose arrival the other has taken back already: that one makes it again. Only where
        they have changed something else since, it isn't there to be made again."""
        self.went["stuck"] += 1
        if (standing := tuple(self.standing.values())) in self._stuck:
            return False  # one helps the other, who is in the way then
        self._stuck.add(standing)
        gone = False
        for by, other in [pair for pair in (("edda", "mona"), ("mona", "edda")) if self.standing[pair[0]]]:
            while self.back(other, "redo"):
                self.check(seed)
                if self.back(by, "undo"):
                    return True
            gone |= len(self.standing[other]) < self._edits[other]
        assert gone, seed
        return False

    def check(self, seed: int) -> None:
        now = _whole(self.book.state)
        assert self._seen.setdefault((*self.standing.values(), self._before()), now) == now, seed

    def _before(self) -> frozenset[Any]:
        """A field that was given another type and then its old one has lost what was in it, but not what somebody put
        into it after that, or made again after it. The same with an option and a status. So where there are several
        such settings, it's also about which of them a value came after."""
        found = set[Any]()
        for edit in self.standing["edda"]:
            for each in self._sets[edit]:
                settings = [other for other in self.standing["mona"] if each in self._sets[other]]
                if len(settings) > 1:
                    found |= {(edit, each, other) for other in settings if other in self._after[edit]}
        return frozenset(found)


def _sets(change: Change) -> set[str]:
    if "settings" in change.before:
        was, now = (change.before["settings"], change.after["settings"])
        fields = [{each["key"]: each for each in side.get("fields", ())} for side in (was, now)]
        return {key for key in {*fields[0], *fields[1]} if fields[0].get(key) != fields[1].get(key)} | (
            {"status"} if "statuses" in was else set()
        )
    found = set[str]()
    for id, old in change.before["tasks"].items():
        if old and (new := change.after["tasks"][id]):
            fields = old["fields"], new["fields"]
            found |= {key for key in {*fields[0], *fields[1]} if fields[0].get(key) != fields[1].get(key)}
            found |= {"status"} if old["status"] != new["status"] else set()
    return found


@DIRECTIONS
@UNITS
def test_deletions_and_settings_taken_back_in_any_order_lose_nothing(unit: Unit, direction: Any) -> None:
    """One person deletes tasks, puts others into them and gives them values, the other changes the plan's settings, and
    each takes that back and makes it again as they like. With the same of their changes standing the plan is always
    the same."""
    start, went = _start(unit), Counter[str]()
    for seed in range(SEEDS):
        planner, book = Planner(seed, unit, start), Book(unit, direction, start)
        for _ in range(20):
            book.edit("pia", planner, 1)
        book.rows.clear()
        both = Both(book)
        for _ in range(30):
            by, kind = planner.random.choice(["edda", "mona"]), planner.random.choice(["edit", "undo", "redo"])
            if kind != "edit":
                both.back(by, kind)
            elif book.touch(by, planner) if by == "edda" else book.settle(by, planner.settles(book.state)):
                both.edited(by)
            both.check(seed)
        while both.standing["edda"] or both.standing["mona"]:
            undone = any(both.back(by, "undo") for by in planner.random.sample(["edda", "mona"], 2))
            if not undone and not both.let_through(seed):
                break
            both.check(seed)
        went += both.went
    assert min(went["undo"], went["redo"]) > SEEDS > 5 * went["stuck"], went


@DIRECTIONS
@UNITS
def test_once_everybody_took_back_everything_each_task_is_as_it_was(unit: Unit, direction: Any) -> None:
    """Three people put tasks into the same ones, take them out, give them values and change the settings, and take it
    all back in any order. In every fourth session they turn the plan too."""
    start, went, people = _start(unit), Counter[str](), ["edda", "mona", "pia"]
    for seed in (*range(SEEDS), *EVERYBODY):
        planner, book = Planner(seed, unit, start), Book(unit, direction, start)
        while len(book.state.tasks) < 3:
            book.edit("pia", planner, 1)
        book.rows.clear()
        before, theirs = _whole(book.state), {by: set[str]() for by in people}

        def back(by: str, kind: str, book: Book = book) -> bool:
            try:
                return book.back(by, kind) is not None
            except (Overtaken, ValidationFailed):
                went["refused"] += 1
                return False

        for _ in range(20):
            by, kind = planner.random.choice(people), planner.random.choice(["edit", "edit", "undo", "redo"])
            if kind != "edit":
                back(by, kind)
            elif seed % 4 == 2 and planner.random.random() < 0.15:
                to = "backward" if book.state.direction == "forward" else "forward"
                book.changes(by, planner, [{"op": "plan.change", "direction": to}])
            elif planner.random.random() < 0.15:
                book.settle(by, planner.settles(book.state))
            else:
                book.put(by, planner, theirs[by])
        while any(back(by, "undo") for by in planner.random.sample(people, 3)):
            pass
        after, known = _whole(book.state), {row[0] for row in before[0]}
        if any(book.next(by, "undo") is not None for by in people):
            went["stuck"] += 1
        elif (
            after[3] != before[3]
            or {row[0] for row in after[0]} != known
            or any(step.empty and step.undoes_id for _, step in book.rows)
        ):
            # What somebody else has changed back already has nothing to go back, and is there again with their undo.
            went["as somebody left it"] += 1
        else:
            assert after == before, seed
            went["back"] += 1
    assert went["back"] > SEEDS * 0.8 and went["refused"] > SEEDS and went["stuck"] < SEEDS * 0.05, went


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_the_routes_give_the_plan_before_too(db: Database, seed: int) -> None:
    with place_at(db, hooks=GanttHooks()) as place:
        gantt = activate_gantt(place)
        unit: Unit = "time" if seed == 2 else "day"
        way = {"direction": "backward", "end": "2027-03-01"} if seed == 3 else {}
        start = {} if way else {"start": "2027-03-01" if unit == "day" else "2027-03-01T08:00:00Z"}
        plan = Chart(gantt, gantt.plan(unit=unit, **start, **way)["id"])
        planner, book = Planner(seed, unit, _start(unit)), Book(unit, way.get("direction", "forward"), _start(unit))
        plan.settle(**book.state.settings.stored())

        def stored() -> Any:
            whole = plan.read()
            tasks = [{k: v for k, v in t.items() if k not in ("position", "version")} for t in whole["tasks"]]
            keys = ("direction", "anchor", "start", "end", "progress", "periods", "settings", "totals")
            return tasks, whole["links"], [whole[key] for key in keys]

        stood = [stored()]
        path, headers = f"/v1{PLANS}/{plan.id}", {"X-User": "pia"}
        while len(stood) < 16:
            if len(stood) % 4 == 3:
                data = planner.settles(book.state)
                if book.settle("pia", data):
                    plan.settle(**data)
                    stood.append(stored())
                continue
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
