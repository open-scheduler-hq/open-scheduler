"""The sample organization's two Gantt plans (M12 spec §9): a website relaunch that runs forward and is under way,
and a trade fair planned back from its last day. Dates are relative to the day they're made."""

import time
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest

from open_scheduler.storage import Database
from open_scheduler_products.directory import Basics, Language, ensure_directory

from .gantt_helpers import BASICS, GANTT, PLANS, Gantt
from .helpers import OWNER
from .people_helpers import Place, place_at

MADE = datetime(2027, 3, 10, 9, 0, tzinfo=UTC)
TODAY = date(2027, 3, 10)


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db, MADE) as made:
        yield made


def sample(place: Place, language: Language = "en") -> Gantt:
    place.hooks.language = language
    with place.session() as session:
        ensure_directory(session, Basics(country="DE", region=None, time_zone="Europe/Berlin", language=language))
        made = session.products.activate(GANTT, {}, parameters=BASICS, samples=True)
    place.run_jobs()
    return Gantt(place, str(made.workspace.id), {})


def plans(gantt: Gantt) -> dict[str, Any]:
    listed = gantt.call("GET", PLANS, status=200)["items"]
    return {p["direction"]: gantt.call("GET", f"{PLANS}/{p['id']}", status=200) for p in listed}


def day(text: str) -> date:
    return date.fromisoformat(text)


def leaves(plan: dict[str, Any]) -> list[dict[str, Any]]:
    return [t for t in plan["tasks"] if not t["group"]]


def kept(plan: dict[str, Any]) -> None:
    """Every link is kept by the dates as they are shown: checked here, not only by the answer's `broken`."""
    tasks = {t["id"]: t for t in plan["tasks"]}
    for link in plan["links"]:
        assert link["broken"] is False, link
        source, target = tasks[link["source_id"]], tasks[link["target_id"]]
        if not source["start"] or not target["start"]:
            continue

        def point(task: dict[str, Any], side: str) -> date:
            # a milestone is one moment, where it ends
            return day(task["end"] if side == "f" or task["milestone"] else task["start"])

        first, second = link["type"]
        assert point(target, second) >= point(source, first) + timedelta(days=link["lag"]), (
            source["name"],
            link["type"],
            target["name"],
        )


def test_two_plans_are_made_with_the_maker_as_their_manager(place: Place) -> None:
    gantt = sample(place)
    assert gantt.names(OWNER) == ["Trade fair", "Website relaunch"]
    for plan in plans(gantt).values():
        assert (plan["unit"], plan["owner_id"], plan["own_role"]) == ("day", OWNER, "manager")
        assert gantt.seats(plan["id"]) == {OWNER: "manager"}


def test_they_are_in_the_organizations_language(place: Place) -> None:
    gantt = sample(place, "de")
    assert gantt.names(OWNER) == ["Messeauftritt", "Relaunch der Website"]
    website = plans(gantt)["forward"]
    names = {t["name"] for t in website["tasks"]}
    assert {"Konzept", "Gestaltung", "Umsetzung", "Start", "Startschuss"} <= names
    assert [s["name"] for s in website["settings"]["statuses"]] == ["Offen", "In Arbeit", "Erledigt"]


def test_the_website_relaunch_is_under_way_and_shows_what_a_plan_can_say(place: Place) -> None:
    plan = plans(sample(place))["forward"]
    assert day(plan["start"]) == TODAY - timedelta(days=14)
    kept(plan)
    groups = [t for t in plan["tasks"] if t["group"]]
    assert 3 <= len(groups) <= 4
    tasks = leaves(plan)
    assert 12 <= len(tasks) <= 18
    assert len([t for t in tasks if t["milestone"]]) >= 3
    assert len({link["type"] for link in plan["links"]}) >= 3
    assert any(link["lag"] for link in plan["links"])
    assert len([t for t in tasks if t["unscheduled"]]) == 1
    dated = [t for t in tasks if t["start"]]
    over = [t for t in dated if day(t["end"]) <= TODAY]
    late = [t for t in over if t["progress"] < 100]
    assert len(late) == 1 and late[0]["progress"] > 0
    assert all(t["status"] == "done" for t in over if t not in late and not t["milestone"])
    running = [t for t in dated if day(t["start"]) <= TODAY < day(t["end"])]
    assert running and all(0 < t["progress"] < 100 and t["status"] == "doing" for t in running)
    assert all(t["progress"] == 0 for t in dated if day(t["start"]) > TODAY)
    passed = [t for t in dated if t["deadline"] and day(t["deadline"]) < TODAY]
    assert len(passed) == 1 and day(passed[0]["last_day"]) > day(passed[0]["deadline"])
    # the critical path says something: a chain that runs to the end, and work beside it that has room
    ahead = [t for t in dated if t["progress"] < 100]
    assert len([t for t in ahead if t["critical"]]) >= 4
    assert any(not t["critical"] and t["slack"] > 0 for t in ahead)


def test_the_trade_fair_is_planned_back_from_its_last_day(place: Place) -> None:
    plan = plans(sample(place))["backward"]
    assert day(plan["last_day"]) == TODAY + timedelta(days=70)
    assert day(plan["start"]) > TODAY, "it isn't late before it starts"
    kept(plan)
    tasks = leaves(plan)
    assert len([t for t in plan["tasks"] if t["group"]]) >= 3 and len(tasks) >= 12
    assert all(t["start"] and t["progress"] == 0 for t in tasks)
    assert any(t["critical"] for t in tasks) and any(not t["critical"] for t in tasks)
    assert any(link["lag"] for link in plan["links"])


def test_without_samples_there_are_no_plans(place: Place) -> None:
    with place.session() as session:
        ensure_directory(session, Basics(country="DE", region=None, time_zone="Europe/Berlin", language="en"))
        session.products.activate(GANTT, {}, parameters=BASICS)
    assert place.call("GET", PLANS, status=200)["items"] == []


def test_making_them_takes_little(place: Place) -> None:
    place.directory()
    began = time.perf_counter()
    with place.session() as session:
        session.products.activate(GANTT, {}, parameters=BASICS, samples=True)
    assert time.perf_counter() - began < 5
