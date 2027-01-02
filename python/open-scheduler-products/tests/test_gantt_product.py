"""Gantt plans' declaration and activation (M12 spec §4.1, §5.2, §9): its page, roles and wizard; the first plan; adding
it twice, and deleting its data."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.errors import NotFound, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.access import GANTT_MAKE, PERMISSIONS
from open_scheduler_products.directory import Basics, ensure_directory
from open_scheduler_products.gantt import gantt_product
from open_scheduler_products.gantt.templates import BUILT_IN, built_in
from open_scheduler_products.models import (
    GanttChangeRow,
    GanttLinkRow,
    GanttPeriodRow,
    GanttPlanRow,
    GanttTaskRow,
    GanttTemplateRow,
    GanttViewRow,
)

from .gantt_helpers import API, BASICS, GANTT, PLANS, TABLES, activate_gantt
from .helpers import OWNER
from .people_helpers import Place, place_at

LATE = datetime(2027, 3, 9, 23, 30, tzinfo=UTC)  # in Berlin, 10 March already


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        yield made


def _count(place: Place, tenant: str = "acme") -> dict[str, int]:
    with place.scheduler.db.engine.connect() as connection:
        return {
            m.__tablename__: connection.scalar(
                select(func.count()).select_from(m).where(m.__table__.c.tenant_id == tenant)
            )
            or 0
            for m in TABLES
        }


def test_declaration_names_its_pages_roles_and_wizard() -> None:
    product = gantt_product()
    assert product.id == GANTT and product.uses_people
    assert [(p.id, p.icon, p.delivery["page"], p.permissions) for p in product.pages] == [
        ("home", "chart", "gantt.home", ()),
        ("templates", "grid", "gantt.templates", (GANTT_MAKE, "workspace.admin")),
    ]
    assert product.home == "home"
    assert [(r.id, r.preset, r.permissions, r.organization_permissions) for r in product.roles] == [
        ("member", "viewer", (), ()),
        ("planner", "viewer", (GANTT_MAKE,), ()),
    ]
    assert product.default_roles is not None and product.default_roles.invited == "member"
    assert [(q.key, q.kind, q.required, q.default) for q in product.wizard] == [
        ("first_plan", "text", False, None),
        ("template", "choice", False, "blank"),
    ]
    assert tuple(option.value for option in product.wizard[1].options) == BUILT_IN
    assert GANTT_MAKE == "products.gantt_plan_make" and GANTT_MAKE in {p.name for p in PERMISSIONS}


@pytest.mark.parametrize("answers", [{}, {"first_plan": None}])
def test_without_a_name_no_plan_is_made(place: Place, answers: dict[str, Any]) -> None:
    gantt = activate_gantt(place, answers)
    assert gantt.names(OWNER) == []


@pytest.mark.parametrize("name", ["x" * 201, "a\x00b", "   "])
def test_a_name_no_plan_can_have_is_refused_at_its_question(place: Place, name: str) -> None:
    place.directory()
    with place.session() as session, pytest.raises(ValidationFailed) as refused:
        session.products.activate(GANTT, {"first_plan": name}, parameters=BASICS)
    assert [(i.code, i.path) for i in refused.value.issues] == [("value.invalid", ("answers", "first_plan"))]
    assert place.call("GET", PLANS, status=409)["code"] == "products.gantt_missing"


def test_the_wizards_plan_is_a_day_plan_that_starts_today_where_the_organization_is(db: Database) -> None:
    """Half past eleven at night in UTC is the next day in Berlin."""
    with place_at(db, LATE) as place:
        gantt = activate_gantt(place, {"first_plan": "  Website   relaunch "})
        (plan,) = gantt.call("GET", PLANS, status=200)["items"]
        assert plan["name"] == "Website relaunch"
        assert (plan["unit"], plan["direction"], plan["anchor"]) == ("day", "forward", "2027-03-10")
        assert (plan["access"], plan["owner_id"], plan["own_role"]) == ("open", OWNER, "manager")
        assert gantt.seats(plan["id"]) == {OWNER: "manager"}


@pytest.mark.parametrize("language", ["en", "de"])
def test_the_wizards_plan_starts_from_a_template(place: Place, language: Any) -> None:
    place.hooks.language = language
    with place.session() as session:
        ensure_directory(session, Basics(country="DE", region=None, time_zone="Europe/Berlin", language=language))
        session.products.activate(GANTT, {"first_plan": "Elm Street", "template": "construction"}, parameters=BASICS)
    (plan,) = place.call("GET", PLANS, status=200)["items"]
    assert (plan["name"], plan["anchor"], plan["start"]) == ("Elm Street", "2027-03-10", "2027-03-10")
    tasks = place.call("GET", f"{PLANS}/{plan['id']}", status=200)["tasks"]
    found = built_in("construction", language).template.document
    assert [task["name"] for task in tasks] == [task.name for task in found.tasks]


def test_a_template_without_a_name_gives_the_plan_its_own(place: Place) -> None:
    """Whoever chose one wants a plan, so it isn't passed over without a word."""
    assert activate_gantt(place, {"template": "event"}).names(OWNER) == ["Event"]


def test_a_template_that_isnt_there_is_refused_at_its_question(place: Place) -> None:
    place.directory()
    with place.session() as session, pytest.raises(ValidationFailed) as refused:
        session.products.activate(GANTT, {"first_plan": "Website", "template": "garden"}, parameters=BASICS)
    assert [i.path for i in refused.value.issues] == [("answers", "template")]


def test_everyone_sees_open_plans_and_planners_make_them(place: Place) -> None:
    gantt = activate_gantt(place, {"first_plan": "Website"})
    assert gantt.names("max") == ["Website"]
    for user, may in ((OWNER, True), ("pia", True), ("max", False)):
        state = gantt.call("GET", API, status=200, user=user)
        assert state["can"] == {"make": may}, user
        assert state["user_id"] == user
    assert (state["workspace_id"], state["time_zone"]) == (gantt.workspace, "Europe/Berlin")
    assert (state["week_start"], state["today"]) == (1, "2027-03-10")


def test_people_are_on_its_workspace(place: Place) -> None:
    gantt = activate_gantt(place)
    person = gantt.person("Anna")
    place.run_jobs()
    nodes = gantt.call("GET", f"/workspaces/{gantt.workspace}/nodes", status=200)
    assert person in {n["resource_id"] for n in nodes}


@pytest.mark.parametrize(
    ("language", "name", "statuses"),
    [
        ("en", "Gantt plans", ["To do", "In progress", "Done"]),
        ("de", "Gantt-Pläne", ["Offen", "In Arbeit", "Erledigt"]),
    ],
)
def test_names_are_in_the_organizations_language(place: Place, language: Any, name: str, statuses: list[str]) -> None:
    place.hooks.language = language
    with place.session() as session:
        ensure_directory(session, Basics(country="DE", region=None, time_zone="Europe/Berlin", language=language))
        made = session.products.activate(GANTT, {"first_plan": "Website"}, parameters=BASICS)
    assert made.workspace.name == name
    (plan,) = place.call("GET", PLANS, status=200)["items"]
    found = place.call("GET", f"{PLANS}/{plan['id']}", status=200)["settings"]["statuses"]
    assert [s["name"] for s in found] == statuses
    assert [(s["key"], s["category"]) for s in found] == [("todo", "todo"), ("doing", "doing"), ("done", "done")]


def test_people_takes_the_products_language_when_it_is_set_up_first(place: Place) -> None:
    """Gantt plans as the first product of a German organization: People's fields are German too."""
    place.hooks.language = "de"
    with place.session() as session:
        session.products.activate(GANTT, {}, parameters=BASICS)
    kinds = place.call("GET", "/resource-types", status=200)["items"]
    (person,) = [k for k in kinds if k["external_id"] == "products.person"]
    assert "Kenntnisse" in {f["label"] for f in person["field_defs"]}


def test_adding_it_again_keeps_the_plans_and_makes_no_second_one(place: Place) -> None:
    """Also what switching it off and on comes to here: the plugin's data stays as it was."""
    gantt = activate_gantt(place, {"first_plan": "Website"})
    before = _count(place), gantt.call("GET", PLANS, status=200)
    with place.session() as session:
        again = session.products.activate(GANTT, {"first_plan": "Another"}, parameters=BASICS)
    assert again.created is False and str(again.workspace.id) == gantt.workspace
    assert (_count(place), gantt.call("GET", PLANS, status=200)) == before


def _fill(place: Place, tenant: str) -> None:
    """A row in every table, some of a plan and some of the product."""
    with place.scheduler.session(tenant, User(id=OWNER)) as session, session.write() as s:
        plan = s.scalars(select(GanttPlanRow)).one()
        one, two = uuid.uuid4(), uuid.uuid4()
        s.add_all(
            [
                GanttTaskRow(id=one, plan_id=plan.id, position=0, name="Design", duration=5),
                GanttTaskRow(id=two, plan_id=plan.id, position=1, name="Build", duration=5),
                GanttLinkRow(plan_id=plan.id, source_id=one, target_id=two, type="fs"),
                GanttPeriodRow(plan_id=plan.id, name="Freeze", color="#111111", start=739_000, finish=739_005),
                GanttViewRow(workspace_id=plan.workspace_id, plan_id=plan.id, owner_id="max", name="Mine"),
                GanttViewRow(workspace_id=plan.workspace_id, name="For every plan"),
                GanttTemplateRow(workspace_id=plan.workspace_id, name="Relaunch"),
                GanttChangeRow(plan_id=plan.id, revision=1, kind="edit"),
            ]
        )


def test_deleting_its_data_leaves_no_row(place: Place) -> None:
    activate_gantt(place, {"first_plan": "Website"})
    with place.scheduler.session("globex", User(id=OWNER)) as session:
        session.products.activate(GANTT, {"first_plan": "Theirs"}, parameters=BASICS)
    for tenant in ("acme", "globex"):
        _fill(place, tenant)
    theirs = _count(place, "globex")
    assert min(_count(place).values()) > 0 and min(theirs.values()) > 0
    with place.session() as session:
        session.products.remove(GANTT)
    assert set(_count(place).values()) == {0}
    assert _count(place, "globex") == theirs
    assert place.call("GET", PLANS, status=409)["code"] == "products.gantt_missing"
    with place.session() as session, pytest.raises(NotFound):
        session.products.remove(GANTT)


def test_added_again_after_its_data_was_deleted_it_starts_empty(place: Place) -> None:
    activate_gantt(place, {"first_plan": "Website"})
    with place.session() as session:
        session.products.remove(GANTT)
        session.products.activate(GANTT, {}, parameters=BASICS)
    assert place.call("GET", PLANS, status=200)["items"] == []
