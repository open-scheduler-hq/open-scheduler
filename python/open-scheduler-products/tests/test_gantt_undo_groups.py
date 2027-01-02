"""Several people put tasks into the same one, or take them out again, and each takes that back (M12 spec §4.6): the
task has the values again that it had before the first of them, or it's said whose would be lost."""

from collections.abc import Iterator
from itertools import permutations
from typing import Any

import pytest

from open_scheduler.storage import Database

from .gantt_chart import Chart, adding, changing, deleting
from .gantt_helpers import Gantt, GanttHooks, activate_gantt
from .people_helpers import place_at
from .test_gantt_undo_settings import AFTER, BEFORE, HAD

OWN = ("fields", "status", "progress", "duration", "start", "end", "bound", "fixed", "milestone", "unscheduled")
HERS = {"fields": {"budget": 9}, "status": "doing", "progress": 70, "duration": 3}
"""What Edda gives the task while it has none below it."""


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    """A task with everything, a milestone, and a second task that nobody touches."""
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    for who in ("mona", "edda"):
        gantt.seat(made.id, who, "manager")
    made.settle(**BEFORE)
    for name in ("Dig", "Same"):
        id = made.add(name, 5, fields=HAD, status="review", progress=40, start="2027-03-10")
        made.change(changing(id, fixed=True))
    made.add("Gate", milestone=True, fields={"budget": 3}, start="2027-03-15")
    return made


def _all(plan: Chart) -> dict[str, Any]:
    """Everything of each task, by its name, but for what only counts."""
    return {name: {key: task[key] for key in (*OWN, "group")} for name, task in plan.tasks().items()}


def _id(plan: Chart, name: str = "Dig") -> str:
    return str(plan.tasks()[name]["id"])


def _put(plan: Chart, name: str, user: str, into: str = "Dig") -> str:
    made = adding(name, 1, _id(plan, into))
    plan.change(made, user=user)
    return str(made["id"])


def _out(plan: Chart, id: str, user: str) -> None:
    plan.change(deleting(id, plan.task(id)["version"]), user=user)


def _hers(plan: Chart, name: str = "Dig", **said: Any) -> dict[str, Any]:
    """Edda's own values for a task, as it is afterwards."""
    task = plan.tasks()[name]
    plan.change(changing(task["id"], task["version"], **(said or HERS)), user="edda")
    return _all(plan)[name]


@pytest.mark.parametrize("name", ["Dig", "Gate"])
@pytest.mark.parametrize("second", ["edda", "pia"])
@pytest.mark.parametrize("settled", [False, True])
def test_what_somebody_gave_a_task_between_two_times_as_a_group_is_not_lost(
    plan: Chart, name: str, second: str, settled: bool
) -> None:
    """`second`: who makes it a group again. `settled`: the field and the status of Edda's values go meanwhile."""
    inside = _put(plan, "First", "mona", name)
    _out(plan, inside, "mona")
    _hers(plan, name)
    if settled:
        statuses = [each for each in BEFORE["statuses"] if each["key"] != "doing"]
        plan.settle(fields=BEFORE["fields"][1:], statuses=statuses, replace_statuses={"doing": "review"}, user="pia")
    _put(plan, "Second", second, name)
    plan.back(user="mona")  # the first is there again
    plan.back(user=second)  # and the second gone
    before = _all(plan)
    refused = plan.back(user="mona", status=409)
    assert refused["code"] == "products.gantt_undo_changed"
    assert (refused["params"]["name"], refused["params"]["person"]) == (name, "Edda")
    assert _all(plan) == before
    assert before[name]["group"]


def test_a_status_that_the_settings_moved_since_is_still_somebodys(plan: Chart) -> None:
    inside = _put(plan, "First", "mona")
    _out(plan, inside, "mona")
    _hers(plan, status="review")
    statuses = [each for each in BEFORE["statuses"] if each["key"] != "review"]
    plan.settle(statuses=statuses, replace_statuses={"review": "doing"}, user="pia")
    assert plan.back(user="mona", status=409)["params"]["person"] == "Edda"


def test_a_date_that_somebody_took_away_is_not_back_without_a_word(plan: Chart) -> None:
    _out(plan, _put(plan, "First", "mona", "Gate"), "mona")
    gate = plan.tasks()["Gate"]
    plan.change({"op": "task.place", "id": gate["id"], "version": gate["version"], "start": None}, user="edda")
    _put(plan, "Second", "edda", "Gate")
    plan.back(user="mona")
    plan.back(user="edda")
    assert plan.back(user="mona", status=409)["params"]["person"] == "Edda"


def test_where_the_first_one_stays_away_the_task_keeps_what_it_was_given(plan: Chart) -> None:
    _out(plan, _put(plan, "First", "mona"), "pia")
    hers = _hers(plan)
    _put(plan, "Second", "edda")
    plan.back(user="edda")
    assert _all(plan)["Dig"] == hers
    assert plan.back(user="mona", status=409)["params"]["person"] == "Edda"
    assert _all(plan)["Dig"] == hers


def test_where_nobody_gave_it_anything_the_task_is_as_it_was(plan: Chart) -> None:
    before = _all(plan)
    _out(plan, _put(plan, "First", "mona"), "mona")
    _put(plan, "Second", "edda")
    for who in ("mona", "edda", "mona"):
        plan.back(user=who)
    assert _all(plan) == before


def test_a_deletion_made_again_gives_the_task_what_it_was_given_after_it(plan: Chart) -> None:
    _out(plan, _put(plan, "First", "mona"), "mona")
    hers = _hers(plan)
    _put(plan, "Second", "edda")
    plan.back(user="mona")
    plan.back(user="edda")
    plan.back("redo", user="mona")
    assert _all(plan)["Dig"] == hers
    plan.back(user="edda")
    assert _all(plan)["Dig"]["fields"] == {key: each for key, each in HAD.items() if key != "budget"}


@pytest.mark.parametrize("fourth", [False, True])
def test_a_deletion_made_again_leaves_what_it_left_the_first_time(plan: Chart, fourth: bool) -> None:
    """Not what the task had before Edda made it a group, though she took that back: Mona's had been in it as well."""
    inside = _put(plan, "First", "edda"), _put(plan, "Second", "mona")
    plan.change(*(deleting(id, plan.task(id)["version"]) for id in inside), user="mona")
    left = _all(plan)
    _put(plan, "Third", "edda")
    for who in ("mona", "edda", "edda"):
        plan.back(user=who)
    if fourth:  # so the redo isn't what takes the last one out
        _put(plan, "Fourth", "pia")
    plan.back("redo", user="mona")
    if fourth:
        plan.back(user="pia")
    assert _all(plan) == left


def test_a_task_that_was_a_group_before_gets_what_it_had_before_that(plan: Chart) -> None:
    """In between it was none for a moment, and that is taken back as well."""
    before = _all(plan)
    first = _put(plan, "First", "edda")
    _out(plan, first, "pia")
    _put(plan, "Second", "mona")
    for who in ("pia", "edda", "mona"):
        plan.back(user=who)
    assert _all(plan) == before


def test_it_is_as_it_was_when_who_made_it_a_group_took_that_back_before_the_last_one_came(plan: Chart) -> None:
    before = _all(plan)
    _put(plan, "First", "mona")
    _put(plan, "Second", "pia")
    plan.back(user="mona")
    _put(plan, "Third", "edda")
    plan.back(user="pia")
    plan.back(user="edda")
    assert _all(plan) == before


def test_a_task_taken_out_by_hand_leaves_what_a_group_leaves(plan: Chart) -> None:
    """Edda's stands, and is gone since somebody deleted it: then the group was one, and its old values are history."""
    first = _put(plan, "First", "edda")
    _put(plan, "Second", "pia")
    _put(plan, "Third", "mona")
    _out(plan, first, "edda")
    plan.back(user="pia")
    plan.back(user="mona")
    task = _all(plan)["Dig"]
    assert (task["status"], task["progress"], task["duration"], "budget" in task["fields"]) == ("todo", 0, 1, False)


@pytest.mark.parametrize("deleted", [False, True])
@pytest.mark.parametrize("elsewhere", [False, True])
def test_what_it_was_given_after_it_was_a_task_again_is_what_it_had(
    plan: Chart, deleted: bool, elsewhere: bool
) -> None:
    """Edda had taken hers back when Pia gave the task a length, and made it again when it was a group with Pia's.
    `elsewhere`: a task that Mona added then, and took back later, was never in it."""
    first = _put(plan, "First", "edda")
    if elsewhere:
        plan.change(adding("Else", 1), user="mona")
    if deleted:  # for a moment
        _out(plan, first, "edda")
        plan.back(user="edda")
    plan.back(user="edda")
    if elsewhere:
        plan.back(user="mona")
    dig = plan.tasks()["Dig"]
    plan.change(changing(dig["id"], dig["version"], duration=8), user="pia")
    given = _all(plan)
    _put(plan, "Second", "pia")
    plan.back("redo", user="edda")
    _put(plan, "Third", "mona")
    for who in ("pia", "edda", "mona"):
        plan.back(user=who)
    assert _all(plan) == given


def test_what_an_undo_left_it_with_is_not_what_it_has_once_more_is_taken_back(plan: Chart) -> None:
    """Mona's first undo left the task with what Edda's deletion had made of it, and that didn't stand in the end."""
    before = _all(plan)
    _out(plan, _put(plan, "First", "edda"), "edda")
    _put(plan, "Second", "mona")
    plan.back(user="mona")
    _put(plan, "Third", "mona")
    for who in ("edda", "edda", "mona"):
        plan.back(user=who)
    assert _all(plan) == before


def test_what_an_undo_left_it_with_is_not_what_it_has_once_the_first_one_goes_too(plan: Chart) -> None:
    """As above, but the first one was deleted while the second one was there: that deletion left the task a group."""
    before = _all(plan)
    first = _put(plan, "First", "pia")
    _put(plan, "Second", "edda")
    _out(plan, first, "pia")
    plan.back(user="edda")
    _put(plan, "Third", "edda")
    for who in ("pia", "pia", "edda"):
        plan.back(user=who)
    assert _all(plan) == before


@pytest.mark.parametrize("last", ["mona", "edda"])
def test_what_settings_took_comes_back_though_the_undo_after_them_was_made_twice(plan: Chart, last: str) -> None:
    """Mona's undo says what the settings took of the task. She made what it undid again and undid that again, and
    Edda's made the task a group meanwhile: whoever is the `last`, it isn't forgotten."""
    before = _all(plan)
    _put(plan, "First", "mona")
    plan.settle(**AFTER, user="pia")
    plan.back(user="mona")
    _put(plan, "Second", "edda")
    plan.back("redo", user="mona")
    for who in ("edda", "mona") if last == "mona" else ("mona", "edda"):
        plan.back(user=who)
    plan.back(user="pia")
    assert _all(plan) == before


@pytest.mark.parametrize("name", ["Dig", "Gate"])
@pytest.mark.parametrize("before_it", [False, True])
def test_what_an_undo_left_it_with_is_not_what_it_has_once_a_deletion_goes_too(
    plan: Chart, name: str, before_it: bool
) -> None:
    """Edda's undo left the task with what Mona's deletion had made of it. Neither that nor what Mona had added made it
    a group or a task by itself. `before_it`: another of Edda's had, and was taken back before."""
    before = _all(plan)
    if before_it:
        _put(plan, "First", "edda", name)
    second = _put(plan, "Second", "mona", name)
    if before_it:
        plan.back(user="edda")
    _put(plan, "Third", "edda", name)
    _out(plan, second, "mona")
    plan.back(user="edda")
    assert _all(plan)[name]["duration"] == 1  # Mona's stand: it has what the group left
    plan.back("redo", user="edda")
    for who in ("mona", "mona", "edda"):
        plan.back(user=who)
    assert _all(plan) == before


def test_a_group_was_deleted_and_came_back_after_the_first_one_was_taken_out(plan: Chart) -> None:
    before = _all(plan)
    _put(plan, "First", "mona")
    _put(plan, "Second", "edda")
    plan.back(user="mona")
    _out(plan, _id(plan), "pia")
    plan.back(user="pia")
    _put(plan, "Third", "pia")
    for who in ("edda", "pia"):
        plan.back(user=who)
    assert _all(plan) == before


def test_what_settings_took_comes_back_though_it_was_a_task_for_a_while_without_it(plan: Chart) -> None:
    """Pia's was deleted when Mona undid hers again: the task had nothing then, and that didn't stand in the end."""
    before = _all(plan)
    _put(plan, "First", "mona")
    plan.settle(**AFTER, user="edda")
    plan.back(user="mona")
    second = _put(plan, "Second", "pia")
    plan.back("redo", user="mona")
    _out(plan, second, "pia")
    for who in ("mona", "pia", "pia", "edda"):
        plan.back(user=who)
    assert _all(plan) == before


def test_it_was_deleted_and_came_back_in_between(plan: Chart) -> None:
    before = _all(plan)
    _put(plan, "First", "edda")
    _out(plan, _id(plan), "pia")
    plan.back(user="pia")
    _put(plan, "Second", "mona")
    plan.back(user="edda")
    plan.back(user="mona")
    assert _all(plan) == before


def test_what_was_done_to_the_group_in_between_stays(plan: Chart) -> None:
    """Somebody wrote into its text field and turned the plan: an own date speaks of a bar's other edge then."""
    for name in ("Dig", "Same"):
        task = plan.tasks()[name]
        plan.change(changing(task["id"], task["version"], fixed=False, status="todo", progress=0), user="pia")
    _put(plan, "First", "edda")
    for name in ("Dig", "Same"):
        task = plan.tasks()[name]
        plan.change(changing(task["id"], task["version"], fields={"why": "later"}), user="pia")
    plan.change({"op": "plan.change", "direction": "backward", "end": "2027-04-30"}, user="pia")
    _put(plan, "Second", "mona")
    plan.back(user="edda")
    plan.back(user="mona")
    found = _all(plan)
    assert found["Dig"] == found["Same"]
    assert (found["Dig"]["fields"]["why"], found["Dig"]["start"]) == ("later", "2027-03-10")


def test_a_number_of_a_group_goes_back_once_it_is_a_task_again(plan: Chart) -> None:
    """As its status does: a group has neither, so the undo would do nothing, and the number was there again later."""
    gate = plan.tasks()["Gate"]
    plan.change(changing(gate["id"], gate["version"], fields={"budget": None}))
    before = _all(plan)
    _hers(plan, "Gate", fields={"budget": 9})
    _put(plan, "First", "mona", "Gate")
    assert plan.back(user="edda", status=409)["params"]["person"] == "Mona"
    plan.back(user="mona")
    plan.back(user="edda")
    assert _all(plan) == before


@pytest.mark.parametrize("first", list(permutations(("edda", "mona", "pia"))))
@pytest.mark.parametrize("back", list(permutations(("edda", "mona", "pia"))))
def test_in_any_order_two_put_a_task_into_one_and_a_third_changes_the_settings(
    plan: Chart, first: tuple[str, ...], back: tuple[str, ...]
) -> None:
    whole = _all(plan)
    done = set[str]()

    def turn(who: str) -> None:
        done.symmetric_difference_update({who})
        found = _all(plan)
        assert ("Of edda" in found, "Of mona" in found) == ("edda" in done, "mona" in done)
        if done & {"edda", "mona"}:
            assert found["Dig"]["group"]
        else:
            assert found["Dig"] == found["Same"]
        if not done:
            assert found == whole

    for who in first:
        if who == "pia":
            plan.settle(**AFTER)
        else:
            _put(plan, f"Of {who}", who)
        turn(who)
    for kind, order in (("undo", back), ("redo", first), ("undo", tuple(reversed(back)))):
        for who in order:
            plan.back(kind, user=who)
            turn(who)
