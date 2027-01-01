"""Leave's allowances (M10 spec §5.2, decision 13): a default per location and leave quota, written into each person's
allowance by the plugin; the first from this leave year, a change from the next; a personal one always wins."""

import time
import uuid
from collections.abc import Iterator
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st
from sqlalchemy import func, select

import open_scheduler.storage.db as storage
from open_scheduler.storage import Database
from open_scheduler_products.leave.allowances import (
    AllowanceRow,
    Create,
    Delete,
    Update,
    next_period_start,
    period_start,
    plan_rows,
    sync_allowances,
)
from open_scheduler_products.models import LeaveAllowanceRow, LeaveDefaultRow

from .leave_helpers import activate_leave, linked, types_of
from .people_helpers import LOCATIONS, PEOPLE, Place, place_at

LEAVE_API = "/plugins/products/leave"
THIS_YEAR, NEXT_YEAR = date(2027, 1, 1), date(2028, 1, 1)  # the helpers' clock is 2027-03-10


# --- the leave year ---------------------------------------------------------------------------------------------------


@given(day=st.dates(date(1990, 1, 1), date(2200, 12, 31)), month=st.integers(1, 12))
def test_next_period_start_is_the_next_boundary(day: date, month: int) -> None:
    start, following = period_start(day, month), next_period_start(day, month)
    assert start <= day < following
    assert start.day == following.day == 1 and start.month == following.month == month
    assert following.year == start.year + 1


def test_a_leave_year_starting_in_march_seen_in_february() -> None:
    assert next_period_start(date(2027, 2, 10), 3) == date(2027, 3, 1)
    assert period_start(date(2027, 2, 10), 3) == date(2026, 3, 1)


# --- the decision, pure (spec §12: allowances under location changes and any leave year) ----------------------------


def _apply(rows: list[AllowanceRow], changes: list[Create | Update | Delete]) -> list[AllowanceRow]:
    found = {r.id: r for r in rows}
    for change in changes:
        if isinstance(change, Create):
            made = uuid.uuid4()
            found[made] = AllowanceRow(made, change.valid_from, change.amount, "location")
        elif isinstance(change, Update):
            found[change.id] = AllowanceRow(change.id, found[change.id].valid_from, change.amount, "location")
        else:
            del found[change.id]
    return sorted(found.values(), key=lambda r: r.valid_from)


def _in_force(rows: list[AllowanceRow], day: date) -> Decimal | None:
    applying = [r for r in rows if r.valid_from <= day]
    return applying[-1].amount if applying else None


amounts = st.decimals(0, 40, places=1).map(lambda d: d.normalize())


@given(defaults=st.lists(amounts, min_size=1, max_size=8), month=st.integers(1, 12), day=st.dates(
    date(2026, 1, 1), date(2030, 12, 31)), personal=st.none() | amounts)  # fmt: skip
def test_allowances_follow_moves_and_default_changes(
    defaults: list[Decimal], month: int, day: date, personal: Decimal | None
) -> None:
    this, following = period_start(day, month), next_period_start(day, month)
    rows: list[AllowanceRow] = []
    if personal is not None:
        rows = [AllowanceRow(uuid.uuid4(), this, personal, "personal")]
    first = defaults[0]
    rows = _apply(rows, plan_rows(rows, first, this, following))
    for target in defaults:  # each a move to another location, or a changed default
        before = _in_force(rows, this)
        rows = _apply(rows, plan_rows(rows, target, this, following))
        assert _in_force(rows, this) == before  # this leave year never changes
        expected = personal if personal is not None else target
        assert _in_force(rows, following) == expected  # the next one follows, unless personal
        assert plan_rows(rows, target, this, following) == []  # and running it again changes nothing
        assert len([r for r in rows if r.valid_from >= following]) <= 1  # one future row at most
    if personal is None:
        assert _in_force(rows, this) == first


# --- the plugin's writes ----------------------------------------------------------------------------------------------


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


class World:
    """Leave (30 days) in Berlin, with Munich and Hamburg as more locations."""

    def __init__(self, place: Place) -> None:
        self.place = place
        self.workspace = str(activate_leave(place, {"days": 30}).workspace.id)
        (self.quota,) = place.call("GET", "/quotas", status=200, params={"workspace_id": self.workspace})["items"]
        (berlin,) = place.call("GET", LOCATIONS, status=200)["items"]
        self.berlin = berlin["id"]
        self.munich = self.location("Munich")
        self.hamburg = self.location("Hamburg")

    def location(self, name: str, country: str = "DE", time_zone: str = "Europe/Berlin") -> str:
        body = {"name": name, "country": country, "time_zone": time_zone}
        return str(self.place.call("POST", LOCATIONS, body, status=201)["id"])

    def default(self, location: str, amount: int, *, user: str = "olivia", status: int = 200) -> Any:
        path = f"{LEAVE_API}/defaults/{self.quota['id']}/{location}"
        return self.place.call("PUT", path, {"amount": amount}, status=status, user=user)

    def person(self, name: str, **fields: Any) -> Any:
        made = self.place.person(name, **fields)
        self.place.run_jobs()
        return made

    def move(self, person: Any, location: str) -> None:
        self.place.call("PATCH", f"{PEOPLE}/{person['id']}", {"fields": {"location": location}}, status=200)
        self.place.run_jobs()

    def rows(self, person: Any) -> list[tuple[date, Decimal]]:
        found = self.place.call(
            "GET", f"/quotas/{self.quota['id']}/allowances", status=200, params={"subject": person["id"]}
        )["items"]
        return sorted((date.fromisoformat(r["valid_from"]), Decimal(str(r["amount"]))) for r in found)

    def personal(self, person: Any, amount: int | None, **body: Any) -> Any:
        path = f"{LEAVE_API}/people/{person['id']}/allowances/{self.quota['id']}"
        if amount is None:
            return self.place.call("DELETE", path, status=204)
        return self.place.call("PUT", path, {"amount": amount, **body}, status=200)

    def allowances(self, person: Any, user: str = "olivia", status: int = 200) -> Any:
        return self.place.call("GET", f"{LEAVE_API}/people/{person['id']}/allowances", status=status, user=user)


@pytest.fixture
def world(place: Place) -> World:
    return World(place)


def test_a_new_person_gets_the_location_default_from_this_leave_year(world: World) -> None:
    anna = world.person("Anna")
    assert world.rows(anna) == [(THIS_YEAR, 30)]


def test_a_person_joining_next_year_starts_at_their_period(world: World) -> None:
    ben = world.person("Ben", joined="2028-02-01")
    assert world.rows(ben) == [(NEXT_YEAR, 30)]


def test_a_changed_default_applies_from_the_next_leave_year(world: World) -> None:
    anna = world.person("Anna")
    world.default(world.berlin, 25)
    assert world.rows(anna) == [(THIS_YEAR, 30), (NEXT_YEAR, 25)]
    balances = world.place.call(
        "GET", f"/quotas/{world.quota['id']}/balances", status=200, params={"subjects": anna["id"]}
    )["items"]
    assert Decimal(str(balances[0]["allowance_full"])) == 30


@pytest.mark.parametrize("job_first", [True, False])
def test_a_new_allowances_default_applies_from_the_next_leave_year_too(world: World, job_first: bool) -> None:
    """Also before the job has given everybody their row of it, which says what this year's is."""
    mia = world.person("Mia", location=world.munich)
    training = types_of(world.place, world.workspace)["Training"]["id"]
    path = f"{LEAVE_API}/types/{training}/allowance"
    world.place.call("PUT", path, {"own": {"amount": 5}}, status=200)
    quotas = world.place.call("GET", "/quotas", status=200, params={"workspace_id": world.workspace})["items"]
    (own,) = [quota["id"] for quota in quotas if quota["name"] == "Training"]
    if job_first:
        world.place.run_jobs()
    world.place.call("PUT", f"{LEAVE_API}/defaults/{own}/{world.munich}", {"amount": 3}, status=200)
    world.place.run_jobs()
    rows = world.place.call("GET", f"/quotas/{own}/allowances", status=200, params={"subject": mia["id"]})["items"]
    dated = sorted((date.fromisoformat(row["valid_from"]), row["amount"]) for row in rows)
    assert dated == [(THIS_YEAR, 5), (NEXT_YEAR, 3)]


def test_moving_location_applies_the_new_default_from_the_next_leave_year(world: World) -> None:
    world.default(world.munich, 20)
    anna = world.person("Anna")
    world.move(anna, world.munich)
    assert world.rows(anna) == [(THIS_YEAR, 30), (NEXT_YEAR, 20)]


def test_moving_twice_in_a_year_leaves_one_future_row(world: World) -> None:
    world.default(world.munich, 20)
    world.default(world.hamburg, 25)
    anna = world.person("Anna")
    world.move(anna, world.munich)
    world.move(anna, world.hamburg)
    assert world.rows(anna) == [(THIS_YEAR, 30), (NEXT_YEAR, 25)]
    world.move(anna, world.berlin)
    assert world.rows(anna) == [(THIS_YEAR, 30)]


def test_a_personal_allowance_survives_a_default_change(world: World) -> None:
    anna = world.person("Anna")
    world.personal(anna, 35)
    world.default(world.berlin, 25)
    assert world.rows(anna) == [(THIS_YEAR, 35)]


def test_clearing_a_personal_allowance_returns_to_the_default_next_year(world: World) -> None:
    anna = world.person("Anna")
    world.personal(anna, 35)
    world.personal(anna, None)
    assert world.rows(anna) == [(THIS_YEAR, 35), (NEXT_YEAR, 30)]


def test_a_personal_allowance_then_cleared_follows_the_location_again(world: World) -> None:
    anna = world.person("Anna")
    world.personal(anna, 35)
    world.personal(anna, None)
    world.default(world.berlin, 25)
    assert world.rows(anna) == [(THIS_YEAR, 35), (NEXT_YEAR, 25)]


def test_a_personal_allowance_replaces_next_years_location_row(world: World) -> None:
    anna = world.person("Anna")
    world.default(world.berlin, 25)
    world.personal(anna, 40)
    assert world.rows(anna) == [(THIS_YEAR, 40)]


def test_a_personal_allowance_from_next_year(world: World) -> None:
    anna = world.person("Anna")
    world.personal(anna, 40, valid_from="2028-06-01")
    assert world.rows(anna) == [(THIS_YEAR, 30), (NEXT_YEAR, 40)]


def test_the_difference_suggests_a_grant(world: World) -> None:
    anna = world.person("Anna")
    world.default(world.berlin, 25)
    (found,) = world.allowances(anna)["items"]
    assert found["quota_id"] == world.quota["id"] and found["source"] == "location"
    assert Decimal(str(found["current"])) == 30 and Decimal(str(found["next"])) == 25
    assert found["next_from"] == "2028-01-01" and Decimal(str(found["difference"])) == -5


@pytest.mark.parametrize(
    ("country", "time_zone", "turn", "year"),
    [
        ("DE", "Europe/Berlin", datetime(2027, 12, 31, 23, 30, tzinfo=UTC), 2028),  # half past midnight on 1 January
        ("US", "America/Los_Angeles", datetime(2028, 1, 1, 0, 30, tzinfo=UTC), 2027),  # 16:30 on 31 December
    ],
)
def test_the_leave_year_turns_at_the_locations_midnight(
    db: Database, country: str, time_zone: str, turn: datetime, year: int
) -> None:
    """UTC is in the other leave year then: who is there has this one's allowance, and a changed default waits for the
    next, with the difference to give now."""
    now = [datetime(2027, 3, 10, 8, tzinfo=UTC)]
    with place_at(db, clock=lambda: now[0]) as place:
        world = World(place)
        here = world.location("Here", country, time_zone)
        anna = world.person("Anna", location=here)
        now[0] = turn
        ben = world.person("Ben", location=here)
        assert world.rows(ben) == [(date(year, 1, 1), 30)]
        world.default(here, 32)
        assert world.rows(anna) == [(THIS_YEAR, 30), (date(year + 1, 1, 1), 32)]
        for person in (anna, ben):
            (found,) = world.allowances(person)["items"]
            said = (found["current"], found["next"], found["next_from"], found["difference"])
            assert said == (30, 32, f"{year + 1}-01-01", 2)


def test_next_years_own_allowance_says_so_and_can_be_taken_back(world: World) -> None:
    anna = world.person("Anna")
    world.default(world.berlin, 32)
    world.personal(anna, 30, valid_from="2028-06-01")  # as many as this year: still their own from then on
    (found,) = world.allowances(anna)["items"]
    assert (found["source"], found["next_source"]) == ("location", "personal")
    assert Decimal(str(found["next"])) == 30 and found["difference"] is None  # the location's never reaches them
    world.personal(anna, None)
    (found,) = world.allowances(anna)["items"]
    assert (Decimal(str(found["next"])), found["next_source"], found["difference"]) == (32, "location", 2)


def test_a_person_made_through_the_core_api_gets_the_location_default(world: World) -> None:
    kind = world.place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"]
    made = world.place.call("POST", "/resources", {"resource_type_id": kind[0]["id"], "name": "Core"}, status=201)
    world.place.run_jobs()
    assert world.rows(made) == [(THIS_YEAR, 30)]


def test_a_new_location_copies_the_first_locations_defaults(world: World) -> None:
    world.default(world.berlin, 28)
    paris = world.location("Paris")
    found = world.place.call("GET", f"{LEAVE_API}/defaults", status=200)["items"]
    assert {(d["location_id"], Decimal(str(d["amount"]))) for d in found if d["location_id"] == paris} == {(paris, 28)}


def test_a_quota_added_in_settings_gets_defaults_for_every_location(world: World) -> None:
    types = world.place.call("GET", "/booking-types", status=200, params={"workspace_id": world.workspace})["items"]
    training = next(t["id"] for t in types if t["external_id"] == "products.leave.training")
    body = {"workspace_id": world.workspace, "name": "Training days", "booking_type_ids": [training], "unit": "days",
            "per": "resource", "period": "year", "allowance": 5}  # fmt: skip
    made = world.place.call("POST", "/quotas", body, status=201)
    world.place.run_jobs()
    found = world.place.call("GET", f"{LEAVE_API}/defaults", status=200)["items"]
    mine = {d["location_id"]: Decimal(str(d["amount"])) for d in found if d["quota_id"] == made["id"]}
    assert mine == {world.berlin: 5, world.munich: 5, world.hamburg: 5}


def test_hr_sets_defaults_and_a_member_may_not(world: World) -> None:
    hr = world.place.call("GET", "/roles", status=200, params={"external_id": "product:products.leave:hr"})["items"][0]
    body = {"role_id": hr["id"], "principal": {"kind": "user", "id": "hr"}, "workspace_id": world.workspace}
    world.place.call("POST", "/role-assignments", body, status=201)
    world.default(world.berlin, 27, user="hr")
    world.default(world.berlin, 26, user="member", status=403)


def test_a_person_reads_their_own_allowances(world: World) -> None:
    anna = linked(world.place, "Anna", "u-anna")
    world.allowances(anna, user="u-anna")
    world.allowances(anna, user="u-cara", status=403)


def test_leave_routes_without_the_product_are_409(place: Place) -> None:
    place.directory()
    found = place.call("GET", f"{LEAVE_API}/defaults", status=409)
    assert found["code"] == "products.leave_not_active"


def test_deleting_a_location_removes_its_defaults(world: World) -> None:
    world.place.call("DELETE", f"{LOCATIONS}/{world.hamburg}", status=204)
    found = world.place.call("GET", f"{LEAVE_API}/defaults", status=200)["items"]
    assert world.hamburg not in {d["location_id"] for d in found}


def test_deleting_a_quota_removes_its_rows(world: World, db: Database) -> None:
    world.person("Anna")
    world.place.call("DELETE", f"/quotas/{world.quota['id']}", status=204)
    world.place.run_jobs()
    with db.session("acme") as s:
        assert s.scalar(select(func.count()).select_from(LeaveDefaultRow)) == 0
        assert s.scalar(select(func.count()).select_from(LeaveAllowanceRow)) == 0


def test_purging_the_tenant_removes_leave_rows(world: World, db: Database) -> None:
    world.person("Anna")
    world.place.scheduler.delete_tenant("acme")
    with db.session("acme") as s:
        assert s.scalar(select(func.count()).select_from(LeaveDefaultRow)) == 0
        assert s.scalar(select(func.count()).select_from(LeaveAllowanceRow)) == 0


def test_a_new_leave_type_through_the_route_counts_when_asked(world: World) -> None:
    allowance = {"quota_id": world.quota["id"]}
    made = world.place.call(
        "POST", f"{LEAVE_API}/types",
        {"name": "Parental", "allowance": allowance, "approval": True, "half_days": False, "private": False},
        status=201,
    )  # fmt: skip
    quota = world.place.call("GET", f"/quotas/{world.quota['id']}", status=200)
    assert made["id"] in quota["booking_type_ids"] and made["granularity"] == "day"
    world.place.call("PUT", f"{LEAVE_API}/types/{made['id']}/allowance", {}, status=200)
    quota = world.place.call("GET", f"/quotas/{world.quota['id']}", status=200)
    assert made["id"] not in quota["booking_type_ids"]


# --- the batch review's findings --------------------------------------------------------------------------------------


def test_uncounting_the_only_counted_type_is_refused(world: World) -> None:
    types = world.place.call("GET", "/booking-types", status=200, params={"workspace_id": world.workspace})["items"]
    vacation = next(t["id"] for t in types if t["external_id"] == "products.leave.vacation")
    refused = world.place.call("PUT", f"{LEAVE_API}/types/{vacation}/allowance", {}, status=409)
    assert refused["code"] == "products.leave_last_counted_type"


def _core_row(world: World, person: Any, amount: int, valid_from: str) -> None:
    body = {"subject": person["id"], "amount": amount, "valid_from": valid_from}
    world.place.call("POST", f"/quotas/{world.quota['id']}/allowances", body, status=201)


def test_clearing_returns_a_row_written_through_the_core_api_to_the_default(world: World) -> None:
    anna = world.person("Anna")
    _core_row(world, anna, 40, "2028-01-01")
    world.personal(anna, None)
    assert world.rows(anna) == [(THIS_YEAR, 30)]
    world.default(world.berlin, 25)
    assert world.rows(anna) == [(THIS_YEAR, 30), (NEXT_YEAR, 25)]


def test_a_personal_allowance_replaces_a_core_row_later_in_its_leave_year(world: World) -> None:
    anna = world.person("Anna")
    _core_row(world, anna, 12, "2027-05-01")
    world.personal(anna, 33)
    balances = world.place.call(
        "GET", f"/quotas/{world.quota['id']}/balances", status=200, params={"subjects": anna["id"]}
    )["items"]
    assert Decimal(str(balances[0]["allowance_full"])) == 33
    (found,) = world.allowances(anna)["items"]
    assert Decimal(str(found["current"])) == 33 and found["source"] == "personal"


def test_clearing_keeps_this_years_personal_amount_as_personal(world: World) -> None:
    anna = world.person("Anna")
    world.personal(anna, 35)
    world.personal(anna, None)
    (found,) = world.allowances(anna)["items"]
    assert (Decimal(str(found["current"])), found["source"], found["difference"]) == (35, "personal", None)
    assert Decimal(str(found["next"])) == 30


def test_a_valid_from_out_of_range_is_422(world: World) -> None:
    anna = world.person("Anna")
    path = f"{LEAVE_API}/people/{anna['id']}/allowances/{world.quota['id']}"
    world.place.call("PUT", path, {"amount": 3, "valid_from": "0001-01-01"}, status=422)


def test_reading_ones_allowances_takes_no_lock(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    from open_scheduler_products.leave import routes

    anna = linked(world.place, "Anna", "u-anna")

    def refuse(s: object) -> None:
        raise AssertionError("a read locked the directory")

    monkeypatch.setattr(routes, "locked_directory", refuse)
    world.allowances(anna, user="u-anna")


def test_only_relevant_changes_resync_allowances(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    from open_scheduler_products import background

    world.person("Anna")
    calls: list[object] = []
    real = sync_allowances

    def counted(*args: Any, **kwargs: Any) -> int:
        calls.append(kwargs)
        return real(*args, **kwargs)

    monkeypatch.setattr(background, "sync_allowances", counted)
    types = world.place.call("GET", "/booking-types", status=200, params={"workspace_id": world.workspace})["items"]
    world.place.call("PATCH", f"/booking-types/{types[0]['id']}", {"color": "#123456"}, status=200)
    world.place.call("PATCH", f"/quotas/{world.quota['id']}", {"description": "Days off"}, status=200)
    world.place.run_jobs()
    assert calls == []
    training = next(t["id"] for t in types if t["external_id"] == "products.leave.training")
    ids = [*world.quota["booking_type_ids"], training]
    world.place.call("PATCH", f"/quotas/{world.quota['id']}", {"booking_type_ids": ids}, status=200)
    world.place.run_jobs()
    assert len(calls) == 1


ROLE_ROUTES = [
    ("GET", "/defaults", None),
    ("PUT", "/defaults/{quota}/{location}", {"amount": 1}),
    ("PUT", "/people/{person}/allowances/{quota}", {"amount": 1}),
    ("DELETE", "/people/{person}/allowances/{quota}", None),
    ("POST", "/types", {"name": "Parental"}),
    ("PUT", "/types/{type}/allowance", {}),
    ("PUT", "/types/{type}/allowance?dry_run=true", {}),
    ("PUT", "/year", {"year_start_month": 4}),
]


@pytest.mark.parametrize(("method", "path", "body"), ROLE_ROUTES)
def test_an_employee_may_not_change_leaves_settings(world: World, method: str, path: str, body: Any) -> None:
    anna = linked(world.place, "Anna", "u-anna")
    types = world.place.call("GET", "/booking-types", status=200, params={"workspace_id": world.workspace})["items"]
    ids = {"quota": world.quota["id"], "location": world.berlin, "person": anna["id"], "type": types[0]["id"]}
    world.place.call(method, LEAVE_API + path.format(**ids), body, status=403, user="u-anna")


def test_removing_leave_keeps_another_tenants_rows(world: World, db: Database) -> None:
    from open_scheduler.hooks import User

    from .helpers import OWNER

    with world.place.scheduler.session("globex", User(id=OWNER)) as session:
        session.products.activate("products.leave", {}, parameters={"country": "DE", "time_zone": "Europe/Berlin"})
    world.place.run_jobs()
    with world.place.session() as session:
        session.products.remove("products.leave")
    with db.session("globex") as s:
        assert s.scalar(select(func.count()).select_from(LeaveDefaultRow)) == 1


def test_a_type_gets_an_allowance_of_its_own_without_the_vacations(world: World) -> None:
    """Advanced can delete the vacation allowance: nothing can count against it, and a new one starts from scratch."""
    types = world.place.call("GET", "/booking-types", status=200, params={"workspace_id": world.workspace})["items"]
    world.place.call("DELETE", f"/quotas/{world.quota['id']}", status=204)
    path = f"{LEAVE_API}/types/{types[0]['id']}/allowance"
    refused = world.place.call("PUT", path, {"quota_id": world.quota["id"]}, status=404)
    assert refused["code"] == "products.not_a_leave_quota"
    world.place.call("PUT", path, {"own": {"amount": 20}}, status=200)
    (made,) = world.place.call("GET", "/quotas", status=200, params={"workspace_id": world.workspace})["items"]
    alike = ("unit", "per", "period", "year_start_month", "on_exceed", "balances", "pro_rate")
    assert {key: made[key] for key in alike} == {key: world.quota[key] for key in alike}


def test_reading_allowances_waits_for_no_write(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """While a large import holds SQLite's one write lock, HR and the person themself still see them."""
    anna = linked(world.place, "Anna", "u-anna", location=world.berlin)
    before = world.allowances(anna)
    assert before["items"]
    db = world.place.scheduler.db
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 1500)
    with db.system_write():
        started = time.monotonic()
        assert world.allowances(anna) == before
        assert world.allowances(anna, user="u-anna") == before
        assert time.monotonic() - started < 1
