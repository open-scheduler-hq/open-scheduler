"""Several people changing one Gantt plan at once, and changes that meet the deletion of their plan (M12 spec §4.3): on
PostgreSQL, since SQLite runs one write at a time."""

import threading
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.gantt import whole as gantt_whole
from open_scheduler_products.gantt.calculate import calculate
from open_scheduler_products.gantt.changes import change_settings, change_tasks
from open_scheduler_products.gantt.ops import ChangeIn
from open_scheduler_products.gantt.plans import PlanCopyIn, copy_plan, delete_plan
from open_scheduler_products.gantt.settings import SettingsPatch
from open_scheduler_products.gantt.state import PlanState
from open_scheduler_products.gantt.store import load
from open_scheduler_products.gantt.template_rows import PlanTemplateIn, save_template
from open_scheduler_products.gantt.views import PlanViewIn, add_view
from open_scheduler_products.models import GanttPlanRow, GanttTemplateRow

from .gantt_chart import Chart, adding, changing, field, linking, marking
from .gantt_helpers import BASICS, GANTT, OF_A_PLAN, PLANS, Gantt, GanttHooks, activate_gantt
from .helpers import OWNER
from .people_helpers import place_at
from .test_gantt_views import EMPTY
from .test_planning_capacity_concurrency import holds_up


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona",))


@pytest.fixture
def plan(gantt: Gantt) -> Chart:
    return Chart(gantt, gantt.plan(start="2027-03-01")["id"])


def _post(plan: Chart, body: dict[str, Any], user: str = "pia") -> tuple[int, Any]:
    headers = {"X-User": user, "X-Tenant": plan.tenant}
    answer = plan.gantt.place.client.post(f"/v1{PLANS}/{plan.id}/changes", json=body, headers=headers)
    return answer.status_code, answer.json()


def _meanwhile(
    gantt: Gantt, first: Callable[[Any, Session], Any], then: Callable[[], Any], *, tenant: str = "acme"
) -> tuple[bool, Any, Any]:
    """`first` in a write that stays open until `then`, on another connection, waits for it: whether it did, and what
    each of them answered."""
    reached, answers = threading.Event(), list[Any]()

    def later() -> None:
        assert reached.wait(10)
        answers.append(then())

    thread = threading.Thread(target=later)
    thread.start()
    with gantt.place.scheduler.session(tenant, User(id=OWNER)) as session, session.write() as s:
        made = first(session, s)
        waited = holds_up(gantt.place.scheduler.db, s, reached)
    thread.join(20)
    assert not thread.is_alive()
    return waited, made, answers[0]


def _changing(plan: Chart, body: dict[str, Any]) -> Callable[[Any, Session], Any]:
    return lambda session, _: change_tasks(session, uuid.UUID(plan.id), ChangeIn.model_validate(body))


def _left(gantt: Gantt) -> list[str]:
    """The tables of plans that still hold anything."""
    with gantt.place.scheduler.db.engine.connect() as connection:
        models = (GanttPlanRow, *OF_A_PLAN)
        return [m.__tablename__ for m in models if connection.execute(select(m.__table__)).first() is not None]


def test_twenty_changes_at_once_each_count(plan: Chart) -> None:
    ids = plan.chain(*((f"T{n}", 2) for n in range(20)))
    bodies = [
        plan.body({"op": "task.place", "id": id, "version": 1, "duration": 3 + n % 4}, adding(f"New {n}", parent=id))
        if n % 5 == 0
        else plan.body({"op": "task.place", "id": id, "version": 1, "duration": 3 + n % 4})
        for n, id in enumerate(ids)
    ]
    with ThreadPoolExecutor(20) as pool:
        sent = [pool.submit(_post, plan, body, "pia" if n % 2 else OWNER) for n, body in enumerate(bodies)]
        answers = [each.result() for each in sent]
    assert [status for status, _ in answers] == [200] * 20
    assert sorted(answer["revision"] for _, answer in answers) == list(range(2, 22))
    with plan.gantt.place.session() as session, session.read() as s:
        state = load(s, s.scalars(select(GanttPlanRow)).one())
        saved = {id: task.row() for id, task in state.tasks.items()}
        ends = state.start, state.finish, state.progress
        calculate(state)
        assert {id: task.row() for id, task in state.tasks.items()} == saved
        assert (state.start, state.finish, state.progress) == ends
    last = max(answers, key=lambda a: a[1]["revision"])[1]
    whole = plan.read()
    assert whole["revision"] == 21 and whole["last_day"] == last["plan"]["last_day"]


def test_the_same_change_twice_at_once_is_saved_once(plan: Chart) -> None:
    a, _ = plan.chain(("Dig", 3), ("Pour", 2))
    body = plan.body({"op": "task.place", "id": a, "version": 1, "start": "2027-03-04"})
    waited, first, (status, again) = _meanwhile(plan.gantt, _changing(plan, body), lambda: _post(plan, body))
    assert waited and status == 200
    assert again == first.model_dump(mode="json") and plan.read()["revision"] == 2


def test_another_change_with_the_same_id_at_once_is_refused(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    change = {"op": "task.change", "id": a, "version": 1}
    body = plan.body({**change, "name": "x"})
    other = plan.body({**change, "name": "y"}, id=body["id"])
    waited, _, (status, answer) = _meanwhile(plan.gantt, _changing(plan, body), lambda: _post(plan, other))
    assert waited and (status, answer["code"]) == (409, "products.gantt_change_reused")


@pytest.mark.parametrize("same", ["task", "link", "period", "change"])
@pytest.mark.parametrize("tenant", ["acme", "globex"])
def test_the_same_new_id_in_two_plans_at_once_is_one_plans(plan: Chart, tenant: str, same: str) -> None:
    gantt = plan.gantt
    if tenant == "globex":
        with gantt.place.scheduler.session(tenant, User(id=OWNER)) as session:
            session.products.activate(GANTT, {"first_plan": "Hermes"}, parameters=BASICS)
        (made,) = gantt.call("GET", PLANS, status=200, tenant=tenant)["items"]
    else:
        made = gantt.plan("Second")
    other = Chart(gantt, made["id"], tenant=tenant)

    def body(chart: Chart, **ids: str) -> dict[str, Any]:
        a, b = adding("Dig"), adding("Pour")
        link = linking(a["id"], b["id"])
        if "link" in ids:
            link["id"] = ids["link"]
        if "task" in ids:
            a["id"] = link["source_id"] = ids["task"]
        period = marking()
        if "period" in ids:
            period["id"] = ids["period"]
        return chart.body(a, b, link, period, id=ids.get("change"))

    theirs = body(other)
    shared = {
        "task": theirs["operations"][0]["id"],
        "link": theirs["operations"][2]["id"],
        "period": theirs["operations"][3]["id"],
        "change": theirs["id"],
    }
    ours = body(plan, **{same: shared[same]})
    waited, _, (status, answer) = _meanwhile(gantt, _changing(other, theirs), lambda: _post(plan, ours), tenant=tenant)
    assert waited and (status, answer["code"], answer["params"]) == (409, "products.gantt_id_taken", {})
    assert (
        plan.read()["tasks"] == []
        and len(other.gantt.call("GET", f"{PLANS}/{other.id}", status=200, tenant=tenant)["tasks"]) == 2
    )


def test_the_same_new_ids_in_opposite_order_at_once_do_not_block_each_other(plan: Chart) -> None:
    """Each would wait for the other's ids for ever if they were saved in the order they came."""
    other = Chart(plan.gantt, plan.gantt.plan("Second")["id"])
    tasks = [adding(f"T{n}") for n in range(400)]
    bodies = [(plan, plan.body(*tasks)), (other, other.body(*reversed(tasks)))]
    with ThreadPoolExecutor(2) as pool:
        answers = [each.result() for each in [pool.submit(_post, chart, body) for chart, body in bodies]]
    assert sorted((status, answer.get("code")) for status, answer in answers) == [
        (200, None),
        (409, "products.gantt_id_taken"),
    ]


def test_a_task_changed_while_the_settings_change_is_checked_by_the_new_ones(plan: Chart) -> None:
    a = plan.add("Dig", 3)
    plan.settle(fields=[field("budget", "number")])

    def without(session: Any, _: Session) -> Any:
        return change_settings(session, uuid.UUID(plan.id), SettingsPatch(fields=[]), dry_run=False)

    body = plan.body(changing(a, 1, fields={"budget": 5}))
    waited, _, (status, answer) = _meanwhile(plan.gantt, without, lambda: _post(plan, body))
    assert waited and status == 422
    (fault,) = answer["errors"]
    assert (fault["code"], fault["path"]) == ("field.unknown", ["operations", 0, "fields", "budget"])


def _delete_plan(plan: Chart) -> None:
    with plan.gantt.place.session() as session:
        delete_plan(session, uuid.UUID(plan.id))


def _delete_product(plan: Chart) -> None:
    with plan.gantt.place.session() as session:
        session.products.remove(GANTT)


def _delete_organization(plan: Chart) -> None:
    plan.gantt.place.scheduler.delete_tenant("acme")


DELETIONS = pytest.mark.parametrize("remove", [_delete_plan, _delete_product, _delete_organization])


@DELETIONS
def test_a_change_that_is_running_leaves_nothing_when_its_plan_goes(
    plan: Chart, remove: Callable[[Chart], None]
) -> None:
    plan.chain(("Dig", 3), ("Pour", 2))
    a, b = adding("Late"), adding("Later")
    body = plan.body(a, b, linking(a["id"], b["id"]))
    waited, _, _ = _meanwhile(plan.gantt, _changing(plan, body), lambda: remove(plan))
    assert waited and _left(plan.gantt) == []


def test_a_change_that_waits_while_its_plan_goes_finds_nothing(plan: Chart) -> None:
    plan.chain(("Dig", 3), ("Pour", 2))
    body = plan.body(adding("Late"))
    waited, _, (status, answer) = _meanwhile(
        plan.gantt, lambda session, _: delete_plan(session, uuid.UUID(plan.id)), lambda: _post(plan, body)
    )
    assert waited and (status, answer["code"]) == (404, "products.not_a_gantt_plan")
    assert _left(plan.gantt) == []


NEW = pytest.mark.parametrize(
    ("path", "body"),
    [
        (f"{PLANS}/{{}}/views", {"name": "Mine", "settings": EMPTY}),
        (f"{PLANS}/{{}}/template", {"name": "House"}),
        (f"{PLANS}/{{}}/copy", {"name": "House"}),
    ],
)


@DELETIONS
@NEW
def test_what_is_made_of_a_plan_while_it_goes_leaves_nothing_behind(
    plan: Chart, remove: Callable[[Chart], None], path: str, body: dict[str, Any]
) -> None:
    """A template and a copy outlive the plan, but not the product."""
    plan.chain(("Dig", 3), ("Pour", 2))
    id = uuid.UUID(plan.id)
    makes: dict[str, Callable[[Any], Any]] = {
        "views": lambda session: add_view(session, id, PlanViewIn.model_validate(body)),
        "template": lambda session: save_template(session, id, PlanTemplateIn.model_validate(body)),
        "copy": lambda session: copy_plan(session, id, PlanCopyIn.model_validate(body)),
    }
    kind = path.rsplit("/", 1)[-1]
    waited, _, _ = _meanwhile(plan.gantt, lambda session, _: makes[kind](session), lambda: remove(plan))
    assert waited
    if remove is not _delete_plan:
        assert _left(plan.gantt) == [] and _templates(plan.gantt) == 0
    elif kind == "copy":
        assert plan.gantt.names(OWNER) == ["House"]
    else:
        assert _left(plan.gantt) == [] and _templates(plan.gantt) == int(kind == "template")


def _templates(gantt: Gantt) -> int:
    with gantt.place.scheduler.db.engine.connect() as connection:
        return len(connection.execute(select(GanttTemplateRow.__table__.c.id)).all())


def test_two_of_one_name_at_once_are_one(plan: Chart) -> None:
    """Templates of two plans, which don't wait for each other else, and views of one."""
    other = plan.gantt.plan("Second")["id"]
    view = {"name": "All", "shared": True, "settings": EMPTY}

    def post(path: str, body: dict[str, Any]) -> tuple[int, Any]:
        answer = plan.gantt.place.client.post(f"/v1{PLANS}/{path}", json=body, headers={"X-User": "pia"})
        return answer.status_code, answer.json().get("code")

    for paths, body, code in (
        ((f"{plan.id}/template", f"{other}/template") * 4, {"name": "House"}, "gantt_template_name_taken"),
        ((f"{plan.id}/views",) * 8, view, "gantt_view_name_taken"),
    ):
        with ThreadPoolExecutor(8) as pool:
            answers = [each.result() for each in [pool.submit(post, path, body) for path in paths]]
        assert sorted(answers, key=str) == [(201, None), *[(409, f"products.{code}")] * 7]


@DELETIONS
def test_many_changes_and_a_deletion_at_once_leave_nothing(plan: Chart, remove: Callable[[Chart], None]) -> None:
    def change(n: int) -> int:
        if n == 4:
            remove(plan)
            return 204
        return _post(plan, plan.body(adding(f"T{n}"), adding(f"U{n}")))[0]

    with ThreadPoolExecutor(10) as pool:
        answers = list(pool.map(change, range(10)))
    assert set(answers) <= {200, 204, 403, 404, 409, 503}, answers
    assert _left(plan.gantt) == []


@pytest.mark.parametrize("times", [1, 2, 10])
def test_a_change_between_any_two_statements_of_a_reading_does_no_harm(plan: Chart, times: int) -> None:
    """A new task with a link to it: whoever reads tasks and links one after the other sees the link alone."""
    a = plan.add("Dig", 1)
    engine, sent = plan.gantt.place.scheduler.db.engine, list[threading.Thread]()
    quiet = threading.Event()

    def late(_c: Any, _u: Any, statement: str, _p: Any, _x: Any, _m: Any) -> None:
        if quiet.is_set() or not ("gantt_link" in statement or "gantt_task" in statement):
            return
        quiet.set()  # the change's own statements
        new = adding("New", 2)
        sent.append(threading.Thread(target=_post, args=(plan, plan.body(new, linking(a, new["id"])))))
        sent[-1].start()
        sent[-1].join(2)
        if len(sent) < times and not sent[-1].is_alive():  # else it waits for the reading, which has the plan's lock
            quiet.clear()

    event.listen(engine, "before_cursor_execute", late)
    try:
        headers = {"X-User": "pia", "X-Tenant": "acme"}
        answer = plan.gantt.place.client.get(f"/v1{PLANS}/{plan.id}", headers=headers)
    finally:
        event.remove(engine, "before_cursor_execute", late)
    for thread in sent:
        thread.join(20)
    assert answer.status_code == 200 and len(sent) == min(times, 4)
    whole = answer.json()
    assert len(whole["tasks"]) == whole["revision"] and len(whole["links"]) == whole["revision"] - 1


@pytest.mark.parametrize("times", [1, 3, 5])
def test_a_plan_is_read_from_one_moment(plan: Chart, monkeypatch: pytest.MonkeyPatch, times: int) -> None:
    """Somebody changes it after its revision was read and before its tasks are, as often as it's tried: in the end its
    row is locked, and they wait."""
    a = plan.add("Dig", 1)
    done = list[threading.Thread]()

    def late(s: Session, row: GanttPlanRow) -> PlanState:
        if len(done) < times:
            n = len(done) + 1
            change = plan.body({"op": "task.place", "id": a, "version": n, "duration": n + 1})
            done.append(threading.Thread(target=_post, args=(plan, change)))
            done[-1].start()
            done[-1].join(20 if n <= 3 else 0.5)  # the fourth reading has the lock
        return load(s, row)

    monkeypatch.setattr(gantt_whole, "load", late)
    whole = plan.read()
    for thread in done:
        thread.join(20)
    (task,) = whole["tasks"]
    assert (whole["revision"], task["duration"], task["version"]) == (min(times, 3) + 1,) * 3
    assert whole["last_day"] == task["last_day"]
    monkeypatch.undo()
    assert plan.read()["revision"] == min(times, 4) + 1
