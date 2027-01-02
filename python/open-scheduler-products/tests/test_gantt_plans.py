"""Gantt plans' plans (M12 spec §3.1, §5.1): making, reading, listing, changing and deleting one."""

import base64
import json
import uuid
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import delete, event, func, select, update

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.directory import Basics, ensure_directory
from open_scheduler_products.models import (
    GanttChangeRow,
    GanttLinkRow,
    GanttPeriodRow,
    GanttPlanRow,
    GanttTaskRow,
    GanttViewRow,
)

from .gantt_helpers import GANTT, NOWHERE, OF_A_PLAN, PLANS, Gantt, GanttHooks, activate_gantt
from .helpers import NOW, OWNER
from .people_helpers import Place, place_at


@pytest.fixture
def gantt(db: Database) -> Iterator[Gantt]:
    with place_at(db, hooks=GanttHooks()) as place:
        yield activate_gantt(place)


def _patch(gantt: Gantt, plan: Any, body: Any, *, status: int = 200, user: str = "pia", tag: str | None = None) -> Any:
    path = f"/v1{PLANS}/{plan['id']}"
    answer = gantt.place.client.patch(path, json=body, headers={"X-User": user, **({"If-Match": tag} if tag else {})})
    assert answer.status_code == status, answer.text
    return answer.json()


def _issues(problem: Any) -> list[tuple[str, list[str | int]]]:
    return [(e["code"], e["path"]) for e in problem["errors"]]


# --- making -----------------------------------------------------------------------------------------------------------


def _opened(plan: Any) -> Any:
    """A plan without tasks as GET of it answers, from what a list or its making said."""
    plan = {key: value for key, value in plan.items() if key not in ("next_milestone", "late")}  # the list's own
    return {**plan, "tasks": [], "links": [], "periods": [], "totals": {}, "can_undo": False, "can_redo": False}


def test_a_plan_needs_only_a_name(gantt: Gantt) -> None:
    made = gantt.plan("  Website \n relaunch ")
    assert made["name"] == "Website relaunch"
    assert (made["unit"], made["time_zone"], made["direction"], made["anchor"]) == (
        "day",
        None,
        "forward",
        "2027-03-10",
    )
    assert (made["access"], made["archived"], made["description"]) == ("open", False, None)
    assert (made["owner_id"], made["owner_name"], made["own_role"]) == ("pia", "Pia", "manager")
    assert (made["start"], made["end"], made["last_day"], made["progress"]) == (None, None, None, 0)
    assert gantt.call("GET", f"{PLANS}/{made['id']}", status=200, user="pia") == _opened(made)
    assert gantt.seats(made["id"]) == {"pia": "manager"}


def test_an_owner_is_named_as_in_people_else_by_their_account(gantt: Gantt) -> None:
    gantt.person("Anna Schmidt", "ann")
    gantt.give("planner", "user", "ann")
    made = gantt.plan(user="ann")
    assert made["owner_name"] == "Anna Schmidt"
    assert gantt.plan("Other", user=OWNER)["owner_name"] == "Olivia"  # the admin has no person
    found = gantt.call("GET", PLANS, status=200, user="max")["items"]
    assert [p["owner_name"] for p in found] == ["Olivia", "Anna Schmidt"]


def test_a_time_plan_starts_at_the_next_full_hour_in_the_organizations_zone(db: Database) -> None:
    with place_at(db, datetime(2027, 3, 10, 8, 12, 33, tzinfo=UTC)) as place:
        gantt = activate_gantt(place)
        made = gantt.plan("Shutdown", unit="time")
        assert (made["anchor"], made["time_zone"]) == ("2027-03-10T09:00:00Z", "Europe/Berlin")
        made = gantt.plan("New York", unit="time", time_zone="America/New_York", start="2027-03-10T09:05:00-05:00")
        assert (made["anchor"], made["time_zone"]) == ("2027-03-10T14:05:00Z", "America/New_York")
        made = gantt.plan("Delhi", unit="time", time_zone="Asia/Kolkata")  # 13:42 there: its hours start at half past
        assert made["anchor"] == "2027-03-10T08:30:00Z"


def test_today_is_the_organizations_day(db: Database) -> None:
    with place_at(db, datetime(2027, 3, 9, 23, 30, tzinfo=UTC)) as place:
        assert activate_gantt(place).plan()["anchor"] == "2027-03-10"


def test_a_backward_plan_runs_back_from_its_end(gantt: Gantt) -> None:
    made = gantt.plan(direction="backward", end="2027-06-01")
    assert (made["direction"], made["anchor"]) == ("backward", "2027-06-01")


@pytest.mark.parametrize(
    ("body", "code", "path"),
    [
        ({"name": ""}, "value.invalid", ["name"]),
        ({"name": "  \n "}, "value.invalid", ["name"]),
        ({"name": "x" * 201}, "value.invalid", ["name"]),
        ({"name": "a\x00b"}, "value.invalid", ["name"]),
        ({"name": "A", "description": "a\x00b"}, "value.invalid", ["description"]),
        ({"name": "A", "color": "red"}, "value.invalid", ["color"]),
        ({"name": "A", "access": "secret"}, "value.invalid", ["access"]),
        ({"name": "A", "start": "1969-12-31"}, "value.invalid", ["start"]),
        ({"name": "A", "start": "2200-01-01"}, "value.invalid", ["start"]),
        ({"name": "A", "start": "2027-03-10T00:00:00Z"}, "value.invalid", ["start"]),
        ({"name": "A", "end": "2027-03-10"}, "value.invalid", ["end"]),  # a forward plan's end is calculated
        ({"name": "A", "direction": "backward"}, "value.invalid", ["end"]),
        (
            {"name": "A", "direction": "backward", "end": "2027-06-01", "start": "2027-03-10"},
            "value.invalid",
            ["start"],
        ),
        ({"name": "A", "time_zone": "Europe/Berlin"}, "value.invalid", ["time_zone"]),  # a day plan has none
        ({"name": "A", "unit": "time", "time_zone": "Mars/Base"}, "time.unknown_zone", ["time_zone"]),
        ({"name": "A", "unit": "time", "start": "2027-03-10T09:02:00Z"}, "value.invalid", ["start"]),
        ({"name": "A", "unit": "time", "start": "2027-03-10T09:00:00"}, "time.missing_offset", ["start"]),
        ({"name": "A", "unit": "time", "start": "2200-01-01T00:00:00Z"}, "value.invalid", ["start"]),
        (
            {"name": "A", "unit": "time", "direction": "backward", "end": "1970-01-01T00:00:00Z"},
            "value.invalid",
            ["end"],
        ),
        ({"name": "A", "unit": "week"}, "value.invalid", ["unit"]),
        ({"name": "A", "owner_id": "max"}, "value.invalid", ["owner_id"]),
    ],
)
def test_a_plan_that_cannot_be_is_refused(gantt: Gantt, body: Any, code: str, path: list[str]) -> None:
    assert _issues(gantt.call("POST", PLANS, body, status=422, user="pia")) == [(code, path)]
    assert gantt.names(OWNER) == []


def test_a_member_makes_no_plan(gantt: Gantt) -> None:
    gantt.call("POST", PLANS, {"name": "Mine"}, status=403, user="max")
    assert gantt.names(OWNER) == []


def test_a_group_with_the_planner_role_makes_plans(gantt: Gantt) -> None:
    hooks = gantt.place.hooks
    assert isinstance(hooks, GanttHooks)
    hooks.groups["max"] = ("pmo",)
    gantt.give("planner", "group", "pmo")
    assert gantt.plan(user="max")["owner_id"] == "max"
    gantt.call("POST", PLANS, {"name": "Mine"}, status=403, user="mia")


# --- changing ---------------------------------------------------------------------------------------------------------


def test_what_is_sent_changes_and_the_rest_stays(gantt: Gantt) -> None:
    plan = gantt.plan(description="Spring")
    changed = _patch(gantt, plan, {"name": " Shop ", "color": "#aabbcc", "archived": True})
    assert (changed["name"], changed["color"], changed["archived"]) == ("Shop", "#aabbcc", True)
    assert changed["description"] == "Spring"
    assert _patch(gantt, plan, {"description": ""})["description"] is None
    assert _patch(gantt, plan, {"name": None, "archived": None, "description": None})["name"] == "Shop"
    for name in ("", "   ", "a\x00b"):
        assert _issues(_patch(gantt, plan, {"name": name}, status=422)) == [("value.invalid", ["name"])]


def test_days_or_times_are_chosen_once(gantt: Gantt) -> None:
    plan = gantt.plan()
    refused = _patch(gantt, plan, {"unit": "time", "name": "Other"}, status=409)
    assert refused["code"] == "products.gantt_unit_fixed"
    assert _patch(gantt, plan, {"unit": "day"})["name"] == "Website"


def test_only_a_time_plan_has_a_time_zone(gantt: Gantt) -> None:
    days, times = gantt.plan(), gantt.plan("Shutdown", unit="time")
    refused = _patch(gantt, days, {"time_zone": "Europe/Vienna"}, status=422)
    assert _issues(refused) == [("value.invalid", ["time_zone"])]
    changed = _patch(gantt, times, {"time_zone": "Asia/Tokyo"})
    assert (changed["time_zone"], changed["anchor"]) == ("Asia/Tokyo", times["anchor"])
    assert _issues(_patch(gantt, times, {"time_zone": "Mars/Base"}, status=422)) == [
        ("time.unknown_zone", ["time_zone"])
    ]


def test_an_outdated_version_is_refused_and_the_schedule_does_not_outdate_it(gantt: Gantt) -> None:
    plan = gantt.plan()
    answer = gantt.place.client.get(f"/v1{PLANS}/{plan['id']}", headers={"X-User": "pia"})
    tag = answer.headers["ETag"]
    assert tag == f'"{plan["version"]}"' and 0 <= plan["version"] < 2**53  # a whole number in JavaScript too
    with gantt.place.session() as session, session.write() as s:  # as a change of its tasks does
        row = s.get(GanttPlanRow, uuid.UUID(plan["id"]))
        assert row is not None
        row.revision, row.start, row.finish, row.progress = 7, 739_000, 739_010, 30
    changed = _patch(gantt, plan, {"name": "Shop"}, tag=tag)
    assert changed["version"] != plan["version"]
    refused = _patch(gantt, plan, {"name": "Late"}, status=412, tag=tag)
    assert refused["code"] == "products.gantt_plan_stale"
    assert gantt.names("pia") == ["Shop"]
    _patch(gantt, plan, {"name": "Any"}, tag="*")
    _patch(gantt, plan, {"name": "Bad"}, status=422, tag="soon")


def test_a_plans_calculated_dates_are_shown(gantt: Gantt) -> None:
    plan = gantt.plan()
    with gantt.place.session() as session, session.write() as s:
        row = s.get(GanttPlanRow, uuid.UUID(plan["id"]))
        assert row is not None
        row.start, row.finish, row.progress = datetime(2027, 3, 10).toordinal(), datetime(2027, 3, 19).toordinal(), 40
    found = gantt.call("GET", PLANS, status=200, user="max")["items"][0]
    assert (found["start"], found["end"], found["last_day"]) == ("2027-03-10", "2027-03-19", "2027-03-18")
    assert found["progress"] == 40


# --- listing ----------------------------------------------------------------------------------------------------------


def test_lists_are_sorted_searched_and_paged(gantt: Gantt) -> None:
    for name in ("zebra", "Ömer", "Omar", "Émile 100%", "apollo"):
        gantt.plan(name)
    assert gantt.names("max") == ["apollo", "Émile 100%", "Omar", "Ömer", "zebra"]
    assert gantt.names("max", q=" OME ") == ["Ömer"]
    assert gantt.names("max", q="0%") == ["Émile 100%"] and gantt.names("max", q="_") == []
    seen: list[str] = []
    cursor: str | None = None
    for _ in range(3):
        params = {"limit": 2, **({"cursor": cursor} if cursor else {})}
        page = gantt.call("GET", PLANS, status=200, user="max", params=params)
        seen += [p["name"] for p in page["items"]]
        cursor = page["next_cursor"]
    assert seen == gantt.names("max") and cursor is None
    deep = base64.urlsafe_b64encode(b"[" * 5_000).decode()  # more than Python's JSON reader follows
    for bad in ("soon", "bnVsbA==", "W10=", "%00", "é", deep):
        refused = gantt.call("GET", PLANS, status=422, user="max", params={"cursor": bad})
        assert _issues(refused) == [("value.invalid", ["cursor"])], bad


def test_a_search_with_what_no_database_takes_is_refused(gantt: Gantt) -> None:
    assert _issues(gantt.call("GET", PLANS, status=422, params={"q": "a\x00"})) == [("value.invalid", ["q"])]


@contextmanager
def _after_the_first_look(gantt: Gantt, change: Any) -> Generator[None]:
    """`change` is committed on another connection right after the next statement that reads plans."""
    engine, waiting = gantt.place.scheduler.db.engine, [change]

    def listen(_c: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        if waiting and statement.startswith("SELECT") and f"FROM {GanttPlanRow.__tablename__}" in statement:
            meanwhile = waiting.pop()
            with engine.begin() as other:
                other.execute(meanwhile)

    event.listen(engine, "after_cursor_execute", listen)
    try:
        yield
    finally:
        event.remove(engine, "after_cursor_execute", listen)
    assert not waiting, "no statement read the plans"


def _only(plan: Any) -> Any:
    return GanttPlanRow.id == uuid.UUID(plan["id"])


def test_a_plan_restricted_while_a_list_is_read_shows_nothing_new(gantt: Gantt) -> None:
    """Whether a plan may be seen and what is shown of it are one look: never the old access with the new name."""
    plan = gantt.plan("Website")
    change = update(GanttPlanRow).where(_only(plan)).values(access="restricted", name="Secret merger")
    with _after_the_first_look(gantt, change):
        assert gantt.names("max") == ["Website"]
    assert gantt.names("max") == [] and gantt.names("pia") == ["Secret merger"]


def test_a_plan_archived_while_a_list_is_read_is_listed_as_it_was(gantt: Gantt) -> None:
    plan = gantt.plan()
    with _after_the_first_look(gantt, update(GanttPlanRow).where(_only(plan)).values(archived=True)):
        found = gantt.call("GET", PLANS, status=200, user="max")["items"]
    assert [p["archived"] for p in found] == [False]
    assert gantt.names("max") == []


def test_a_plan_deleted_while_a_page_is_read_breaks_neither_it_nor_the_next(gantt: Gantt) -> None:
    plans = {name: gantt.plan(name) for name in ("A", "B", "C", "D")}
    with _after_the_first_look(gantt, delete(GanttPlanRow).where(_only(plans["B"]))):
        page = gantt.call("GET", PLANS, status=200, user="max", params={"limit": 2})
    assert page["items"][0]["name"] == "A" and page["next_cursor"] is not None
    assert gantt.names("max", cursor=page["next_cursor"]) == ["C", "D"]


def test_archived_plans_are_a_list_of_their_own(gantt: Gantt) -> None:
    old, _ = gantt.plan("Old"), gantt.plan("New")
    _patch(gantt, old, {"archived": True})
    assert gantt.names("max") == ["New"]
    assert gantt.names("max", archived=True) == ["Old"]
    gantt.call("GET", f"{PLANS}/{old['id']}", status=200, user="max")


# --- deleting ---------------------------------------------------------------------------------------------------------


def _fill(gantt: Gantt, plan: Any, tasks: int, links: int) -> None:
    id = uuid.UUID(plan["id"])
    ids = [uuid.uuid4() for _ in range(tasks)]
    pairs = ((a, b) for step in range(1, tasks) for a, b in zip(ids, ids[step:], strict=False))
    with gantt.place.session() as session, session.write() as s:
        s.add_all(GanttTaskRow(id=t, plan_id=id, position=n, name=f"T{n}", duration=1) for n, t in enumerate(ids))
        s.add_all(
            GanttLinkRow(plan_id=id, source_id=a, target_id=b, type="fs")
            for (a, b), _ in zip(pairs, range(links), strict=False)
        )
        s.add(GanttPeriodRow(plan_id=id, name="Freeze", color="#111111", start=739_000, finish=739_001))
        s.add(GanttViewRow(workspace_id=uuid.UUID(gantt.workspace), plan_id=id, owner_id="max", name="Mine"))
        s.add(GanttChangeRow(plan_id=id, revision=1, kind="edit"))


def _rows(gantt: Gantt, plan: Any) -> dict[str, int]:
    with gantt.place.scheduler.db.engine.connect() as connection:
        return {
            m.__tablename__: connection.scalar(
                select(func.count()).select_from(m).where(m.__table__.c.plan_id == uuid.UUID(plan["id"]))
            )
            or 0
            for m in OF_A_PLAN
        }


def test_deleting_a_plan_takes_all_that_is_its_own_and_nothing_else(gantt: Gantt) -> None:
    gone, kept = gantt.plan("Gone"), gantt.plan("Kept")
    for plan in (gone, kept):
        _fill(gantt, plan, 3, 3)
    with gantt.place.session() as session, session.write() as s:
        s.add(GanttViewRow(workspace_id=uuid.UUID(gantt.workspace), name="For every plan"))
    before = _rows(gantt, kept)
    assert min(before.values()) > 0 and min(_rows(gantt, gone).values()) > 0
    gantt.call("DELETE", f"{PLANS}/{gone['id']}", status=204, user="pia")
    assert set(_rows(gantt, gone).values()) == {0} and _rows(gantt, kept) == before
    assert gantt.names("pia") == ["Kept"]
    gantt.call("DELETE", f"{PLANS}/{gone['id']}", status=404, user="pia")
    with gantt.place.session() as session, session.read() as s:
        assert s.scalars(select(GanttViewRow.name).where(GanttViewRow.plan_id.is_(None))).all() == ["For every plan"]


def test_deleting_a_full_plan_takes_no_more_statements_than_a_small_one(gantt: Gantt) -> None:
    """5,000 tasks and 10,000 links go with one statement a table: none is loaded or deleted alone."""

    def deleted(tasks: int, links: int) -> int:
        plan = gantt.plan(f"{tasks}")
        _fill(gantt, plan, tasks, links)
        asked: list[str] = []

        def listen(_c: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
            asked.append(statement)

        engine = gantt.place.scheduler.db.engine
        event.listen(engine, "before_cursor_execute", listen)
        try:
            gantt.call("DELETE", f"{PLANS}/{plan['id']}", status=204, user="pia")
        finally:
            event.remove(engine, "before_cursor_execute", listen)
        assert set(_rows(gantt, plan).values()) == {0}
        return len(asked)

    assert deleted(5_000, 10_000) == deleted(3, 3)


# --- the owner --------------------------------------------------------------------------------------------------------


def test_a_new_owner_is_a_manager_and_the_old_one_stays_one(gantt: Gantt) -> None:
    plan = gantt.plan()
    gantt.seat(plan["id"], "mia", "viewer")
    changed = _patch(gantt, plan, {"owner_id": "mia"})
    assert (changed["owner_id"], changed["owner_name"], changed["own_role"]) == ("mia", "Mia", "manager")
    assert gantt.seats(plan["id"]) == {"pia": "manager", "mia": "manager"}
    assert _patch(gantt, plan, {"owner_id": "max"}, user="mia")["owner_id"] == "max"
    assert gantt.seats(plan["id"]) == {"pia": "manager", "mia": "manager", "max": "manager"}


def test_an_admin_may_take_a_plan_over(gantt: Gantt) -> None:
    """The admin has no person in People, and isn't listed."""
    plan = gantt.plan()
    assert _patch(gantt, plan, {"owner_id": OWNER}, user=OWNER)["owner_id"] == OWNER
    assert gantt.seats(plan["id"]) == {"pia": "manager", OWNER: "manager"}


@pytest.mark.parametrize("stranger", ["nobody-at-all", "hr", "open-scheduler", "plugin:products", "a\x00b"])
def test_an_owner_is_somebody_from_people_with_an_account(gantt: Gantt, stranger: str) -> None:
    """One answer for an account there isn't and for one that isn't in People (`hr`), so nobody learns which."""
    plan = gantt.plan()
    code = "value.invalid" if "\x00" in stranger else "products.gantt_no_candidate"
    assert _issues(_patch(gantt, plan, {"owner_id": stranger}, status=422)) == [(code, ["owner_id"])]
    assert gantt.seats(plan["id"]) == {"pia": "manager"}


def test_an_owner_must_be_able_to_open_gantt_plans(gantt: Gantt) -> None:
    gantt.close_to_everyone("max")
    plan = gantt.plan()
    refused = _patch(gantt, plan, {"owner_id": "mia"}, status=422)
    assert _issues(refused) == [("products.gantt_no_access", ["owner_id"])]
    assert _patch(gantt, plan, {"owner_id": "max"})["owner_id"] == "max"


def test_only_managers_learn_the_owners_account(gantt: Gantt) -> None:
    """A host's identity provider may make it of an email. Everyone who sees the plan gets the owner's name."""
    account = "olga@example.com"
    gantt.person("Olga", account)
    gantt.give("planner", "user", account)
    plan = gantt.plan(user=account)
    gantt.seat(plan["id"], "mia", "editor", by=account)
    for user, role in (("max", "viewer"), ("mia", "editor"), (OWNER, "manager"), (account, "manager")):
        one = gantt.call("GET", f"{PLANS}/{plan['id']}", status=200, user=user)
        (listed,) = gantt.call("GET", PLANS, status=200, user=user)["items"]
        assert one == _opened(listed)
        assert (one["own_role"], one["owner_name"]) == (role, "Olga")
        assert one["owner_id"] == (account if role == "manager" else None)
        assert role == "manager" or "example.com" not in json.dumps(one)


def test_a_version_tells_nobody_else_who_owns_the_plan(gantt: Gantt) -> None:
    """It is a hash of what they see: with the owner in it, they could try accounts until one fits."""
    plan = gantt.plan()
    path = f"{PLANS}/{plan['id']}"
    before = gantt.call("GET", path, status=200, user="max")["version"]
    changed = _patch(gantt, plan, {"owner_id": "mia"})
    assert changed["version"] != plan["version"]  # a manager's dialog is outdated
    assert gantt.call("GET", path, status=200, user="max")["version"] == before
    _patch(gantt, plan, {"name": "Shop"})
    assert gantt.call("GET", path, status=200, user="max")["version"] != before


def test_a_plan_whose_owner_left_has_none(gantt: Gantt) -> None:
    plan = gantt.plan()
    with gantt.place.session() as session, session.write() as s:
        s.execute(update(GanttPlanRow).values(owner_id=None))
    found = gantt.call("GET", f"{PLANS}/{plan['id']}", status=200, user="pia")
    assert (found["owner_id"], found["owner_name"]) == (None, None)


# --- where the product isn't ------------------------------------------------------------------------------------------


def test_without_the_product_every_route_says_so(db: Database) -> None:
    with place_at(db, NOW) as place:
        place.directory()
        for method, path, body in (
            ("GET", "", None),
            ("GET", "/plans", None),
            ("POST", "/plans", {"name": "A"}),
            ("GET", f"/plans/{NOWHERE}", None),
            ("DELETE", f"/plans/{NOWHERE}", None),
        ):
            refused = place.call(method, f"/plugins/products/gantt{path}", body, status=409)
            assert refused["code"] == "products.gantt_missing"


def test_weeks_start_as_in_the_first_locations_country(place_us: Place) -> None:
    assert place_us.call("GET", "/plugins/products/gantt", status=200)["week_start"] == 7


@pytest.fixture
def place_us(db: Database) -> Iterator[Place]:
    with place_at(db) as place:
        with place.scheduler.session("acme", User(id=OWNER)) as session:
            ensure_directory(session, Basics(country="US", region=None, time_zone="America/New_York"))
            session.products.activate(GANTT, {}, parameters={"time_zone": "America/New_York"})
        yield place
