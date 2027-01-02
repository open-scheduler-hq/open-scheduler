"""Gantt plans from templates, an organization's own templates, and copies of plans (M12 spec §4.5) through their
routes: what goes along, what doesn't, and who may."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.storage import Database
from open_scheduler_products.gantt import template_rows, templates
from open_scheduler_products.gantt.templates import BUILT_IN, TemplateDocument, built_in, document_of
from open_scheduler_products.models import (
    DirectoryRow,
    GanttChangeRow,
    GanttPlanRow,
    GanttTaskRow,
    GanttTemplateRow,
    GanttViewRow,
)

from .gantt_chart import Chart, adding, field, linking, marking, status
from .gantt_helpers import API, NOWHERE, PLANS, Gantt, GanttHooks, activate_gantt
from .helpers import OWNER
from .people_helpers import place_at
from .test_gantt_views import EMPTY

TEMPLATES = f"{API}/plan-templates"
STATUSES = [status("open", "todo"), status("busy", "doing"), status("over", "done")]


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda", "vera"))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    """With something of everything that goes along, and of everything that doesn't."""
    made = Chart(gantt, gantt.plan("House", start="2027-03-01", description="Ours", color="#aa3311")["id"])
    fields = [field("cost", "number"), field("trade", "select", options=["Mason", "Roofer"])]
    made.settle(fields=fields, totals={"cost": "sum"}, statuses=STATUSES, words={"task": "Job"})
    shell = adding("Shell")
    dig = adding("Dig", 3, shell["id"], fields={"cost": 500, "trade": "mason"}, color="#112233")
    pour = adding("Pour", 2, shell["id"], deadline="2027-03-20", fields={"cost": 700.5})
    late = adding("Paint", 2, start="2027-03-15")
    done = adding("Shell done", milestone=True)
    links = [linking(dig["id"], pour["id"]), linking(shell["id"], done["id"], lag=2)]
    made.change(shell, dig, pour, late, done, *links, marking("Frost", "2027-03-02", "2027-03-05"))
    made.change({"op": "task.change", "id": dig["id"], "version": 1, "progress": 40, "note": "Mind the pipe"})
    for name, shared in (("Costs", True), ("Mine", False)):
        settings = {**EMPTY, "columns": [{"key": "field:cost"}]}
        gantt.call(
            "POST", f"{PLANS}/{made.id}/views", {"name": name, "shared": shared, "settings": settings}, status=201
        )
    for user, role in (("mona", "manager"), ("edda", "editor"), ("vera", "viewer")):
        gantt.seat(made.id, user, role)
    return made


def _templates(gantt: Gantt, user: str = "pia", *, status: int = 200, **params: Any) -> Any:
    params = {"workspace_id": gantt.workspace, **params}
    return gantt.call("GET", TEMPLATES, status=status, user=user, params=params)


def _save(plan: Chart, name: str = "House", *, user: str = "pia", status: int = 201, **more: Any) -> Any:
    body = {"name": name, **more}
    return plan.gantt.call("POST", f"{PLANS}/{plan.id}/template", body, status=status, user=user)


def _make(gantt: Gantt, template: str | None, *, status: int = 201, user: str = "pia", **more: Any) -> Any:
    return gantt.call("POST", PLANS, {"name": "New", "template": template, **more}, status=status, user=user)


def _copy(plan: Chart, name: str = "Copy", *, user: str = "pia", status: int = 201, **more: Any) -> Any:
    return plan.gantt.call("POST", f"{PLANS}/{plan.id}/copy", {"name": name, **more}, status=status, user=user)


def _views(plan: Chart, user: str = "pia") -> list[Any]:
    found = plan.gantt.call("GET", f"{PLANS}/{plan.id}/views", status=200, user=user)["items"]
    return [(each["name"], each["shared"], each["settings"]["columns"]) for each in found]


def _faults(answer: Any) -> list[tuple[str, list[Any]]]:
    return [(each["code"], each["path"]) for each in answer["errors"]]


def _count(gantt: Gantt, model: Any) -> int:
    with gantt.place.scheduler.db.engine.connect() as connection:
        return connection.scalar(select(func.count()).select_from(model)) or 0


def _bars(plan: Chart) -> dict[str, tuple[Any, Any]]:
    return {task["name"]: (task["start"], task["end"]) for task in plan.read()["tasks"]}


# --- the list ---------------------------------------------------------------------------------------------------------


def test_the_products_own_come_first(gantt: Gantt) -> None:
    found = _templates(gantt)["items"]
    assert [each["id"] for each in found] == list(BUILT_IN)
    english = ["Empty plan", "Client project", "Construction", "Event", "Product launch"]
    assert [each["name"] for each in found] == english
    event = built_in("event", "en")
    assert found[3] == {
        "id": "event",
        "name": "Event",
        "description": event.description,
        "unit": "time",
        "direction": "forward",
        "tasks": event.tasks,
        "days": 1,
        "built_in": True,
        "broken": False,
    }
    assert [(each["tasks"], each["days"]) for each in found[:1]] == [(0, 0)]


def test_they_are_in_the_readers_language(gantt: Gantt) -> None:
    german = ["Leerer Plan", "Kundenprojekt", "Bauprojekt", "Veranstaltung", "Produkteinführung"]
    assert [each["name"] for each in _templates(gantt, language="de")["items"]] == german
    _speak_german(gantt)
    assert [each["name"] for each in _templates(gantt)["items"]] == german, "the organization's, if none is said"
    assert _templates(gantt, language="en")["items"][0]["name"] == "Empty plan"
    _templates(gantt, language="fr", status=422)


def _speak_german(gantt: Gantt) -> None:
    with gantt.place.session() as session, session.write() as s:
        s.scalars(select(DirectoryRow)).one().language = "de"


def test_the_organizations_own_come_after_them_by_name(gantt: Gantt, plan: Chart) -> None:
    for name in ("roof", "Cellar", "Attic"):
        _save(plan, name)
    found = _templates(gantt)["items"][len(BUILT_IN) :]
    assert [(each["name"], each["built_in"]) for each in found] == [(n, False) for n in ("Attic", "Cellar", "roof")]


def test_only_who_makes_plans_sees_them(gantt: Gantt, plan: Chart) -> None:
    _templates(gantt, OWNER)
    _templates(gantt, "max", status=403)
    gantt.seat(plan.id, "max", "manager")
    _templates(gantt, "max", status=403)
    gantt.close_to_everyone()
    _templates(gantt, "max", status=403)


def test_they_are_those_of_a_workspace_of_gantt_plans(gantt: Gantt) -> None:
    other = gantt.call("POST", "/workspaces", {"name": "Lab", "time_zone": "Europe/Berlin"}, status=201)["id"]
    for id in (NOWHERE, other):
        refused = gantt.call("GET", TEMPLATES, status=404, params={"workspace_id": id})
        assert refused["code"] == "not_found"
    gantt.call("GET", TEMPLATES, status=422)


# --- a plan saved as a template ---------------------------------------------------------------------------------------


def test_a_plan_is_saved_as_a_template(gantt: Gantt, plan: Chart) -> None:
    before = plan.read()
    made = _save(plan, "  A   house ", description="How we build")
    assert made == {
        "id": made["id"],
        "name": "A house",
        "description": "How we build",
        "unit": "day",
        "direction": "forward",
        "tasks": 4,
        "days": 16,
        "built_in": False,
        "broken": False,
    }
    assert _templates(gantt)["items"][-1] == made
    assert plan.read() == before and len(plan.history()) == 3


def test_a_new_plan_gets_what_belongs_to_a_template(gantt: Gantt, plan: Chart) -> None:
    template = _save(plan)["id"]
    new = Chart(gantt, _make(gantt, template, start="2028-02-27")["id"])
    there, here = plan.read(), new.read()
    assert (here["name"], here["description"], here["own_role"]) == ("New", None, "manager")
    assert (here["unit"], here["direction"], here["anchor"], here["progress"]) == ("day", "forward", "2028-02-27", 0)
    assert here["settings"] == there["settings"] and here["totals"] == there["totals"] == {"cost": 1200.5}
    assert _bars(new) == {
        "Shell": ("2028-02-27", "2028-03-03"),
        "Dig": ("2028-02-27", "2028-03-01"),
        "Pour": ("2028-03-01", "2028-03-03"),
        "Paint": ("2028-03-12", "2028-03-14"),
        "Shell done": ("2028-03-04", "2028-03-05"),
    }
    tasks = new.tasks()
    assert [task["name"] for task in here["tasks"]] == [task["name"] for task in there["tasks"]]
    assert {name: task["status"] for name, task in tasks.items() if name != "Shell"} == dict.fromkeys(
        ("Dig", "Pour", "Paint", "Shell done"), "open"
    )
    assert (tasks["Dig"]["progress"], tasks["Dig"]["note"], tasks["Dig"]["color"]) == (0, "", "#112233")
    assert tasks["Dig"]["fields"] == {"cost": 500, "trade": "mason"}
    assert tasks["Pour"]["deadline"] == "2028-03-17"
    assert tasks["Dig"]["parent_id"] == tasks["Shell"]["id"]
    assert [(link["type"], link["lag"]) for link in here["links"]].count(("fs", 2)) == 1 and len(here["links"]) == 2
    assert [(p["name"], p["start"], p["end"]) for p in here["periods"]] == [("Frost", "2028-02-28", "2028-03-02")]
    assert _views(new) == [("Costs", True, [{"key": "field:cost"}])]
    assert gantt.seats(new.id) == {"pia": "manager"}
    assert not {task["id"] for task in here["tasks"]} & {task["id"] for task in there["tasks"]}


def test_a_periods_color_goes_along_and_so_does_none(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    plan.change(adding("Dig"), marking("Bare", color=None), marking("Red", color="#aa0000"))
    copied = gantt.call("POST", f"{PLANS}/{plan.id}/copy", {"name": "Again", "start": "2028-02-27"}, status=201)["id"]
    for id in (_make(gantt, _save(plan)["id"], start="2028-02-27")["id"], copied):
        assert {p["name"]: p["color"] for p in Chart(gantt, id).read()["periods"]} == {"Bare": None, "Red": "#aa0000"}


def test_a_new_plan_has_no_history_and_goes_on_as_any(gantt: Gantt, plan: Chart) -> None:
    new = Chart(gantt, _make(gantt, _save(plan)["id"], start="2028-02-27")["id"])
    whole = new.read()
    assert (whole["revision"], whole["can_undo"], new.history()) == (0, False, [])
    dig = new.tasks()["Dig"]
    answer = new.change({"op": "task.place", "id": dig["id"], "version": 1, "duration": 5})
    assert answer["revision"] == 1 and _bars(new)["Shell done"] == ("2028-03-06", "2028-03-07")
    new.back()
    assert {**new.read(), "revision": 0, "can_redo": False, "tasks": None} == {**whole, "tasks": None}


def test_notes_go_along_when_asked_for(gantt: Gantt, plan: Chart) -> None:
    with_notes, without = _save(plan, "With", with_notes=True)["id"], _save(plan, "Without")["id"]
    for template, note in ((with_notes, "Mind the pipe"), (without, "")):
        new = Chart(gantt, _make(gantt, template)["id"])
        assert new.tasks()["Dig"]["note"] == note


def test_nobodys_name_is_in_a_template(gantt: Gantt, plan: Chart) -> None:
    _save(plan, with_notes=True)
    with gantt.place.session() as session, session.read() as s:
        stored = repr(s.scalars(select(GanttTemplateRow)).one().document)
    assert all(account not in stored for account in ("pia", "mona", "edda", "vera", OWNER, "Mine"))
    assert all(task["id"] not in stored for task in plan.read()["tasks"])


def test_a_template_outlives_its_plan(gantt: Gantt, plan: Chart) -> None:
    template = _save(plan)["id"]
    gantt.call("DELETE", f"{PLANS}/{plan.id}", status=204, user="pia")
    assert len(Chart(gantt, _make(gantt, template)["id"]).read()["tasks"]) == 5


def test_an_empty_or_an_archived_plan_is_one_too(gantt: Gantt, plan: Chart) -> None:
    empty = Chart(gantt, gantt.plan("Empty")["id"])
    assert (_save(empty, "Empty")["tasks"], _save(plan)["tasks"]) == (0, 4)
    gantt.call("PATCH", f"{PLANS}/{plan.id}", {"archived": True}, status=200, user="pia")
    assert _save(plan, "Old")["tasks"] == 4


def test_a_view_loses_the_field_that_went(gantt: Gantt, plan: Chart) -> None:
    plan.settle(fields=[], totals={})
    new = Chart(gantt, _make(gantt, _save(plan)["id"])["id"])
    assert _views(new) == [("Costs", True, [])]


def test_a_templates_name_is_there_once(gantt: Gantt, plan: Chart) -> None:
    one, two = _save(plan, "Haus Süd"), _save(plan, "Other")
    for refused in (
        _save(plan, "haus SÜD", status=409),
        gantt.call("PATCH", f"{TEMPLATES}/{two['id']}", {"name": "HAUS süd"}, status=409, user="pia"),
    ):
        assert refused["code"] == "products.gantt_template_name_taken"
        assert refused["params"]["name"].casefold() == "haus süd"
    gantt.call("PATCH", f"{TEMPLATES}/{one['id']}", {"name": "HAUS SÜD"}, status=200, user="pia")
    _save(plan, "Empty plan")  # the product's own have another name in each language
    _save(plan, "", status=422)
    _save(plan, "x" * 201, status=422)
    _save(plan, "Long", description="x" * 2_001, status=422)
    _save(plan, "More", status=422, start="2027-03-01")


def test_there_are_so_many_templates_at_most(gantt: Gantt, plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(template_rows, "MAX_TEMPLATES", 2)
    one = _save(plan, "One")
    _save(plan, "Two")
    refused = _save(plan, "Three", status=409)
    assert (refused["code"], refused["params"]) == ("products.gantt_too_many_templates", {"max": 2})
    gantt.call("PATCH", f"{TEMPLATES}/{one['id']}", {"name": "Still"}, status=200, user="pia")
    gantt.call("DELETE", f"{TEMPLATES}/{one['id']}", status=204, user="pia")
    _save(plan, "Three")


def test_a_template_is_renamed_and_deleted(gantt: Gantt, plan: Chart) -> None:
    made = _save(plan, "House", description="Ours")
    path = f"{TEMPLATES}/{made['id']}"
    assert gantt.call("PATCH", path, {"name": "Hall"}, status=200, user="pia") == {**made, "name": "Hall"}
    said = gantt.call("PATCH", path, {"description": ""}, status=200, user=OWNER)
    assert said == {**made, "name": "Hall", "description": None} == _templates(gantt)["items"][-1]
    assert gantt.call("PATCH", path, {}, status=200, user="pia") == said
    for body in ({"name": ""}, {"unit": "time"}, {"document": {}}):
        gantt.call("PATCH", path, body, status=422, user="pia")
    gantt.call("DELETE", path, status=204, user="pia")
    assert len(_templates(gantt)["items"]) == len(BUILT_IN)
    for method, body in (("PATCH", {"name": "x"}), ("DELETE", None)):
        gone = gantt.call(method, path, body, status=404, user="pia")
        assert gone["code"] == "products.not_a_gantt_template"
        gantt.call(method, f"{TEMPLATES}/blank", body, status=422, user="pia")  # the product's own aren't theirs


def test_who_may_save_change_and_delete(gantt: Gantt, plan: Chart) -> None:
    gantt.give("planner", "user", "edda")
    gantt.give("planner", "user", "vera")
    for user in ("edda", "vera"):  # they make plans, but don't manage this one
        assert _save(plan, user=user, status=403)["code"] == "products.gantt_not_allowed"
    _save(plan, user="mona", status=403)  # she manages it, but makes no plans
    made = _save(plan, user=OWNER)
    path = f"{TEMPLATES}/{made['id']}"
    for user in ("mona", "max"):
        gantt.call("PATCH", path, {"name": "Theirs"}, status=403, user=user)
        gantt.call("DELETE", path, status=403, user=user)
    _nobody_learns_whether_it_is_there(gantt, path)
    gantt.close_to_everyone("mona")
    _nobody_learns_whether_it_is_there(gantt, path)
    gantt.call("PATCH", path, {"name": "Any planner’s"}, status=200, user="edda")
    gantt.call("DELETE", path, status=204, user="vera")


def _nobody_learns_whether_it_is_there(gantt: Gantt, path: str) -> None:
    """Who makes no plans is refused the same for a template that is there and for one that isn't."""
    for method, body in (("PATCH", {"name": "Mine"}), ("DELETE", None)):
        there = gantt.call(method, path, body, status=403, user="max")
        nowhere = gantt.call(method, f"{TEMPLATES}/{NOWHERE}", body, status=403, user="max")
        assert {**there, "instance": None} == {**nowhere, "instance": None}


@pytest.mark.parametrize("document", [{}, [], "gone", {"tasks": "many"}, {"unit": "week"}, {"days": -1}, {"days": 1.5}])
def test_a_template_that_cant_be_shown_is_there_to_be_deleted(gantt: Gantt, plan: Chart, document: Any) -> None:
    """Only the database itself can have such a one: the others stay as they are."""
    first, second = _save(plan, "A house"), _save(plan, "B house", description="Ours")
    with gantt.place.session() as session, session.write() as s:
        row = s.scalars(select(GanttTemplateRow).where(GanttTemplateRow.name == "B house")).one()
        row.document = {**row.document, **document} if document and isinstance(document, dict) else document
    *_, whole, broken = _templates(gantt)["items"]
    assert whole == first and first["broken"] is False
    nothing = {"unit": "day", "direction": "forward", "tasks": 0, "days": 0, "broken": True}
    assert broken == {**second, **nothing}
    path = f"{TEMPLATES}/{second['id']}"
    renamed = gantt.call("PATCH", path, {"name": "C house"}, status=200, user="pia")
    assert renamed == {**broken, "name": "C house"} == _templates(gantt)["items"][-1]
    if not isinstance(document, dict) or not document:
        assert _faults(_make(gantt, second["id"], status=422)) == [("products.gantt_template_broken", ["template"])]
    gantt.call("DELETE", path, status=204, user="pia")
    assert _templates(gantt)["items"][-1] == first


def test_nothing_is_stored_that_couldnt_be_read(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    def doubled(*said: Any, **more: Any) -> TemplateDocument:
        found = document_of(*said, **more)
        return found.model_copy(update={"tasks": [*found.tasks, found.tasks[0]]})

    monkeypatch.setattr(template_rows, "document_of", doubled)
    assert _faults(_save(plan, status=422)) == [("products.gantt_template_broken", [])]
    assert _count(plan.gantt, GanttTemplateRow) == 0


def test_a_copys_refusals_name_no_template(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    """Its request has none."""
    plans = _count(plan.gantt, GanttPlanRow)

    def over(_: Any) -> Any:
        return [("notes", "products.gantt_notes_full", 5)]

    monkeypatch.setattr(templates, "over_limits", over)
    for answer in (_copy(plan, status=422), _save(plan, status=422)):
        assert _faults(answer) == [("products.gantt_notes_full", [])]
    assert _faults(_make(plan.gantt, "event", status=422)) == [("products.gantt_notes_full", ["template"])]
    monkeypatch.undo()
    assert _faults(_copy(plan, start="2199-12-30", status=422)) == [("products.gantt_out_of_range", ["start"])]
    assert _count(plan.gantt, GanttPlanRow) == plans


# --- a new plan from a template ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("language", ["en", "de"])
@pytest.mark.parametrize("id", BUILT_IN)
def test_each_of_the_products_own_makes_a_plan(gantt: Gantt, id: str, language: str) -> None:
    found = built_in(id, language)
    start = "2027-03-01T06:00:00Z" if id == "event" else "2027-03-01"
    plan = Chart(gantt, _make(gantt, id, language=language, start=start)["id"])
    whole = plan.read()
    document = found.template.document
    assert whole["unit"] == document.unit and len(whole["tasks"]) == len(document.tasks)
    assert [task["name"] for task in whole["tasks"]] == [task.name for task in document.tasks]
    assert whole["settings"]["statuses"][0]["name"] == found.template.settings.statuses[0].name
    assert [name for name, *_ in _views(plan)] == sorted((v.name for v in document.views), key=str.casefold)
    if id != "blank":
        assert whole["start"] == start and sum(task["critical"] for task in whole["tasks"]) >= 5
    plan.add("One more", 15)


def test_the_organizations_language_is_the_plans(gantt: Gantt) -> None:
    _speak_german(gantt)
    for template in (None, "blank", "client_project"):
        plan = Chart(gantt, _make(gantt, template)["id"])
        assert plan.read()["settings"]["statuses"][0]["name"] == "Offen"
    english = Chart(gantt, _make(gantt, "blank", language="en")["id"])
    assert english.read()["settings"]["statuses"][0]["name"] == "To do"


def test_blank_is_a_plan_without_a_template(gantt: Gantt) -> None:
    plain, blank = gantt.plan("New", start="2027-03-01"), _make(gantt, "blank", start="2027-03-01")
    assert {**blank, "id": None} == {**plain, "id": None}
    assert _make(gantt, None, unit="time")["unit"] == _make(gantt, "blank", unit="time")["unit"] == "time"


def test_a_template_brings_its_unit(gantt: Gantt) -> None:
    event = _make(gantt, "event", start="2027-03-27T06:00:00Z", time_zone="America/New_York")
    assert (event["unit"], event["time_zone"], event["start"]) == ("time", "America/New_York", "2027-03-27T06:00:00Z")
    assert _make(gantt, "event")["time_zone"] == "Europe/Berlin"
    _make(gantt, "event", unit="time")
    for template, unit in (("event", "day"), ("construction", "time")):
        refused = _make(gantt, template, unit=unit, status=422)
        assert _faults(refused) == [("products.gantt_template_unit", ["unit"])]
    refused = _make(gantt, "construction", time_zone="Europe/Berlin", status=422)
    assert _faults(refused) == [("value.invalid", ["time_zone"])]


def test_a_backward_plan_ends_where_its_end_is(gantt: Gantt) -> None:
    days = built_in("construction", "en").days
    made = _make(gantt, "construction", direction="backward", end="2028-06-01")
    assert (made["direction"], made["end"], made["last_day"]) == ("backward", "2028-06-01", "2028-05-31")
    whole = Chart(gantt, made["id"]).read()
    assert all(task["slack"] >= 0 for task in whole["tasks"]) and days > 200
    assert _make(gantt, "construction", end="2028-06-01")["direction"] == "backward", "its end alone says it"
    refused = _make(gantt, "construction", direction="backward", status=422)
    assert _faults(refused) == [("value.invalid", ["end"])]
    refused = _make(gantt, "construction", direction="forward", end="2028-06-01", status=422)
    assert _faults(refused) == [("value.invalid", ["end"])]


def test_a_backward_plans_template_keeps_its_end(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Fair", direction="backward", end="2027-06-01")["id"])
    plan.chain(("Build", 5), ("Open", 2))
    template = _save(plan, "Fair")
    assert (template["direction"], template["days"]) == ("backward", 7)
    new = Chart(gantt, _make(gantt, template["id"], end="2028-03-02")["id"])
    assert new.read()["direction"] == "backward"
    assert _bars(new) == {"Build": ("2028-02-24", "2028-02-29"), "Open": ("2028-02-29", "2028-03-02")}
    refused = _make(gantt, template["id"], status=422)
    assert _faults(refused) == [("value.invalid", ["end"])]
    turned = Chart(gantt, _make(gantt, template["id"], start="2028-02-24")["id"])
    assert turned.read()["direction"] == "forward" and _bars(turned)["Build"] == ("2028-02-24", "2028-02-29")


def test_a_clock_change_moves_no_distance(gantt: Gantt) -> None:
    """A time plan's distances are real time, as its links' are: what was at 9 is an hour later by the clock."""
    plan = Chart(gantt, gantt.plan("Night", unit="time", start="2027-03-20T20:00:00Z")["id"])
    plan.chain(("Load", 120), ("Drive", 480))
    new = Chart(gantt, _make(gantt, _save(plan, "Night")["id"], start="2027-03-27T20:00:00Z")["id"])
    assert _bars(new)["Drive"] == ("2027-03-27T22:00:00Z", "2027-03-28T06:00:00Z")


def test_what_isnt_there_is_said_at_the_template(gantt: Gantt, plan: Chart) -> None:
    gone = _save(plan)["id"]
    gantt.call("DELETE", f"{TEMPLATES}/{gone}", status=204, user="pia")
    plans = _count(gantt, GanttPlanRow)
    for template in (gone, NOWHERE, "garden", "", "../blank"):
        refused = _make(gantt, template, status=422)
        assert refused["errors"][0]["path"] == ["template"]
        if template:
            assert _faults(refused) == [("products.not_a_gantt_template", ["template"])]
    _make(gantt, "x" * 65, status=422)
    _make(gantt, "blank", language="fr", status=422)
    assert _count(gantt, GanttPlanRow) == plans


def test_dates_beyond_the_calendar_are_refused(gantt: Gantt) -> None:
    for said, at in (({"start": "2199-12-01"}, "start"), ({"end": "1970-02-01"}, "end")):
        refused = _make(gantt, "construction", status=422, **said)
        assert _faults(refused) == [("products.gantt_out_of_range", [at])]
    assert _count(gantt, GanttPlanRow) == _count(gantt, GanttTaskRow) == 0


def test_a_template_that_cant_be_read_says_where(gantt: Gantt, plan: Chart) -> None:
    template = _save(plan)["id"]
    plans = _count(gantt, GanttPlanRow)
    twice = [{"ref": "t2", "name": name, "duration": 1} for name in ("Dig", "Pour")]
    for part, value, where in (("format", 2, "format"), ("tasks", twice, "tasks[1].ref: t2")):
        with gantt.place.session() as session, session.write() as s:
            row = s.scalars(select(GanttTemplateRow)).one()
            kept = row.document
            row.document = {**kept, "plan": {**kept["plan"], part: value}}
        refused = _make(gantt, template, status=422)
        assert _faults(refused) == [("products.gantt_template_broken", ["template"])]
        assert refused["errors"][0]["params"]["where"] == where
        with gantt.place.session() as session, session.write() as s:
            s.scalars(select(GanttTemplateRow)).one().document = kept
    assert _count(gantt, GanttPlanRow) == plans
    assert _templates(gantt)["items"][-1]["id"] == template


def test_only_a_planner_makes_a_plan_from_one(gantt: Gantt, plan: Chart) -> None:
    template = _save(plan)["id"]
    _make(gantt, template, user="mona", status=403)
    _make(gantt, "construction", user="max", status=403)
    assert _make(gantt, template, user=OWNER)["own_role"] == "manager"


# --- a copy of a plan -------------------------------------------------------------------------------------------------


def test_a_plan_is_copied_with_its_notes(gantt: Gantt, plan: Chart) -> None:
    made = _copy(plan, " House   two ", start="2027-04-01")
    there, here = plan.read(), Chart(gantt, made["id"])
    whole = here.read()
    assert made["name"] == whole["name"] == "House two" and made["own_role"] == "manager"
    for key in ("description", "color", "unit", "time_zone", "direction", "access", "settings", "totals"):
        assert whole[key] == there[key], key
    assert (whole["anchor"], whole["progress"], whole["revision"], here.history()) == ("2027-04-01", 0, 0, [])
    assert _bars(here)["Paint"] == ("2027-04-15", "2027-04-17")
    dig = here.tasks()["Dig"]
    assert (dig["note"], dig["progress"], dig["status"]) == ("Mind the pipe", 0, "open")
    assert _views(here) == [("Costs", True, [{"key": "field:cost"}])]
    assert gantt.seats(here.id) == {"pia": "manager"}
    assert plan.read() == there and _count(gantt, GanttTemplateRow) == 0


def test_a_copy_has_the_same_dates_unless_others_are_said(gantt: Gantt, plan: Chart) -> None:
    assert _bars(Chart(gantt, _copy(plan)["id"])) == _bars(plan)
    refused = _copy(plan, end="2027-05-01", status=422)
    assert _faults(refused) == [("value.invalid", ["end"])]
    for start in ("2027-13-01", "2027-03-01T10:00:00Z", "1969-12-31"):
        assert _faults(_copy(plan, start=start, status=422))[0][1] == ["start"]
    _copy(plan, "", status=422)
    _copy(plan, access="open", status=422)
    fair = Chart(gantt, gantt.plan("Fair", direction="backward", end="2027-06-01")["id"])
    fair.chain(("Build", 5), ("Open", 2))
    assert _copy(fair, end="2027-07-01")["last_day"] == "2027-06-30" and _copy(fair)["last_day"] == "2027-05-31"
    assert _faults(_copy(fair, start="2027-07-01", status=422)) == [("value.invalid", ["start"])]


def test_a_time_plans_copy_stays_in_its_time_zone(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Show", unit="time", start="2027-03-20T20:00:00Z", time_zone="Asia/Tokyo")["id"])
    plan.chain(("Load", 120), ("Drive", 480))
    made = _copy(plan, start="2027-03-27T20:05:00Z")
    assert (made["time_zone"], made["end"]) == ("Asia/Tokyo", "2027-03-28T06:05:00Z")


def test_an_archived_plans_copy_is_open(gantt: Gantt, plan: Chart) -> None:
    gantt.call("PATCH", f"{PLANS}/{plan.id}", {"archived": True}, status=200, user="pia")
    assert _copy(plan)["archived"] is False


def test_whoever_sees_a_plan_and_makes_plans_may_copy_it(gantt: Gantt, plan: Chart) -> None:
    _copy(plan, user="vera", status=403)  # she makes no plans
    _copy(plan, user="mona", status=403)
    gantt.give("planner", "user", "vera")
    gantt.give("planner", "user", "max")
    gantt.call("PATCH", f"{PLANS}/{plan.id}", {"access": "restricted"}, status=200, user="pia")
    copied = _copy(plan, user="vera")
    assert copied["access"] == "restricted", "what only some may see isn't opened by a copy"
    assert gantt.seats(copied["id"]) == {"vera": "manager"}
    hidden, nowhere = _copy(plan, user="max", status=404), _copy(Chart(gantt, NOWHERE), user="max", status=404)
    assert {**hidden, "instance": None} == {**nowhere, "instance": None}
    assert hidden["code"] == "products.not_a_gantt_plan"
    hidden, nowhere = _save(plan, user="max", status=404), _save(Chart(gantt, NOWHERE), user="max", status=404)
    assert {**hidden, "instance": None} == {**nowhere, "instance": None}


def test_a_refused_copy_leaves_nothing(gantt: Gantt, plan: Chart) -> None:
    tables = (GanttPlanRow, GanttTaskRow, GanttViewRow, GanttChangeRow)
    before = [_count(gantt, table) for table in tables]
    refused = _copy(plan, start="2199-12-30", status=422)
    assert _faults(refused) == [("products.gantt_out_of_range", ["start"])]
    assert [_count(gantt, table) for table in tables] == before


def test_the_data_of_the_product_goes_with_it(gantt: Gantt, plan: Chart) -> None:
    _save(plan)
    gantt.place.scheduler.delete_tenant("acme")
    assert _count(gantt, GanttTemplateRow) == _count(gantt, GanttViewRow) == 0


def test_a_template_has_an_id_of_the_usual_kind(plan: Chart) -> None:
    assert uuid.UUID(_save(plan)["id"]).version == 7
