"""A Gantt plan's settings through their route (M12 spec §3.7, §3.8, §4.4): its own fields, their totals, its statuses
and its wording; what goes with a field or a status, and how all of it is undone and told."""

import json
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import delete, event, select, update

from open_scheduler.engine.fields import FieldDef
from open_scheduler.storage import Database
from open_scheduler_products.gantt.entries import _Names  # pyright: ignore[reportPrivateUsage]
from open_scheduler_products.gantt.refit import misfits
from open_scheduler_products.gantt.settings import MAX_SETTINGS, FieldTypes
from open_scheduler_products.gantt.state import Task
from open_scheduler_products.models import GanttChangeRow, GanttPlanRow

from .gantt_chart import Chart, adding, changing, deleting, field, linking, status
from .gantt_helpers import NOWHERE, PLANS, Gantt, GanttHooks, activate_gantt
from .helpers import OWNER
from .people_helpers import place_at

OURS = [
    {"key": "todo", "name": "To do", "color": "#8a94a6", "category": "todo"},
    {"key": "doing", "name": "In progress", "color": "#4f7cac", "category": "doing"},
    {"key": "done", "name": "Done", "color": "#5b9a78", "category": "done"},
]
BUDGET = field("budget", "number")
TRADE = field("trade", "select", options=["Mason", "Painter", "Roofer"])
REVIEW = status("review", "doing", "In review")


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda", "vera"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    gantt.seat(made.id, "mona", "manager")
    gantt.seat(made.id, "edda", "editor")
    return made


def _faults(answer: Any) -> list[tuple[str, str, Any]]:
    """Of each fault of a 422: its code without the prefix, where, and the reason or category if it has one."""
    return [
        (
            e["code"].removeprefix("products.gantt_"),
            ".".join(map(str, e["path"])),
            e["params"].get("reason") or e["params"].get("category"),
        )
        for e in answer["errors"]
    ]


def _values(plan: Chart) -> dict[str, Any]:
    return {task["name"]: task["fields"] for task in plan.read()["tasks"] if task["fields"]}


def _stored(plan: Chart) -> Any:
    """All of a plan that a person sees, without the numbers that only count."""
    whole = plan.read()
    tasks = [{k: v for k, v in task.items() if k not in ("version", "position")} for task in whole["tasks"]]
    return tasks, {key: whole[key] for key in ("settings", "totals", "periods", "start", "end", "progress")}


# --- what there is ----------------------------------------------------------------------------------------------------


def test_a_plan_has_all_its_settings(gantt: Gantt, plan: Chart) -> None:
    ours = {"fields": [], "totals": {}, "statuses": OURS, "words": {}, "own_tasks": True}
    assert plan.read()["settings"] == ours
    assert gantt.call("GET", PLANS, status=200)["items"][0]["settings"] == ours


def test_an_older_plans_settings_are_filled_up(plan: Chart) -> None:
    """One made before there was more than its statuses."""
    with plan.gantt.place.scheduler.db.engine.begin() as connection:
        mine = GanttPlanRow.id == uuid.UUID(plan.id)
        connection.execute(update(GanttPlanRow).where(mine).values(settings={"statuses": OURS}))
    assert plan.read()["settings"] == {
        "fields": [],
        "totals": {},
        "statuses": OURS,
        "words": {},
        "own_tasks": True,
    }


def test_what_is_sent_changes_and_the_rest_stays(plan: Chart) -> None:
    answer = plan.settle(
        fields=[BUDGET, TRADE], totals={"budget": "sum"}, words={"group": "  Phase ", "groups": "Phases"}
    )
    assert answer["revision"] == 1 and answer["tasks"] == [] and answer["notes"] == []
    assert answer["settings"] == plan.read()["settings"]
    assert [each["key"] for each in answer["settings"]["fields"]] == ["budget", "trade"]
    assert answer["settings"]["words"] == {"group": "Phase", "groups": "Phases"}
    assert answer["settings"]["statuses"] == OURS
    answer = plan.settle(own_tasks=False, fields=[TRADE, {**BUDGET, "label": "Cost"}])
    assert (answer["revision"], answer["settings"]["own_tasks"]) == (2, False)
    assert [each["label"] for each in answer["settings"]["fields"]] == ["Trade", "Cost"]
    assert answer["settings"]["totals"] == {"budget": "sum"}
    assert answer["settings"]["words"] == {"group": "Phase", "groups": "Phases"}


def test_settings_as_they_are_change_nothing(plan: Chart) -> None:
    plan.settle(fields=[BUDGET])
    answer = plan.settle(fields=[BUDGET], statuses=OURS, replace_statuses={"todo": "doing"})
    assert answer["revision"] == plan.read()["revision"] == 1
    assert answer["settings"]["fields"][0]["key"] == "budget"
    assert len(plan.history()) == 1


def test_other_changes_say_nothing_of_the_settings(plan: Chart) -> None:
    plan.settle(fields=[BUDGET])
    assert plan.change(adding("Dig"))["settings"] is None
    assert plan.since(1)["settings"] is None
    assert plan.since(0)["settings"] == plan.read()["settings"]


# --- what can't be ----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("said", "faults"),
    [
        ({"fields": [{**BUDGET, "required": True}]}, [("value.invalid", "fields.0.required", "not_allowed")]),
        ({"fields": [BUDGET, field("a", private=True)]}, [("value.invalid", "fields.1.private", "not_allowed")]),
        ({"fields": [field("a", unique=True)]}, [("value.invalid", "fields.0.unique", "not_allowed")]),
        ({"fields": [{**BUDGET, "unique": True}]}, [("value.invalid", "fields.0.unique", "not_allowed")]),
        ({"fields": [field("a", "principals")]}, [("field.type_not_allowed", "fields.0.type", None)]),
        ({"fields": [field("a", "image")]}, [("field.type_not_allowed", "fields.0.type", None)]),
        ({"fields": [field("a", "resource")]}, [("field.type_not_allowed", "fields.0.type", None)]),
        ({"fields": [field("a", "products.location")]}, [("field.type_not_allowed", "fields.0.type", None)]),
        ({"fields": [field("a", "nobodys.type")]}, [("field.unknown_type", "fields.0.type", None)]),
        ({"fields": [BUDGET, BUDGET]}, [("value.invalid", "fields.1.key", "duplicate_key")]),
        ({"fields": [field("a", "select")]}, [("value.invalid", "fields.0.options", "options_required")]),
        (
            {"fields": [field("a", "select", options=[f"O{n}" for n in range(201)])]},
            [("value.invalid", "fields.0.options", "too_many")],
        ),
        ({"fields": [field(f"f{n}") for n in range(51)]}, [("value.invalid", "fields", "too_long")]),
        ({"fields": [field("a", label="A\x00")]}, [("value.invalid", "fields", "nul_character")]),
        ({"totals": {"budget": "sum"}}, [("value.invalid", "totals.budget", "not_a_number")]),
        ({"fields": [TRADE], "totals": {"trade": "sum"}}, [("value.invalid", "totals.trade", "not_a_number")]),
        ({"fields": [BUDGET], "totals": {"budget": "most"}}, [("value.invalid", "totals.budget", "literal_error")]),
        ({"statuses": []}, [("status_needed", "statuses", "todo"), ("status_needed", "statuses", "done")]),
        ({"statuses": [OURS[0], REVIEW]}, [("status_needed", "statuses", "done")]),
        ({"statuses": [*OURS, OURS[0]]}, [("value.invalid", "statuses.3.key", "duplicate_key")]),
        (
            {"statuses": [*OURS, status("Re view", "doing")]},
            [("value.invalid", "statuses.3.key", "string_pattern_mismatch")],
        ),
        ({"statuses": [*OURS, status("review", "doing", " ")]}, [("value.invalid", "statuses.3.name", "empty")]),
        (
            {"statuses": [*OURS, *(status(f"s{n}", "doing") for n in range(28))]},
            [("value.invalid", "statuses", "too_long")],
        ),
        (
            {"statuses": [OURS[0], OURS[2]], "replace_statuses": {"doing": "gone"}},
            [("status_unknown", "replace_statuses.doing", None)],
        ),
        ({"words": {"group": "P" * 61}}, [("value.invalid", "words.group", "string_too_long")]),
        ({"words": {"group": ""}}, [("value.invalid", "words.group", "string_too_short")]),
        ({"words": {"group": None}}, [("value.invalid", "words.group", "string_type")]),
        ({"words": {"chart": "Map"}}, [("value.invalid", "words.chart", "extra_forbidden")]),
        ({"access": "open"}, [("value.invalid", "access", "extra_forbidden")]),
    ],
)
def test_settings_that_cannot_be_are_refused(plan: Chart, said: dict[str, Any], faults: list[Any]) -> None:
    plan.add("Dig")
    before = plan.read()
    for dry_run in (True, False):
        assert _faults(plan.settle(status=422, dry_run=dry_run, **said)) == faults
    assert plan.read() == before


# --- a field that goes or changes -------------------------------------------------------------------------------------


def test_a_field_that_goes_takes_its_values_and_its_total(plan: Chart) -> None:
    plan.settle(fields=[BUDGET, TRADE], totals={"budget": "sum"})
    a, b, c = (
        adding(name, 2, fields=fields)
        for name, fields in (("A", {"budget": 5, "trade": "mason"}), ("B", {"budget": 7}), ("C", {}))
    )
    plan.change(a, b, c)
    before = plan.read()
    assert before["totals"] == {"budget": 12}
    tried = plan.settle(fields=[TRADE], dry_run=True)
    assert tried == {"fields": {"budget": 2}, "statuses": {}} and plan.read() == before
    answer = plan.settle(fields=[TRADE])
    assert {task["id"]: (task["fields"], task["version"]) for task in answer["tasks"]} == {
        a["id"]: ({"trade": "mason"}, 2),
        b["id"]: ({}, 2),
    }
    assert answer["settings"]["totals"] == {} and answer["plan"]["totals"] == {} == plan.read()["totals"]
    plan.settle(fields=[TRADE, BUDGET])  # the same key again: what it held is gone
    assert _values(plan) == {"A": {"trade": "mason"}}


def test_an_unused_field_goes_too(plan: Chart) -> None:
    plan.settle(fields=[BUDGET])
    assert plan.settle(fields=[], dry_run=True) == {"fields": {"budget": 0}, "statuses": {}}


@pytest.mark.parametrize(
    ("was", "new", "left", "lost"),
    [
        (TRADE, field("trade", "select", options=["Mason"]), {"A": "mason", "B": None, "C": None}, 2),
        (TRADE, field("trade"), {"A": "mason", "B": "painter", "C": "roofer"}, 0),
        (TRADE, field("trade", "number"), {"A": None, "B": None, "C": None}, 3),
        (
            TRADE,
            {**TRADE, "label": "Craft", "description": "Who does it"},
            {"A": "mason", "B": "painter", "C": "roofer"},
            0,
        ),
        (TRADE, {**TRADE, "multiple": True}, {"A": None, "B": None, "C": None}, 3),
    ],
)
def test_a_changed_field_keeps_the_values_that_fit(
    plan: Chart, was: Any, new: Any, left: dict[str, Any], lost: int
) -> None:
    plan.settle(fields=[was])
    plan.change(*(adding(n, fields={"trade": v}) for n, v in (("A", "mason"), ("B", "painter"), ("C", "roofer"))))
    tried = plan.settle(fields=[new], dry_run=True)
    assert tried == {"fields": {"trade": lost} if lost else {}, "statuses": {}}
    answer = plan.settle(fields=[new])
    assert len(answer["tasks"]) == lost
    assert {name: task["fields"].get("trade") for name, task in plan.tasks().items()} == left


def test_a_group_has_no_value_left_in_a_field_that_gets_numbers() -> None:
    """A plugin's type may have numbers too: a group had such a value, but has none in a number field."""
    dug = Task(uuid.uuid4(), "Dig", duration=2, status="todo", fields={"size": 3})
    phase = Task(uuid.uuid4(), "Phase", children=[dug], fields={"size": 5})
    dug.parent = phase
    was, now = ([FieldDef(key="size", label="Size", type=type)] for type in ("kinds.size", "number"))
    assert misfits([phase, dug], was, now, FieldTypes()) == {phase.id: {"size": None}}


def test_a_list_keeps_the_options_that_are_left(plan: Chart) -> None:
    plan.settle(fields=[{**TRADE, "multiple": True}])
    plan.change(adding("A", fields={"trade": ["mason", "painter"]}), adding("B", fields={"trade": ["painter"]}))
    fewer = {**field("trade", "select", options=["Mason", "Roofer"]), "multiple": True}
    assert plan.settle(fields=[fewer], dry_run=True)["fields"] == {"trade": 2}
    plan.settle(fields=[fewer])
    assert _values(plan) == {"A": {"trade": ["mason"]}}


# --- a status that goes or changes ------------------------------------------------------------------------------------


def test_a_used_status_goes_only_with_another_in_its_place(plan: Chart) -> None:
    plan.settle(statuses=[*OURS, REVIEW])
    a, b = plan.add("A", 2), plan.add("B", 2)
    plan.change(*(changing(id, 1, status="review", progress=40) for id in (a, b)))
    before = plan.read()
    assert plan.settle(statuses=OURS, dry_run=True) == {"fields": {}, "statuses": {"review": 2}}
    refused = plan.settle(statuses=OURS, status=409)
    assert refused["code"] == "products.gantt_status_used"
    assert refused["params"] == {"key": "review", "name": "In review", "count": 2}
    assert plan.read() == before
    answer = plan.settle(statuses=OURS, replace_statuses={"review": "doing"})
    assert {(t["status"], t["progress"], t["version"]) for t in answer["tasks"]} == {("doing", 40, 3)}


def test_an_unused_status_goes_as_it_is(plan: Chart) -> None:
    plan.settle(statuses=[*OURS, REVIEW])
    assert plan.settle(statuses=OURS, dry_run=True)["statuses"] == {"review": 0}
    assert plan.settle(statuses=OURS)["settings"]["statuses"] == OURS


def test_a_replaced_status_sets_the_progress_as_choosing_it_does(plan: Chart) -> None:
    plan.settle(statuses=[*OURS, REVIEW])
    a, b = plan.chain(("A", 2), ("B", 2))
    plan.change(changing(a, 1, status="review", progress=40))
    plan.settle(statuses=OURS, replace_statuses={"review": "done"})
    assert (plan.task(a)["status"], plan.task(a)["progress"], plan.task(a)["held_by"]) == ("done", 100, "finished")
    others = [OURS[0], status("billed", "done"), REVIEW]
    plan.settle(statuses=others, replace_statuses={"done": "review", "doing": "review"})
    assert (plan.task(a)["status"], plan.task(a)["progress"]) == ("review", 0)
    assert plan.task(b)["status"] == "todo"


def test_a_status_with_another_category_takes_its_tasks_along(plan: Chart) -> None:
    plan.settle(statuses=[*OURS, REVIEW])
    a = plan.add("A", 2)
    plan.change(changing(a, 1, status="review", progress=40))
    plan.settle(statuses=[*OURS, {**REVIEW, "category": "done"}])
    assert plan.task(a)["progress"] == 100 and plan.read()["progress"] == 100
    plan.settle(statuses=[*OURS, {**REVIEW, "category": "todo"}])
    assert plan.task(a)["progress"] == 0


def test_the_first_status_of_a_category_is_a_new_tasks(plan: Chart) -> None:
    plan.settle(statuses=[status("idea", "todo"), *OURS])
    assert plan.task(plan.add("A"))["status"] == "idea"


# --- who, and when ----------------------------------------------------------------------------------------------------


def test_only_managers_change_settings(gantt: Gantt, plan: Chart) -> None:
    gantt.seat(plan.id, "vera", "viewer")
    for user in ("vera", "edda", "max"):
        for dry_run in (False, True):
            assert plan.settle(own_tasks=False, user=user, status=403, dry_run=dry_run)["code"] == (
                "products.gantt_not_allowed"
            )
    plan.settle(own_tasks=False, user="mona")
    plan.settle(own_tasks=True, user=OWNER)
    assert plan.read(user="vera")["settings"]["own_tasks"] is True


def test_a_restricted_plan_is_not_there_for_others(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Secret", access="restricted")["id"])
    for dry_run in (False, True):
        refused = plan.settle(own_tasks=False, user="max", status=404, dry_run=dry_run)
        nowhere = Chart(gantt, NOWHERE).settle(own_tasks=False, user="max", status=404, dry_run=dry_run)
        assert {**refused, "instance": None} == {**nowhere, "instance": None}


def test_an_archived_plans_settings_stay(gantt: Gantt, plan: Chart) -> None:
    gantt.call("PATCH", f"{PLANS}/{plan.id}", {"archived": True}, status=200, user="pia")
    for dry_run in (False, True):
        refused = plan.settle(own_tasks=False, status=409, dry_run=dry_run)
        assert refused["code"] == "products.gantt_archived"


def test_settings_somebody_changed_since_are_not_overwritten(plan: Chart) -> None:
    plan.settle(fields=[BUDGET])
    seen = plan.read(user="mona")["revision"]
    plan.settle(fields=[BUDGET, TRADE])
    for dry_run in (False, True):
        refused = plan.settle(fields=[BUDGET], revision=seen, user="mona", status=412, dry_run=dry_run)
        assert refused["code"] == "products.gantt_plan_stale"
    # Also where what was sent doesn't go with what is there now.
    plan.settle(fields=[TRADE])
    assert plan.settle(totals={"budget": "sum"}, revision=seen, user="mona", status=412)
    assert plan.settle(totals={"budget": "sum"}, revision=plan.read()["revision"], user="mona", status=422)


def test_tasks_that_moved_since_outdate_no_settings(plan: Chart) -> None:
    seen = plan.read()["revision"]
    plan.change(adding("Dig"), user="edda")
    assert plan.settle(fields=[BUDGET], revision=seen)["revision"] == seen + 2


def test_settings_sent_again_are_saved_once(plan: Chart) -> None:
    """After a lost answer: the revision is from before the first time."""
    first = plan.settle(fields=[BUDGET], revision=0)
    again = plan.settle(fields=[BUDGET], revision=0)
    assert (again["revision"], again["settings"]) == (first["revision"], first["settings"])


def test_a_revision_the_history_does_not_reach_back_to_is_outdated(plan: Chart) -> None:
    plan.add("Dig")
    plan.add("Pour")
    with plan.gantt.place.scheduler.db.engine.begin() as connection:
        connection.execute(delete(GanttChangeRow).where(GanttChangeRow.revision == 1))
    assert plan.settle(fields=[BUDGET], revision=0, status=412)
    assert plan.settle(fields=[BUDGET], revision=9, status=412)
    plan.settle(fields=[BUDGET], revision=1)


def test_who_sees_the_plan_hears_of_its_settings(plan: Chart) -> None:
    def heard(user: str) -> int:
        with plan.gantt.place.session(user) as session:
            sent = session.live.changes(session.live.open(uuid.UUID(plan.gantt.workspace)), 0).items
        return sum("products.gantt_plan_changed" in str(ops) for _, ops in sent)

    made = heard("max")
    plan.settle(fields=[BUDGET], dry_run=True)
    assert heard("max") == made
    plan.settle(fields=[BUDGET])
    assert heard("max") == made + 1 == heard("pia")


# --- undo and redo ----------------------------------------------------------------------------------------------------


def test_an_undo_brings_a_field_back_with_its_values(plan: Chart) -> None:
    plan.settle(fields=[BUDGET, TRADE], totals={"budget": "sum"}, statuses=[*OURS, REVIEW], words={"task": "Step"})
    a, b = plan.chain(("A", 2), ("B", 2))
    plan.change(changing(a, 1, fields={"budget": 5, "trade": "mason"}, status="review", progress=20))
    stood = _stored(plan)
    plan.settle(fields=[BUDGET], totals={}, statuses=OURS, words={}, replace_statuses={"review": "done"})
    after = _stored(plan)
    assert after != stood
    answer = plan.back()
    assert _stored(plan) == stood and answer["settings"] == stood[1]["settings"]
    assert answer["plan"]["totals"] == {"budget": 5} and [task["id"] for task in answer["tasks"]] == [a]
    plan.back("redo")
    assert _stored(plan) == after
    plan.back()
    assert _stored(plan) == stood and plan.task(b)["version"] == 1


def test_an_undo_changes_only_the_part_that_was_changed(plan: Chart) -> None:
    plan.settle(fields=[BUDGET])
    plan.settle(words={"task": "Step"}, user="mona")
    plan.back()
    settings = plan.read()["settings"]
    assert (settings["fields"], settings["words"]) == ([], {"task": "Step"})


def test_settings_others_changed_since_are_not_undone(plan: Chart) -> None:
    plan.settle(fields=[BUDGET])
    plan.settle(fields=[BUDGET, TRADE], user="mona")
    refused = plan.back(status=409)
    assert refused["code"] == "products.gantt_undo_settings_changed"
    assert refused["params"] == {"who": "person", "person": "Mona", "change": plan.history()[1]["id"]}
    plan.back(skip=refused["params"]["change"], status=409)  # leaves nothing of hers
    assert plan.read()["can_undo"] is False


def test_a_total_somebody_set_since_keeps_its_field(plan: Chart) -> None:
    plan.settle(fields=[BUDGET])
    plan.settle(totals={"budget": "max"}, user="mona")
    assert plan.back(status=409)["code"] == "products.gantt_undo_settings_changed"


def test_a_value_somebody_gave_since_keeps_its_field(plan: Chart) -> None:
    a = plan.add("A")
    plan.settle(fields=[BUDGET], statuses=[*OURS, REVIEW])
    plan.change(changing(a, 1, fields={"budget": 5}), user="edda")
    refused = plan.back(status=409)
    assert refused["code"] == "products.gantt_undo_changed"
    assert (refused["params"]["name"], refused["params"]["person"]) == ("A", "Edda")
    plan.change(changing(a, 2, fields={"budget": None}, status="review"), user="edda")
    assert plan.back(status=409)["params"]["name"] == "A"
    plan.change(changing(a, 3, status="doing"), user="edda")
    plan.back()
    assert plan.read()["settings"]["fields"] == [] and plan.task(a)["status"] == "doing"


def test_a_milestone_somebody_made_since_is_not_half_done(plan: Chart) -> None:
    a = plan.add("A", 2)
    plan.change(changing(a, 1, status="doing", progress=40))
    plan.settle(statuses=[OURS[0], OURS[2]], replace_statuses={"doing": "done"})
    plan.change(changing(a, 3, milestone=True), user="edda")
    refused = plan.back(status=409)
    assert refused["code"] == "products.gantt_undo_changed"
    assert (refused["params"]["name"], refused["params"]["person"]) == ("A", "Edda")
    plan.change(changing(a, 4, milestone=False, duration=2), user="edda")
    plan.back()
    assert (plan.task(a)["status"], plan.task(a)["progress"]) == ("doing", 40)


def test_what_others_set_since_stays_when_settings_go_back(plan: Chart) -> None:
    plan.settle(statuses=[*OURS, REVIEW], fields=[BUDGET])
    a, b, c = (plan.add(name, 2) for name in "ABC")
    plan.change(*(changing(id, 1, status="review", fields={"budget": 3}) for id in (a, b, c)))
    plan.settle(statuses=OURS, fields=[], replace_statuses={"review": "doing"})
    plan.change(changing(a, 3, status="done"), deleting(b, 3), user="edda")
    plan.change(adding("In C", parent=c), user="edda")
    plan.back()
    tasks = plan.tasks()
    assert tasks.keys() == {"A", "C", "In C"}
    assert (tasks["A"]["status"], tasks["A"]["progress"], tasks["A"]["fields"]) == ("done", 100, {"budget": 3})
    assert (tasks["C"]["status"], tasks["C"]["fields"]) == (None, {})  # a group has neither


def test_a_value_is_not_put_into_a_field_that_others_changed(plan: Chart) -> None:
    plan.settle(fields=[TRADE], statuses=[*OURS, REVIEW])
    a = plan.add("A", fields={"trade": "mason"})
    plan.change(changing(a, 1, fields={"trade": "painter"}))
    plan.settle(fields=[field("trade", "select", options=["Painter"])], user="mona")
    refused = plan.back(status=409)
    assert (refused["code"], refused["params"]["person"]) == ("products.gantt_undo_settings_changed", "Mona")


def test_a_status_others_took_away_does_not_come_back(plan: Chart) -> None:
    plan.settle(statuses=[*OURS, REVIEW])
    a = plan.add("A")
    plan.change(changing(a, 1, status="review"))
    plan.change(changing(a, 2, status="doing"))
    plan.settle(statuses=OURS, user="mona")
    assert plan.back(status=409)["code"] == "products.gantt_undo_settings_changed"


def test_a_deleted_task_comes_back_into_a_plan_with_other_settings(plan: Chart) -> None:
    """Its field and its status went while nobody had them."""
    plan.settle(statuses=[*OURS, REVIEW], fields=[BUDGET, TRADE])
    a = plan.add("A", 2, fields={"budget": 3, "trade": "mason"})
    plan.change(changing(a, 1, status="review", progress=30))
    plan.change(deleting(a, 2))
    plan.settle(statuses=OURS, fields=[TRADE], user="mona")
    plan.back()
    task = plan.task(a)
    assert (task["status"], task["progress"], task["fields"]) == ("doing", 30, {"trade": "mason"})
    plan.back("redo")
    plan.settle(statuses=[OURS[0], {**OURS[1], "category": "done"}], user="mona")
    plan.back()
    assert (plan.task(a)["status"], plan.task(a)["progress"]) == ("doing", 100)


def test_settings_do_not_stand_in_the_way_of_taking_a_new_task_back(plan: Chart) -> None:
    plan.settle(fields=[BUDGET])
    plan.add("A", fields={"budget": 3})
    plan.settle(fields=[], user="mona")
    plan.back()
    assert plan.read()["tasks"] == []
    plan.back(user="mona")
    assert plan.read()["settings"]["fields"][0]["key"] == "budget"


def test_who_is_no_manager_any_more_undoes_their_other_changes(gantt: Gantt, plan: Chart) -> None:
    a = plan.add("A")
    plan.change(changing(a, 1, name="B"), user="mona")
    plan.settle(fields=[BUDGET], user="mona")
    gantt.seat(plan.id, "mona", "editor")
    plan.back(user="mona")
    assert plan.task(a)["name"] == "A" and plan.read()["settings"]["fields"]
    assert plan.read(user="mona")["can_undo"] is False
    gantt.seat(plan.id, "mona", "manager")
    plan.back(user="mona")
    assert plan.read()["settings"]["fields"] == []


# --- the history in words ---------------------------------------------------------------------------------------------


def _said(change: Any) -> list[tuple[Any, ...]]:
    return [(f["field"], f["label"], f["before"], f["after"], f["before_label"], f["after_label"]) for f in change]


def test_a_value_is_told_by_the_names_of_now(plan: Chart) -> None:
    plan.settle(fields=[BUDGET, TRADE], statuses=[*OURS, REVIEW])
    a = plan.add("A", fields={"trade": "mason"})
    plan.change(changing(a, 1, fields={"budget": 5, "trade": "painter"}, status="review", name="B"))
    (change,) = plan.history()[0]["tasks"]
    assert _said(change["fields"]) == [
        ("name", None, "A", "B", None, None),
        ("status", None, "todo", "review", "To do", "In review"),
        ("field:budget", "Budget", None, 5, None, None),
        ("field:trade", "Trade", "mason", "painter", "Mason", "Painter"),
    ]
    renamed = {**TRADE, "label": "Craft", "options": [{"value": "mason", "label": "Bricklayer"}]}
    plan.settle(fields=[renamed], statuses=OURS, replace_statuses={"review": "doing"})
    (change,) = plan.history()[1]["tasks"]
    assert _said(change["fields"])[1:] == [
        ("status", None, "todo", "review", "To do", "In review"),
        ("field:budget", "Budget", None, 5, None, None),
        ("field:trade", "Craft", "mason", "painter", "Bricklayer", "Painter"),
    ]


def test_a_list_and_a_long_text_are_told_shortly(plan: Chart) -> None:
    plan.settle(fields=[{**TRADE, "multiple": True}, field("why")])
    a = plan.add("A")
    plan.change(changing(a, 1, fields={"trade": ["mason", "roofer"], "why": "x" * 300}))
    (change,) = plan.history()[0]["tasks"]
    assert _said(change["fields"]) == [
        ("field:trade", "Trade", None, ["mason", "roofer"], None, "Mason, Roofer"),
        ("field:why", "Why", None, "x" * 200 + "…", None, None),
    ]


def test_what_became_of_the_settings_is_told(plan: Chart) -> None:
    plan.settle(fields=[BUDGET, TRADE, field("why")], words={"task": "Step"})
    craft = {**TRADE, "label": "Craft", "options": TRADE["options"][:2]}
    plan.settle(
        fields=[craft, BUDGET, field("who")],
        totals={"budget": "sum"},
        statuses=[OURS[1], OURS[0], {**OURS[2], "name": "Finished"}, REVIEW],
        words={"tasks": "Steps"},
        own_tasks=False,
    )
    said = {(each["part"], each["key"]): each for each in plan.history()[0]["settings"]}
    told = {at: (each["name"], each["change"], _said(each["fields"])) for at, each in said.items()}
    assert told == {
        ("field", "trade"): (
            "Craft",
            "changed",
            [
                ("label", None, "Trade", "Craft", None, None),
                ("options", None, ["Mason", "Painter", "Roofer"], ["Mason", "Painter"], None, None),
            ],
        ),
        ("field", "why"): ("Why", "deleted", []),
        ("field", "who"): ("Who", "added", []),
        ("fields", None): (None, "changed", []),
        ("totals", None): (None, "changed", [("field:budget", "Budget", None, "sum", None, None)]),
        ("status", "done"): ("Finished", "changed", [("name", None, "Done", "Finished", None, None)]),
        ("status", "review"): ("In review", "added", []),
        ("statuses", None): (None, "changed", []),
        ("words", None): (
            None,
            "changed",
            [("task", None, "Step", None, None, None), ("tasks", None, None, "Steps", None, None)],
        ),
        ("own_tasks", None): (None, "changed", [("own_tasks", None, True, False, None, None)]),
    }


def _asked(plan: Chart) -> tuple[int, list[Any]]:
    """The first four changes of the plan as the history tells them, and how many statements that took."""
    asked: list[str] = []
    engine = plan.gantt.place.scheduler.db.engine

    def listen(_c: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        asked.append(statement)

    event.listen(engine, "before_cursor_execute", listen)
    try:
        page = plan.history(cursor="5")
        return len(asked), page
    finally:
        event.remove(engine, "before_cursor_execute", listen)


def test_older_settings_are_read_once_for_a_page_however_many_there_are(plan: Chart) -> None:
    """Names of what is gone are looked for in them, and those of what never was there too."""
    plan.settle(fields=[TRADE, field("why")])
    a = plan.add("A", fields={"trade": "mason", "why": "mason"})
    plan.change(changing(a, 1, fields={"trade": "painter", "why": "painter"}))
    plan.settle(fields=[])
    few, page = _asked(plan)
    assert [entry["revision"] for entry in page] == [4, 3, 2, 1]
    for n in range(30):
        plan.settle(fields=[field(f"f{n}")])
    many, page = _asked(plan)
    assert _said(page[1]["tasks"][0]["fields"]) == [
        ("field:trade", "Trade", "mason", "painter", "Mason", "Painter"),
        ("field:why", "Why", "mason", "painter", None, None),
    ]
    assert many == few


def test_a_text_is_no_option(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    """Nothing is looked up for a field that isn't a select: a long list of texts would read all older settings."""
    plan.settle(fields=[field("why")])
    a = plan.add("A", fields={"why": "mason"})
    plan.change(changing(a, 1, fields={"why": "painter"}))
    looked, find = list[tuple[str, ...]](), _Names.find

    def watched(self: _Names, *of: str) -> str | None:
        looked.append(of)
        return find(self, *of)

    monkeypatch.setattr(_Names, "find", watched)
    plan.history()
    assert looked and {of[0] for of in looked} == {"field"}


def test_a_change_of_many_values_lists_some(plan: Chart) -> None:
    plan.settle(fields=[BUDGET])
    plan.change(*(adding(f"T{n}", fields={"budget": n}) for n in range(60)))
    plan.settle(fields=[])
    entry = plan.history()[0]
    assert (len(entry["tasks"]), entry["task_count"]) == (50, 60)
    assert [each["change"] for each in entry["settings"]] == ["deleted"]
    assert json.dumps(entry).count('"Budget"') == 51


# --- how large they may be --------------------------------------------------------------------------------------------


def _large(key: str, count: int) -> dict[str, Any]:
    return field(key, "select", options=[f"{n:03}{'x' * 100}" for n in range(count)])


def test_settings_take_at_most_so_many_characters(plan: Chart) -> None:
    """Every answer with the plan, and its row in the list, has them all."""
    fields = [_large(f"large{n}", 100) for n in range(4)]
    plan.settle(fields=fields)
    stood = plan.read()
    refused = plan.settle(fields=[*fields, *(_large(f"more{n}", 100) for n in range(4))], status=422)
    (issue,) = refused["errors"]
    assert (issue["code"], issue["path"]) == ("products.gantt_settings_full", ["settings"])
    assert issue["params"] == {"max": MAX_SETTINGS} and MAX_SETTINGS == 100_000
    assert plan.read() == stood


def test_an_undo_makes_them_no_larger_either(plan: Chart) -> None:
    half = [_large(f"large{n}", 104) for n in range(4)]
    statuses = [status(f"s{n}{'x' * 60}", "doing", "x" * 60) for n in range(27)]
    plan.settle(fields=half)
    size = len(json.dumps(plan.read()["settings"], ensure_ascii=False))
    assert size < MAX_SETTINGS < size + len(json.dumps(statuses))  # so one more of the others is too much
    plan.settle(fields=[])
    plan.settle(statuses=[*OURS, *statuses], user="mona")
    refused = plan.back(status=422)
    assert [issue["code"] for issue in refused["errors"]] == ["products.gantt_settings_full"]


def test_a_change_of_settings_alone_can_be_undone_and_is_listed(plan: Chart) -> None:
    plan.settle(own_tasks=False)
    assert plan.read()["can_undo"] is True and [entry["revision"] for entry in plan.history()] == [1]


def test_settings_never_reach_another_plan(gantt: Gantt, plan: Chart) -> None:
    other = Chart(gantt, gantt.plan("Other")["id"])
    plan.settle(fields=[BUDGET], statuses=[*OURS, REVIEW])
    assert other.read()["settings"]["fields"] == [] and other.read()["revision"] == 0
    with gantt.place.scheduler.db.engine.connect() as connection:
        rows = connection.execute(select(GanttPlanRow.name, GanttPlanRow.settings)).all()
    assert {name: len(settings.get("fields", ())) for name, settings in rows} == {"Website": 1, "Other": 0}


def test_dates_follow_a_status_that_was_replaced(plan: Chart) -> None:
    """Finished, a task keeps its start; not finished any more, its links move it."""
    a, b = adding("A", 3), adding("B", 2, start="2027-03-02")
    plan.change(a, b)
    plan.change(changing(b["id"], 1, status="done"), linking(a["id"], b["id"]))
    assert plan.task(b["id"])["start"] == "2027-03-02"
    plan.settle(statuses=[OURS[0], status("billed", "done")], replace_statuses={"done": "todo", "doing": "todo"})
    assert plan.task(b["id"])["start"] == "2027-03-04" and plan.read()["last_day"] == "2027-03-05"
    plan.back()
    assert plan.task(b["id"])["start"] == "2027-03-02"
