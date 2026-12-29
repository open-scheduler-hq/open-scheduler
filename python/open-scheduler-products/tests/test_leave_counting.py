"""What a leave type counts against (M10 spec §5.2): the vacation allowance, another one, a new one of its own, or none.
A change counts the leave booked for the type from this leave year on, and never the years before; what it does is said
first (`dry_run`), and an allowance nothing counts against any more goes only once that was confirmed."""

import uuid
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import func, select

from open_scheduler.storage import Database
from open_scheduler_products.models import LeaveAllowanceRow, LeaveDefaultRow

from .leave_helpers import linked, types_of
from .people_helpers import PEOPLE, Place, place_at
from .test_leave_allowances import LEAVE_API, World

NOTHING: dict[str, Any] = {"joins": None, "leaves": [], "over": [], "deletes": []}
FIVE: dict[str, Any] = {"own": {"amount": 5}}


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


class Counting(World):
    """Leave with 30 vacation days, and what its types count against; today is 10 March 2027."""

    def __init__(self, place: Place) -> None:
        super().__init__(place)
        self.types = types_of(place, self.workspace)

    def quotas(self) -> dict[str, Any]:
        found = self.place.call("GET", "/quotas", status=200, params={"workspace_id": self.workspace})["items"]
        return {quota["name"]: quota for quota in found}

    def counted(self, name: str) -> set[str]:
        """The names of the types the allowance counts."""
        ids = self.quotas()[name]["booking_type_ids"]
        return {name for name, type_ in types_of(self.place, self.workspace).items() if type_["id"] in ids}

    def against(self, type_name: str, body: dict[str, Any], *, status: int = 200, dry: bool = False) -> Any:
        path = f"{LEAVE_API}/types/{self.types[type_name]['id']}/allowance"
        return self.place.call("PUT", path, body, status=status, params={"dry_run": "true"} if dry else {})

    def vacation(self) -> dict[str, Any]:
        return {"quota_id": self.quota["id"]}

    def book(self, type_name: str, person: Any, first: str, last: str) -> Any:
        """Leave of whole days in Berlin, `last` included."""
        body = {
            "booking_type_id": self.types[type_name]["id"],
            "resources": [{"resource_id": person["id"]}],
            "start": _midnight(first),
            "end": _midnight(last, after=True),
            "booked_for": None,
        }
        return self.place.call("POST", "/bookings", body, status=201)

    def balance(self, quota: str, person: Any, day: str = "2027-03-10") -> Any:
        params = {"subject": person["id"], "date": day}
        path = f"/quotas/{self.quotas()[quota]['id']}/balances"
        (found,) = self.place.call("GET", path, status=200, params=params)["items"]
        return found


def _midnight(day: str, *, after: bool = False) -> str:
    local = datetime.fromisoformat(day).replace(tzinfo=ZoneInfo("Europe/Berlin")) + timedelta(days=1 if after else 0)
    return local.astimezone(UTC).isoformat()


@pytest.fixture
def leave(place: Place) -> Counting:
    return Counting(place)


# --- an allowance of its own ------------------------------------------------------------------------------------------


def test_a_type_gets_an_allowance_of_its_own_like_the_vacations(leave: Counting) -> None:
    anna = leave.person("Anna")
    assert leave.against("Training", FIVE) == NOTHING  # nothing is booked for it
    own, vacation = leave.quotas()["Training"], leave.quotas()["Vacation days"]
    alike = ("unit", "per", "period", "year_start_month", "pro_rate", "on_exceed", "balances", "weight")
    assert {key: own[key] for key in alike} == {key: vacation[key] for key in alike}
    assert (own["allowance"], own["carry_over"], leave.counted("Training")) == (5, None, {"Training"})
    assert leave.counted("Vacation days") == {"Vacation"}
    defaults = leave.place.call("GET", f"{LEAVE_API}/defaults", status=200)["items"]
    mine = {d["location_id"]: d["amount"] for d in defaults if d["quota_id"] == own["id"]}
    assert mine == {leave.berlin: 5, leave.munich: 5, leave.hamburg: 5}
    mine_now = [(a["quota_name"], a["current"], a["source"]) for a in leave.allowances(anna)["items"]]
    assert mine_now == [("Vacation days", 30, "location"), ("Training", 5, "location")]
    leave.place.run_jobs()  # the plugin's own handler finds everything there
    assert leave.place.call("GET", f"{LEAVE_API}/defaults", status=200)["items"] == defaults


def test_it_is_pro_rated_for_joiners_leavers_and_part_timers(leave: Counting) -> None:
    whole = leave.person("Whole")
    joiner = leave.person("Joiner", joined="2027-07-01")
    leaver = leave.person("Leaver", left="2027-03-31")
    part_timer = leave.person("Part")
    week = [{"from": None, "days": {day: [{"start": "09:00", "end": "17:00"}] for day in ("mon", "tue", "wed")}}]
    leave.place.call("PUT", f"{PEOPLE}/{part_timer['id']}/weeks", {"weeks": week}, status=200)
    leave.against("Training", {"own": {"amount": 10}})
    late = leave.person("Late", joined="2027-10-01")  # added afterwards
    found = [leave.balance("Training", person)["allowance"] for person in (whole, joiner, leaver, part_timer, late)]
    assert found == [10, 5, 3, 6, 3]  # 2.5 days are 3, as the vacation's


def test_what_is_left_carries_over_only_when_asked_for(leave: Counting) -> None:
    leave.against("Training", {"own": {"amount": 5, "carry_over": {"max": 2, "expires_after": "P6M"}}})
    leave.against("Unpaid leave", FIVE)
    assert leave.quotas()["Training"]["carry_over"] == {"max": 2, "expires_after": "P6M"}
    assert leave.quotas()["Unpaid leave"]["carry_over"] is None


def test_a_new_type_comes_with_what_it_counts_against(leave: Counting) -> None:
    def add(name: str, allowance: Any, status: int = 201) -> Any:
        body = {"name": name, "allowance": allowance, "approval": True, "half_days": True, "private": False}
        return leave.place.call("POST", f"{LEAVE_API}/types", body, status=status)

    add("Courses", FIVE)
    add("Moving house", leave.vacation())
    add("Strike", None)
    assert leave.counted("Courses") == {"Courses"}
    assert leave.counted("Vacation days") == {"Vacation", "Moving house"}
    assert set(leave.quotas()) == {"Vacation days", "Courses"}
    refused = add("Unknown", {"quota_id": str(uuid.uuid4())}, 404)
    assert refused["code"] == "products.not_a_leave_quota"
    assert "Unknown" not in types_of(leave.place, leave.workspace)


def test_a_type_counts_against_one_allowance(leave: Counting) -> None:
    leave.against("Training", {**FIVE, **leave.vacation()}, status=422)
    leave.against("Training", FIVE)
    leave.against("Unpaid leave", {"quota_id": leave.quotas()["Training"]["id"]})
    assert leave.counted("Training") == {"Training", "Unpaid leave"}
    leave.against("Unpaid leave", leave.vacation())
    assert (leave.counted("Training"), leave.counted("Vacation days")) == ({"Training"}, {"Vacation", "Unpaid leave"})


def test_a_type_that_counts_against_several_is_moved_out_of_all(leave: Counting) -> None:
    """Advanced can make a type count against two allowances."""
    leave.against("Training", FIVE)
    both = [leave.types[name]["id"] for name in ("Vacation", "Training")]
    leave.place.call("PATCH", f"/quotas/{leave.quota['id']}", {"booking_type_ids": both}, status=200)
    leave.against("Training", {"quota_id": leave.quotas()["Training"]["id"]})
    assert (leave.counted("Training"), leave.counted("Vacation days")) == ({"Training"}, {"Vacation"})


def test_an_allowance_of_its_own_is_renamed_with_its_type(leave: Counting) -> None:
    leave.against("Training", FIVE)

    def rename(name: str) -> None:
        leave.place.call("PATCH", f"/booking-types/{leave.types['Training']['id']}", {"name": name}, status=200)
        leave.place.run_jobs()

    rename("Courses")
    assert set(leave.quotas()) == {"Vacation days", "Courses"}
    leave.place.call("PATCH", f"/quotas/{leave.quotas()['Courses']['id']}", {"name": "Course days"}, status=200)
    rename("Conferences")  # it has a name of its own now
    assert set(leave.quotas()) == {"Vacation days", "Course days"}


# --- with leave already booked ----------------------------------------------------------------------------------------


def test_a_change_says_first_what_it_does_and_keeps_nothing_of_it(leave: Counting) -> None:
    anna, ben = leave.person("Anna"), leave.person("Ben")
    leave.book("Training", anna, "2027-02-01", "2027-02-05")
    leave.book("Training", anna, "2028-02-07", "2028-02-08")
    leave.book("Training", ben, "2027-04-05", "2027-04-07")
    leave.book("Training", ben, "2026-11-02", "2026-11-06")  # the leave year before
    before = (leave.quotas(), leave.balance("Vacation days", anna))
    said = leave.against("Training", leave.vacation(), dry=True)
    joins = {"name": "Vacation days", "unit": "days", "since": "2027-01-01", "amount": 10, "people": 2}
    assert said == {**NOTHING, "joins": joins}
    assert (leave.quotas(), leave.balance("Vacation days", anna)) == before
    assert leave.against("Training", leave.vacation()) == said
    assert leave.balance("Vacation days", anna)["remaining"] == 25
    assert leave.balance("Vacation days", anna, "2028-03-10")["used"] == 2
    assert leave.balance("Vacation days", ben)["remaining"] == 27
    assert leave.against("Training", leave.vacation()) == NOTHING  # it does already


def test_the_leave_years_before_and_what_they_carried_over_stay(leave: Counting) -> None:
    anna = leave.person("Anna")
    leave.book("Vacation", anna, "2026-06-01", "2026-07-07")
    leave.book("Training", anna, "2026-12-28", "2027-01-05")  # over the turn of the year
    path = f"/quotas/{leave.quota['id']}/carry-over"

    def last_year() -> tuple[Any, Any]:
        leave.place.call("POST", path, {"force": True}, status=200)  # as the hourly schedule does
        return (
            leave.balance("Vacation days", anna, "2026-07-01")["remaining"],
            leave.balance("Vacation days", anna)["carried_over"],
        )

    left, carried = last_year()
    assert 0 < left == carried < 5  # under the cap, so a day more or less would show
    said = leave.against("Training", leave.vacation())
    assert (said["joins"]["amount"], last_year()) == (2, (left, carried))  # Monday 4 and Tuesday 5 January
    leave.against("Training", FIVE)
    assert last_year() == (left, carried)
    assert leave.balance("Training", anna)["used"] == 2
    assert leave.balance("Training", anna, "2026-07-01")["used"] == 0


def test_who_has_more_booked_than_there_is_then_is_named(leave: Counting) -> None:
    anna, ben = leave.person("Anna"), leave.person("Ben")
    leave.book("Training", anna, "2027-02-01", "2027-02-05")
    leave.book("Training", anna, "2028-02-07", "2028-02-11")
    leave.book("Training", ben, "2027-02-01", "2027-02-02")
    said = leave.against("Training", {"own": {"amount": 3}}, dry=True)
    assert said["over"] == [
        {"person_id": anna["id"], "name": "Anna", "since": "2027-01-01", "until": "2027-12-31", "amount": 2},
        {"person_id": anna["id"], "name": "Anna", "since": "2028-01-01", "until": "2028-12-31", "amount": 2},
    ]
    assert set(leave.quotas()) == {"Vacation days"}
    assert leave.against("Training", {"own": {"amount": 3}}) == said
    assert leave.balance("Training", anna)["remaining"] == -2


def test_leave_that_stops_counting_gives_the_days_back(leave: Counting) -> None:
    anna = leave.person("Anna")
    leave.against("Training", leave.vacation())
    leave.book("Training", anna, "2027-02-01", "2027-02-05")
    said = leave.against("Training", {})
    leaves = {"name": "Vacation days", "unit": "days", "since": "2027-01-01", "amount": 5, "people": 1}
    assert said == {**NOTHING, "leaves": [leaves]}
    assert leave.balance("Vacation days", anna)["remaining"] == 30


# --- an allowance nothing counts against ------------------------------------------------------------------------------


def test_the_vacation_allowance_keeps_a_type(leave: Counting) -> None:
    for body in ({}, FIVE):
        for dry in (True, False):
            refused = leave.against("Vacation", body, status=409, dry=dry)
            assert refused["code"] == "products.leave_last_counted_type"
    assert (set(leave.quotas()), leave.counted("Vacation days")) == ({"Vacation days"}, {"Vacation"})


def test_an_allowance_nothing_counts_against_goes_once_that_is_confirmed(leave: Counting, db: Database) -> None:
    anna = leave.person("Anna")
    leave.person("Ben")
    leave.against("Training", FIVE)
    quota = leave.quotas()["Training"]
    leave.place.call("PUT", f"{LEAVE_API}/people/{anna['id']}/allowances/{quota['id']}", {"amount": 8}, status=200)
    grant = {"subject": anna["id"], "amount": 1, "valid_from": "2027-01-01", "note": "Trainer"}
    leave.place.call("POST", f"/quotas/{quota['id']}/grants", grant, status=201)
    leave.book("Training", anna, "2027-02-01", "2027-02-05")
    said = leave.against("Training", leave.vacation(), dry=True)
    assert said["deletes"] == [{"name": "Training", "personal": 1, "adjustments": 1}]
    assert (said["joins"]["amount"], said["leaves"]) == (5, [])
    refused = leave.against("Training", leave.vacation(), status=409)
    assert (refused["code"], refused["params"]) == ("products.leave_allowance_unused", {"name": "Training"})
    assert (leave.counted("Training"), leave.counted("Vacation days")) == ({"Training"}, {"Vacation"})
    assert leave.against("Training", {**leave.vacation(), "delete_unused": True}) == said
    assert set(leave.quotas()) == {"Vacation days"}
    assert leave.balance("Vacation days", anna)["remaining"] == 25  # the leave itself stays
    with db.session("acme") as s:
        for model in (LeaveDefaultRow, LeaveAllowanceRow):
            gone = select(func.count()).select_from(model).where(model.quota_id == uuid.UUID(quota["id"]))
            assert s.scalar(gone) == 0


def test_an_allowance_another_type_still_counts_against_stays(leave: Counting) -> None:
    leave.against("Training", FIVE)
    leave.against("Unpaid leave", {"quota_id": leave.quotas()["Training"]["id"]})
    assert leave.against("Training", {}) == NOTHING
    assert leave.counted("Training") == {"Unpaid leave"}


# --- the leave year, one for all --------------------------------------------------------------------------------------


def test_the_leave_year_is_one_for_all_allowances(leave: Counting) -> None:
    anna = leave.person("Anna")
    leave.against("Training", FIVE)
    changed = leave.place.call(
        "PUT", f"{LEAVE_API}/year", {"year_start_month": 4, "part_time_days": 4}, status=200
    )["items"]  # fmt: skip
    assert {q["name"] for q in changed} == {"Vacation days", "Training"}
    leave.place.run_jobs()
    for name in ("Vacation days", "Training"):
        quota = leave.quotas()[name]
        assert (quota["year_start_month"], quota["pro_rate"]["part_time_days"]) == (4, 4), name
        assert quota["pro_rate"]["start_field"] == "joined"
        assert leave.balance(name, anna)["period_start"] == "2026-04-01", name
    leave.against("Unpaid leave", FIVE)  # and a new one starts with it
    assert leave.quotas()["Unpaid leave"]["year_start_month"] == 4
    assert leave.place.call("PUT", f"{LEAVE_API}/year", {"year_start_month": 4}, status=200)["items"] == []


def test_the_leave_year_moves_for_all_allowances_or_none(leave: Counting) -> None:
    """Days carried over belong to the leave year they were carried into, so that one can't move any more."""
    anna = leave.person("Anna")
    leave.against("Training", {"own": {"amount": 5, "carry_over": {}}})
    own = leave.quotas()["Training"]["id"]
    leave.place.call("POST", f"/quotas/{own}/carry-over", {"force": True}, status=200)
    assert leave.balance("Training", anna)["carried_over"] == 5
    refused = leave.place.call("PUT", f"{LEAVE_API}/year", {"year_start_month": 4}, status=422)
    assert [(e["path"], e["params"]) for e in refused["errors"]] == [(["year_start_month"], {"reason": "carried"})]
    assert {quota["year_start_month"] for quota in leave.quotas().values()} == {1}


def test_an_employee_reads_both_of_their_allowances(leave: Counting) -> None:
    anna = linked(leave.place, "Anna", "u-anna")
    leave.against("Training", FIVE)
    names = [a["quota_name"] for a in leave.allowances(anna, user="u-anna")["items"]]
    assert names == ["Vacation days", "Training"]
    (own,) = leave.place.call(
        "GET", f"/quotas/{leave.quotas()['Training']['id']}/balances", status=200, user="u-anna",
        params={"subject": anna["id"]},
    )["items"]  # fmt: skip
    assert date.fromisoformat(own["period_end"]) == date(2027, 12, 31) and own["remaining"] == 5
