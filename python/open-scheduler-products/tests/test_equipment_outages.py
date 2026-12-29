"""Items out of service (M10 spec §6.2): a Maintenance booking the desk makes over what is booked, until reopened."""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.storage import Database

from .equipment_helpers import API, Shop, activate_equipment, codes
from .people_helpers import Place, place_at

OUTAGES = f"{API}/outages"
START = datetime(2027, 3, 15, 9, 0, 30, tzinfo=UTC)  # a Monday, 30 seconds into the minute


class Clock:
    def __init__(self) -> None:
        self.now = START

    def __call__(self) -> datetime:
        return self.now

    def forward(self, **by: float) -> None:
        self.now += timedelta(**by)


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def place(db: Database, clock: Clock) -> Iterator[Place]:
    with place_at(db, clock=clock) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _out(shop: Shop, item: str, *, status: int = 201, user: str = "desk", **body: Any) -> Any:
    return shop.call("POST", f"{API}/items/{item}/out-of-service", body, status=status, user=user)


def _reopen(shop: Shop, outage: Any, *, status: int = 204, user: str = "desk") -> Any:
    return shop.call("POST", f"{OUTAGES}/{outage['id']}/reopen", status=status, user=user)


def _listed(shop: Shop, user: str = "desk") -> list[Any]:
    found: list[Any] = shop.call("GET", OUTAGES, status=200, user=user)["items"]
    return found


def test_desk_staff_take_an_item_out_and_reopen_it(shop: Shop, clock: Clock) -> None:
    room = shop.item("Room 1", "room")
    made = _out(shop, room, note="The screen is broken")
    assert (made["start"], made["status"]) == ("2027-03-15T09:00:00Z", "confirmed")
    assert (made["description"], made["booked_for"]) == ("The screen is broken", None)
    (listed,) = _listed(shop)
    assert (listed["booking"]["id"], listed["until_reopened"]) == (made["id"], True)
    clock.forward(hours=2)
    _reopen(shop, made)
    assert _listed(shop) == []
    shop.book("room", room, "2027-03-15T11:15:00Z", "2027-03-15T12:00:00Z")


def test_an_item_out_of_service_cant_be_booked(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    _out(shop, room)
    refused = shop.book("room", room, "2027-06-15T09:00:00Z", "2027-06-15T10:00:00Z", status=409)
    assert codes(refused)[0] == "booking.conflict"


def test_the_bookings_it_overlaps_stay_and_are_listed(shop: Shop) -> None:
    room, other = shop.item("Room 1", "room"), shop.item("Room 2", "room")
    days = ("2027-03-17", "2027-03-16")
    kept = [shop.book("room", room, f"{d}T09:00:00Z", f"{d}T10:00:00Z")["id"] for d in days]
    gone = shop.book("room", room, "2027-03-18T09:00:00Z", "2027-03-18T10:00:00Z")["id"]
    shop.call("POST", f"/bookings/{gone}/cancel", {}, status=200, user="mia")
    shop.book("room", other, "2027-03-16T09:00:00Z", "2027-03-16T10:00:00Z")
    _out(shop, room)
    (listed,) = _listed(shop)
    assert [b["id"] for b in listed["overlapping"]] == [kept[1], kept[0]]  # by start
    assert listed["overlapping_count"] == 2
    assert shop.call("GET", f"/bookings/{kept[0]}", status=200, user="mia")["status"] == "confirmed"


def test_a_borrower_cant_book_maintenance(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    shop.booking_types["maintenance"] = shop.call("GET", API, status=200)["maintenance_type_id"]
    for user in ("mia", "desk"):  # the desk's go through its own route
        refused = shop.book("maintenance", room, "2027-03-16T09:00:00Z", "2027-03-16T10:00:00Z", status=422, user=user)
        assert codes(refused) == ["products.maintenance_by_desk"]
    made = _out(shop, room)
    path = f"/bookings/{made['id']}"
    shop.call("PATCH", path, {"description": "A new lamp is ordered"}, status=200, user="desk")
    shop.call("PATCH", path, {"end": "2027-03-20T09:00:00Z"}, status=422, user="desk")
    asked = {"booking_type_id": shop.booking_types["maintenance"]}
    marks = f"/workspaces/{shop.workspace}/allowed-resources"
    assert len(shop.call("GET", marks, status=200, user="mia", params=asked)["refused"]) == 1


def test_a_borrower_cant_take_an_item_out(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    _out(shop, room, status=403, user="mia")
    made = _out(shop, room, user="ada")
    _reopen(shop, made, status=403, user="mia")
    shop.call("GET", OUTAGES, status=403, user="mia")
    assert "products.equipment_outage" in shop.call("GET", API, status=200, user="desk")["can"]
    assert "products.equipment_outage" not in shop.call("GET", API, status=200, user="mia")["can"]


def test_the_desks_rights_are_said_one_by_one(shop: Shop) -> None:
    """A role of the organization's own can hold one without the others. `workspace.book_others` is the core's: whoever
    hands items over may not book for others by that alone, as the server's answer to such a booking shows."""
    outage, handover = "products.equipment_outage", "products.equipment_handover"
    others = "workspace.book_others"
    room = shop.item("Room 1", "room")

    def desk_rights(user: str) -> set[str]:
        return {outage, handover, others} & set(shop.call("GET", API, status=200, user=user)["can"])

    def books_for_ada(user: str, hour: int, status: int) -> None:
        start, end = f"2027-03-16T{hour:02}:00:00Z", f"2027-03-16T{hour + 1:02}:00:00Z"
        shop.book("room", room, start, end, user=user, booked_for="ada", status=status)

    every = {outage, handover, others}
    assert [desk_rights(user) for user in ("desk", "ada", "mia")] == [every, every, set()]
    books_for_ada("desk", 8, 201)
    shop.place.grant("mia", "booking.handover", workspace_id=shop.workspace)
    shop.place.grant("max", "products.equipment_out_of_service", workspace_id=shop.workspace)
    assert (desk_rights("mia"), desk_rights("max")) == ({handover}, {outage})
    books_for_ada("mia", 9, 403)
    shop.place.grant("mia", "booking.book_any", workspace_id=shop.workspace)
    assert desk_rights("mia") == {handover, others}
    books_for_ada("mia", 9, 201)


def test_one_of_five_laptops_out_leaves_four(shop: Shop) -> None:
    laptops = shop.item("Laptop", "loan", capacity=5)
    day = ("2027-03-16T09:00:00Z", "2027-03-16T10:00:00Z")
    shop.book("loan", laptops, *day, resources=[{"resource_id": laptops, "amount": 4}])
    _out(shop, laptops, amount=1)
    assert _listed(shop)[0]["overlapping_count"] == 0  # four are left for the four booked
    shop.book("loan", laptops, *day, status=409)
    refused = _out(shop, laptops, amount=5, status=409)
    assert (refused["code"], refused["params"]) == ("products.already_out_of_service", {"left": 4})
    rest = _out(shop, laptops)  # what is left
    assert rest["resources"][0]["amount"] == 4
    assert [o["overlapping_count"] for o in _listed(shop)] == [1, 1]
    assert _out(shop, laptops, status=409)["params"] == {"left": 0}


def test_reopening_in_the_same_minute_cancels_the_outage(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    made = _out(shop, room)
    _reopen(shop, made)
    assert shop.call("GET", f"/bookings/{made['id']}", status=200)["status"] == "cancelled"
    _out(shop, room)  # and out again in that minute


def test_reopening_twice_is_refused(shop: Shop, clock: Clock) -> None:
    room = shop.item("Room 1", "room")
    made = _out(shop, room)
    clock.forward(hours=1)
    _reopen(shop, made)
    assert _reopen(shop, made, status=409)["code"] == "products.outage_over"
    booking = shop.book("room", room, "2027-03-16T09:00:00Z", "2027-03-16T10:00:00Z")
    _reopen(shop, booking, status=404)  # not an outage


def test_a_planned_maintenance_window(shop: Shop, clock: Clock) -> None:
    room = shop.item("Room 1", "room")
    times: dict[str, Any] = {"start": "2027-03-16T09:00:00Z", "end": "2027-03-16T12:00:00Z"}
    made = _out(shop, room, **times)
    assert _listed(shop)[0]["until_reopened"] is False
    shop.book("room", room, "2027-03-15T10:00:00Z", "2027-03-15T11:00:00Z")
    shop.book("room", room, "2027-03-16T10:00:00Z", "2027-03-16T11:00:00Z", status=409)
    clock.forward(days=1, hours=1)
    _reopen(shop, made)  # done early
    assert shop.call("GET", f"/bookings/{made['id']}", status=200)["end"] == "2027-03-16T10:00:00Z"
    later = _out(shop, room, start="2027-03-17T09:00:00Z", end="2027-03-17T12:00:00Z")
    _reopen(shop, later)  # not begun: called off
    assert shop.call("GET", f"/bookings/{later['id']}", status=200)["status"] == "cancelled"
    wrong = _out(shop, room, start="2027-03-17T09:00:00Z", end="2027-03-17T09:00:00Z", status=422)
    assert codes(wrong) == ["value.invalid"]


def test_only_an_item_is_taken_out(place: Place, shop: Shop) -> None:
    place.directory()
    _out(shop, place.person("Anna")["id"], status=404)


def test_a_loan_that_is_back_isnt_overlapped(shop: Shop) -> None:
    laptop = shop.item("Laptop", "loan")
    loan = shop.book("loan", laptop, "2027-03-15T09:00:00Z", "2027-03-17T10:00:00Z")
    shop.call("POST", f"/bookings/{loan['id']}/check-out", {}, status=200, user="desk")
    _out(shop, laptop, start="2027-03-16T09:00:00Z", end="2027-03-16T12:00:00Z")
    assert _listed(shop)[0]["overlapping_count"] == 1
    shop.call("POST", f"/bookings/{loan['id']}/return", {}, status=200, user="desk")
    assert _listed(shop)[0]["overlapping_count"] == 0


def test_the_outages_come_in_pages(shop: Shop) -> None:
    rooms = [shop.item(f"Room {n}", "room") for n in range(5)]
    made = [_out(shop, room, start=f"2027-03-1{6 + n % 3}T09:00:00Z")["id"] for n, room in enumerate(rooms)]
    by_start = [made[0], made[3], made[1], made[4], made[2]]
    seen: list[str] = []
    cursor: str | None = None
    for size in (2, 2, 1):
        params: dict[str, Any] = {"limit": 2, **({"cursor": cursor} if cursor else {})}
        page = shop.call("GET", OUTAGES, status=200, user="desk", params=params)
        assert len(page["items"]) == size
        seen += [listed["booking"]["id"] for listed in page["items"]]
        cursor = page["next_cursor"]
    assert (seen, cursor) == (by_start, None)
    assert len(shop.call("GET", OUTAGES, status=200, user="desk")["items"]) == 5  # 50 a page
    shop.call("GET", OUTAGES, status=422, user="desk", params={"limit": 51})
    assert codes(shop.call("GET", OUTAGES, status=422, user="desk", params={"cursor": "nonsense"})) == ["value.invalid"]


def queries(db: Database, read: Callable[[], object]) -> int:
    """How many statements `read` runs."""
    count = 0

    def add(*_: object) -> None:
        nonlocal count
        count += 1

    event.listen(db.engine, "before_cursor_execute", add)
    try:
        read()
    finally:
        event.remove(db.engine, "before_cursor_execute", add)
    return count


def test_a_page_costs_the_same_queries_however_many_outages_it_has(db: Database, shop: Shop) -> None:
    """The bookings in the way of a page's items are read together, and so are the bookings (D1's deferred M5)."""

    def more(count: int) -> None:
        for n in range(count):
            laptops = shop.item(f"Laptops {n}", "loan", capacity=3)
            for day in ("2027-03-16", "2027-03-17"):
                shop.book("loan", laptops, f"{day}T09:00:00Z", f"{day}T10:00:00Z")
            _out(shop, laptops)

    more(2)
    read = lambda: _listed(shop)  # noqa: E731
    few = queries(db, read)
    more(4)
    assert queries(db, read) == few
    assert [o["overlapping_count"] for o in _listed(shop)] == [2] * 6
