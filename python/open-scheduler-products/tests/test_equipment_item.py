"""An item as its page shows it (M10 spec §6.2, §6.3): its category, whether it needs a qualification and whether the
caller holds one, and what of it is out of service now or later, with the desk's note. 404 for what isn't an item."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from open_scheduler.storage import Database

from .equipment_helpers import API, Shop, activate_equipment
from .people_helpers import Place, place_at

START = datetime(2027, 3, 15, 9, 0, 30, tzinfo=UTC)  # a Monday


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


def _item(shop: Shop, item: str, *, status: int = 200, user: str = "mia") -> Any:
    return shop.call("GET", f"{API}/items/{item}", status=status, user=user)


def test_an_item_in_service(shop: Shop) -> None:
    scope = shop.item("Microscope")
    assert _item(shop, scope) == {
        "category_id": shop.types["instrument"],
        "qualification_required": False,
        "qualified": False,
        "out_of_service": [],
    }


def test_what_is_out_of_service_with_the_note(shop: Shop) -> None:
    tripods = shop.item("Tripods", "loan", capacity=5)
    now = shop.call(
        "POST", f"{API}/items/{tripods}/out-of-service", {"amount": 2, "note": "Legs bent"}, status=201, user="desk"
    )
    later = {"amount": 1, "start": "2027-04-01T08:00:00Z", "end": "2027-04-02T08:00:00Z"}
    planned = shop.call("POST", f"{API}/items/{tripods}/out-of-service", later, status=201, user="desk")
    found = _item(shop, tripods)["out_of_service"]
    assert found == [
        {
            "booking_id": now["id"],
            "start": "2027-03-15T09:00:00Z",
            "end": now["end"],
            "until_reopened": True,
            "amount": 2,
            "note": "Legs bent",
        },
        {
            "booking_id": planned["id"],
            "start": "2027-04-01T08:00:00Z",
            "end": "2027-04-02T08:00:00Z",
            "until_reopened": False,
            "amount": 1,
            "note": None,
        },
    ]


def test_an_outage_that_is_over_isnt_listed(shop: Shop, clock: Clock) -> None:
    room = shop.item("Room 1", "room")
    made = shop.call("POST", f"{API}/items/{room}/out-of-service", {}, status=201, user="desk")
    clock.forward(hours=1)
    shop.call("POST", f"{API}/outages/{made['id']}/reopen", status=204, user="desk")
    assert _item(shop, room)["out_of_service"] == []


def test_a_whole_item_out_counts_all_of_it(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    shop.call("POST", f"{API}/items/{room}/out-of-service", {}, status=201, user="desk")
    assert _item(shop, room)["out_of_service"][0]["amount"] == 1


def test_qualification_needed_and_held(shop: Shop) -> None:
    scope = shop.item("Microscope")
    shop.call(
        "PATCH",
        f"{API}/categories/{shop.types['instrument']}",
        {"qualification_required": True},
        status=200,
        user="ada",
    )
    assert (_item(shop, scope)["qualification_required"], _item(shop, scope)["qualified"]) == (True, False)
    body = {"user_id": "mia", "target_kind": "category", "target_id": shop.types["instrument"]}
    shop.call("POST", f"{API}/qualifications", body, status=201, user="ada")
    assert _item(shop, scope)["qualified"] is True
    assert _item(shop, scope, user="max")["qualified"] is False


def test_a_qualification_that_ended_doesnt_count(shop: Shop) -> None:
    scope = shop.item("Microscope")
    body = {"user_id": "mia", "target_kind": "item", "target_id": scope, "valid_until": "2027-03-14"}
    shop.call("POST", f"{API}/qualifications", body, status=201, user="ada")
    assert _item(shop, scope)["qualified"] is False


def test_what_isnt_an_item_is_not_found(shop: Shop, place: Place) -> None:
    _item(shop, "7c9e6679-7425-40de-944b-e07fc1f90ae7", status=404)
    other = place.call("POST", "/resource-types", {"name": "Vehicle"}, status=201)["id"]
    van = place.call("POST", "/resources", {"resource_type_id": other, "name": "Van"}, status=201)["id"]
    _item(shop, van, status=404)
