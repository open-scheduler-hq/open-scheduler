"""The format of Gantt plan templates (M12 spec §4.5), without a database: a plan as distances from its start, a new
plan from them, what can't be read, and the templates that come with the product."""

import json
import random
import uuid
from collections import Counter
from collections.abc import Iterator
from copy import deepcopy
from itertools import pairwise
from typing import Any, get_args

import pytest

from open_scheduler.engine.network import Circle, LinkType
from open_scheduler.errors import ValidationFailed
from open_scheduler_products.gantt.apply import check_whole
from open_scheduler_products.gantt.calculate import calculate
from open_scheduler_products.gantt.refit import first_status
from open_scheduler_products.gantt.settings import new_settings
from open_scheduler_products.gantt.state import Link, PlanState, Task
from open_scheduler_products.gantt.templates import (
    BUILT_IN,
    HERE,
    TemplateView,
    build,
    built_in,
    days_of,
    document_of,
    read,
)
from open_scheduler_products.gantt.units import Unit, number_of
from open_scheduler_products.texts import MESSAGES

from .gantt_chart import field, settings, status
from .test_gantt_undo_random import DIRECTIONS, UNITS, Book, Planner
from .test_gantt_views import EMPTY
from .test_text_parity import INFORMAL

DAY = number_of("day", "2027-03-01", path=())
LATER = number_of("day", "2028-02-27", path=())  # a leap year's
# The clocks change in between, in Berlin and in New York.
MORNING = number_of("time", "2027-03-26T07:00:00Z", path=())
SUMMER = number_of("time", "2027-11-06T06:00:00Z", path=())


def _said(**more: Any) -> dict[str, Any]:
    """A template of two tasks in a group and a milestone, one after the other."""
    tasks = [
        {"ref": "phase", "name": "Shell"},
        {"ref": "dig", "parent": "phase", "name": "Dig", "duration": 3},
        {"ref": "pour", "parent": "phase", "name": "Pour", "duration": 2, "offset": 5},
        {"ref": "done", "name": "Shell done", "milestone": True},
    ]
    links = [{"source": "dig", "target": "pour"}, {"source": "phase", "target": "done", "lag": 1}]
    return {"format": 1, "unit": "day", "tasks": tasks, "links": links, **more}


def _faults(said: Any, anchor: int = DAY) -> list[tuple[str, str, Any]]:
    """Of a template that is refused, the faults: the code without its prefix, where it is and why."""
    with pytest.raises(ValidationFailed) as refused:
        template = read(said)
        build(template, direction=template.document.direction, anchor=anchor)
    assert all(issue.path == ("template",) for issue in refused.value.issues)
    return [
        (i.code.removeprefix("products.gantt_"), str(i.params.get("where", "")), i.params.get("reason"))
        for i in refused.value.issues
    ]


def _shown(state: PlanState) -> Any:
    """All of a plan as distances from where it runs, its tasks by their place in the table."""
    place = {id: n for n, id in enumerate(task.id for task in state.walk())}

    def at(number: int | None) -> int | None:
        return None if number is None else number - state.anchor

    tasks = [
        (
            place[task.parent.id] if task.parent is not None else None,
            *(task.name, task.note, task.milestone, task.milestone_at, task.duration, task.group),
            *(task.fixed, task.unscheduled, task.parked, task.status, task.progress, task.color, task.fields),
            *(at(task.bound), at(task.deadline), at(task.start), at(task.finish)),
            *(task.slack, task.critical, task.held_by, task.totals),
        )
        for task in state.walk()
    ]
    links = sorted((place[x.source.id], place[x.target.id], x.type, x.lag, x.broken) for x in state.links.values())
    periods = sorted((p.name, p.color, at(p.start), at(p.finish)) for p in state.periods.values())
    return tasks, links, periods, at(state.start), at(state.finish), state.totals, state.settings.stored()


def _renewed(state: PlanState) -> PlanState:
    """The same plan with nothing done yet."""
    fresh = deepcopy(state)
    for task in fresh.tasks.values():
        if not task.group:
            task.progress, task.status = 0, first_status(fresh.settings.statuses, "todo")
        task.version, task.note = 1, ""
    calculate(fresh)
    return fresh


def _again(state: PlanState, anchor: int, *, direction: Any = None, with_notes: bool = False) -> PlanState:
    """A new plan from the plan's template, which was written down as JSON in between."""
    document = json.loads(json.dumps(document_of(state, with_notes=with_notes).stored()))
    return build(read(document), direction=direction or state.direction, anchor=anchor)


# --- from a template to a plan ----------------------------------------------------------------------------------------


def test_a_template_becomes_a_plan() -> None:
    plan = build(read(_said()), direction="forward", anchor=DAY)
    shell, dig, pour, done = plan.walk()
    assert [(t.name, t.start and t.start - DAY, t.finish and t.finish - DAY) for t in plan.walk()] == [
        ("Shell", 0, 7),
        ("Dig", 0, 3),
        ("Pour", 5, 7),
        ("Shell done", 7, 8),
    ]
    assert (shell.status, dig.status, done.status) == (None, "todo", "todo")
    assert (dig.bound, pour.bound, done.milestone, pour.held_by) == (None, DAY + 5, True, "own_date")
    assert plan.settings == new_settings("en") and days_of(plan) == 8
    assert read(_said(), "de").settings == new_settings("de")


def test_two_plans_of_one_template_have_nothing_in_common() -> None:
    template = read(_said(settings={"fields": [field("x")]}))
    one, two = (build(template, direction="forward", anchor=DAY) for _ in range(2))
    assert not one.tasks.keys() & two.tasks.keys() and not one.links.keys() & two.links.keys()
    next(iter(one.tasks.values())).fields["x"] = "a"
    assert all(task.fields == {} for task in two.tasks.values())


def test_a_forward_template_gives_a_plan_that_ends_on_a_day() -> None:
    plan = build(read(_said()), direction="backward", anchor=DAY)
    assert (plan.direction, plan.anchor, plan.finish) == ("backward", DAY, DAY)
    starts = {task.name: task.start for task in plan.tasks.values()}
    assert starts["Shell done"] == DAY - 1  # on the last day
    assert starts["Pour"] == DAY - 3  # not after where its bar was: the template's start is 8 days before the end


def test_an_own_date_stays_in_its_place_when_the_plan_is_turned() -> None:
    """A forward plan's template that ends on a day: what has a date in its middle has it as far from the start."""
    tasks = [
        {"ref": "dig", "name": "Dig", "duration": 20},
        {"ref": "order", "name": "Order", "duration": 2, "offset": 4, "deadline": 9},
        {"ref": "visit", "name": "Visit", "duration": 1, "fixed": True, "offset": 6, "stands": 6},
    ]
    said = {"format": 1, "unit": "day", "tasks": tasks}
    said |= {"periods": [{"name": "Frost", "color": "#112233", "start": 3, "end": 5}]}
    end = number_of("day", "2027-06-30", path=())
    plan = build(read(said), direction="backward", anchor=end)
    start = end - 20
    found = {task.name: (task.start, task.bound, task.deadline) for task in plan.tasks.values()}
    assert found == {
        "Dig": (start, None, None),
        "Order": (start + 4, start + 6, start + 9),  # a backward plan's own date is where the bar ends at the latest
        "Visit": (start + 6, start + 7, None),
    }
    (frost,) = plan.periods.values()
    assert (frost.start, frost.finish) == (start + 3, start + 5)


def test_a_backward_template_keeps_its_end() -> None:
    there = PlanState("day", "backward", DAY)
    for name, duration, bound in (("Early", 2, DAY - 10), ("Late", 3, None)):
        task = Task(uuid.uuid4(), name, duration=duration, bound=bound, status="todo")
        there.top.append(task)
        there.tasks[task.id] = task
    calculate(there)
    document = document_of(there)
    assert (document.direction, document.length) == ("backward", 12)
    assert [task.offset for task in document.tasks] == [0, None]
    plan = build(read(document.stored()), direction="backward", anchor=LATER)
    assert [task.start for task in plan.walk()] == [LATER - 12, LATER - 3]
    turned = build(read(document.stored()), direction="forward", anchor=LATER)  # from the template's start
    assert [task.start for task in turned.walk()] == [LATER, LATER]


# --- and back: every distance is the same -----------------------------------------------------------------------------


def random_plan(seed: int, unit: Unit, direction: Any) -> PlanState:
    """Every second one made by changes, as people make them, the others with many links among many tasks."""
    start = DAY if unit == "day" else MORNING
    if seed % 2:
        return _woven(random.Random(seed), unit, direction, start)
    planner, book = Planner(seed, unit, start), Book(unit, direction, start)
    for _ in range(25):
        book.anything("pia", planner, [1, 1, 2, 4])
    return book.state


def _woven(rng: random.Random, unit: Unit, direction: Any, anchor: int) -> PlanState:
    plan = PlanState(unit, direction, anchor)
    step = 1 if unit == "day" else 15
    near, ways = (lambda: anchor + step * rng.randint(-15, 15)), get_args(LinkType)
    for n in range(rng.randint(3, 20)):
        groups = [task for task in plan.tasks.values() if task.name.startswith("G")]
        parent = rng.choice([None, *groups])
        if rng.random() < 0.2:
            task = Task(uuid.uuid4(), f"G{n}", parent=parent, duration=step, status="todo")
        else:
            gate = rng.random() < 0.2
            task = Task(uuid.uuid4(), f"T{n}", parent=parent, milestone=gate, status="todo")
            task.duration = 0 if gate else step * rng.randint(1, 8)
            task.milestone_at = rng.choice(["start", "end"])
            task.bound = near() if rng.random() < 0.4 else None
            task.unscheduled = rng.random() < 0.05
            task.fixed = rng.random() < 0.1
            task.progress = rng.choice([30, 100]) if rng.random() < 0.15 else 0
            if task.pinned and not task.unscheduled:
                plan.stand(task, near())
            if task.unscheduled:
                task.bound = None
        task.parked = rng.random() < 0.05
        task.deadline = near() if rng.random() < 0.1 else None
        plan.tasks[task.id] = task
        plan.siblings(parent).append(task)
        if parent is not None and not parent.group:
            parent.status = None
    for task in plan.tasks.values():
        if task.group:
            task.status = None
    for _ in range(rng.randint(0, 2 * len(plan.tasks))):
        source, target = rng.sample(list(plan.tasks.values()), 2)
        if any(link.source is source and link.target is target for link in plan.links.values()):
            continue
        link = Link(uuid.uuid4(), source, target, rng.choice(ways), step * rng.choice([0, 0, 0, -1, 1, 3]))
        plan.add_link(link)
        try:
            check_whole(plan)
            calculate(plan)
        except (Circle, ValidationFailed):
            plan.drop_link(link)
    calculate(plan)
    return plan


KINDS = ("fixed", "parked", "unscheduled", "milestone", "group")


@DIRECTIONS
@UNITS
def test_a_plans_template_gives_the_same_plan_at_another_time(unit: Unit, direction: Any) -> None:
    kinds = Counter[str]()
    for seed in range(120):
        plan = _renewed(random_plan(seed, unit, direction))
        new = _again(plan, LATER if unit == "day" else SUMMER)
        assert _shown(new) == _shown(plan), seed
        for task in new.tasks.values():
            kinds.update(name for name in KINDS if getattr(task, name))
            kinds.update(["own date"] * (task.bound is not None) + [task.held_by or ""])
        kinds.update(periods=len(new.periods), broken=sum(link.broken for link in new.links.values()))
    assert all(kinds[kind] > 20 for kind in (*KINDS, "own date", "link", "plan", "own_date", "periods", "broken")), (
        kinds
    )


def ahead(plan: PlanState, task: Task) -> bool:
    """Whether it stands before the plan's start or, in a backward one, after its end, where only a start that's kept
    can be. `fixed` ones keep it in a template too."""
    assert task.start is not None and task.finish is not None
    outside = task.start < plan.anchor if plan.direction == "forward" else task.finish > plan.anchor
    return outside and not task.fixed


@DIRECTIONS
@UNITS
def test_what_was_done_leaves_every_bar_where_it_is(unit: Unit, direction: Any) -> None:
    """Started and finished tasks keep their start in the plan whatever their links ask; those of the template don't.
    So where no link and no edge of the plan is overrun, every bar of the new plan is where the old one's is."""
    looked = pinned = 0
    for seed in range(400):
        plan = random_plan(seed, unit, direction)
        leaves = [task for task in plan.tasks.values() if not task.group and task.finish is not None]
        if any(link.broken for link in plan.links.values()) or any(ahead(plan, task) for task in leaves):
            continue
        new = _again(plan, LATER if unit == "day" else SUMMER)
        was = [(t.start and t.start - plan.anchor, t.finish and t.finish - plan.anchor) for t in plan.walk()]
        now = [(t.start and t.start - new.anchor, t.finish and t.finish - new.anchor) for t in new.walk()]
        gone = [n for n, t in enumerate(plan.walk()) if t.finish is None]  # no dates: a parked one may keep its start
        assert [d for n, d in enumerate(now) if n not in gone] == [d for n, d in enumerate(was) if n not in gone], seed
        first = first_status(new.settings.statuses, "todo")
        assert all(task.group or (task.progress, task.status) == (0, first) for task in new.tasks.values())
        looked, pinned = looked + 1, pinned + sum(task.progress > 0 and not task.fixed for task in leaves)
    assert looked > 40 and pinned > 40, (looked, pinned)


def _line(*tasks: tuple[str, int, dict[str, Any]], anchor: int = DAY) -> PlanState:
    """Tasks that each wait for the one before."""
    said = [{"ref": name, "name": name, "duration": duration} for name, duration, _ in tasks]
    links = [{"source": a[0], "target": b[0]} for a, b in pairwise(tasks)]
    plan = build(read({"format": 1, "unit": "day", "tasks": said, "links": links}), direction="forward", anchor=anchor)
    for task, (_, _, more) in zip(plan.walk(), tasks, strict=True):
        for name, value in more.items():
            setattr(task, name, value)
    calculate(plan)
    return plan


def test_a_finished_plan_gives_a_template_held_by_its_links() -> None:
    """Else each of its tasks would stay where it is when the first one moves."""
    done = {"progress": 100, "status": "done"}
    plan = _line(("Dig", 3, done), ("Pour", 2, done), ("Build", 9, {**done, "start": DAY + 7}))
    assert [(t.offset, t.fixed) for t in document_of(plan).tasks] == [(None, False), (None, False), (7, False)]


def test_an_own_date_that_a_started_task_had_goes_where_it_would_move_it() -> None:
    plan = _line(("Dig", 3, {}), ("Pour", 2, {"progress": 10, "start": DAY + 3, "bound": DAY + 9}))
    assert document_of(plan).tasks[1].offset is None
    plan = _line(("Dig", 3, {}), ("Pour", 2, {"progress": 10, "start": DAY + 3, "bound": DAY + 1}))
    assert document_of(plan).tasks[1].offset == 1


def test_a_fixed_task_keeps_its_start_and_its_own_date() -> None:
    plan = _line(("Dig", 3, {}), ("Pour", 2, {"fixed": True, "bound": DAY + 1}), ("Clean", 1, {"fixed": True}))
    said = document_of(plan).tasks
    assert [(t.fixed, t.offset, t.stands) for t in said] == [(False, None, None), (True, 1, 3), (True, None, 5)]
    new = _again(plan, LATER)
    assert _shown(new) == _shown(plan)


def test_what_a_template_leaves_out() -> None:
    plan = _line(("Dig", 3, {"note": "Mind the pipes", "progress": 40, "status": "doing", "version": 7}))
    said = document_of(plan).stored()
    assert said["tasks"] == [{"ref": "t1", "name": "Dig", "duration": 3}]
    assert document_of(plan, with_notes=True).stored()["tasks"][0]["note"] == "Mind the pipes"
    (task,) = _again(plan, LATER, with_notes=True).tasks.values()
    assert (task.note, task.progress, task.status, task.version) == ("Mind the pipes", 0, "todo", 1)


def test_an_empty_plan_is_a_template_too() -> None:
    for direction in ("forward", "backward"):
        empty = PlanState("day", direction, DAY)
        new = _again(empty, LATER)
        assert (new.direction, new.anchor, new.tasks, days_of(new)) == (direction, LATER, {}, 0)


def test_its_length_in_days() -> None:
    def span(unit: Unit, length: int) -> int:
        said = {"format": 1, "unit": unit, "tasks": [{"ref": "a", "name": "A", "duration": length}]}
        return days_of(build(read(said), direction="forward", anchor=0 if unit == "time" else DAY))

    assert [span("day", days) for days in (1, 30)] == [1, 30]
    assert [span("time", minutes) for minutes in (5, 1440, 1445, 2880)] == [1, 1, 2, 2]


# --- what can't be read -----------------------------------------------------------------------------------------------


def _tasks(*tasks: dict[str, Any], **more: Any) -> dict[str, Any]:
    return {"format": 1, "unit": "day", "tasks": list(tasks), **more}


A = {"ref": "a", "name": "A", "duration": 1}
B = {"ref": "b", "name": "B", "duration": 1}
IN = {"ref": "in", "parent": "a", "name": "In", "duration": 1}
AB = {"source": "a", "target": "b"}
GROUP = {"ref": "a", "name": "A"}


@pytest.mark.parametrize(
    ("said", "where", "reason"),
    [
        ({**_tasks(), "format": 2}, "format", "format"),
        ({"unit": "day"}, "format", "format"),
        ([], "", "format"),
        (_tasks(theme="dark"), "theme", "other"),
        ({"format": 1}, "unit", "other"),
        (_tasks(unit="week"), "unit", "other"),
        (_tasks({**A, "colour": "red"}), "tasks[0].colour", "other"),
        (_tasks(A, {**B, "duration": "3"}), "tasks[1].duration", "other"),
        (_tasks(A, {**B, "duration": 0}), "tasks[1].duration", "other"),
        (_tasks({"ref": "a", "name": "A"}), "tasks[0].duration", "other"),
        (_tasks({**A, "duration": 10**9}), "tasks[0].duration", "other"),
        (_tasks({**A, "offset": 10**9}), "tasks[0].offset", "other"),
        (_tasks({**A, "milestone": True}), "tasks[0].duration", "other"),
        (_tasks({**A, "unscheduled": True, "offset": 1}), "tasks[0].offset", "other"),
        (_tasks({**A, "unscheduled": True, "fixed": True, "stands": 1}), "tasks[0].stands", "other"),
        (_tasks({**A, "stands": 4}), "tasks[0].stands", "other"),
        (_tasks({**A, "name": ""}), "tasks[0].name", "other"),
        (_tasks({**A, "fields": {"cost": 1}}), "tasks[0].fields.cost", "other"),
        (_tasks(A, A), "tasks[1].ref: a", "twice"),
        (_tasks({**A, "parent": "x"}), "tasks[0].parent: x", "unknown"),
        (_tasks({**A, "parent": "a"}), "tasks[0].parent: a", "unknown"),
        (_tasks(IN, GROUP), "tasks[0].parent: a", "unknown"),  # a group stands before what is in it
        (_tasks(A, links=[{"source": "a", "target": "x"}]), "links[0].target: x", "unknown"),
        (_tasks(A, links=[{"source": "x", "target": "a"}]), "links[0].source: x", "unknown"),
        (_tasks(A, B, links=[{**AB, "type": "fx"}]), "links[0].type", "other"),
        (_tasks(A, B, links=[{**AB, "lag": 10**9}]), "links[0].lag", "other"),
        (_tasks(periods=[{"name": "P", "color": "#112233", "start": 3, "end": 3}]), "periods[0].end", "other"),
        (_tasks(direction="backward"), "length", "other"),
        (_tasks(length=3), "length", "other"),
        (_tasks(settings={"fields": [field("a"), field("a")]}), "settings.fields[1].key", "other"),
        (_tasks(settings={"fields": [field("a", "gone.type")]}), "settings.fields[0].type", "other"),
        (_tasks(settings={"totals": {"a": "sum"}}), "settings.totals.a", "other"),
        (_tasks(settings={"statuses": [status("a", "todo")]}), "settings.statuses", "other"),
        (_tasks(settings={"revision": 1}), "settings.revision", "other"),
        (_tasks(settings={"replace_statuses": {"a": "b"}}), "settings.replace_statuses", "other"),
        (_tasks(views=[{"name": "V", "settings": {"zoom": "minute"}}]), "views[0].settings.zoom", "other"),
        (_tasks(views=[{"name": name, "settings": {}} for name in ("V", "v")]), "views[1].name: v", "twice"),
    ],
)
def test_a_template_that_is_wrong_says_where(said: Any, where: str, reason: str) -> None:
    assert _faults(said) == [("template_broken", where, reason)]


@pytest.mark.parametrize(
    ("said", "code"),
    [
        (_tasks(A, B, links=[AB, {"source": "b", "target": "a"}]), "link_circle"),
        (_tasks(A, B, links=[AB, AB]), "link_exists"),
        (_tasks(A, links=[{"source": "a", "target": "a"}]), "link_itself"),
        (_tasks(GROUP, IN, links=[{"source": "a", "target": "in"}]), "link_ancestor"),
        (_tasks(GROUP, IN, B, links=[{**AB, "type": "ss"}]), "link_group_type"),
        (_tasks({**GROUP, "offset": 1}, IN), "of_its_tasks"),
        (_tasks({**GROUP, "milestone": True}, IN), "of_its_tasks"),
        (_tasks(A, IN), "of_its_tasks"),
        (_tasks({**GROUP, "fields": {"n": 1}}, IN, settings={"fields": [field("n", "number")]}), "of_its_tasks"),
    ],
)
def test_what_a_plan_cant_have_is_said_as_for_a_plan(said: Any, code: str) -> None:
    assert [fault[0] for fault in _faults(said)] == [code]


def test_the_names_in_a_circle_are_said() -> None:
    with pytest.raises(ValidationFailed) as refused:
        build(read(_tasks(A, B, links=[AB, {"source": "b", "target": "a"}])), direction="forward", anchor=DAY)
    assert refused.value.issues[0].params["names"] in ("A → B → A", "B → A → B")


def test_a_template_keeps_a_plans_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    def many(count: int) -> dict[str, Any]:
        return _tasks(*({"ref": f"t{n}", "name": "T", "duration": 1} for n in range(count)))

    assert len(build(read(many(5_000)), direction="forward", anchor=DAY).tasks) == 5_000
    assert _faults(many(5_001)) == [("plan_full", "", None)]
    period = {"name": "P", "color": "#112233", "start": 0, "end": 1}
    assert _faults(_tasks(periods=[period] * 201)) == [("too_many_periods", "", None)]
    view = [{"name": f"V{n}", "settings": {}} for n in range(101)]
    assert _faults(_tasks(views=view)) == [("template_broken", "views", "other")]


def test_times_go_in_steps() -> None:
    for more, where in (
        ({"duration": 7}, "duration"),
        ({"offset": 7}, "offset"),
        ({"deadline": 7}, "deadline"),
        ({"fixed": True, "stands": 7}, "stands"),
    ):
        said = {"format": 1, "unit": "time", "tasks": [{"ref": "a", "name": "A", "duration": 5, **more}]}
        assert _faults(said, MORNING) == [("template_broken", f"tasks[0].{where}", "other")]
    said = {"format": 1, "unit": "time", "tasks": [{**A, "duration": 5}, {**B, "duration": 5}]}
    assert _faults({**said, "links": [{**AB, "lag": 7}]}, MORNING) == [("template_broken", "links[0].lag", "other")]
    period = {"name": "P", "color": "#112233", "start": 0, "end": 7}
    assert _faults({**said, "periods": [period]}, MORNING) == [("template_broken", "periods[0].end", "other")]


@pytest.mark.parametrize("more", [{"duration": 9}, {"offset": 9}, {"fixed": True, "stands": 9}, {"deadline": 9}])
def test_a_plan_that_would_leave_its_years_is_refused_at_its_date(more: dict[str, Any]) -> None:
    last = number_of("day", "2199-12-30", path=())
    for direction, anchor, path in (("forward", last, ("start",)), ("backward", DAY - 50_000, ("end",))):
        with pytest.raises(ValidationFailed) as refused:
            build(read(_tasks({**A, **more})), direction=direction, anchor=anchor, path=path)  # pyright: ignore
        ((code, where, params),) = ((i.code, i.path, i.params) for i in refused.value.issues)
        assert (code, where, params["name"]) == ("products.gantt_out_of_range", path, "A")


def test_views_travel_along() -> None:
    plan = PlanState("day", "forward", DAY, settings(fields=[field("x")]))
    view = TemplateView.model_validate({"name": "By x", "settings": {**EMPTY, "groupBy": "field:x"}})
    said = document_of(plan, [view]).stored()
    assert said["views"] == [{"name": "By x", "settings": {**EMPTY, "groupBy": "field:x"}}]
    assert read(said).document.views == [view]


# --- those that come with the product ---------------------------------------------------------------------------------

LANGUAGES = pytest.mark.parametrize("language", ["en", "de"])
CONTENTS = {  # groups, and tasks with milestones
    "blank": (0, 0, 0),
    "client_project": (5, 22, 28),
    "construction": (7, 36, 44),
    "event": (4, 26, 34),
    "product_launch": (4, 22, 28),
}


def _made(id: str, language: str) -> PlanState:
    template = built_in(id, language).template
    event = template.document.unit == "time"
    return build(template, direction="forward", anchor=MORNING if event else DAY)


def test_they_are_files_of_the_package() -> None:
    assert sorted(path.name for path in HERE.iterdir()) == sorted(f"{id}.json" for id in BUILT_IN)
    assert BUILT_IN == ("blank", "client_project", "construction", "event", "product_launch")


@LANGUAGES
@pytest.mark.parametrize("id", BUILT_IN)
def test_each_calculates(id: str, language: str) -> None:
    plan = _made(id, language)
    groups, least, most = CONTENTS[id]
    leaves = [task for task in plan.tasks.values() if not task.group]
    assert len(plan.top) == groups == len(plan.tasks) - len(leaves), "one level of phases"
    assert least <= len(leaves) <= most
    assert not any(link.broken for link in plan.links.values())
    assert all(task.start is not None for task in leaves)
    if id == "blank":
        assert plan.settings == new_settings(language)
        return
    assert plan.start == plan.anchor, "its first task is on the day the plan starts"
    critical = [task for task in leaves if task.critical]
    assert 5 <= len(critical) < len(leaves)
    linked = {task.id for link in plan.links.values() for task in (link.source, link.target)}
    alone = [task.name for task in leaves if task.id not in linked]
    assert alone == [], "each waits for something, or something for it"
    backward = build(built_in(id, language).template, direction="backward", anchor=plan.anchor + 3_000)
    assert backward.finish == backward.anchor and not any(link.broken for link in backward.links.values())


@LANGUAGES
@pytest.mark.parametrize("id", BUILT_IN[1:])
def test_each_has_settings_of_its_own(id: str, language: str) -> None:
    found = built_in(id, language)
    own, document = found.template.settings, found.template.document
    assert found.name and found.description and own.fields and own.words and document.views
    fields = {each.key for each in own.fields}
    named = {key for view in document.views for key in _keys(view.settings.stored())}
    assert named and named <= {f"field:{key}" for key in fields}
    used = {key for task in document.tasks for key in task.fields}
    assert used and used <= fields
    assert document.unit == ("time" if id == "event" else "day")


def _keys(value: Any) -> Iterator[str]:
    """Every own field that a view names."""
    if isinstance(value, dict):
        for item in value.values():
            yield from _keys(item)
    elif isinstance(value, list):
        for item in value:
            yield from _keys(item)
    elif isinstance(value, str) and value.startswith("field:"):
        yield value


def _pairs(value: Any, path: str = "") -> Iterator[tuple[str, Any]]:
    """Every text a person reads in a built-in template's file."""
    if isinstance(value, dict):
        for key, item in value.items():
            if key in ("name", "label", "description", "note"):
                yield f"{path}.{key}", item
            else:
                yield from _pairs(item, f"{path}.{key}")
    elif isinstance(value, list):
        for n, item in enumerate(value):
            yield from _pairs(item, f"{path}[{n}]")


@LANGUAGES
def test_a_sum_that_is_shown_has_something_to_add(language: str) -> None:
    plan = _made("client_project", language)
    assert plan.totals["effort"] and all(group.totals["effort"] for group in plan.top)


@pytest.mark.parametrize("id", BUILT_IN)
def test_every_text_is_in_both_languages(id: str) -> None:
    document = json.loads((HERE / f"{id}.json").read_text(encoding="utf-8"))
    words = document.get("settings", {}).pop("words", {})
    texts = [*_pairs(document), *((f".words.{key}", word) for key, word in words.items())]
    assert len(texts) >= 2
    for path, text in texts:
        assert isinstance(text, dict) and text.keys() == {"en", "de"}, path
        assert all(isinstance(said, str) and said == said.strip() != "" for said in text.values()), path
        assert not INFORMAL.search(text["de"]), path
        assert "'" not in text["en"] + text["de"], path  # ’
    names = Counter(text["en"] for path, text in texts if path.startswith(".tasks"))
    assert [name for name, count in names.items() if count > 1] == [], "each task is called differently"


@LANGUAGES
def test_their_names_are_those_the_wizard_shows(language: str) -> None:
    for id in BUILT_IN:
        assert built_in(id, language).name == MESSAGES[language][f"products.gantt.template.{id}"]


@LANGUAGES
def test_an_event_runs_on_one_day_from_morning_to_night(language: str) -> None:
    plan = _made("event", language)
    assert days_of(plan) == 1
    assert plan.start is not None and plan.finish is not None
    assert 10 * 60 <= plan.finish - plan.start <= 18 * 60


def test_a_language_we_dont_have_is_english() -> None:
    assert built_in("construction", "fr") == built_in("construction", "en")


@pytest.mark.parametrize("id", BUILT_IN)
def test_its_english_words_can_stand_in_the_middle_of_a_sentence(id: str) -> None:
    """ "The copy has the plan's jobs": where a text begins with one, the page gives it its capital."""
    words = built_in(id, "en").template.settings.words.model_dump(exclude_none=True).values()
    assert [word for word in words if word != word.lower()] == []


def test_nobody_changes_a_built_in_one() -> None:
    plan = _made("construction", "en")
    for task in plan.tasks.values():
        task.fields["trade"] = "x"
    assert _shown(_made("construction", "en")) != _shown(plan)
