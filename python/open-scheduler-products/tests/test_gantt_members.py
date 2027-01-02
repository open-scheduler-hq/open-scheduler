"""Who sees a Gantt plan, and who may do what in it (M12 spec §5.2): the whole table of roles and routes, restricted
plans that nobody else learns of, and the plan's members."""

import json
import threading
import uuid
from collections.abc import Callable, Iterator
from datetime import date
from typing import Any

import pytest
from sqlalchemy import delete, select, update

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler.storage.models import Resource
from open_scheduler_products.gantt import members as gantt_members
from open_scheduler_products.gantt.access import NotAPlan, plan_check, plan_role
from open_scheduler_products.gantt.plans import PlanIn, make_plan
from open_scheduler_products.models import GanttMemberRow, GanttPlanRow

from .gantt_helpers import API, NOWHERE, PLANS, Gantt, GanttHooks, activate_gantt
from .helpers import OWNER
from .people_helpers import PEOPLE, Place, place_at
from .test_gantt_views import EMPTY
from .test_planning_capacity_concurrency import holds_up


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona", "edda", "vera"))


def _hooks(gantt: Gantt) -> GanttHooks:
    assert isinstance(gantt.place.hooks, GanttHooks)
    return gantt.place.hooks


def _staffed(gantt: Gantt, name: str = "Secret", access: str = "restricted") -> str:
    """Pia's plan, with `mona` a manager, `edda` an editor and `vera` a viewer."""
    plan = str(gantt.plan(name, access=access)["id"])
    for user, role in (("mona", "manager"), ("edda", "editor"), ("vera", "viewer")):
        gantt.seat(plan, user, role)
    return plan


# --- the whole table --------------------------------------------------------------------------------------------------

CHANGE: Any = {"id": NOWHERE, "operations": [{"op": "plan.change", "start": "2027-03-01"}], "dry_run": True}
VIEW: Any = {"name": "Mine", "settings": EMPTY}
# Every route of one plan, with what a manager, an editor, a viewer, a member who isn't listed and the product's admin
# get. An unlisted member is a viewer of an open plan, and gets 404 for a restricted one.
OF_ONE_PLAN: list[tuple[str, str, Any, dict[str, int]]] = [
    ("GET", "", None, {"manager": 200, "editor": 200, "viewer": 200}),
    ("PATCH", "", {"name": "Renamed"}, {"manager": 200, "editor": 403, "viewer": 403}),
    ("PATCH", "", {"access": "open"}, {"manager": 200, "editor": 403, "viewer": 403}),
    ("PATCH", "", {"owner_id": "mona"}, {"manager": 200, "editor": 403, "viewer": 403}),
    ("DELETE", "", None, {"manager": 204, "editor": 403, "viewer": 403}),
    ("GET", "/members", None, {"manager": 200, "editor": 403, "viewer": 403}),
    ("PUT", "/members/mia", {"role": "viewer"}, {"manager": 200, "editor": 403, "viewer": 403}),
    ("PUT", "/members/vera", {"role": "manager"}, {"manager": 200, "editor": 403, "viewer": 403}),
    ("DELETE", "/members/vera", None, {"manager": 200, "editor": 403, "viewer": 403}),
    ("GET", "/people", None, {"manager": 200, "editor": 403, "viewer": 403}),
    ("POST", "/changes", CHANGE, {"manager": 200, "editor": 200, "viewer": 403}),
    ("GET", "/changes?since=0", None, {"manager": 200, "editor": 200, "viewer": 200}),
    ("GET", "/history", None, {"manager": 200, "editor": 200, "viewer": 200}),
    ("POST", "/undo", {"id": NOWHERE}, {"manager": 409, "editor": 409, "viewer": 403}),  # nothing to undo
    ("POST", "/redo", {"id": NOWHERE}, {"manager": 409, "editor": 409, "viewer": 403}),
    ("GET", "/views", None, {"manager": 200, "editor": 200, "viewer": 200}),
    ("POST", "/views", VIEW, {"manager": 201, "editor": 201, "viewer": 201}),
    ("POST", "/views", {**VIEW, "shared": True}, {"manager": 201, "editor": 201, "viewer": 403}),
]


@pytest.mark.parametrize("access", ["open", "restricted"])
def test_each_role_may_do_what_the_table_says(gantt: Gantt, access: str) -> None:
    people = {"pia": "manager", "mona": "manager", "edda": "editor", "vera": "viewer", OWNER: "manager"}
    people["max"] = "viewer" if access == "open" else "nobody"
    for method, path, body, answers in OF_ONE_PLAN:
        for user, role in people.items():
            plan = _staffed(gantt, access=access)
            before = gantt.call("GET", f"{PLANS}/{plan}", status=200), gantt.seats(plan)
            expected = answers.get(role, 404)
            answer = gantt.call(method, f"{PLANS}/{plan}{path}", body, status=expected, user=user)
            if expected >= 400:
                assert (gantt.call("GET", f"{PLANS}/{plan}", status=200), gantt.seats(plan)) == before
                codes = {404: "not_a_gantt_plan", 403: "gantt_not_allowed", 409: f"gantt_nothing_to_{path[1:]}"}
                assert answer["code"] == f"products.{codes[expected]}"
                assert "Secret" not in json.dumps(answer)


def test_an_editor_who_tries_their_own_way_up_stays_an_editor(gantt: Gantt) -> None:
    plan = _staffed(gantt)
    gantt.seat(plan, "edda", "manager", by="edda", status=403)
    gantt.seat(plan, "max", "manager", by="max", status=404)
    assert gantt.seats(plan)["edda"] == "editor" and "max" not in gantt.seats(plan)


# --- a restricted plan doesn't exist for others -----------------------------------------------------------------------


def _problem(gantt: Gantt, method: str, path: str, body: Any, user: str) -> tuple[int, Any, dict[str, str]]:
    """The whole answer but the address asked and what differs between any two answers."""
    answer = gantt.place.client.request(method, f"/v1{path}", json=body, headers={"X-User": user})
    found = answer.json()
    found.pop("instance", None)
    headers = {k: v for k, v in answer.headers.items() if k.lower() not in ("date", "x-request-id", "content-length")}
    return answer.status_code, found, headers


def test_a_restricted_plan_answers_exactly_as_one_that_isnt_there(gantt: Gantt) -> None:
    plan = _staffed(gantt)
    for method, path, body, _ in OF_ONE_PLAN:
        hidden = _problem(gantt, method, f"{PLANS}/{plan}{path}", body, "max")
        nowhere = _problem(gantt, method, f"{PLANS}/{NOWHERE}{path}", body, "max")
        assert hidden == nowhere and hidden[0] == 404, (method, path)
        assert plan not in json.dumps(hidden[1])


def test_lists_searches_and_cursors_say_nothing_of_a_restricted_plan(gantt: Gantt) -> None:
    for name in ("Apollo", "Zeppelin"):
        gantt.plan(name)
    alone = {
        json.dumps(params): gantt.call("GET", PLANS, status=200, user="max", params=params)
        for params in ({}, {"limit": 1}, {"limit": 2}, {"q": "secret"}, {"q": "e"}, {"archived": True})
    }
    plan = _staffed(gantt)
    last = _staffed(gantt, "Zz secret")
    gone = _staffed(gantt, "Old secret")
    gantt.call("PATCH", f"{PLANS}/{gone}", {"archived": True}, status=200, user="pia")
    for params, answer in alone.items():
        assert gantt.call("GET", PLANS, status=200, user="max", params=json.loads(params)) == answer, params
    assert gantt.names("vera") == ["Apollo", "Secret", "Zeppelin", "Zz secret"]
    assert gantt.names(OWNER) == gantt.names("vera") == gantt.names("pia")
    assert {plan, last} <= {p["id"] for p in gantt.call("GET", PLANS, status=200, user="edda")["items"]}


def test_a_plan_is_restricted_and_opened_again(gantt: Gantt) -> None:
    plan = _staffed(gantt, access="open")
    path = f"{PLANS}/{plan}"
    assert gantt.call("GET", path, status=200, user="max")["own_role"] == "viewer"
    gantt.call("PATCH", path, {"access": "restricted"}, status=200, user="pia")
    gantt.call("GET", path, status=404, user="max")
    assert gantt.names("max") == [] and gantt.names("vera") == ["Secret"]
    assert gantt.seats(plan) == {"pia": "manager", "mona": "manager", "edda": "editor", "vera": "viewer"}
    gantt.call("PATCH", path, {"access": "open"}, status=200, user="pia")
    assert gantt.names("max") == ["Secret"]


def test_an_account_without_a_role_in_the_product_learns_nothing(gantt: Gantt) -> None:
    """In the organization, but with no role here (the admin took the member role from everyone): the same 403 for
    every plan, open, restricted, listed or not there, before anything of a plan is read."""
    listed, other = _staffed(gantt), _staffed(gantt, "Open", access="open")
    gantt.seat(listed, "max", "editor")
    gantt.close_to_everyone("mona", "edda", "vera")
    gantt.call("GET", API, status=403, user="max")
    gantt.call("GET", PLANS, status=403, user="max")
    gantt.call("POST", PLANS, {"name": "Mine"}, status=403, user="max")
    for method, path, body, _ in OF_ONE_PLAN:
        answers = [_problem(gantt, method, f"{PLANS}/{id}{path}", body, "max") for id in (listed, other, NOWHERE)]
        assert answers[0] == answers[1] == answers[2] and answers[0][0] == 403, (method, path)
    assert gantt.seats(listed)["max"] == "editor"  # kept: back in the product, they're in the plan again
    gantt.give("member", "user", "max")
    assert gantt.call("GET", f"{PLANS}/{listed}", status=200, user="max")["own_role"] == "editor"


def test_an_account_that_is_switched_off_gets_nothing_and_keeps_its_place(gantt: Gantt) -> None:
    plan = _staffed(gantt)
    _hooks(gantt).disabled.add("edda")
    gantt.call("GET", f"{PLANS}/{plan}", status=401, user="edda")
    gantt.call("GET", PLANS, status=401, user="edda")
    assert gantt.seats(plan)["edda"] == "editor"
    gantt.seat(plan, "edda", "viewer")  # a listed one may still be changed
    _hooks(gantt).disabled.add("mia")
    refused = gantt.seat(plan, "mia", "viewer", status=422)
    assert refused["errors"][0]["code"] == "products.gantt_no_candidate"
    _hooks(gantt).disabled.clear()
    assert gantt.call("GET", f"{PLANS}/{plan}", status=200, user="edda")["own_role"] == "viewer"


def test_a_role_given_to_a_group_counts_as_ones_own(gantt: Gantt) -> None:
    gantt.close_to_everyone("mona", "edda", "vera")
    gantt.give("member", "group", "staff")
    open_plan, closed = gantt.plan("Open")["id"], gantt.plan("Closed", access="restricted")["id"]
    gantt.call("GET", PLANS, status=403, user="max")
    _hooks(gantt).groups["max"] = ("staff",)
    assert gantt.names("max") == ["Open"]
    gantt.call("GET", f"{PLANS}/{closed}", status=404, user="max")
    assert gantt.call("GET", f"{PLANS}/{open_plan}", status=200, user="max")["own_role"] == "viewer"
    gantt.seat(closed, "max", "editor")  # who is in which group only the host knows: groups may hold anybody
    assert gantt.names("max") == ["Closed", "Open"]


def test_the_products_admin_sees_restricted_plans_without_being_listed(gantt: Gantt) -> None:
    plan = _staffed(gantt)
    gantt.place.grant("max", "workspace.view", "workspace.admin", workspace_id=gantt.workspace)
    assert gantt.call("GET", f"{PLANS}/{plan}", status=200, user="max")["own_role"] == "manager"
    assert "max" not in gantt.seats(plan, by="max")
    # a viewer's place doesn't lower an admin
    gantt.seat(plan, "max", "viewer")
    assert gantt.call("GET", f"{PLANS}/{plan}", status=200, user="max")["own_role"] == "manager"


def test_a_planner_without_a_place_sees_no_restricted_plan(gantt: Gantt) -> None:
    gantt.give("planner", "user", "max")
    plan = _staffed(gantt)
    gantt.call("GET", f"{PLANS}/{plan}", status=404, user="max")
    gantt.call("PATCH", f"{PLANS}/{_staffed(gantt, 'Open', 'open')}", {"name": "Mine"}, status=403, user="max")


def test_plan_role_and_plan_check_answer_alone(gantt: Gantt) -> None:
    """What the next parts ask, without a route around it."""
    plan = uuid.UUID(_staffed(gantt))
    expected = {OWNER: "manager", "pia": "manager", "edda": "editor", "vera": "viewer", "max": None}
    for user, role in expected.items():
        with gantt.place.session(user) as session, session.read() as s:
            row = s.scalars(select(GanttPlanRow)).one()
            assert plan_role(s, session, row) == role, user
            if role is None:
                with pytest.raises(NotAPlan):
                    plan_check(session, plan, "viewer")
            else:
                assert plan_check(session, plan, "viewer").role == role
    gantt.close_to_everyone()
    with gantt.place.session("edda") as session, session.read() as s:
        assert plan_role(s, session, s.scalars(select(GanttPlanRow)).one()) is None


# --- the members ------------------------------------------------------------------------------------------------------


def test_members_are_added_changed_and_removed(gantt: Gantt) -> None:
    plan = gantt.plan(access="restricted")["id"]
    added = gantt.seat(plan, "mia", "editor")
    assert added == {
        "member": {"user_id": "mia", "name": "Mia", "role": "editor", "owner": False},
        "own_role": "manager",
    }
    assert gantt.seat(plan, "mia", "viewer")["member"]["role"] == "viewer"
    found = gantt.call("GET", f"{PLANS}/{plan}/members", status=200, user="pia")["items"]
    assert [(m["name"], m["role"], m["owner"]) for m in found] == [("Mia", "viewer", False), ("Pia", "manager", True)]
    gone = gantt.call("DELETE", f"{PLANS}/{plan}/members/mia", status=200, user="pia")
    assert gone == {"member": None, "own_role": "manager"}
    gantt.call("GET", f"{PLANS}/{plan}", status=404, user="mia")
    refused = gantt.call("DELETE", f"{PLANS}/{plan}/members/mia", status=404, user="pia")
    assert refused["code"] == "products.not_a_gantt_member"


def test_the_last_manager_stays(gantt: Gantt) -> None:
    """An admin isn't counted: without a listed manager, nobody of the plan could manage it."""
    plan = gantt.plan()["id"]
    gantt.seat(plan, "vera", "viewer")
    for by in ("pia", OWNER):
        refused = gantt.call("DELETE", f"{PLANS}/{plan}/members/pia", status=409, user=by)
        assert refused["code"] == "products.gantt_last_manager"
        assert gantt.seat(plan, "pia", "editor", by=by, status=409)["code"] == "products.gantt_last_manager"
    assert gantt.seat(plan, "pia", "manager")["member"]["role"] == "manager"  # no change
    assert gantt.seats(plan) == {"pia": "manager", "vera": "viewer"}


def test_the_owner_stays_a_manager_until_there_is_another_owner(gantt: Gantt) -> None:
    plan = gantt.plan()["id"]
    gantt.seat(plan, "mona", "manager")
    assert gantt.seat(plan, "pia", "viewer", by="mona", status=409)["code"] == "products.gantt_owner_stays"
    refused = gantt.call("DELETE", f"{PLANS}/{plan}/members/pia", status=409, user="mona")
    assert refused["code"] == "products.gantt_owner_stays"
    gantt.call("PATCH", f"{PLANS}/{plan}", {"owner_id": "mona"}, status=200, user="mona")
    gantt.call("DELETE", f"{PLANS}/{plan}/members/pia", status=200, user="mona")
    assert gantt.seats(plan) == {"mona": "manager"}


def test_who_takes_away_their_own_access_is_told(gantt: Gantt) -> None:
    """`own_role` is what they have now: null, they no longer see the plan."""
    closed, open_plan = _staffed(gantt), _staffed(gantt, "Open", "open")
    assert gantt.seat(closed, "mona", "viewer", by="mona")["own_role"] == "viewer"
    gantt.call("DELETE", f"{PLANS}/{closed}/members/mona", status=403, user="mona")
    gantt.seat(closed, "mona", "manager")
    assert gantt.call("DELETE", f"{PLANS}/{closed}/members/mona", status=200, user="mona")["own_role"] is None
    gantt.call("GET", f"{PLANS}/{closed}", status=404, user="mona")
    assert gantt.call("DELETE", f"{PLANS}/{open_plan}/members/mona", status=200, user="mona")["own_role"] == "viewer"


@pytest.mark.parametrize("stranger", ["nobody-at-all", "hr", "open-scheduler", "plugin:products"])
def test_a_member_is_somebody_from_people_with_an_account(gantt: Gantt, stranger: str) -> None:
    plan = gantt.plan()["id"]
    refused = gantt.seat(plan, stranger, "viewer", status=422)
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("products.gantt_no_candidate", ["user_id"])]
    assert gantt.seats(plan) == {"pia": "manager"}


def test_an_id_no_database_takes_and_a_role_there_isnt_are_refused(gantt: Gantt) -> None:
    plan = gantt.plan()["id"]
    for method, body in (("PUT", {"role": "viewer"}), ("DELETE", None)):
        gantt.call(method, f"{PLANS}/{plan}/members/a%00b", body, status=422, user="pia")
        gantt.call(method, f"{PLANS}/{plan}/members/{'x' * 256}", body, status=422, user="pia")
    gantt.seat(plan, "mia", "owner", status=422)
    gantt.call("PUT", f"{PLANS}/{plan}/members/mia", {}, status=422, user="pia")


def test_an_id_with_a_slash_is_a_member_as_any_other(gantt: Gantt) -> None:
    """Some identity providers' ids are addresses."""
    gantt.person("Uri", "https://id.example/7")
    plan = gantt.plan()["id"]
    path = f"{PLANS}/{plan}/members/https%3A%2F%2Fid.example%2F7"
    gantt.call("PUT", path, {"role": "viewer"}, status=200, user="pia")
    assert gantt.seats(plan) == {"pia": "manager", "https://id.example/7": "viewer"}
    gantt.call("DELETE", path, status=200, user="pia")


# --- whom a manager may add -------------------------------------------------------------------------------------------


def _offered(gantt: Gantt, plan: str, **params: Any) -> list[str]:
    found = gantt.call("GET", f"{PLANS}/{plan}/people", status=200, user="pia", params=params)
    assert all(set(p) == {"user_id", "name"} for p in found["items"])
    return [p["user_id"] for p in found["items"]]


def test_the_picker_offers_people_with_an_account_who_arent_in_the_plan(gantt: Gantt) -> None:
    gantt.person("Nora Noaccount")
    gone = gantt.person("Gus", "gus", left="2027-03-09")
    last_day = gantt.person("Lea", "lea", left="2027-03-10")
    gantt.place.run_jobs()
    plan = _staffed(gantt)
    assert gone != last_day
    assert _offered(gantt, plan) == ["lea", "max", "mia"]  # not Pia, Mona, Edda or Vera, nor who has left
    assert _offered(gantt, plan, q=" MI ") == ["mia"]
    found = gantt.call("GET", f"{PLANS}/{plan}/people", status=200, user="pia", params={"limit": 2})
    assert ([p["user_id"] for p in found["items"]], found["more"]) == (["lea", "max"], True)
    assert gantt.seat(plan, "gus", "viewer", status=422)["errors"][0]["code"] == "products.gantt_no_candidate"


def test_the_picker_leaves_out_who_cannot_open_gantt_plans(gantt: Gantt) -> None:
    plan = gantt.plan()["id"]
    gantt.close_to_everyone("max")
    assert _offered(gantt, plan) == ["max"]
    refused = gantt.seat(plan, "mia", "viewer", status=422)
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("products.gantt_no_access", ["user_id"])]


def test_the_picker_leaves_out_accounts_that_are_switched_off(gantt: Gantt) -> None:
    """Choosing one would be refused. Those who can be chosen fill the page, and `more` counts only them."""
    plan = gantt.plan()["id"]
    assert _offered(gantt, plan) == ["edda", "max", "mia", "mona", "vera"]
    _hooks(gantt).disabled |= {"edda", "max", "mia"}
    assert gantt.seat(plan, "max", "viewer", status=422)["errors"][0]["code"] == "products.gantt_no_candidate"
    for limit, offered, more in ((1, ["mona"], True), (2, ["mona", "vera"], False), (100, ["mona", "vera"], False)):
        found = gantt.call("GET", f"{PLANS}/{plan}/people", status=200, user="pia", params={"limit": limit})
        assert ([p["user_id"] for p in found["items"]], found["more"]) == (offered, more)


def test_the_picker_tells_the_same_to_every_manager_whatever_people_shows_them(gantt: Gantt) -> None:
    """Names and accounts only: no email, team or date, which People shows its managers alone."""
    gantt.person("Ann", "ann", email="ann@example.com", team=None)
    plan = gantt.plan()["id"]
    found = gantt.call("GET", f"{PLANS}/{plan}/people", status=200, user="pia")
    assert "example.com" not in json.dumps(found)
    assert _offered(gantt, plan, q="example.com") == []
    assert found == gantt.call("GET", f"{PLANS}/{plan}/people", status=200)


def test_a_person_removed_from_people_keeps_their_place_by_account(gantt: Gantt) -> None:
    """Their account is still there: only the account's end takes its places (the purge)."""
    person = gantt.person("Ann", "ann")
    plan = gantt.plan()["id"]
    gantt.seat(plan, "ann", "editor")
    gantt.call("POST", f"{PEOPLE}/{person}/remove", status=200)
    gantt.place.run_jobs()
    found = gantt.call("GET", f"{PLANS}/{plan}/members", status=200, user="pia")["items"]
    (ann,) = [m for m in found if m["user_id"] == "ann"]
    assert (ann["name"], ann["role"]) == ("Ann", "editor")  # named by their account now


# --- two at once (PostgreSQL) -----------------------------------------------------------------------------------------


@pytest.fixture
def two(db: Database) -> Iterator[Gantt]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place, people=("mona",))


def _meanwhile(
    place: Place, first: Callable[[Any, Any], Any], then: Callable[[], Any], *, user: str = OWNER
) -> tuple[bool, Any]:
    """`first` in a write that stays open until `then`, on another connection, waits for it: whether it did, and what
    `then` answered once the write was done."""
    reached, answers = threading.Event(), list[Any]()

    def later() -> None:
        assert reached.wait(10)
        answers.append(then())

    thread = threading.Thread(target=later)
    thread.start()
    with place.session(user) as session, session.write() as s:
        first(session, s)
        waited = holds_up(place.scheduler.db, s, reached)
    thread.join(20)
    assert not thread.is_alive()
    return waited, answers[0]


def _ask(gantt: Gantt, method: str, path: str, body: Any = None, *, user: str) -> Callable[[], tuple[int, str | None]]:
    def run() -> tuple[int, str | None]:
        answer = gantt.place.client.request(method, f"/v1{path}", json=body, headers={"X-User": user})
        return answer.status_code, answer.json().get("code") if answer.content else None

    return run


def test_two_managers_who_remove_each_other_leave_one(two: Gantt) -> None:
    plan = two.plan()["id"]
    two.seat(plan, "mona", "manager")
    with two.place.session() as session, session.write() as s:  # nobody's: the owner can't be removed at all
        s.execute(update(GanttPlanRow).values(owner_id=None))
    waited, answer = _meanwhile(
        two.place,
        lambda session, _: gantt_members.remove_member(session, uuid.UUID(plan), "mona"),
        _ask(two, "DELETE", f"{PLANS}/{plan}/members/pia", user="mona"),
        user="pia",
    )
    assert waited and answer == (403, "products.gantt_not_allowed")  # mona is no manager any more: read again
    assert two.seats(plan) == {"pia": "manager"}


def test_a_role_lost_while_waiting_for_the_plan_is_lost(two: Gantt) -> None:
    plan = two.plan(access="restricted")["id"]
    two.seat(plan, "mona", "manager")

    def expel(_session: Any, s: Any) -> None:
        s.scalars(select(GanttPlanRow).with_for_update()).one()
        s.execute(delete(GanttMemberRow).where(GanttMemberRow.user_id == "mona"))

    waited, answer = _meanwhile(two.place, expel, _ask(two, "DELETE", f"{PLANS}/{plan}", user="mona"))
    assert waited and answer == (404, "products.not_a_gantt_plan")
    assert two.names("pia") == ["Website"]


def test_a_plan_deleted_meanwhile_gets_no_new_member(two: Gantt) -> None:
    plan = two.plan()["id"]

    def remove(_session: Any, s: Any) -> None:
        s.execute(delete(GanttPlanRow))
        s.execute(delete(GanttMemberRow))

    waited, answer = _meanwhile(
        two.place, remove, _ask(two, "PUT", f"{PLANS}/{plan}/members/mia", {"role": "viewer"}, user="pia")
    )
    assert waited and answer == (404, "products.not_a_gantt_plan")
    with two.place.scheduler.db.engine.connect() as connection:
        assert connection.execute(select(GanttMemberRow.__table__)).all() == []


def test_somebody_who_may_not_see_a_plan_does_not_wait_for_it(two: Gantt) -> None:
    """Else the wait itself would tell them that it's there."""
    plan = two.plan(access="restricted")["id"]
    ask = _ask(two, "DELETE", f"{PLANS}/{plan}", user="max")
    with two.place.session() as session, session.write() as s:
        s.scalars(select(GanttPlanRow).with_for_update()).one()
        answers = list[Any]()
        thread = threading.Thread(target=lambda: answers.append(ask()))
        thread.start()
        thread.join(5)
        assert answers == [(404, "products.not_a_gantt_plan")]


@pytest.mark.parametrize("new", ["plan", "member"])
@pytest.mark.parametrize("gone", ["product", "organization"])
def test_what_is_added_while_its_product_or_organization_is_deleted_goes_too(two: Gantt, gone: str, new: str) -> None:
    """Nothing in the database ties a plan to the product, or a member to a plan: it would stay for ever."""
    plan = uuid.UUID(two.plan()["id"])

    def add(session: Any, s: Any) -> None:
        if new == "plan":
            make_plan(session, PlanIn(name="Late"))
        else:
            plan_check(session, plan, "manager", lock=True)
            s.add(GanttMemberRow(plan_id=plan, user_id="mia", role="viewer"))

    def remove() -> None:
        if gone == "product":
            with two.place.session() as session:
                session.products.remove("products.gantt")
        else:
            two.place.scheduler.delete_tenant("acme")

    waited, _ = _meanwhile(two.place, add, remove, user="pia")
    assert waited
    with two.place.scheduler.db.engine.connect() as connection:
        for table in (GanttPlanRow.__table__, GanttMemberRow.__table__):
            assert connection.execute(select(table)).all() == []


# --- the last day of somebody who leaves ------------------------------------------------------------------------------


def test_who_leaves_later_is_offered_until_then(gantt: Gantt) -> None:
    person = gantt.person("Ann", "ann")
    plan = gantt.plan()["id"]
    for until, offered in ((date(2027, 3, 9), False), (date(2027, 3, 10), True), (None, True)):
        with gantt.place.scheduler.session("acme", User(id=OWNER)) as session, session.write() as s:
            s.execute(update(Resource).where(Resource.id == uuid.UUID(person)).values(active_until=until))
        assert ("ann" in _offered(gantt, plan)) is offered, until
