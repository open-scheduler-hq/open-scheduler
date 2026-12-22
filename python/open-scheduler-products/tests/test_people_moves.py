"""A person moved to another location (M10 spec §1.4 item 6, §4.3): their row shows the new location's holidays from
the move on, through the core's timeline and quotas; leave recorded before the move keeps what it counted; their
own allowance stays theirs."""

from collections.abc import Iterator
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from open_scheduler.storage import Database

from .leave_helpers import LEAVE, activate_leave, role_id, types_of
from .people_helpers import LOCATIONS, PEOPLE, Place, place_at

LEAVE_API = "/plugins/products/leave"
WEEK: dict[str, Any] = {"days": {d: [{"start": "09:00", "end": "17:00"}] for d in ("mon", "tue", "wed", "thu", "fri")}}
VIENNA: dict[str, Any] = {"name": "Vienna", "country": "AT", "time_zone": "Europe/Vienna", "weeks": [WEEK]}
GOOD_FRIDAY = date(2027, 3, 26)  # a holiday in Bavaria, not in Austria
NATIONAL_DAY = date(2027, 10, 26)  # a holiday in Austria, not in Germany
CENTRAL = ZoneInfo("Europe/Berlin")  # Vienna's offsets too


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:  # the clock: 2027-03-10
        yield made


def _midnight(day: str) -> str:
    return datetime.combine(date.fromisoformat(day), datetime.min.time(), CENTRAL).isoformat()


class Firm:
    """Leave in Berlin (Bavaria's holidays), Vienna as a second location with its own default allowance, and HR."""

    def __init__(self, place: Place) -> None:
        self.place = place
        self.workspace = str(activate_leave(place, {"days": 30}).workspace.id)
        (self.quota,) = place.call("GET", "/quotas", status=200, params={"workspace_id": self.workspace})["items"]
        self.vacation = types_of(place, self.workspace)["Vacation"]["id"]
        self.vienna = place.call("POST", LOCATIONS, VIENNA, status=201)["id"]
        place.call("PUT", f"{LEAVE_API}/defaults/{self.quota['id']}/{self.vienna}", {"amount": 25}, status=200)
        for scope, where in (("hr", self.workspace), ("hr:organization", None)):  # Leave's HR role, both scopes
            body = {"role_id": role_id(place, f"product:{LEAVE}:{scope}"), "principal": {"kind": "user", "id": "hr"}}
            place.call("POST", "/role-assignments", {**body, "workspace_id": where}, status=201)

    def holidays(self, person: Any, start: str, end: str) -> set[date]:
        """The holidays the timeline shows on the person's row in `[start, end)`."""
        params = {"from": f"{start}T00:00:00Z", "to": f"{end}T00:00:00Z"}
        found = self.place.call("GET", f"/workspaces/{self.workspace}/timeline", status=200, params=params)
        mine = [n for n in found["non_working"] if n["calendar_id"] == person["calendar_id"] and n["kind"] == "holiday"]
        return {datetime.fromisoformat(n["start"]).astimezone(CENTRAL).date() for n in mine}

    def works(self, person: Any, day: date) -> bool:
        """Whether the core's availability finds an hour of the person's working time on `day`."""
        params: dict[str, Any] = {
            "workspace_id": self.workspace,
            "resource_id": person["id"],
            "from": _midnight(day.isoformat()),
            "to": _midnight(date.fromordinal(day.toordinal() + 1).isoformat()),
            "length": "PT1H",
            "step": "PT1H",
        }
        return bool(self.place.call("GET", "/availability/free", status=200, params=params)["slots"])

    def leave(self, person: Any, start: str, end: str) -> Any:
        """Vacation from `start` to `end` (local days, the end excluded), confirmed by the owner."""
        body = {
            "booking_type_id": self.vacation,
            "resources": [{"resource_id": person["id"]}],
            "start": _midnight(start),
            "end": _midnight(end),
        }
        made = self.place.call("POST", "/bookings", body, status=201)
        if made["status"] == "requested":
            while made["status"] == "requested":
                made = self.place.call("POST", f"/bookings/{made['id']}/approve", {}, status=200)
        return made

    def used(self, person: Any, at: str) -> Decimal:
        params = {"subjects": person["id"], "date": at}
        found = self.place.call("GET", f"/quotas/{self.quota['id']}/balances", status=200, params=params)["items"]
        return Decimal(str(found[0]["used"]))

    def move(self, person: Any, location: str, *, user: str = "hr") -> Any:
        body = {"fields": {"location": location}}
        moved = self.place.call("PATCH", f"{PEOPLE}/{person['id']}", body, status=200, user=user)
        self.place.run_jobs()
        return moved


def test_a_moved_person_has_the_new_locations_holidays_from_the_move_on(place: Place) -> None:
    firm = Firm(place)
    anna = place.person("Anna")
    place.run_jobs()
    assert GOOD_FRIDAY in firm.holidays(anna, "2027-03-20", "2027-04-01")
    assert NATIONAL_DAY not in firm.holidays(anna, "2027-10-20", "2027-11-01")
    assert (firm.works(anna, GOOD_FRIDAY), firm.works(anna, NATIONAL_DAY)) == (False, True)
    before = firm.leave(anna, "2027-03-22", "2027-03-27")  # Monday to Friday; Good Friday isn't counted
    assert firm.used(anna, "2027-03-22") == 4

    firm.move(anna, firm.vienna)

    assert GOOD_FRIDAY not in firm.holidays(anna, "2027-03-20", "2027-04-01")
    assert NATIONAL_DAY in firm.holidays(anna, "2027-10-20", "2027-11-01")
    assert firm.works(anna, NATIONAL_DAY) is False
    # the leave recorded before the move keeps what it counted with Bavaria's holidays (spec §4.3)
    assert firm.used(anna, "2027-03-22") == 4
    assert place.call("GET", f"/bookings/{before['id']}", status=200)["status"] == "confirmed"
    firm.leave(anna, "2027-10-25", "2027-10-30")  # Monday to Friday; Austria's National Day isn't counted
    assert firm.used(anna, "2027-10-25") == 4 + 4


def test_a_moved_person_gets_the_new_default_allowance_from_the_next_leave_year(place: Place) -> None:
    firm = Firm(place)
    anna = place.person("Anna")
    place.run_jobs()
    firm.move(anna, firm.vienna)
    found = place.call("GET", f"{LEAVE_API}/people/{anna['id']}/allowances", status=200, user="hr")["items"]
    (allowance,) = [a for a in found if a["quota_id"] == firm.quota["id"]]
    assert (Decimal(str(allowance["current"])), Decimal(str(allowance["next"]))) == (30, 25)
    assert allowance["next_from"] == "2028-01-01"


def test_moving_a_person_with_their_own_allowance_keeps_it(place: Place) -> None:
    firm = Firm(place)
    anna = place.person("Anna")
    place.run_jobs()
    path = f"{LEAVE_API}/people/{anna['id']}/allowances/{firm.quota['id']}"
    place.call("PUT", path, {"amount": 35}, status=200)
    firm.move(anna, firm.vienna)
    found = place.call("GET", f"{LEAVE_API}/people/{anna['id']}/allowances", status=200, user="hr")["items"]
    (allowance,) = [a for a in found if a["quota_id"] == firm.quota["id"]]
    assert (allowance["source"], Decimal(str(allowance["current"]))) == ("personal", 35)
    assert (allowance["next"], allowance["difference"], Decimal(str(allowance["default"]))) == (None, None, 25)
    rows = place.call("GET", f"/quotas/{firm.quota['id']}/allowances", status=200, params={"subject": anna["id"]})[
        "items"
    ]
    assert [(r["valid_from"], Decimal(str(r["amount"]))) for r in rows] == [("2027-01-01", 35)]
    for when in ("2027-06-01", "2028-06-01"):
        params = {"subjects": anna["id"], "date": when}
        (balance,) = place.call("GET", f"/quotas/{firm.quota['id']}/balances", status=200, params=params)["items"]
        assert Decimal(str(balance["allowance_full"])) == 35, when
