"""Equipment's daily reminders (M10 spec §6.4): a loan due the next working day, to whoever has it; a qualification
that ends within 30 days, to its person, and one summary to the admins."""

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
import time_machine

from open_scheduler.storage import Database

from .equipment_helpers import API, Shop, activate_equipment
from .helpers import NOW
from .leave_helpers import activate_leave
from .people_helpers import Place, place_at

LAPTOP_DUE = "Laptop is due back"
ENDS = "Your qualification for Room 1 ends soon"
SUMMARY = "Qualifications ending soon: "


class Clock:
    """The scheduler's clock and the rows' timestamps, moved together."""

    def __init__(self, traveller: time_machine.Traveller) -> None:
        self.traveller = traveller
        self.now = NOW  # Wednesday, 10 March 2027

    def __call__(self) -> datetime:
        return self.now

    def on(self, day: int, month: int = 3) -> None:
        self.now = datetime(2027, month, day, 8, 30, tzinfo=UTC)
        self.traveller.move_to(self.now)


@pytest.fixture
def clock() -> Iterator[Clock]:
    with time_machine.travel(NOW, tick=False) as traveller:
        yield Clock(traveller)


@pytest.fixture
def place(db: Database, clock: Clock) -> Iterator[Place]:
    with place_at(db, clock=clock) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _told(shop: Shop, user: str, about: str) -> list[Any]:
    """The user's notices whose title starts with `about`, once the due jobs ran."""
    shop.place.run_jobs()
    items = shop.call("GET", "/notices", status=200, user=user, params={"limit": 100})["items"]
    return [n for n in items if n["title"].startswith(about)]


def _loan(shop: Shop, start: str, end: str, *, out: bool = True, user: str = "mia", **more: Any) -> str:
    laptop = shop.item("Laptop", "loan")
    made = shop.book("loan", laptop, start, end, user=user, **more)
    if out:
        shop.call("POST", f"/bookings/{made['id']}/check-out", {}, status=200, user="desk")
    return str(made["id"])


def _give(shop: Shop, user: str, target: str, until: str) -> Any:
    body = {"user_id": user, "target_kind": "item", "target_id": target, "valid_until": until}
    return shop.call("POST", f"{API}/qualifications", body, status=201, user="ada")


# --- loans ------------------------------------------------------------------------------------------------------------


def test_a_loan_due_the_next_working_day_reminds_its_person_once(shop: Shop, clock: Clock) -> None:
    _loan(shop, "2027-03-10T09:00:00Z", "2027-03-15T10:00:00Z")  # due on a Monday
    clock.on(11)
    assert _told(shop, "mia", LAPTOP_DUE) == []
    clock.on(12)
    assert len(_told(shop, "mia", LAPTOP_DUE)) == 1
    for day in (13, 14, 15):
        clock.on(day)
        assert len(_told(shop, "mia", LAPTOP_DUE)) == 1
    assert _told(shop, "ada", LAPTOP_DUE) == _told(shop, "desk", LAPTOP_DUE) == []


def test_a_loan_checked_out_after_that_is_reminded_on_its_day(shop: Shop, clock: Clock) -> None:
    clock.on(11)
    shop.place.run_jobs()  # this day's run is over
    _loan(shop, "2027-03-11T09:00:00Z", "2027-03-12T15:00:00Z")
    assert _told(shop, "mia", LAPTOP_DUE) == []
    clock.on(12)
    assert len(_told(shop, "mia", LAPTOP_DUE)) == 1


def test_an_extended_loan_is_reminded_again(shop: Shop, clock: Clock) -> None:
    loan = _loan(shop, "2027-03-10T09:00:00Z", "2027-03-12T10:00:00Z")
    clock.on(11)
    assert len(_told(shop, "mia", LAPTOP_DUE)) == 1
    shop.call("PATCH", f"/bookings/{loan}", {"end": "2027-03-17T10:00:00Z"}, status=200, user="desk")
    clock.on(15)
    assert len(_told(shop, "mia", LAPTOP_DUE)) == 1
    clock.on(16)
    assert len(_told(shop, "mia", LAPTOP_DUE)) == 2


def test_one_returned_or_never_checked_out_isnt(shop: Shop, clock: Clock) -> None:
    back = _loan(shop, "2027-03-10T09:00:00Z", "2027-03-12T10:00:00Z")
    shop.call("POST", f"/bookings/{back}/return", {}, status=200, user="desk")
    _loan(shop, "2027-03-10T09:00:00Z", "2027-03-12T10:00:00Z", out=False)
    clock.on(11)
    assert _told(shop, "mia", LAPTOP_DUE) == []


def test_the_desk_that_made_the_loan_isnt_reminded(shop: Shop, clock: Clock) -> None:
    _loan(shop, "2027-03-10T09:00:00Z", "2027-03-12T10:00:00Z", user="desk", booked_for="mia")
    clock.on(11)
    assert len(_told(shop, "mia", LAPTOP_DUE)) == 1
    assert _told(shop, "desk", LAPTOP_DUE) == []


def test_the_overdue_notice_suits_the_desk_too(shop: Shop, clock: Clock) -> None:
    """It goes to whoever has the loan and to the desk, in the same words."""
    _loan(shop, "2027-03-10T09:00:00Z", "2027-03-10T10:00:00Z")
    clock.on(11)
    for user in ("mia", "desk"):
        (notice,) = _told(shop, user, "Overdue: Laptop")
        assert notice["lines"] == ["If you have it, please bring it back or ask the desk for more time."]


# --- qualifications ---------------------------------------------------------------------------------------------------


def test_an_expiring_qualification_tells_its_person_once(shop: Shop, clock: Clock) -> None:
    _give(shop, "mia", shop.item("Room 1", "room"), "2027-04-10")
    clock.on(11)
    (notice,) = _told(shop, "mia", ENDS)  # 30 days ahead
    assert (notice["subject_kind"], notice["subject_id"]) == ("workspace", shop.workspace)
    assert notice["lines"] == ["Valid until Saturday, April 10, 2027"]
    clock.on(12)
    assert len(_told(shop, "mia", ENDS)) == 1
    assert _told(shop, "mia", SUMMARY) == [] and _told(shop, "max", ENDS) == []


def test_one_ending_later_waits(shop: Shop, clock: Clock) -> None:
    _give(shop, "mia", shop.item("Room 1", "room"), "2027-04-11")
    clock.on(11)
    assert _told(shop, "mia", ENDS) == []
    clock.on(12)
    assert len(_told(shop, "mia", ENDS)) == 1


def test_forty_expiring_give_the_admins_one_notice(shop: Shop, clock: Clock) -> None:
    for n in range(20):
        item = shop.item(f"Room {n + 1}", "room")
        _give(shop, "mia", item, f"2027-03-{n + 12}")
        _give(shop, "max", item, "2027-04-01")
    clock.on(11)
    (notice,) = _told(shop, "ada", SUMMARY)
    assert notice["title"] == f"{SUMMARY}40"
    assert notice["lines"] == ["The first ends on Friday, March 12, 2027"]
    assert _told(shop, "desk", SUMMARY) == [] and _told(shop, "ada", ENDS) == []


def test_a_renewed_qualification_is_reminded_for_its_new_date(shop: Shop, clock: Clock) -> None:
    held = _give(shop, "mia", shop.item("Room 1", "room"), "2027-03-20")
    clock.on(11)
    assert len(_told(shop, "mia", ENDS)) == 1
    path = f"{API}/qualifications/{held['id']}"
    shop.call("PATCH", path, {"valid_until": "2027-06-20"}, status=200, user="ada")
    clock.on(12)
    assert len(_told(shop, "mia", ENDS)) == 1
    clock.on(1, month=6)
    assert len(_told(shop, "mia", ENDS)) == 2


def test_an_expired_one_isnt_reminded(shop: Shop, clock: Clock) -> None:
    _give(shop, "mia", shop.item("Room 1", "room"), "2027-03-10")
    clock.on(11)
    assert _told(shop, "mia", ENDS) == []


def test_leave_and_equipment_reminders_dont_cross(place: Place, shop: Shop, clock: Clock) -> None:
    activate_leave(place)
    _loan(shop, "2027-03-10T09:00:00Z", "2027-03-12T10:00:00Z")
    _give(shop, "mia", shop.item("Room 1", "room"), "2027-03-20")
    clock.on(11)
    shop.place.run_jobs()
    titles = [n["title"] for n in shop.call("GET", "/notices", status=200, user="mia")["items"]]
    assert sorted(titles) == [LAPTOP_DUE, ENDS]
