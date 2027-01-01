"""What the list of Gantt plans says of each (M12 spec §5.1): its next milestone, and how many of its tasks are late."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import event, update

from open_scheduler.storage import Database
from open_scheduler_products.models import GanttPlanRow, GanttTaskRow

from .gantt_chart import Chart, adding
from .gantt_helpers import PLANS, Gantt, GanttHooks, activate_gantt
from .helpers import NOW
from .people_helpers import place_at


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:  # it's 9 o'clock on 10 March 2027 in Berlin
        yield activate_gantt(place)


def listed(gantt: Gantt, *, user: str = "max") -> dict[str, tuple[Any, int]]:
    """Each plan's next milestone, as its name and date, and its late tasks."""
    found = gantt.call("GET", PLANS, status=200, user=user)["items"]
    nexts = {p["name"]: p["next_milestone"] for p in found}
    return {p["name"]: ((n["name"], n["date"]) if (n := nexts[p["name"]]) else None, p["late"]) for p in found}


def milestone(name: str, start: str | None = None, **more: Any) -> dict[str, Any]:
    return adding(name, milestone=True, **({"start": start} if start else {}), **more)


def test_the_next_milestone_is_the_first_that_is_not_reached(gantt: Gantt) -> None:
    gantt.plan("Empty")
    plan = Chart(gantt, gantt.plan("Shop", start="2027-03-10")["id"])
    done, soon, later = (
        milestone("Kick-off", "2027-03-11"),
        milestone("Beta", "2027-03-20"),
        milestone("Launch", "2027-04-01"),
    )
    off = milestone("Some day", unscheduled=True)
    plan.change(later, soon, done, off, adding("Work", 2))
    plan.change({"op": "task.change", "id": done["id"], "version": 1, "progress": 100})
    parked = milestone("Parked", "2027-03-12")
    plan.change(parked)
    plan.change({"op": "task.change", "id": parked["id"], "version": 1, "parked": True})
    assert listed(gantt) == {"Empty": (None, 0), "Shop": (("Beta", "2027-03-20"), 0)}


def test_a_milestone_at_the_start_of_its_day_is_on_that_day(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Shop", start="2027-03-10")["id"])
    gate = milestone("Gate", "2027-03-20")
    plan.change(gate)
    plan.change({"op": "task.change", "id": gate["id"], "version": 1, "milestone_at": "start"})
    day = plan.task(gate["id"])
    assert listed(gantt)["Shop"][0] == ("Gate", day["last_day"])


def test_late_is_not_finished_and_over_or_after_its_deadline(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Shop", start="2027-03-01")["id"])
    group = adding("Phase")
    over = adding("Over", 9, group["id"])  # 1 to 9 March: yesterday was its last day, and the group's
    today = adding("Ends today", 10)
    finished = adding("Finished", 2)
    missed = adding("Finished after its deadline", 5)
    beyond = adding("Beyond its deadline", 30)
    passed = milestone("Gate", "2027-03-05")
    plan.change(group, over, today, finished, missed, beyond, passed)
    version = {task["id"]: task["version"] for task in plan.read()["tasks"]}
    plan.change(
        {"op": "task.change", "id": finished["id"], "version": version[finished["id"]], "progress": 100},
        {
            "op": "task.change",
            "id": missed["id"],
            "version": version[missed["id"]],
            "progress": 100,
            "deadline": "2027-03-02",
        },
        {"op": "task.change", "id": beyond["id"], "version": version[beyond["id"]], "deadline": "2027-03-20"},
    )
    assert listed(gantt) == {"Shop": (("Gate", "2027-03-05"), 3)}  # Over, Beyond its deadline and Gate; no group twice


@pytest.mark.parametrize(
    ("at", "deadline", "late"), [("start", 19, 1), ("start", 20, 0), ("end", 19, 1), ("end", 20, 0)]
)
def test_a_milestone_is_late_after_its_deadline_day_wherever_in_its_day_it_stands(
    gantt: Gantt, at: str, deadline: int, late: int
) -> None:
    plan = Chart(gantt, gantt.plan("Shop", start="2027-03-10")["id"])
    gate = milestone("Gate")
    plan.change(gate)
    plan.change({"op": "task.change", "id": gate["id"], "version": 1, "milestone_at": at})
    plan.change(
        {"op": "task.place", "id": gate["id"], "version": plan.task(gate["id"])["version"], "start": "2027-03-20"}
    )
    task = plan.task(gate["id"])
    due = {"op": "task.change", "id": gate["id"], "version": task["version"], "deadline": f"2027-03-{deadline}"}
    plan.change(due)
    assert listed(gantt) == {"Shop": (("Gate", "2027-03-20"), late)}


def test_a_group_is_late_only_by_its_own_deadline(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Shop", start="2027-03-10")["id"])
    group = adding("Phase")
    plan.change(group, adding("In it", 9, group["id"]))
    version = plan.task(group["id"])["version"]
    plan.change({"op": "task.change", "id": group["id"], "version": version, "deadline": "2027-03-12"})
    assert listed(gantt) == {"Shop": (None, 1)}


def test_a_time_plan_is_late_by_the_minute(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Night", unit="time", start="2027-03-10T07:00:00Z")["id"])
    plan.change(adding("Until now", 60), adding("A little longer", 65))  # it's 08:00 UTC
    plan.change(milestone("Doors", "2027-03-10T09:30:00Z"))
    assert listed(gantt) == {"Night": (("Doors", "2027-03-10T09:30:00Z"), 1)}


def test_a_plan_restricted_while_its_marks_are_read_tells_none(gantt: Gantt) -> None:
    plan = Chart(gantt, gantt.plan("Shop", start="2027-03-10")["id"])
    plan.change(milestone("Gate", "2027-03-20"))
    engine = gantt.place.scheduler.db.engine
    waiting = [
        update(GanttPlanRow).where(GanttPlanRow.id == uuid.UUID(plan.id)).values(access="restricted"),
        update(GanttTaskRow).where(GanttTaskRow.plan_id == uuid.UUID(plan.id)).values(name="Secret merger"),
    ]

    def listen(_c: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        if waiting and statement.startswith("SELECT") and f"FROM {GanttPlanRow.__tablename__}" in statement:
            with engine.begin() as other:
                while waiting:
                    other.execute(waiting.pop())

    event.listen(engine, "after_cursor_execute", listen)
    try:
        assert listed(gantt) == {"Shop": (None, 0)}
    finally:
        event.remove(engine, "after_cursor_execute", listen)
    assert listed(gantt) == {} and listed(gantt, user="pia")["Shop"][0] == ("Secret merger", "2027-03-20")


@pytest.mark.parametrize(("minute", "late"), [(3, 0), (5, 1), (8, 1)])
def test_the_clock_is_seldom_at_a_step(db: Database, minute: int, late: int) -> None:
    with place_at(db, hooks=GanttHooks(), when=NOW.replace(minute=minute, second=17, microsecond=5)) as place:
        gantt = activate_gantt(place)
        plan = Chart(gantt, gantt.plan("Night", unit="time", start="2027-03-10T07:00:00Z")["id"])
        plan.change(adding("Just over", 65))
        assert listed(gantt) == {"Night": (None, late)}
