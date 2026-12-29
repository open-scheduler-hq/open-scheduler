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

from open_scheduler.schemas import QuotaPatch
from open_scheduler.service.quotas import Quotas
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
        """What the change does, without its `expect`, which is kept in `expect`."""
        path = f"{LEAVE_API}/types/{self.types[type_name]['id']}/allowance"
        answer = self.place.call("PUT", path, body, status=status, params={"dry_run": "true"} if dry else {})
        self.expect = answer.pop("expect", None)
        return answer

    def vacation(self) -> dict[str, Any]:
        return {"quota_id": self.quota["id"]}

    def book(self, type_name: str, person: Any, first: str, last: str, *, booked_for: str | None = None) -> Any:
        """Leave of whole days in Berlin, `last` included."""
        body = {
            "booking_type_id": self.types[type_name]["id"],
            "resources": [{"resource_id": person["id"]}],
            "start": _midnight(first),
            "end": _midnight(last, after=True),
            "booked_for": booked_for,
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
    leave.person("Anna")
    assert leave.against("Training", FIVE) == NOTHING  # nothing is booked for it
    own, vacation = leave.quotas()["Training"], leave.quotas()["Vacation days"]
    alike = ("unit", "per", "period", "year_start_month", "pro_rate", "on_exceed", "balances", "weight")
    assert {key: own[key] for key in alike} == {key: vacation[key] for key in alike}
    assert (own["allowance"], own["carry_over"], leave.counted("Training")) == (5, None, {"Training"})
    assert leave.counted("Vacation days") == {"Vacation"}
    defaults = leave.place.call("GET", f"{LEAVE_API}/defaults", status=200)["items"]
    mine = {d["location_id"]: d["amount"] for d in defaults if d["quota_id"] == own["id"]}
    assert mine == {leave.berlin: 5, leave.munich: 5, leave.hamburg: 5}
    leave.place.run_jobs()
    assert leave.place.call("GET", f"{LEAVE_API}/defaults", status=200)["items"] == defaults


def test_everybodys_own_row_follows_in_a_job_and_nobody_sees_the_difference(leave: Counting, db: Database) -> None:
    """A large organization's rows would hold up everybody who asks for leave meanwhile."""
    anna = leave.person("Anna")
    joiner = leave.person("Joiner", joined="2027-07-01")
    later = leave.person("Later", joined="2028-07-01")

    def shown() -> Any:
        people = (anna, joiner, later)
        balances = [leave.balance("Training", person, day) for person in people for day in ("2027-03-10", "2028-07-01")]
        return [leave.allowances(person)["items"] for person in people], balances

    def rows() -> int:
        with db.session("acme") as s:
            of_it = LeaveAllowanceRow.quota_id == uuid.UUID(leave.quotas()["Training"]["id"])
            return s.scalar(select(func.count()).select_from(LeaveAllowanceRow).where(of_it)) or 0

    leave.against("Training", {"own": {"amount": 10}})
    assert rows() == 0
    allowances, balances = before = shown()
    assert [(a["quota_name"], a["current"], a["source"]) for a in allowances[0]] == [
        ("Vacation days", 30, "location"),
        ("Training", 10, "location"),
    ]
    assert [b["allowance"] for b in balances[:4]] == [10, 10, 5, 10]
    leave.place.run_jobs()
    assert rows() == 3
    assert shown() == before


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


def test_a_quota_per_group_in_the_vacations_place_is_none_of_leaves_allowances(
    leave: Counting, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Advanced can give one the vacation's external id. Counting for it asks the host who is in which group, and a slow
    answer would hold up everybody's bookings while a change holds what the allowances count."""
    both = [leave.types[name]["id"] for name in ("Vacation", "Training")]
    leave.place.call("DELETE", f"/quotas/{leave.quota['id']}", status=204)
    copied = {key: leave.quota[key] for key in ("workspace_id", "external_id", "unit", "period")}
    team = {**copied, "name": "Team days", "per": "group", "group_ids": ["lab"], "allowance": 100}
    leave.quota = leave.place.call("POST", "/quotas", {**team, "booking_type_ids": both}, status=201)
    leave.book("Sick leave", linked(leave.place, "Anna", "u-anna"), "2027-02-01", "2027-02-02", booked_for="u-anna")
    asked: list[str] = []

    def get_user(tenant_id: str, user_id: str) -> None:
        asked.append(user_id)

    monkeypatch.setattr(leave.place.hooks, "get_user", get_user)

    leave.against("Training", FIVE)
    assert leave.counted("Team days") == {"Vacation", "Training"}
    leave.against("Sick leave", leave.vacation(), status=404)
    assert asked == []
    leave.place.call("PUT", f"{LEAVE_API}/year", {"year_start_month": 4}, status=200)
    months = {name: quota["year_start_month"] for name, quota in leave.quotas().items()}
    assert (months, asked) == ({"Team days": 1, "Training": 4}, [])


def test_a_type_is_renamed_whatever_a_quota_per_group_of_its_name_could_be_called(leave: Counting) -> None:
    """Only an allowance of the type's own is renamed with it."""
    team = {"workspace_id": leave.workspace, "name": "Training", "unit": "days", "per": "group", "group_ids": ["lab"]}
    training = leave.types["Training"]["id"]
    body = {**team, "period": "year", "allowance": 100, "booking_type_ids": [training]}
    leave.place.call("POST", "/quotas", body, status=201)
    leave.place.call("PATCH", f"/booking-types/{training}", {"name": "Vacation days"}, status=200)
    leave.place.run_jobs()
    assert set(leave.quotas()) == {"Vacation days", "Training"}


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


def test_two_allowances_never_have_one_name(leave: Counting) -> None:
    def taken(refused: Any, name: str) -> None:
        assert (refused["code"], refused["params"]) == ("products.leave_allowance_name_taken", {"name": name})

    def rename(name: str, status: int) -> Any:
        path = f"/booking-types/{leave.types['Training']['id']}"
        return leave.place.call("PATCH", path, {"name": name}, status=status)

    body = {"name": "vacation  Days", "allowance": FIVE, "approval": True, "half_days": True, "private": False}
    taken(leave.place.call("POST", f"{LEAVE_API}/types", body, status=409), "vacation  Days")
    for dry in (True, False):
        taken(
            leave.against("Training", {"own": {"amount": 5, "name": "VACATION DAYS"}}, status=409, dry=dry),
            "VACATION DAYS",
        )
    assert "vacation  Days" not in types_of(leave.place, leave.workspace)
    leave.against("Training", FIVE)
    taken(rename("Vacation days", 409), "Vacation days")
    rename("training", 200)  # its own name, written otherwise
    leave.place.run_jobs()
    assert set(leave.quotas()) == {"Vacation days", "training"}
    leave.against("Training", {"delete_unused": True})
    rename("Vacation days", 200)  # it has no allowance of its own to rename any more
    leave.place.run_jobs()
    assert set(leave.quotas()) == {"Vacation days"}


def test_an_allowance_made_with_a_new_name_follows_the_type_that_gets_it(leave: Counting) -> None:
    """The dialog renames a type and gives it an allowance in one save: what the change does is asked first."""
    leave.against("Training", {"own": {"amount": 5, "name": "Courses"}}, dry=True)
    leave.place.call("PATCH", f"/booking-types/{leave.types['Training']['id']}", {"name": "Courses"}, status=200)
    leave.against("Training", {"own": {"amount": 5, "name": "Courses"}})
    leave.place.run_jobs()
    assert set(leave.quotas()) == {"Vacation days", "Courses"}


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


def test_who_took_no_leave_all_year_carries_over_like_everybody_else(db: Database) -> None:
    """At the turn of the leave year, by the hourly schedule. Who left by then has nothing carried over."""
    now = [datetime(2027, 3, 10, 9, tzinfo=UTC)]
    with place_at(db, clock=lambda: now[0]) as place:
        leave = Counting(place)
        anna, ben = leave.person("Anna"), leave.person("Ben")
        gone, leaving = leave.person("Cleo", left="2027-12-31"), leave.person("Dana", left="2028-02-29")
        leave.book("Vacation", anna, "2027-06-01", "2027-07-09")  # nearly all of it
        now[0] = datetime(2028, 1, 1, 0, 30, tzinfo=ZoneInfo("Europe/Berlin"))
        place.run_jobs()
        carried = [leave.balance("Vacation days", person, "2028-01-15")["carried_over"] for person in (anna, ben)]
        assert 0 < carried[0] < carried[1] == 5
        ends = [leave.balance("Vacation days", person, "2028-01-15")["carried_over"] for person in (gone, leaving)]
        assert ends == [0, 5]


def test_leave_changed_later_counts_in_each_year_by_what_its_type_counted_against_then(leave: Counting) -> None:
    """Also when everything is counted again."""
    anna = leave.person("Anna")
    both = [leave.types[name]["id"] for name in ("Vacation", "Training")]
    leave.place.call("PATCH", f"/quotas/{leave.quota['id']}", {"booking_type_ids": both}, status=200)
    days = leave.book("Training", anna, "2026-12-28", "2027-01-05")  # over the turn of the year
    leave.against("Training", FIVE)

    def used() -> list[float]:
        quotas = [("Vacation days", "2026-07-01"), ("Vacation days", "2027-03-10"), ("Training", "2027-03-10")]
        return [leave.balance(name, anna, day)["used"] for name, day in quotas]

    assert used() == [4, 0, 2]
    longer = {"end": _midnight("2027-01-08", after=True), "start": _midnight("2026-12-29")}
    leave.place.call("PATCH", f"/bookings/{days['id']}", longer, status=200)
    assert used() == [3, 0, 4]  # Epiphany is a holiday
    for quota in leave.quotas().values():
        leave.place.call("POST", f"/quotas/{quota['id']}/recompute", {}, status=200)
    assert used() == [3, 0, 4]
    leave.book("Training", anna, "2026-11-02", "2026-11-03")  # entered late, for last year
    assert (used(), leave.balance("Training", anna, "2026-07-01")["used"]) == ([5, 0, 4], 0)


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


def test_a_change_that_does_something_else_by_now_is_refused(leave: Counting) -> None:
    anna = leave.person("Anna")
    leave.book("Training", anna, "2027-02-01", "2027-02-05")
    leave.against("Training", leave.vacation(), dry=True)
    told = leave.expect
    leave.book("Training", anna, "2027-04-05", "2027-04-05")
    refused = leave.against("Training", {**leave.vacation(), "expect": told}, status=409)
    assert refused["code"] == "products.leave_counts_changed"
    assert leave.counted("Vacation days") == {"Vacation"}
    said = leave.against("Training", {**leave.vacation(), "expect": told}, dry=True)  # a dry run only answers
    assert said["joins"]["amount"] == 6
    told = leave.expect
    assert leave.against("Training", {**leave.vacation(), "expect": told}) == said
    assert leave.expect == told


def test_what_was_confirmed_to_go_is_all_that_goes(leave: Counting) -> None:
    anna = leave.person("Anna")
    leave.against("Training", {"own": {"amount": 2.5}})
    leave.against("Training", leave.vacation(), dry=True)
    body = {**leave.vacation(), "expect": leave.expect}
    grant = {"subject": anna["id"], "amount": 0.25, "valid_from": "2027-01-01"}
    leave.place.call("POST", f"/quotas/{leave.quotas()['Training']['id']}/grants", grant, status=201)
    refused = leave.against("Training", {**body, "delete_unused": True}, status=409)
    assert refused["code"] == "products.leave_counts_changed"
    assert leave.counted("Training") == {"Training"}
    leave.against("Training", leave.vacation(), dry=True)
    body = {**leave.vacation(), "expect": leave.expect}
    leave.place.call("PATCH", f"/booking-types/{leave.types['Training']['id']}", {"name": "Courses"}, status=200)
    leave.place.run_jobs()  # its allowance has another name than the question said, and is the same
    leave.against("Training", body)
    assert set(leave.quotas()) == {"Vacation days"}


def test_another_allowance_does_not_go_in_the_confirmed_ones_place(leave: Counting) -> None:
    leave.against("Training", FIVE)
    leave.against("Training", leave.vacation(), dry=True)
    body = {**leave.vacation(), "expect": leave.expect}
    leave.against("Training", {"delete_unused": True})
    leave.against("Training", FIVE)  # it reads the same, and somebody made it since
    assert leave.against("Training", body, status=409)["code"] == "products.leave_counts_changed"
    assert leave.counted("Training") == {"Training"}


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
    goes = {"name": "Training", "unit": "days", "personal": 1, "adjustments": 1, "carried": 0}
    assert said["deletes"] == [goes]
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


def test_days_carried_over_into_an_allowance_that_goes_are_counted(leave: Counting) -> None:
    anna, ben = leave.person("Anna"), leave.person("Ben")
    leave.against("Training", {"own": {"amount": 5, "carry_over": {"max": 2}}})
    leave.place.run_jobs()
    path = f"/quotas/{leave.quotas()['Training']['id']}/carry-over"
    leave.place.call("POST", path, {"force": True, "period": "2025-07-01"}, status=200)  # into the year before
    leave.place.call("POST", path, {"force": True}, status=200)
    assert [leave.balance("Training", person)["carried_over"] for person in (anna, ben)] == [2, 2]
    (goes,) = leave.against("Training", {}, dry=True)["deletes"]
    assert (goes["carried"], goes["unit"], goes["adjustments"]) == (4, "days", 0)


def test_an_allowance_another_type_still_counts_against_stays(leave: Counting) -> None:
    leave.against("Training", FIVE)
    leave.against("Unpaid leave", {"quota_id": leave.quotas()["Training"]["id"]})
    assert leave.against("Training", {}) == NOTHING
    assert leave.counted("Training") == {"Unpaid leave"}


# --- private leave ----------------------------------------------------------------------------------------------------


@pytest.fixture
def boss(leave: Counting) -> str:
    """An admin of Leave's workspace who may not see private leave, as HR and the organization's admins may."""
    leave.place.grant("planner", "workspace.view", "workspace.admin", workspace_id=leave.workspace)
    return "planner"


def _numbers(leave: Counting, person: Any, day: str, user: str, *, status: int) -> Any:
    path = f"/quotas/{leave.quota['id']}/balances"
    return leave.place.call("GET", path, status=status, user=user, params={"subject": person["id"], "date": day})


def test_the_years_private_leave_counted_in_stay_hidden_and_with_carry_over_the_later_ones_too(
    leave: Counting, boss: str
) -> None:
    anna = leave.person("Anna")
    _numbers(leave, anna, "2026-07-01", boss, status=200)  # vacation is no secret
    both = [leave.types[name]["id"] for name in ("Vacation", "Sick leave")]
    leave.place.call("PATCH", f"/quotas/{leave.quota['id']}", {"booking_type_ids": both}, status=200)
    leave.book("Sick leave", anna, "2026-11-02", "2026-11-06")
    leave.book("Sick leave", anna, "2027-02-01", "2027-02-02")
    _numbers(leave, anna, "2026-07-01", boss, status=403)
    said = leave.against("Sick leave", {})
    assert said["leaves"][0]["amount"] == 2
    assert leave.balance("Vacation days", anna, "2026-07-01")["used"] == 5  # last year stays, for who may see it
    path, days = f"/quotas/{leave.quota['id']}", ("2026-07-01", "2027-03-10", "2028-03-10")
    for day in days:
        _numbers(leave, anna, day, boss, status=403)
    without = {"carry_over": None}
    leave.place.call("PATCH", path, without, status=200)
    for day, status in zip(days, (403, 200, 200), strict=True):
        _numbers(leave, anna, day, boss, status=status)
    leave.place.call("PATCH", path, {"carry_over": leave.quota["carry_over"]}, status=200)
    leave.place.call("POST", f"{path}/carry-over", {"force": True}, status=200)  # as the hourly schedule does
    leave.place.call("PATCH", path, without, status=200)
    for day, status in zip(days, (403, 403, 200), strict=True):
        _numbers(leave, anna, day, boss, status=status)
    grant = {"subject": anna["id"], "amount": 1, "valid_from": "2027-01-01"}
    leave.place.call("POST", f"{path}/grants", grant, status=201)
    shown = leave.place.call("GET", f"{path}/grants", status=200, user=boss, params=_of(anna))["items"]
    assert [(found["amount"], found["carried_from"]) for found in shown] == [(1, None)]


def _of(person: Any) -> dict[str, Any]:
    return {"subject": person["id"]}


def test_what_a_change_does_to_private_leave_is_said_to_who_may_see_it(leave: Counting, boss: str) -> None:
    anna = leave.person("Anna")
    leave.book("Sick leave", anna, "2027-02-01", "2027-02-02")

    def ask(type_name: str, body: dict[str, Any], status: int) -> Any:
        path = f"{LEAVE_API}/types/{leave.types[type_name]['id']}/allowance"
        return leave.place.call("PUT", path, body, status=status, user=boss, params={"dry_run": "true"})

    ask("Sick leave", {"own": {"amount": 0}}, 403)  # it would name Anna, and her days
    ask("Training", leave.vacation(), 200)
    leave.against("Sick leave", leave.vacation())
    ask("Training", leave.vacation(), 403)  # the vacation allowance's numbers tell of sick leave now
    ask("Training", FIVE, 200)


def test_a_change_from_this_year_on_says_nothing_of_the_private_leave_of_earlier_ones(
    leave: Counting, boss: str
) -> None:
    """Unless days carry over from them: who has too much booked would tell of them."""
    leave.person("Anna")
    both = [leave.types[name]["id"] for name in ("Vacation", "Sick leave")]
    leave.place.call("PATCH", f"/quotas/{leave.quota['id']}", {"booking_type_ids": both}, status=200)
    leave.against("Sick leave", {})
    path = f"{LEAVE_API}/types/{leave.types['Training']['id']}/allowance"
    dry = {"dry_run": "true"}
    leave.place.call("PUT", path, leave.vacation(), status=403, user=boss, params=dry)
    leave.place.call("PATCH", f"/quotas/{leave.quota['id']}", {"carry_over": None}, status=200)
    leave.place.call("PUT", path, leave.vacation(), status=200, user=boss, params=dry)


def test_a_change_tells_of_private_leave_that_counts_from_a_later_year_on(leave: Counting, boss: str) -> None:
    """It says who has too much booked in the years to come, too."""
    both = [uuid.UUID(leave.types[name]["id"]) for name in ("Vacation", "Sick leave")]
    with leave.place.session() as session:
        patch = QuotaPatch(booking_type_ids=both)
        session.quotas.update(uuid.UUID(leave.quota["id"]), patch, counts_from=date(2028, 1, 1))
    path = f"{LEAVE_API}/types/{leave.types['Training']['id']}/allowance"
    leave.place.call("PUT", path, leave.vacation(), status=403, user=boss, params={"dry_run": "true"})


def test_whether_a_change_tells_of_private_leave_is_asked_once_nothing_else_changes_what_counts(
    leave: Counting, monkeypatch: pytest.MonkeyPatch
) -> None:
    held: list[bool] = []
    hold, tells = Quotas.hold_counting, Quotas.tells_private

    def holding(quotas: Quotas, workspace_id: uuid.UUID) -> None:
        hold(quotas, workspace_id)
        held.append(True)

    def asked(quotas: Quotas, id: uuid.UUID, **kw: Any) -> bool:
        assert held
        return tells(quotas, id, **kw)

    monkeypatch.setattr(Quotas, "hold_counting", holding)
    monkeypatch.setattr(Quotas, "tells_private", asked)
    leave.against("Training", leave.vacation())
    assert held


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
    before = leave.quotas()
    refused = leave.place.call("PUT", f"{LEAVE_API}/year", {"year_start_month": 4, "part_time_days": 4}, status=409)
    assert (refused["code"], refused["params"]) == ("products.leave_year_carried", {"name": "Training"})
    assert leave.quotas() == before
    changed = leave.place.call("PUT", f"{LEAVE_API}/year", {"year_start_month": 1, "part_time_days": 4}, status=200)
    assert len(changed["items"]) == 2  # what isn't the month still changes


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
