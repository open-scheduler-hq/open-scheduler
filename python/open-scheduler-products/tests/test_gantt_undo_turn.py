"""A plan is turned, to run from its end or from its start, while tasks are away or are groups (M12 spec §4.6). The
change knows nothing of a date that such a task has had back since, or that it says the bar's other edge: so it can't be
taken back before that is, and then each task has its own date again."""

from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.storage import Database

from .gantt_chart import Chart, adding, changing, deleting
from .gantt_helpers import Gantt, GanttHooks, activate_gantt
from .people_helpers import place_at

TURN = {"op": "plan.change", "direction": "backward"}


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    """Two tasks and two milestones with an own date: nobody touches the second of each."""
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    for who in ("mona", "edda"):
        gantt.seat(made.id, who, "manager")
    for name in ("Dig", "Same"):
        made.add(name, 5, start="2027-03-10")
    for name in ("Gate", "Like"):
        made.add(name, milestone=True, start="2027-03-15")
    return made


def _dates(plan: Chart) -> dict[str, Any]:
    return {name: (task["bound"], task["start"], task["end"]) for name, task in plan.tasks().items()}


def _alike(plan: Chart, name: str) -> bool:
    """Whether it has the same dates as the one that nobody touches."""
    dates = _dates(plan)
    return dates[name] == dates[{"Dig": "Same", "Gate": "Like"}[name]]


def _refused(plan: Chart, kind: str, name: str, person: str) -> None:
    answer = plan.back(kind, user="pia", status=409)
    assert answer["code"] == "products.gantt_undo_changed"
    assert (answer["params"]["person"], answer["params"]["name"]) == (person, name)


@pytest.mark.parametrize("name", ["Dig", "Gate"])
def test_a_plan_isnt_turned_back_once_a_deleted_task_has_come_back(plan: Chart, name: str) -> None:
    before, id = _dates(plan), plan.tasks()[name]["id"]
    plan.change(deleting(id, plan.task(id)["version"]), user="mona")
    plan.change(TURN, user="pia")
    plan.back(user="mona")
    assert _alike(plan, name)
    _refused(plan, "undo", name, "Mona")
    plan.back("redo", user="mona")
    for who in ("pia", "mona"):
        plan.back(user=who)
    assert _dates(plan) == before


@pytest.mark.parametrize("name", ["Dig", "Gate"])
def test_a_turn_isnt_made_again_once_a_deleted_task_has_come_back(plan: Chart, name: str) -> None:
    before, id = _dates(plan), plan.tasks()[name]["id"]
    plan.change(deleting(id, plan.task(id)["version"]), user="mona")
    plan.change(TURN, user="pia")
    for who in ("pia", "mona"):
        plan.back(user=who)
    assert _dates(plan) == before
    _refused(plan, "redo", name, "Mona")
    for who in ("mona", "pia"):
        plan.back("redo", user=who)
    for who in ("pia", "mona"):
        plan.back(user=who)
    assert _dates(plan) == before


@pytest.mark.parametrize("name", ["Dig", "Gate"])
@pytest.mark.parametrize("people", [["mona"], ["mona", "edda"]])
@pytest.mark.parametrize("last", [False, True])
def test_a_task_that_was_a_group_when_the_plan_was_turned_has_its_own_date_once_all_is_taken_back(
    plan: Chart, name: str, people: list[str], last: bool
) -> None:
    """`last`: the plan is to be turned back last, or else first. The last of the others has to let it go first."""
    before, id = _dates(plan), plan.tasks()[name]["id"]
    for who in people:
        plan.change(adding(f"{who}'s", 2, id), user=who)
        if who == "mona":
            plan.change(TURN, user="pia")
    if last:
        for who in people:
            plan.back(user=who)
        assert _alike(plan, name)
        _refused(plan, "undo", name, people[-1].title())
        plan.back("redo", user=people[-1])
        order = ["pia", people[-1]]
    else:
        order = ["pia", *people]
    for _ in range(2):  # there and back once more
        for who in order:
            plan.back(user=who)
        assert _dates(plan) == before
        for who in reversed(order):
            plan.back("redo", user=who)
    for who in order:
        plan.back(user=who)
    assert _dates(plan) == before


@pytest.mark.parametrize(("start", "length"), [("2027-03-02", 13), ("2027-03-15", 4), ("2027-03-02", 8)])
def test_a_plan_isnt_turned_back_once_a_task_has_an_older_length_and_date_again(
    plan: Chart, start: str, length: int
) -> None:
    """Dig had a date of its own when the plan was turned, but not this one. `start` and `length`: what it had as a task
    between two groups, so that the bar ended, or began, on the day where Dig's own ends, or on none of its days."""
    before, id = _dates(plan), plan.tasks()["Dig"]["id"]
    inside = adding("Inside", 2, id, start=start)
    plan.change(inside, user="mona")
    plan.change(deleting(inside["id"]), user="mona")
    plan.change(changing(id, plan.task(id)["version"], duration=length), user="mona")
    plan.change(TURN, user="pia")
    for _ in range(3):
        plan.back(user="mona")
    assert _alike(plan, "Dig")
    _refused(plan, "undo", "Dig", "Mona")
    for _ in range(3):
        plan.back("redo", user="mona")
    for who in ("pia", "mona", "mona", "mona"):
        plan.back(user=who)
    assert _dates(plan) == before


def test_a_plan_isnt_turned_back_once_a_group_has_had_an_older_date_and_length_meanwhile(plan: Chart) -> None:
    """Dig got its date back as the bar's end, and then its length, which took its start from it. It's a group again
    when the plan would be turned back, but it has that date once it is none."""
    id = plan.tasks()["Dig"]["id"]
    plan.change(changing(id, plan.task(id)["version"], duration=8), user="mona")
    plan.change(adding("Inside", 2, id), user="edda")
    plan.change(TURN, user="pia")
    for who in ("edda", "mona"):
        plan.back(user=who)
    plan.change(adding("Other", 2, id), user="mona")
    _refused(plan, "undo", "Dig", "Edda")


def test_a_plan_isnt_turned_back_once_a_group_lost_its_last_task(plan: Chart) -> None:
    """It's a task since then, with a date of its own where the group stood."""
    inside = adding("Inside", 2, plan.tasks()["Dig"]["id"])
    plan.change(inside)
    before = _dates(plan)
    plan.change(TURN, user="pia")
    plan.change(deleting(inside["id"]), user="edda")
    _refused(plan, "undo", "Dig", "Edda")
    for who in ("edda", "pia"):
        plan.back(user=who)
    assert _dates(plan) == before


def test_a_plan_isnt_turned_back_once_a_task_became_a_group(plan: Chart) -> None:
    before, id = _dates(plan), plan.tasks()["Dig"]["id"]
    plan.change(TURN, user="pia")
    plan.change(adding("Inside", 2, id), user="mona")
    _refused(plan, "undo", "Dig", "Mona")
    for who in ("mona", "pia"):
        plan.back(user=who)
    assert _dates(plan) == before


def test_a_plan_is_turned_back_though_a_group_was_added_as_a_task_with_a_date(plan: Chart) -> None:
    """Its date was set by hand, and follows the plan once it's a task again. As long as it has it, the turn stays."""
    before, new = _dates(plan), adding("New", 5, end="2027-03-15")
    plan.change(TURN, user="pia")
    plan.change(new, user="mona")
    _refused(plan, "undo", "New", "Mona")
    plan.change(adding("Inside", 2, new["id"]), user="mona")
    plan.back(user="pia")
    plan.back(user="mona")
    assert _dates(plan) == {**before, "New": before["Dig"]}
    plan.back(user="mona")
    assert _dates(plan) == before


def test_a_task_that_was_there_when_the_plan_was_turned_has_its_own_date_with_any_length(plan: Chart) -> None:
    """The change says what the date was, whatever the length is now."""
    before, id = _dates(plan), plan.tasks()["Dig"]["id"]
    plan.change(TURN, user="pia")
    plan.change(changing(id, plan.task(id)["version"], duration=8), user="mona")
    plan.back(user="pia")
    assert _dates(plan)["Dig"][:2] == before["Dig"][:2]
    plan.back(user="mona")
    assert _dates(plan) == before


def test_a_group_that_was_changed_with_the_turn_has_its_own_date_once_all_is_taken_back(plan: Chart) -> None:
    """The change speaks of the group, but of no date."""
    before, id = _dates(plan), plan.tasks()["Dig"]["id"]
    plan.change(adding("Inside", 2, id), user="mona")
    plan.change(TURN, changing(id, plan.task(id)["version"], note="Turned"), user="pia")
    plan.back(user="mona")
    _refused(plan, "undo", "Dig", "Mona")
    plan.back("redo", user="mona")
    for who in ("pia", "mona"):
        plan.back(user=who)
    assert _dates(plan) == before


@pytest.mark.parametrize("start", ["2027-03-12", None])
def test_a_plan_isnt_turned_back_once_a_date_that_it_turned_is_gone(plan: Chart, start: str | None) -> None:
    """Loose had none of its own. It had one when the plan was turned, left by a group, and has none again. Taken
    back, the turn would give it that one, which nobody ever set."""
    loose = plan.add("Loose", 3)
    inside = adding("Inside", 2, loose, **({"start": start} if start else {}))
    plan.change(inside, user="mona")
    plan.change(deleting(inside["id"]), user="mona")
    plan.change(TURN, user="pia")
    plan.change(adding("Other", 2, loose), user="pia")
    for who in ("mona", "mona", "pia"):
        plan.back(user=who)
    before = _dates(plan)
    assert before["Loose"][0] is None
    answer = plan.back(user="pia", status=409)
    assert (answer["code"], answer["params"]["name"]) == ("products.gantt_undo_changed", "Loose")
    assert _dates(plan) == before


def test_a_date_that_came_with_the_turn_goes_with_it(plan: Chart) -> None:
    """The change that turned the plan gave it itself, so the change says what was there before."""
    loose = plan.add("Loose", 3)
    before = _dates(plan)
    plan.change(TURN, {"op": "task.place", "id": loose, "version": 1, "end": "2027-03-20"}, user="pia")
    plan.back(user="pia")
    assert _dates(plan) == before
