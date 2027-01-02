"""What each operation does to a Gantt plan in memory (M12 spec §3.5, §3.8, §4.3): a test for every row of the spec's
table and every rule about groups, milestones, parked and unscheduled tasks, in day plans and time plans, forwards and
backwards. Dates are short here: `12` is 12 March 2027."""

import random
import uuid
from collections.abc import Sequence
from datetime import date
from typing import Any

import pytest

from open_scheduler.engine.network import Circle
from open_scheduler.errors import ValidationFailed
from open_scheduler_products.gantt.apply import apply, outdated
from open_scheduler_products.gantt.calculate import calculate
from open_scheduler_products.gantt.changes import recalculate
from open_scheduler_products.gantt.explain import Applied, circle_issue, notes
from open_scheduler_products.gantt.ops import ChangeIn, IdTaken
from open_scheduler_products.gantt.state import PlanState, Task

from .gantt_chart import settings, status

MARCH = date(2027, 3, 1).toordinal() - 1  # so `MARCH + 12` is 12 March
STATUSES = (status("todo", "todo"), status("doing", "doing"), status("done", "done"), status("billed", "done"))


def day(number: int) -> str:
    return date.fromordinal(MARCH + number).isoformat()


def id_of(name: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_OID, name))


class Sheet:
    """A plan in which tasks go by their names, and are calculated after every change."""

    def __init__(self, *, backward: int | None = None, start: int = 1) -> None:
        self.state = PlanState(
            unit="day",
            direction="forward" if backward is None else "backward",
            anchor=MARCH + (start if backward is None else backward),
            settings=settings(*STATUSES),
        )

    def ops(self, *operations: dict[str, Any]) -> ChangeIn:
        named = [
            {
                key: id_of(value) if key.endswith("id") and value is not None else value
                for key, value in operation.items()
            }
            for operation in operations
        ]
        return ChangeIn.model_validate({"id": str(uuid.uuid4()), "operations": named})

    def do(self, *operations: dict[str, Any]) -> Applied:
        applied = apply(self.state, self.ops(*operations).operations)
        calculate(self.state)
        return applied

    def refused(self, *operations: dict[str, Any]) -> list[tuple[str, Sequence[str | int]]]:
        with pytest.raises(ValidationFailed) as caught:
            apply(self.state, self.ops(*operations).operations)
        return [(issue.code.removeprefix("products.gantt_"), issue.path[1:]) for issue in caught.value.issues]

    def add(self, name: str, duration: int | None = None, parent: str | None = None, **more: Any) -> None:
        length = {} if duration is None else {"duration": duration}
        self.do({"op": "task.add", "id": name, "name": name, "parent_id": parent, **length, **more})

    def link(self, source: str, target: str, type: str = "fs", lag: int = 0) -> None:
        ends = {"id": f"{source}-{target}", "source_id": source, "target_id": target}
        self.do({"op": "link.add", **ends, "type": type, "lag": lag})

    def place(self, name: str, /, **where: Any) -> Applied:
        return self.do({"op": "task.place", "id": name, "version": 1, **where})

    def change(self, name: str, /, **what: Any) -> Applied:
        return self.do({"op": "task.change", "id": name, "version": 1, **what})

    def task(self, name: str) -> Task:
        return self.state.tasks[uuid.UUID(id_of(name))]

    def at(self, name: str) -> tuple[int, int] | None:
        """The task's first and last day."""
        task = self.task(name)
        if task.start is None or task.finish is None:
            return None
        return task.start - MARCH, max(task.start, task.finish - 1) - MARCH

    def own(self, name: str) -> int | None:
        bound = self.task(name).bound
        return None if bound is None else bound - MARCH

    def tree(self) -> str:
        """`A(B C(D)) E`"""

        def said(tasks: list[Task]) -> str:
            return " ".join(f"{t.name}({said(t.children)})" if t.children else t.name for t in tasks)

        return said(self.state.top)


@pytest.fixture
def sheet() -> Sheet:
    """Dig (1 to 3 March), then Pour (4 to 5), then Build (6 to 15)."""
    made = Sheet()
    for name, duration in (("Dig", 3), ("Pour", 2), ("Build", 10)):
        made.add(name, duration)
    made.link("Dig", "Pour")
    made.link("Pour", "Build")
    assert [made.at(n) for n in ("Dig", "Pour", "Build")] == [(1, 3), (4, 5), (6, 15)]
    return made


@pytest.fixture
def back() -> Sheet:
    """The same, back from the end of 15 March: Dig 1 to 3, Pour 4 to 5, Build 6 to 15."""
    made = Sheet(backward=16)
    for name, duration in (("Dig", 3), ("Pour", 2), ("Build", 10)):
        made.add(name, duration)
    made.link("Dig", "Pour")
    made.link("Pour", "Build")
    assert [made.at(n) for n in ("Dig", "Pour", "Build")] == [(1, 3), (4, 5), (6, 15)]
    return made


# --- spec §3.5: what the planner's hand does --------------------------------------------------------------------------


def test_a_drag_sets_not_before(sheet: Sheet) -> None:
    sheet.place("Dig", start=day(4))
    assert (sheet.own("Dig"), sheet.at("Dig"), sheet.at("Pour"), sheet.at("Build")) == (4, (4, 6), (7, 8), (9, 18))


def test_a_drag_in_a_backward_plan_sets_not_after(back: Sheet) -> None:
    back.place("Build", start=day(4))
    assert (back.own("Build"), back.at("Build"), back.at("Pour"), back.at("Dig")) == (14, (4, 13), (2, 3), (-1, 1))


def test_dropped_too_early_it_goes_to_the_earliest_day_and_the_link_is_named(sheet: Sheet) -> None:
    applied = sheet.place("Pour", start=day(2))
    assert sheet.at("Pour") == (4, 5) and sheet.own("Pour") == 2
    assert [(n.code, dict(n.params)) for n in notes(sheet.state, applied)] == [
        ("products.gantt_held_by_link", {"name": "Pour", "by": "Dig"})
    ]


def test_dropped_too_late_in_a_backward_plan_the_follower_is_named(back: Sheet) -> None:
    applied = back.place("Pour", start=day(9))
    assert back.at("Pour") == (4, 5)
    assert [dict(n.params) for n in notes(back.state, applied)] == [{"name": "Pour", "by": "Build"}]


def test_dropped_before_the_plans_start_the_plan_is_named(sheet: Sheet) -> None:
    applied = sheet.place("Dig", start=day(-5))
    assert sheet.at("Dig") == (1, 3)
    assert [n.code for n in notes(sheet.state, applied)] == ["products.gantt_held_by_plan"]


def test_where_it_lands_as_dropped_nothing_is_said(sheet: Sheet) -> None:
    assert notes(sheet.state, sheet.place("Pour", start=day(9))) == []


def test_a_drag_of_a_fixed_task_sets_its_start(sheet: Sheet) -> None:
    sheet.change("Pour", fixed=True)
    sheet.place("Pour", start=day(2))
    assert (sheet.at("Pour"), sheet.own("Pour"), sheet.task("Pour").held_by) == ((2, 3), 2, "fixed")
    assert [link.broken for link in sheet.state.links.values()] == [True, False]


@pytest.mark.parametrize(("held", "free"), [({"fixed": True}, {"fixed": False}), ({"progress": 40}, {"progress": 0})])
def test_a_task_that_is_not_held_any_more_stays_where_it_was_dragged(
    sheet: Sheet, back: Sheet, held: dict[str, Any], free: dict[str, Any]
) -> None:
    sheet.add("Paint", 2, start=day(5))
    sheet.change("Paint", **held)
    sheet.place("Paint", start=day(2))
    sheet.change("Paint", **free)
    assert (sheet.at("Paint"), sheet.own("Paint"), sheet.task("Paint").held_by) == ((2, 3), 2, "own_date")
    back.change("Build", **held)
    back.place("Build", start=day(4))
    back.change("Build", **free)
    assert (back.at("Build"), back.own("Build")) == ((4, 13), 14)


def test_a_new_length_of_a_fixed_task_sets_no_own_date(sheet: Sheet) -> None:
    sheet.change("Pour", fixed=True)
    sheet.place("Pour", end=day(9))
    assert (sheet.at("Pour"), sheet.own("Pour")) == ((4, 8), None)


def test_a_task_is_not_fixed_where_it_has_no_dates(sheet: Sheet) -> None:
    both = {"op": "task.change", "id": "Dig", "version": 1, "fixed": True, "unscheduled": True}
    assert sheet.refused(both) == [("value.invalid", (0, "fixed"))]


def test_only_the_last_drop_of_a_task_is_spoken_of(sheet: Sheet) -> None:
    drop = {"op": "task.place", "id": "Pour", "version": 1}
    twice = sheet.do({**drop, "start": day(2)}, {**drop, "start": day(3)})
    assert [n.code for n in notes(sheet.state, twice)] == ["products.gantt_held_by_link"]
    assert notes(sheet.state, sheet.do({**drop, "start": day(2)}, {**drop, "start": day(9)})) == []
    assert notes(sheet.state, sheet.do({**drop, "start": day(2)}, {**drop, "start": None})) == []
    off = {"op": "task.change", "id": "Pour", "version": 1}
    gone = sheet.do({**drop, "start": day(2)}, {**off, "unscheduled": True}, {**off, "unscheduled": False})
    assert notes(sheet.state, gone) == []


def test_a_group_dragged_twice_is_spoken_of_once(sheet: Sheet) -> None:
    sheet.add("Phase")
    sheet.add("Started", 2, "Phase")
    sheet.add("Free", 2, "Phase")
    sheet.change("Started", progress=10)
    drag = {"op": "task.place", "id": "Phase", "version": 1}
    found = notes(sheet.state, sheet.do({**drag, "start": day(5)}, {**drag, "start": day(7)}))
    assert [(n.code, n.params["count"]) for n in found] == [("products.gantt_group_stayed", 1)]
    assert sheet.at("Free") == (7, 8)


@pytest.mark.parametrize(
    ("between", "own"),
    [  # the own dates of A, B, C and Out; B follows A by a link, and Out isn't in the group.
        ({"op": "task.change", "id": "A", "version": 1, "note": "x"}, [8, None, 8, None]),
        ({"op": "link.add", "id": "A-C", "source_id": "A", "target_id": "C"}, [8, None, 3, None]),
        ({"op": "link.delete", "id": "A-B"}, [8, 8, 8, None]),
        ({"op": "task.move", "id": "C", "version": 1, "parent_id": None}, [8, None, 3, None]),
        ({"op": "task.move", "id": "Out", "version": 1, "parent_id": "Phase"}, [8, None, 8, 6]),
        ({"op": "task.delete", "id": "A", "version": 1}, [None, 8, 8, None]),
        ({"op": "task.change", "id": "A", "version": 1, "parked": True}, [3, 8, 8, None]),
        ({"op": "task.change", "id": "A", "version": 1, "unscheduled": True}, [None, 8, 8, None]),
        ({"op": "plan.change", "direction": "backward"}, [5, 10, 10, None]),
    ],
)
def test_what_moves_with_a_group_follows_what_changes_between_two_drags(
    between: dict[str, Any], own: list[int | None]
) -> None:
    sheet = Sheet()
    sheet.add("Phase")
    for name in ("A", "B", "C"):
        sheet.add(name, 2, "Phase")
    sheet.add("Out", 2)
    sheet.link("A", "B")
    drag = {"op": "task.place", "id": "Phase", "version": 1}
    sheet.do({**drag, "start": day(3)}, between, {**drag, "start": day(8)})
    left = {task.name for task in sheet.state.walk()}
    assert [sheet.own(name) if name in left else None for name in ("A", "B", "C", "Out")] == own


def test_a_drag_of_a_started_task_sets_its_start(sheet: Sheet) -> None:
    sheet.change("Pour", progress=40)
    sheet.place("Pour", start=day(8))
    assert (sheet.at("Pour"), sheet.own("Pour"), sheet.task("Pour").held_by) == ((8, 9), 8, "started")


def test_a_drag_of_a_group_shifts_what_no_link_inside_holds() -> None:
    sheet = Sheet()
    sheet.add("Phase")
    for name in ("Free", "First", "Second", "Fixed", "Started", "Parked", "Later"):
        sheet.add(name, 2, "Phase")
    sheet.add("Deep", 2, "Later")  # Later is a group in the group
    sheet.link("First", "Second")
    sheet.link("First", "Later")
    sheet.place("Fixed", start=day(5))
    sheet.change("Fixed", fixed=True)
    sheet.change("Started", progress=10)
    sheet.change("Parked", parked=True)
    applied = sheet.place("Phase", start=day(11))
    assert [sheet.own(n) for n in ("Free", "First", "Second", "Started", "Parked", "Deep")] == [
        11,
        11,
        None,
        None,
        None,
        None,
    ]
    assert sheet.at("Free") == (11, 12) and sheet.at("Second") == (13, 14) and sheet.at("Deep") == (13, 14)
    assert sheet.at("Fixed") == (5, 6) and sheet.at("Started") == (1, 2)
    (note,) = notes(sheet.state, applied)
    assert note.code == "products.gantt_group_stayed" and note.params == {"name": "Phase", "count": 2}


def test_a_drag_of_a_group_in_a_backward_plan_shifts_the_last_ones(back: Sheet) -> None:
    back.add("Phase")
    for name in ("Dig", "Pour", "Build"):
        back.do({"op": "task.move", "id": name, "version": 1, "parent_id": "Phase"})
    back.place("Phase", start=day(-2))
    assert [back.own(n) for n in ("Dig", "Pour", "Build")] == [None, None, 13]
    assert back.at("Phase") == (-2, 12)


def test_a_group_dropped_earlier_than_its_links_allow_says_why(sheet: Sheet) -> None:
    sheet.add("Phase")
    sheet.add("Paint", 4, "Phase")
    sheet.link("Build", "Phase")
    applied = sheet.place("Phase", start=day(10))
    assert sheet.at("Phase") == (16, 19)
    assert [dict(n.params) for n in notes(sheet.state, applied)] == [{"name": "Phase", "by": "Build"}]


def test_resizing_the_end_sets_the_duration_alone(sheet: Sheet) -> None:
    sheet.place("Pour", end=day(9))
    assert (sheet.task("Pour").duration, sheet.own("Pour"), sheet.at("Pour")) == (5, None, (4, 8))
    sheet.place("Pour", start=day(4), end=day(7))  # the same with both edges sent
    assert (sheet.task("Pour").duration, sheet.own("Pour"), sheet.at("Pour")) == (3, None, (4, 6))
    sheet.place("Pour", duration=1)
    assert (sheet.own("Pour"), sheet.at("Pour")) == (None, (4, 4))


def test_resizing_the_end_in_a_backward_plan_keeps_the_start(back: Sheet) -> None:
    back.place("Build", end=day(13))
    assert (back.task("Build").duration, back.own("Build"), back.at("Build")) == (7, 13, (6, 12))


def test_resizing_the_start_sets_date_and_duration(sheet: Sheet) -> None:
    sheet.place("Build", start=day(8), end=day(16))
    assert (sheet.own("Build"), sheet.task("Build").duration, sheet.at("Build")) == (8, 8, (8, 15))


def test_resizing_the_start_in_a_backward_plan_sets_the_duration_alone(back: Sheet) -> None:
    back.place("Build", start=day(8), end=day(16))
    assert (back.own("Build"), back.at("Build")) == (None, (8, 15))


def test_drawing_on_an_unscheduled_task_gives_it_dates(sheet: Sheet) -> None:
    sheet.add("Paint", unscheduled=True)
    assert sheet.at("Paint") is None and sheet.task("Paint").duration == 1
    sheet.place("Paint", start=day(20), end=day(23))
    assert sheet.at("Paint") == (20, 22) and not sheet.task("Paint").unscheduled


def test_a_start_or_an_end_schedules_an_unscheduled_task(sheet: Sheet) -> None:
    sheet.add("Paint", 3, unscheduled=True)
    sheet.place("Paint", end=day(23))
    assert sheet.at("Paint") == (20, 22)
    sheet.change("Paint", unscheduled=True)
    assert sheet.at("Paint") is None and sheet.own("Paint") is None
    sheet.place("Paint", duration=5)
    assert sheet.at("Paint") is None and sheet.task("Paint").duration == 5
    sheet.change("Paint", unscheduled=False)
    assert sheet.at("Paint") == (1, 5)


def test_links_of_an_unscheduled_task_count_once_it_is_scheduled(sheet: Sheet) -> None:
    sheet.add("Paint", 3, unscheduled=True)
    sheet.link("Build", "Paint")
    assert sheet.at("Paint") is None
    sheet.change("Paint", unscheduled=False)
    assert sheet.at("Paint") == (16, 18)


def test_a_drawn_task_is_added_with_its_date(sheet: Sheet) -> None:
    sheet.add("Paint", 3, start=day(20))
    assert (sheet.at("Paint"), sheet.own("Paint")) == ((20, 22), 20)


def test_a_task_added_in_the_table_is_one_day_at_the_plans_start(sheet: Sheet) -> None:
    sheet.add("Paint")
    assert (sheet.at("Paint"), sheet.own("Paint"), sheet.task("Paint").held_by) == ((1, 1), None, "plan")
    assert sheet.task("Paint").status == "todo"


@pytest.mark.parametrize(
    ("where", "forward", "backward"),
    [
        ({"start": day(3), "end": day(6)}, ((3, 5), 3), ((3, 5), 6)),
        ({"start": day(3)}, ((3, 3), 3), ((3, 3), 4)),
        ({"end": day(6)}, ((5, 5), 5), ((5, 5), 6)),
        ({"end": day(6), "duration": 2}, ((4, 5), 4), ((4, 5), 6)),
        ({"start": day(3), "duration": 2}, ((3, 4), 3), ((3, 4), 5)),
        ({"start": day(3), "milestone": True}, ((3, 3), 3), ((3, 3), 4)),
        ({"start": day(3), "end": day(4), "milestone": True}, ((3, 3), 3), ((3, 3), 4)),
        ({"end": day(4), "milestone": True}, ((3, 3), 3), ((3, 3), 4)),
    ],
)
def test_a_task_is_added_where_two_of_start_end_and_duration_say(
    sheet: Sheet, back: Sheet, where: Any, forward: Any, backward: Any
) -> None:
    """`end` is exclusive, as everywhere; the own date is the plan's side of the bar."""
    for plan, wanted in (sheet, forward), (back, backward):
        plan.add("Paint", **where)
        assert (plan.at("Paint"), plan.own("Paint")) == wanted


def test_a_task_is_added_with_its_state() -> None:
    sheet = Sheet()
    more: dict[str, Any] = {"status": "doing", "progress": 40, "deadline": day(9), "color": "#112233"}
    sheet.add("Paint", start=day(3), end=day(6), **more)
    task = sheet.task("Paint")
    assert (task.status, task.progress, task.color, task.deadline) == ("doing", 40, "#112233", MARCH + 10)
    assert (sheet.at("Paint"), task.held_by) == ((3, 5), "started")
    sheet.add("Done", status="billed")
    sheet.add("Half", progress=50)
    sheet.add("Whole", progress=100)
    sheet.add("Nothing", status=None, progress=None, deadline=None, color=None, start=None, end=None)
    names = ("Done", "Half", "Whole", "Nothing")
    assert [(sheet.task(name).progress, sheet.task(name).status) for name in names] == [
        *((100, "billed"), (50, "todo"), (100, "done"), (0, "todo")),
    ]


@pytest.mark.parametrize(
    ("more", "problem"),
    [
        ({"start": day(3), "end": day(6), "duration": 3}, ("value.invalid", "duration")),
        ({"start": day(3), "end": day(3)}, ("ends_before_start", "end")),
        ({"end": day(3), "unscheduled": True}, ("value.invalid", "end")),
        ({"start": day(3), "end": day(5), "milestone": True}, ("milestone_length", "end")),
        ({"end": "soon"}, ("value.invalid", "end")),
        ({"end": "1970-01-01"}, ("value.invalid", "end")),
        ({"end": "1970-01-02", "duration": 5}, ("out_of_range", "end")),
        ({"deadline": "soon"}, ("value.invalid", "deadline")),
        ({"status": "late"}, ("status_unknown", "status")),
        ({"status": "done", "progress": 50}, ("status_progress", "progress")),
        ({"status": "todo", "progress": 100}, ("status_progress", "progress")),
        ({"progress": 50, "milestone": True}, ("milestone_progress", "progress")),
    ],
)
def test_a_task_that_cannot_be_added(sheet: Sheet, more: Any, problem: tuple[str, str]) -> None:
    found = sheet.refused({"op": "task.add", "id": "Paint", "name": "Paint", **more})
    assert found == [(problem[0], (0, problem[1]))]


def test_a_task_that_is_added_too_long_is_refused_at_its_end(sheet: Sheet) -> None:
    far = {"op": "task.add", "id": "Paint", "name": "Paint", "start": "2199-12-30", "end": "2200-01-01"}
    sheet.do(far)
    after = {"id": "l", "source_id": "Build", "target_id": "Long"}
    long = [{**far, "id": "Long", "start": "1970-01-01"}, {"op": "link.add", **after}]
    with pytest.raises(ValidationFailed) as caught:
        recalculate(sheet.state, apply(sheet.state, sheet.ops(*long).operations))
    assert [issue.path for issue in caught.value.issues] == [("operations", 0, "end")]


def test_what_a_group_has_not_goes_when_a_task_is_added_into_it(sheet: Sheet) -> None:
    sheet.do(
        {
            **{"op": "task.add", "id": "Paint", "name": "Paint", "start": day(3), "end": day(6)},
            **{"status": "doing", "progress": 40, "deadline": day(9), "color": "#112233"},
        },
        {"op": "task.add", "id": "Walls", "name": "Walls", "parent_id": "Paint", "start": day(8), "progress": 100},
    )
    group = sheet.task("Paint")
    assert (group.status, group.progress, group.color, group.deadline) == (None, 100, "#112233", MARCH + 10)
    assert (sheet.at("Paint"), sheet.own("Paint")) == ((8, 8), None)


@pytest.mark.parametrize("backward", [None, 16])
def test_added_at_once_is_as_added_changed_and_placed(backward: int | None) -> None:
    rolls, refused = random.Random(7), 0
    for _ in range(400):
        said = {"status": rolls.choice(["todo", "doing", "done", "late"]), "progress": rolls.choice([0, 0, 40, 100])}
        said |= {"deadline": day(rolls.randint(1, 20)), "color": "#112233"}
        where = {"start": day(rolls.randint(-3, 9)), "end": day(rolls.randint(2, 20)), "duration": rolls.randint(0, 6)}
        said, where = ({k: v for k, v in each.items() if rolls.random() < 0.5} for each in (said, where))
        new = {"op": "task.add", "id": "Paint", "name": "Paint", "milestone": rolls.random() < 0.3}
        steps = [new, {"op": "task.change", "id": "Paint", "version": 1, **said}]
        if where:
            steps.append({"op": "task.place", "id": "Paint", "version": 1, **where})
        found: list[Any] = []
        for operations in ([{**new, **said, **where}], steps):
            plan = Sheet(backward=backward)
            try:
                plan.do(*operations)
                found.append(plan.task("Paint").row())
            except ValidationFailed as wrong:
                assert len(operations) > 1 or len(wrong.issues) == 1
                found.append("refused")
        refused += found[0] == "refused"
        assert found[0] == found[1], (said, where)
    assert 100 < refused < 300


def test_clearing_the_date_goes_back_to_what_links_ask(sheet: Sheet) -> None:
    sheet.place("Pour", start=day(9))
    sheet.place("Pour", start=None)
    assert (sheet.at("Pour"), sheet.own("Pour")) == ((4, 5), None)
    sheet.place("Pour", start=day(9))
    sheet.change("Pour", fixed=True)
    sheet.place("Pour", start=None)
    assert (sheet.at("Pour"), sheet.task("Pour").fixed) == ((4, 5), False)


def test_clearing_the_date_of_a_started_task_keeps_its_start(sheet: Sheet) -> None:
    sheet.place("Pour", start=day(9))
    sheet.change("Pour", progress=10)
    sheet.place("Pour", start=None)
    assert (sheet.at("Pour"), sheet.own("Pour")) == ((9, 10), None)


@pytest.mark.parametrize(
    ("where", "problem"),
    [
        ({}, ("value.invalid", ("start",))),
        ({"start": day(9), "end": day(9)}, ("ends_before_start", ("end",))),
        ({"end": day(4)}, ("ends_before_start", ("end",))),  # it starts on the 4th
        ({"start": day(9), "end": day(11), "duration": 2}, ("value.invalid", ("duration",))),
        ({"duration": 0}, ("value.invalid", ("duration",))),
        ({"duration": 84_100}, ("value.invalid", ("duration",))),
        ({"start": "1969-12-31"}, ("value.invalid", ("start",))),
        ({"start": "2200-01-01"}, ("value.invalid", ("start",))),
        ({"start": "soon"}, ("value.invalid", ("start",))),
        ({"start": None, "end": day(9)}, ("value.invalid", ("end",))),
    ],
)
def test_a_place_that_cannot_be(sheet: Sheet, where: Any, problem: tuple[str, tuple[str]]) -> None:
    found = sheet.refused({"op": "task.place", "id": "Pour", "version": 1, **where})
    assert found == [(problem[0], (0, *problem[1]))]


# --- fixed, started, finished -----------------------------------------------------------------------------------------


def test_a_task_that_is_started_or_fixed_keeps_the_start_it_was_seen_at(sheet: Sheet) -> None:
    """Its predecessor moves in the same change, before it or after it."""
    move, start = ({"op": "task.place", "id": "Dig", "version": 1, "start": day(9)}, {"op": "task.change"})
    sheet.do(move, {**start, "id": "Pour", "version": 1, "progress": 10})
    assert sheet.at("Pour") == (4, 5)


def test_a_new_task_that_is_started_at_once_stays_where_its_links_put_it(sheet: Sheet) -> None:
    sheet.do(
        {"op": "task.add", "id": "Paint", "name": "Paint"},
        {"op": "link.add", "id": "l", "source_id": "Build", "target_id": "Paint"},
        {"op": "task.change", "id": "Paint", "version": 1, "progress": 50},
    )
    assert sheet.at("Paint") == (16, 16)
    sheet.place("Dig", start=day(3))
    assert sheet.at("Paint") == (16, 16) and sheet.task("Paint").held_by == "started"


def test_without_progress_it_follows_its_links_again(sheet: Sheet) -> None:
    sheet.change("Pour", progress=10)
    sheet.place("Dig", start=day(3))
    assert sheet.at("Pour") == (4, 5)
    sheet.change("Pour", progress=0)
    assert sheet.at("Pour") == (6, 7)


# --- groups -----------------------------------------------------------------------------------------------------------


def test_a_task_that_gets_a_child_becomes_a_group_without_dates_of_its_own(sheet: Sheet) -> None:
    sheet.add("Phase", 9)
    sheet.place("Phase", start=day(20))
    sheet.change("Phase", fixed=True, progress=30, status="doing")
    sheet.add("Paint", 2, "Phase")
    phase = sheet.task("Phase")
    assert (phase.bound, phase.fixed, phase.status, phase.progress, phase.duration) == (None, False, None, 0, 2)
    assert sheet.at("Phase") == sheet.at("Paint") == (1, 2)


def test_an_unscheduled_task_that_becomes_a_group_hides_nothing(sheet: Sheet) -> None:
    sheet.add("Phase", unscheduled=True)
    sheet.add("Paint", 2, "Phase")
    assert not sheet.task("Phase").unscheduled and sheet.at("Phase") == (1, 2)


def test_a_milestone_that_gets_a_child_is_a_group(sheet: Sheet) -> None:
    sheet.add("Gate", milestone=True)
    sheet.add("Paint", 2, "Gate")
    assert not sheet.task("Gate").milestone and sheet.at("Gate") == (1, 2)


@pytest.mark.parametrize("how", ["delete", "move"])
def test_a_group_that_loses_its_last_child_keeps_its_dates_as_a_task(sheet: Sheet, how: str) -> None:
    sheet.add("Phase")
    sheet.add("Paint", 4, "Phase")
    sheet.place("Paint", start=day(20))
    sheet.do({"op": f"task.{how}", "id": "Paint", "version": 1})
    phase = sheet.task("Phase")
    assert (sheet.at("Phase"), sheet.own("Phase"), phase.duration, phase.status) == ((20, 23), 20, 4, "todo")


def test_in_a_backward_plan_it_keeps_its_end(back: Sheet) -> None:
    back.add("Phase")
    back.add("Paint", 4, "Phase")
    back.place("Paint", start=day(2))
    back.do({"op": "task.delete", "id": "Paint", "version": 1})
    assert (back.at("Phase"), back.own("Phase")) == ((2, 5), 6)


@pytest.mark.parametrize("left", ["unscheduled", "parked"])
def test_a_group_without_dates_that_loses_its_last_child_is_unscheduled(sheet: Sheet, left: str) -> None:
    sheet.add("Phase")
    sheet.add("Paint", 4, "Phase")
    sheet.change("Paint", **{left: True})
    assert sheet.at("Phase") is None
    sheet.do({"op": "task.delete", "id": "Paint", "version": 1})
    assert sheet.task("Phase").unscheduled and sheet.task("Phase").duration == 1 and sheet.at("Phase") is None


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("duration", 3),
        ("progress", 10),
        ("status", "done"),
        ("fixed", True),
        ("milestone", True),
        ("milestone_at", "start"),
        ("unscheduled", True),
    ],
)
def test_what_a_group_takes_from_its_tasks_cannot_be_set(sheet: Sheet, field: str, value: Any) -> None:
    sheet.add("Phase")
    sheet.add("Paint", 4, "Phase")
    found = sheet.refused({"op": "task.change", "id": "Phase", "version": 1, field: value})
    assert found == [("of_its_tasks", (0, field))]
    sheet.change("Phase", name="P", note="n", color="#112233", deadline=day(30), parked=True)
    assert sheet.at("Phase") is None and sheet.at("Paint") is None


def test_a_group_cannot_be_resized_or_cleared(sheet: Sheet) -> None:
    sheet.add("Phase")
    sheet.add("Paint", 4, "Phase")
    place = {"op": "task.place", "id": "Phase", "version": 1}
    assert sheet.refused({**place, "duration": 9}) == [("of_its_tasks", (0, "duration"))]
    assert sheet.refused({**place, "start": None}) == [("of_its_tasks", (0, "start"))]
    assert sheet.refused({**place, "start": day(3), "end": day(4)}) == [("of_its_tasks", (0, "end"))]
    sheet.place("Phase", start=day(3), end=day(7))  # as long as before: a drag
    assert sheet.at("Phase") == (3, 6)
    sheet.change("Paint", unscheduled=True)
    assert sheet.refused({**place, "start": day(3)}) == [("group_without_dates", (0, "start"))]


def test_deleting_a_group_takes_all_below_it_and_their_links(sheet: Sheet) -> None:
    sheet.add("Phase")
    sheet.add("Inner", None, "Phase")
    sheet.add("Paint", 4, "Inner")
    sheet.link("Build", "Paint")
    child = {"op": "task.delete", "id": "Paint", "version": 1}  # a selection of both: the child went with the group
    sheet.do({"op": "task.delete", "id": "Phase", "version": 1}, child, {"op": "link.delete", "id": "Build-Paint"})
    assert sheet.tree() == "Dig Pour Build" and len(sheet.state.links) == 2


def test_progress_of_a_group_is_weighted_by_duration() -> None:
    sheet = Sheet()
    sheet.add("Phase")
    for name, duration in (("Long", 9), ("Short", 1), ("Skipped", 90), ("Someday", 10)):
        sheet.add(name, duration, "Phase")
    sheet.add("Gate", parent="Phase", milestone=True)
    sheet.change("Skipped", progress=100)
    sheet.change("Skipped", parked=True)
    sheet.change("Short", progress=100)
    assert sheet.task("Phase").progress == 5  # 1 of 20 days: the unscheduled count, the parked don't
    sheet.change("Someday", unscheduled=True)
    assert sheet.task("Phase").progress == 5 == sheet.state.progress
    sheet.add("Gates")
    for name in ("One", "Two", "Three"):
        sheet.add(name, parent="Gates", milestone=True)
    sheet.change("Two", progress=100)
    assert sheet.task("Gates").progress == 33


def test_a_group_is_done_only_when_all_of_it_is() -> None:
    sheet = Sheet()
    sheet.add("Phase")
    sheet.add("Long", 999, "Phase")
    sheet.add("Short", 1, "Phase")
    sheet.change("Long", progress=100)
    assert sheet.task("Phase").progress == 99
    sheet.change("Long", progress=0)
    sheet.change("Short", progress=100)
    assert sheet.task("Phase").progress == 1


# --- the tree ---------------------------------------------------------------------------------------------------------


def test_new_tasks_go_where_they_are_told(sheet: Sheet) -> None:
    sheet.add("Last")
    sheet.add("First", after_id=None)
    sheet.add("Second", after_id="First")
    sheet.add("Inside", parent="Dig")
    assert sheet.tree() == "First Second Dig(Inside) Pour Build Last"


def test_tasks_move_with_all_below_them(sheet: Sheet) -> None:
    move = {"op": "task.move", "version": 1}
    sheet.add("Paint")
    sheet.do({**move, "id": "Paint", "parent_id": "Dig"}, {**move, "id": "Dig", "after_id": "Build"})
    assert sheet.tree() == "Pour Build Dig(Paint)"
    sheet.do({**move, "id": "Dig", "after_id": "Pour"}, {**move, "id": "Pour", "after_id": "Dig"})
    assert sheet.tree() == "Dig(Paint) Pour Build"


@pytest.mark.parametrize(
    ("move", "problem"),
    [
        ({"id": "Dig", "parent_id": "Dig"}, ("move_into_itself", "parent_id")),
        ({"id": "Dig", "parent_id": "Inside"}, ("move_into_itself", "parent_id")),
        ({"id": "Pour", "parent_id": "Nobody"}, ("task_gone", "parent_id")),
        ({"id": "Pour", "after_id": "Inside"}, ("place_gone", "after_id")),
        ({"id": "Pour", "after_id": "Pour"}, ("place_gone", "after_id")),
    ],
)
def test_a_move_that_cannot_be(sheet: Sheet, move: Any, problem: tuple[str, str]) -> None:
    sheet.add("Inside", parent="Dig")
    found = sheet.refused({"op": "task.move", "version": 1, **move})
    assert found == [(problem[0], (0, problem[1]))]


def test_many_tasks_put_at_one_place_stay_in_order() -> None:
    sheet = Sheet()
    for name in ("A", "Z"):
        sheet.add(name)
    names = [f"T{n}" for n in range(300)]
    for name in reversed(names):
        sheet.do({"op": "task.add", "id": name, "name": name, "after_id": "A"})
    assert sheet.tree() == " ".join(["A", *names, "Z"])


# --- links ------------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("link", "problem"),
    [
        ({"source_id": "Dig", "target_id": "Nobody"}, ("task_gone", "target_id")),
        ({"source_id": "Dig", "target_id": "Dig"}, ("link_itself", "target_id")),
        ({"source_id": "Dig", "target_id": "Pour", "type": "ss"}, ("link_exists", "target_id")),
        ({"source_id": "Phase", "target_id": "Paint"}, ("link_ancestor", "target_id")),
        ({"source_id": "Paint", "target_id": "Phase"}, ("link_ancestor", "target_id")),
        ({"source_id": "Phase", "target_id": "Dig", "type": "ss"}, ("link_group_type", "type")),
        ({"source_id": "Dig", "target_id": "Phase", "type": "ff"}, ("link_group_type", "type")),
        ({"source_id": "Dig", "target_id": "Build", "lag": 84_100}, ("value.invalid", "lag")),
    ],
)
def test_a_link_that_cannot_be(sheet: Sheet, link: Any, problem: tuple[str, str]) -> None:
    sheet.add("Phase")
    sheet.add("Paint", 4, "Phase")
    assert sheet.refused({"op": "link.add", "id": "new", **link}) == [(problem[0], (0, problem[1]))]


def test_a_task_whose_link_no_group_can_have_gets_no_child(sheet: Sheet) -> None:
    sheet.do({"op": "link.change", "id": "Dig-Pour", "type": "ss"})
    add = {"op": "task.add", "id": "Inside", "name": "Inside", "parent_id": "Dig"}
    with pytest.raises(ValidationFailed) as caught:
        apply(sheet.state, sheet.ops(add).operations)
    (issue,) = caught.value.issues
    assert issue.code == "products.gantt_link_group_type" and issue.path == ("operations", 0, "parent_id")
    assert issue.params == {"source": "Dig", "target": "Pour", "type": "ss"}


def test_a_task_moved_below_one_it_is_linked_to_is_refused(sheet: Sheet) -> None:
    found = sheet.refused({"op": "task.move", "id": "Pour", "version": 1, "parent_id": "Dig"})
    assert found == [("link_ancestor", (0, "parent_id"))]


def test_a_link_can_be_replaced_in_one_change(sheet: Sheet) -> None:
    add = {"op": "link.add", "id": "new", "source_id": "Dig", "target_id": "Pour", "lag": 2}
    sheet.do({"op": "link.delete", "id": "Dig-Pour"}, add)
    assert sheet.at("Pour") == (6, 7)


def test_the_tasks_of_a_circle_are_found_with_the_operation_that_closed_it(sheet: Sheet) -> None:
    add = {"op": "link.add", "id": "new", "source_id": "Build", "target_id": "Dig"}
    applied = apply(
        sheet.state, sheet.ops({"op": "task.change", "id": "Dig", "version": 1, "note": "x"}, add).operations
    )
    with pytest.raises(Circle) as caught:
        calculate(sheet.state)
    assert {sheet.state.tasks[id].name for id in caught.value.ids} == {"Dig", "Pour", "Build"}
    assert circle_issue(sheet.state, applied, caught.value).path == ("operations", 1, "target_id")


@pytest.mark.parametrize("off", ["parked", "unscheduled"])
def test_a_circle_through_a_task_that_is_left_out_is_found_when_it_comes_back(sheet: Sheet, off: str) -> None:
    sheet.change("Pour", **{off: True})
    sheet.link("Build", "Dig")
    applied = apply(sheet.state, sheet.ops({"op": "task.change", "id": "Pour", "version": 1, off: False}).operations)
    with pytest.raises(Circle) as caught:
        calculate(sheet.state)
    assert circle_issue(sheet.state, applied, caught.value).path == ("operations", 0, off)


# --- milestones -------------------------------------------------------------------------------------------------------


def test_a_milestone_stands_at_the_end_of_its_day_and_work_goes_on_the_next(sheet: Sheet) -> None:
    sheet.add("Approved", milestone=True)
    sheet.link("Pour", "Approved")
    sheet.add("Paint", 2)
    sheet.link("Approved", "Paint")
    assert sheet.at("Approved") == (5, 5) and sheet.at("Paint") == (6, 7)
    sheet.place("Approved", start=day(8))
    assert (sheet.at("Approved"), sheet.own("Approved"), sheet.at("Paint")) == ((8, 8), 8, (9, 10))
    sheet.change("Approved", milestone_at="start")
    assert sheet.at("Approved") == (8, 8) and sheet.at("Paint") == (8, 9)


def test_a_new_milestone_is_not_shown_on_the_day_before_the_plan(sheet: Sheet) -> None:
    sheet.add("Kick-off", milestone=True)
    assert sheet.at("Kick-off") == (1, 1) and sheet.task("Kick-off").held_by == "plan"


def test_nor_on_the_day_after_a_backward_plan(back: Sheet) -> None:
    back.add("Handover", milestone=True)
    assert back.at("Handover") == (15, 15)
    back.change("Handover", milestone_at="start")
    assert back.at("Handover") == (15, 15) and back.task("Handover").held_by == "plan"
    back.place("Handover", start=day(9))
    assert (back.at("Handover"), back.own("Handover"), back.task("Handover").held_by) == ((9, 9), 10, "own_date")


def test_a_task_becomes_a_milestone_on_its_first_day_and_back(sheet: Sheet) -> None:
    sheet.place("Pour", start=day(9))
    sheet.change("Pour", milestone=True)
    assert sheet.at("Pour") == (9, 9) and sheet.task("Pour").duration == 0
    sheet.change("Pour", milestone=False)
    assert sheet.at("Pour") == (9, 9) and sheet.task("Pour").duration == 1


def test_a_milestone_has_no_length_and_is_done_or_not(sheet: Sheet) -> None:
    sheet.add("Gate", milestone=True)
    change = {"op": "task.change", "id": "Gate", "version": 1}
    assert sheet.refused({**change, "duration": 2}) == [("milestone_length", (0, "duration"))]
    assert sheet.refused({**change, "progress": 50}) == [("milestone_progress", (0, "progress"))]
    sheet.change("Pour", progress=50)
    sheet.change("Pour", milestone=True)
    assert sheet.task("Pour").progress == 0
    add = {"op": "task.add", "id": "x", "name": "x", "milestone": True, "duration": 3}
    assert sheet.refused(add) == [("milestone_length", (0, "duration"))]


def test_a_group_of_a_milestone_alone_starts_on_its_day(sheet: Sheet) -> None:
    sheet.add("Phase")
    sheet.add("Gate", parent="Phase", milestone=True, start=day(9))
    assert sheet.at("Phase") == (9, 9)


# --- parked -----------------------------------------------------------------------------------------------------------


def test_a_parked_task_is_left_out_and_comes_back(sheet: Sheet) -> None:
    sheet.change("Pour", parked=True)
    assert sheet.at("Pour") is None and sheet.at("Build") == (1, 10)
    sheet.change("Pour", parked=False)
    assert sheet.at("Pour") == (4, 5) and sheet.at("Build") == (6, 15)


def test_a_started_task_in_a_parked_group_comes_back_where_it_was(sheet: Sheet) -> None:
    sheet.add("Phase")
    sheet.add("Paint", 4, "Phase", start=day(20))
    sheet.change("Paint", progress=10)
    sheet.change("Phase", parked=True)
    assert sheet.at("Paint") is None and sheet.task("Paint").start == MARCH + 20
    sheet.change("Phase", parked=False)
    assert sheet.at("Paint") == (20, 23)


# --- progress and status ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("before", "change", "after"),
    [
        ((0, "todo"), {"status": "done"}, (100, "done")),
        ((0, "todo"), {"status": "billed"}, (100, "billed")),
        ((30, "doing"), {"progress": 100}, (100, "done")),
        ((100, "billed"), {"progress": 100}, (100, "billed")),
        ((100, "done"), {"status": "billed"}, (100, "billed")),
        ((100, "done"), {"status": "doing"}, (0, "doing")),
        ((100, "done"), {"status": "doing", "progress": 60}, (60, "doing")),
        ((100, "done"), {"progress": 60}, (60, "doing")),
        ((100, "done"), {"progress": 0}, (0, "todo")),
        ((30, "todo"), {"status": "doing"}, (30, "doing")),
        ((0, "todo"), {"progress": 30}, (30, "todo")),
    ],
)
def test_status_and_progress_keep_step(sheet: Sheet, before: Any, change: Any, after: Any) -> None:
    sheet.change("Pour", progress=before[0], status=before[1])
    sheet.change("Pour", **change)
    assert (sheet.task("Pour").progress, sheet.task("Pour").status) == after


def test_a_status_and_a_progress_that_contradict_each_other_are_refused(sheet: Sheet) -> None:
    change = {"op": "task.change", "id": "Pour", "version": 1}
    assert sheet.refused({**change, "status": "done", "progress": 50}) == [("status_progress", (0, "progress"))]
    assert sheet.refused({**change, "status": "doing", "progress": 100}) == [("status_progress", (0, "progress"))]
    assert sheet.refused({**change, "status": "late"}) == [("status_unknown", (0, "status"))]


# --- the plan itself --------------------------------------------------------------------------------------------------


def test_the_plans_start_moves_what_hangs_on_it(sheet: Sheet) -> None:
    sheet.do({"op": "plan.change", "start": day(8)})
    assert sheet.at("Dig") == (8, 10)
    assert sheet.refused({"op": "plan.change", "end": day(9)}) == [("value.invalid", (0, "end"))]


def test_turning_the_plan_round_keeps_bars_where_they_were_dropped(sheet: Sheet) -> None:
    sheet.place("Build", start=day(11))
    sheet.do({"op": "plan.change", "direction": "backward"})
    assert sheet.state.anchor == MARCH + 21 and sheet.own("Build") == 21
    assert [sheet.at(n) for n in ("Dig", "Pour", "Build")] == [(6, 8), (9, 10), (11, 20)]
    sheet.do({"op": "plan.change", "direction": "forward", "start": day(2)})
    assert sheet.own("Build") == 11 and sheet.at("Dig") == (2, 4)


def test_an_empty_plan_needs_a_date_to_turn_round() -> None:
    assert Sheet().refused({"op": "plan.change", "direction": "backward"}) == [("value.invalid", (0, "end"))]


# --- several operations -----------------------------------------------------------------------------------------------


def test_every_operation_at_fault_is_named_and_what_hangs_on_one_is_not(sheet: Sheet) -> None:
    found = sheet.refused(
        {"op": "task.change", "id": "Dig", "version": 1, "name": "Dig deep"},
        {"op": "task.add", "id": "Bad", "name": "Bad", "duration": 0},
        {"op": "link.add", "id": "l", "source_id": "Bad", "target_id": "Dig"},
        {"op": "task.change", "id": "Nobody", "version": 1, "name": "x"},
        {"op": "link.delete", "id": "nothing"},
    )
    assert found == [("value.invalid", (1, "duration")), ("task_gone", (3, "id")), ("link_gone", (4, "id"))]


def test_a_task_that_went_with_its_group_cannot_be_changed_after(sheet: Sheet) -> None:
    sheet.add("Phase")
    sheet.add("Paint", 4, "Phase")
    gone = {"op": "task.delete", "version": 1}
    change = {"op": "task.change", "id": "Paint", "version": 1, "name": "x"}
    assert sheet.refused({**gone, "id": "Phase"}, {**gone, "id": "Paint"}, change) == [("task_gone", (2, "id"))]


def test_versions_are_those_before_the_change(sheet: Sheet) -> None:
    change = {"op": "task.change", "id": "Dig", "version": 1, "name": "x"}
    sheet.task("Dig").version = 2
    add = {"op": "task.add", "id": "New", "name": "New"}
    of_new = {"op": "task.change", "id": "New", "version": 1, "note": "x"}
    operations = sheet.ops(change, change, {**change, "id": "Pour"}, add, of_new).operations
    assert [t.name for t in outdated(sheet.state, operations)] == ["Dig"]


@pytest.mark.parametrize("op", ["task.add", "link.add"])
def test_an_id_the_plan_has_is_taken(sheet: Sheet, op: str) -> None:
    given = (
        {"name": "x", "id": "Dig"} if op == "task.add" else {"id": "Dig-Pour", "source_id": "Dig", "target_id": "Build"}
    )
    with pytest.raises(IdTaken):
        apply(sheet.state, sheet.ops({"op": op, **given}).operations)


def test_a_full_plan_takes_no_more(monkeypatch: pytest.MonkeyPatch, sheet: Sheet) -> None:
    monkeypatch.setattr("open_scheduler_products.gantt.apply.MAX_TASKS", 3)
    monkeypatch.setattr("open_scheduler_products.gantt.apply.MAX_LINKS", 2)
    add = {"op": "task.add", "id": "x", "name": "x"}
    link = {"op": "link.add", "id": "l", "source_id": "Dig", "target_id": "Build"}
    assert sheet.refused(add, link) == [("plan_full", (0, "id")), ("too_many_links", (1, "id"))]


def test_what_goes_makes_room_in_the_same_change(monkeypatch: pytest.MonkeyPatch, sheet: Sheet) -> None:
    monkeypatch.setattr("open_scheduler_products.gantt.apply.MAX_TASKS", 3)
    sheet.do({"op": "task.add", "id": "x", "name": "x"}, {"op": "task.delete", "id": "Build", "version": 1})
    assert sheet.tree() == "Dig Pour x"


def test_a_very_deep_tree_is_no_trouble() -> None:
    sheet = Sheet()
    chain = [{"op": "task.add", "id": "0", "name": "0"}]
    chain += [{"op": "task.add", "id": str(n), "name": str(n), "parent_id": str(n - 1)} for n in range(1, 1500)]
    sheet.do(*chain)
    sheet.place("0", start=day(4))
    assert sheet.at("1499") == (4, 4)
    sheet.do({"op": "task.delete", "id": "0", "version": 1})
    assert sheet.state.tasks == {} and sheet.state.start is None
