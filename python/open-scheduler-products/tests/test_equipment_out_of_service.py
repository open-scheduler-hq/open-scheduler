"""Out of service at approval (M10 spec §6.2, D2 decision 5): of the bookings asked about, those an item of which is out
of service in their time, said only of bookings the caller may view."""

import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.storage import Database

from .equipment_helpers import API, Shop, activate_equipment
from .people_helpers import Place, place_at

ASKED = f"{API}/out-of-service"
NOW = datetime(2027, 3, 15, 9, 0, tzinfo=UTC)  # a Monday


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db, NOW) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _out(shop: Shop, item: str, **body: Any) -> Any:
    return shop.call("POST", f"{API}/items/{item}/out-of-service", body, status=201, user="desk")


def _asked(shop: Shop, *ids: str, user: str = "ada", status: int = 200) -> Any:
    query = "&".join(f"booking_id={id}" for id in ids)
    found = shop.call("GET", f"{ASKED}?{query}" if ids else ASKED, status=status, user=user)
    return set(found["booking_ids"]) if status == 200 else found


def _day(day: int, hour: int = 9) -> tuple[str, str]:
    return f"2027-03-{day}T{hour:02}:00:00Z", f"2027-03-{day}T{hour + 1:02}:00:00Z"


def test_it_names_the_bookings_an_outage_overlaps(shop: Shop) -> None:
    room, other = shop.item("Room 1", "room"), shop.item("Room 2", "room")
    during = shop.book("room", room, *_day(17))["id"]
    before = shop.book("room", room, *_day(16))["id"]
    elsewhere = shop.book("room", other, *_day(17))["id"]
    _out(shop, room, start="2027-03-17T00:00:00Z", end="2027-03-18T00:00:00Z")
    assert _asked(shop, during, before, elsewhere) == {during}


def test_an_outage_until_reopened_covers_what_comes(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    later = shop.book("room", room, *_day(22))["id"]
    outage = _out(shop, room)
    assert _asked(shop, later, user="mia") == {later}  # the borrower's own booking
    assert _asked(shop, outage["id"]) == set()  # an outage isn't out of service because of itself
    shop.call("POST", f"{API}/outages/{outage['id']}/reopen", status=204, user="desk")  # before it began: cancelled
    assert _asked(shop, later) == set()


def _laptops(shop: Shop, *amounts: int) -> tuple[str, list[str]]:
    laptops = shop.item("Laptop", "loan", capacity=5)
    return laptops, [
        shop.book("loan", laptops, *_day(16), resources=[{"resource_id": laptops, "amount": n}])["id"] for n in amounts
    ]


def test_a_booking_the_pieces_left_can_take_isnt_said(shop: Shop) -> None:
    """One laptop of five out: a booking of one still has four to take, so the approver isn't told to decline it."""
    laptops, (loan,) = _laptops(shop, 1)
    _out(shop, laptops, amount=1, start="2027-03-16T09:30:00Z", end="2027-03-16T12:00:00Z")
    assert _asked(shop, loan) == set()


def test_all_pieces_out_is_said(shop: Shop) -> None:
    laptops, (loan,) = _laptops(shop, 1)
    _out(shop, laptops, start="2027-03-16T09:30:00Z", end="2027-03-16T12:00:00Z")
    assert _asked(shop, loan) == {loan}


def test_more_than_the_pieces_left_is_said(shop: Shop) -> None:
    """Four of five out at some moment of the booking: two don't fit, one does."""
    laptops, (two, one) = _laptops(shop, 2, 1)
    _out(shop, laptops, amount=2, start="2027-03-16T09:00:00Z", end="2027-03-16T09:40:00Z")
    _out(shop, laptops, amount=2, start="2027-03-16T09:30:00Z", end="2027-03-16T12:00:00Z")
    assert _asked(shop, two, one) == {two}


def test_outages_that_dont_meet_dont_add_up(shop: Shop) -> None:
    """Two out early in the booking, two others later: never more than two out at once, so a booking of two fits."""
    laptops, (two,) = _laptops(shop, 2)
    _out(shop, laptops, amount=2, start="2027-03-16T09:00:00Z", end="2027-03-16T09:30:00Z")
    _out(shop, laptops, amount=2, start="2027-03-16T09:30:00Z", end="2027-03-16T10:00:00Z")
    assert _asked(shop, two) == set()


def test_bookings_the_caller_cant_see_arent_answered(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    mine = shop.book("room", room, *_day(17))["id"]
    _out(shop, room)
    shop.call("PATCH", f"/booking-types/{shop.booking_types['room']}", {"privacy": "private"}, status=200)
    unknown = str(uuid.uuid4())
    assert _asked(shop, mine, unknown, user="mia") == {mine}
    assert _asked(shop, mine, unknown, user="max") == set()  # forbidden and missing alike: just not there


def test_one_to_fifty_ids(shop: Shop) -> None:
    _asked(shop, status=422)
    _asked(shop, *(str(uuid.uuid4()) for _ in range(51)), status=422)
    assert _asked(shop, *(str(uuid.uuid4()) for _ in range(50))) == set()
    _asked(shop, "not-an-id", status=422)


def _queries(db: Database, read: Callable[[], object]) -> int:
    """How many statements `read` runs (as in the library's tests/data_out/test_csv_bookings.py)."""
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


def test_fifty_ids_cost_what_one_does(shop: Shop, db: Database) -> None:
    rooms = [shop.item(f"Room {n}", "room") for n in range(3)]
    booked = [shop.book("room", rooms[n % 3], *_day(16 + n % 3, 9 + n % 4))["id"] for n in range(12)]
    for room in rooms:
        _out(shop, room, start="2027-03-16T00:00:00Z", end="2027-03-19T00:00:00Z")
    asked = [*booked, *(str(uuid.uuid4()) for _ in range(50 - len(booked)))]
    one = _queries(db, lambda: _asked(shop, booked[0]))
    fifty = _queries(db, lambda: _asked(shop, *asked))
    assert fifty == one
