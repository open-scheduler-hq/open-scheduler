"""Undo, and what reads a Gantt plan's history, while others change the plan (M12 spec §4.6): on PostgreSQL, since
SQLite runs one write at a time."""

import threading
import uuid
from collections.abc import Callable, Iterator
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import event, func, select, update
from sqlalchemy.orm import Session

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.gantt import history as gantt_history
from open_scheduler_products.models import GanttChangeRow

from .gantt_chart import Chart, adding, linking, new_id
from .gantt_helpers import PLANS, Gantt, GanttHooks, activate_gantt
from .helpers import NOW, OWNER
from .people_helpers import place_at
from .test_planning_capacity_concurrency import holds_up


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona",))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    made = Chart(gantt, gantt.plan(start="2027-03-01")["id"])
    gantt.seat(made.id, "mona", "manager")
    return made


def _send(plan: Chart, path: str, body: Any = None, user: str = "pia") -> tuple[int, Any]:
    headers = {"X-User": user, "X-Tenant": plan.tenant}
    method = "GET" if body is None else "POST"
    answer = plan.gantt.place.client.request(method, f"/v1{PLANS}/{plan.id}/{path}", json=body, headers=headers)
    return answer.status_code, answer.json()


def _meanwhile(plan: Chart, first: Callable[[Any, Session], Any], then: Callable[[], Any]) -> tuple[bool, Any, Any]:
    """`first` by Pia in a write that stays open until `then`, on another connection, waits for it: whether it did, and
    what each of them answered."""
    reached, answers = threading.Event(), list[Any]()

    def later() -> None:
        assert reached.wait(10)
        answers.append(then())

    thread = threading.Thread(target=later)
    thread.start()
    with plan.gantt.place.scheduler.session("acme", User(id="pia")) as session, session.write() as s:
        made = first(session, s)
        waited = holds_up(plan.gantt.place.scheduler.db, s, reached)
    thread.join(20)
    assert not thread.is_alive()
    return waited, made, answers[0]


def _undoing(plan: Chart, id: str) -> Callable[[Any, Session], Any]:
    return lambda session, _: gantt_history.undo(session, uuid.UUID(plan.id), uuid.UUID(id), "undo")


def _prune(plan: Chart) -> None:
    with plan.gantt.place.scheduler.session("acme", User(id=OWNER)) as session:
        gantt_history.prune(session)


def _all_old(plan: Chart) -> None:
    with plan.gantt.place.scheduler.db.engine.begin() as connection:
        connection.execute(update(GanttChangeRow).values(created_at=NOW - timedelta(days=400)))


def _rows(plan: Chart) -> int | None:
    with plan.gantt.place.scheduler.db.engine.connect() as connection:
        return connection.scalar(select(func.count()).select_from(GanttChangeRow.__table__))


def test_the_same_undo_twice_at_once_takes_back_one_change(plan: Chart) -> None:
    for name in "AB":
        plan.add(name)
    id = new_id()
    waited, first, (status, again) = _meanwhile(plan, _undoing(plan, id), lambda: _send(plan, "undo", {"id": id}))
    assert waited and status == 200
    assert again == first.model_dump(mode="json") and list(plan.tasks()) == ["A"]


def test_two_undos_at_once_take_back_one_change_each(plan: Chart) -> None:
    for name in "ABC":
        plan.add(name)
    waited, first, (status, second) = _meanwhile(
        plan, _undoing(plan, new_id()), lambda: _send(plan, "undo", {"id": new_id()})
    )
    assert waited and status == 200
    assert (first.undone.revision, second["undone"]["revision"]) == (3, 2) and list(plan.tasks()) == ["A"]


def test_an_undo_that_waited_sees_what_the_other_changed(plan: Chart) -> None:
    a = plan.add("Dig")
    plan.change({"op": "task.change", "id": a, "version": 1, "name": "Dug"}, user="mona")
    plan.change({"op": "task.change", "id": a, "version": 2, "name": "Excavated"})
    plan.change({"op": "task.change", "id": a, "version": 3, "name": "Dug"}, user="mona")
    plan.change({"op": "task.change", "id": a, "version": 4, "note": "Deep"})
    # While Pia takes back the note, Mona takes back her name: each sees the other's.
    waited, _, (status, answer) = _meanwhile(
        plan, _undoing(plan, new_id()), lambda: _send(plan, "undo", {"id": new_id()}, "mona")
    )
    assert waited and status == 200 and (answer["tasks"][0]["name"], answer["tasks"][0]["note"]) == ("Excavated", "")


@pytest.mark.parametrize("path", ["changes?since=0", "history"])
@pytest.mark.parametrize("times", [1, 2, 10])
def test_a_change_between_any_two_statements_does_no_harm(plan: Chart, path: str, times: int) -> None:
    a = plan.add("Dig", 1)
    engine, sent = plan.gantt.place.scheduler.db.engine, list[threading.Thread]()
    quiet = threading.Event()

    def late(_c: Any, _u: Any, statement: str, _p: Any, _x: Any, _m: Any) -> None:
        if quiet.is_set() or ("gantt_change" not in statement and "gantt_task" not in statement):
            return
        quiet.set()  # the change's own statements
        new = adding("New", 2)
        body = plan.body(new, linking(a, new["id"]))
        sent.append(threading.Thread(target=_send, args=(plan, "changes", body)))
        sent[-1].start()
        sent[-1].join(2)
        if len(sent) < times and not sent[-1].is_alive():  # else it waits for the reading, which has the plan's lock
            quiet.clear()

    event.listen(engine, "before_cursor_execute", late)
    try:
        status, answer = _send(plan, path)
    finally:
        event.remove(engine, "before_cursor_execute", late)
    for thread in sent:
        thread.join(20)
    assert status == 200 and sent
    if path == "history":
        revisions = [entry["revision"] for entry in answer["items"]]
        assert revisions == list(range(len(revisions), 0, -1))
        assert all(link["target"]["name"] == "New" for entry in answer["items"] for link in entry["links"])
    else:
        assert len(answer["tasks"]) == answer["revision"] and len(answer["links"]) == answer["revision"] - 1


def test_pruning_waits_for_an_undo_and_an_undo_for_pruning(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gantt_history, "KEPT_AT_LEAST", 1)
    for name in "ABC":
        plan.add(name)
    _all_old(plan)
    waited, _, _ = _meanwhile(plan, _undoing(plan, new_id()), lambda: _prune(plan))
    assert waited and list(plan.tasks()) == ["A", "B"] and _rows(plan) == 1

    plan.add("D")
    plan.add("E")
    _all_old(plan)

    def pruning(session: Any, s: Session) -> None:
        gantt_history._prune_some(session, s, uuid.UUID(plan.id))  # pyright: ignore[reportPrivateUsage]

    waited, _, (status, answer) = _meanwhile(plan, pruning, lambda: _send(plan, "undo", {"id": new_id()}))
    assert waited and (status, answer["undone"]["revision"]) == (200, 6)
    assert _send(plan, "undo", {"id": new_id()})[1]["code"] == "products.gantt_nothing_to_undo"


def test_pruning_leaves_what_somebody_holds(plan: Chart, monkeypatch: pytest.MonkeyPatch) -> None:
    """An account's removal goes through its rows in an order of its own, so waiting for one could be for ever."""
    monkeypatch.setattr(gantt_history, "KEPT_AT_LEAST", 1)
    for name in "ABC":
        plan.add(name)
    _all_old(plan)
    with plan.gantt.place.scheduler.db.engine.begin() as connection:
        rows = GanttChangeRow.__table__.c
        connection.execute(select(rows.id).where(rows.revision == 2).with_for_update())
        _prune(plan)
        assert _rows(plan) == 3
    _prune(plan)
    assert _rows(plan) == 1
