"""Find & book's list (M10 spec §6.3): Equipment's items with, for a time, how many units are left and what a booking of
it would draw, by category and name, a page at a time. The opening hours are 08:00–18:00 in Berlin (UTC+1 in March)."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from open_scheduler.storage import Database

from .equipment_helpers import API, Shop, activate_equipment, codes
from .people_helpers import Place, place_at

FIND = f"{API}/find"
START = datetime(2027, 3, 15, 9, 0, 30, tzinfo=UTC)  # a Monday, 10:00 in Berlin
NEXT_WEEK: dict[str, Any] = {"start": "2027-03-22T09:00:00Z", "end": "2027-03-22T10:00:00Z"}
TOMORROW: dict[str, Any] = {"start": "2027-03-16T09:00:00Z", "end": "2027-03-16T10:00:00Z"}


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


def _find(shop: Shop, *, status: int = 200, user: str = "mia", **query: Any) -> Any:
    query = {**NEXT_WEEK, **query}
    text = "&".join(f"{key}={str(value).lower() if isinstance(value, bool) else value}" for key, value in query.items())
    return shop.call("GET", f"{FIND}?{text.replace('+', '%2B')}", status=status, user=user)


def _by_name(found: Any) -> dict[str, Any]:
    return {item["name"]: item for item in found["items"]}


def _issues(item: Any) -> list[str]:
    return [issue["code"] for issue in item["issues"]]


def test_an_item_free_then_has_no_issues(shop: Shop) -> None:
    scope = shop.item("Microscope")
    (item,) = _find(shop)["items"]
    assert item["resource_id"] == scope
    assert item["category_id"] == shop.types["instrument"]
    assert (item["name"], item["issues"], item["left"], item["capacity"]) == ("Microscope", [], 1, 1)
    assert (item["path"], item["image"], item["qualification_required"]) == ([], None, False)


def test_the_time_rules_of_its_category_say_why(shop: Shop) -> None:
    shop.item("Microscope")
    tomorrow = _find(shop, start="2027-03-16T08:00:00Z", end="2027-03-16T09:00:00Z")["items"][0]
    assert _issues(tomorrow) == ["booking.too_soon"]
    assert tomorrow["issues"][0]["params"]["min"] == "P1D"
    three_days = _find(shop, start="2027-03-22T09:00:00Z", end="2027-03-25T09:00:00Z")["items"][0]
    assert _issues(three_days) == ["booking.too_long"]
    closed = _find(shop, start="2027-03-22T05:00:00Z", end="2027-03-22T06:00:00Z")["items"][0]
    assert _issues(closed) == ["booking.outside_working_time"]


def test_a_start_that_is_over_is_refused(shop: Shop) -> None:
    refused = _find(shop, start="2027-03-15T08:00:00Z", end="2027-03-15T10:00:00Z", status=422)
    (error,) = refused["errors"]
    assert (error["code"], error["params"]["reason"], error["path"]) == ("value.invalid", "past", ["start"])
    refused = _find(shop, start="2027-03-22T10:00:00Z", end="2027-03-22T09:00:00Z", status=422)
    assert codes(refused) == ["value.invalid"]


def test_booked_out_of_service_and_left(shop: Shop) -> None:
    tripods = shop.item("Tripods", "loan", capacity=5)
    shop.call("POST", f"{API}/items/{tripods}/out-of-service", {"amount": 2}, status=201, user="desk")
    for _ in range(2):
        shop.book("loan", tripods, NEXT_WEEK["start"], NEXT_WEEK["end"])
    item = _by_name(_find(shop))["Tripods"]
    assert (item["left"], item["capacity"], item["issues"]) == (1, 5, [])
    assert _issues(_by_name(_find(shop, amount=2))["Tripods"]) == ["booking.conflict"]
    assert _issues(_by_name(_find(shop, amount=6))["Tripods"]) == ["booking.conflict"]
    assert _issues(_by_name(_find(shop, amount=4))["Tripods"]) == ["products.out_of_service_then"]


def test_an_item_out_of_service_says_so_not_booked(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    shop.call("POST", f"{API}/items/{room}/out-of-service", {}, status=201, user="desk")
    (issue,) = _by_name(_find(shop))["Room 1"]["issues"]
    assert issue == {"code": "products.out_of_service_then", "params": {"resource_name": "Room 1"}}


def test_a_loan_past_its_end_and_not_back_takes_its_units(shop: Shop, clock: Clock) -> None:
    laptop = shop.item("Laptop", "loan")
    made = shop.book("loan", laptop, "2027-03-15T09:30:00Z", "2027-03-15T10:00:00Z")
    clock.forward(minutes=30)
    shop.call("POST", f"/bookings/{made['id']}/check-out", {}, status=200, user="desk")
    clock.forward(hours=3)
    item = _by_name(_find(shop, **TOMORROW))["Laptop"]
    assert (_issues(item), item["left"]) == (["products.not_back_yet"], 0)
    assert "mia" not in str(item)
    shop.call("POST", f"/bookings/{made['id']}/return", {}, status=200, user="desk")
    item = _by_name(_find(shop, **TOMORROW))["Laptop"]
    assert (_issues(item), item["left"]) == ([], 1)


def test_a_loan_not_back_doesnt_hold_its_units_for_later_days(shop: Shop, clock: Clock) -> None:
    """It is expected back any time: from the day after tomorrow on, the item is offered as the booking would be."""
    laptop = shop.item("Laptop", "loan")
    made = shop.book("loan", laptop, "2027-03-15T09:30:00Z", "2027-03-15T10:00:00Z")
    clock.forward(minutes=30)
    shop.call("POST", f"/bookings/{made['id']}/check-out", {}, status=200, user="desk")
    clock.forward(hours=3)
    later: dict[str, Any] = {"start": "2027-03-17T09:00:00Z", "end": "2027-03-17T10:00:00Z"}
    for when in (NEXT_WEEK, later):
        item = _by_name(_find(shop, **when))["Laptop"]
        assert (_issues(item), item["left"]) == ([], 1)


def test_an_archived_category_is_left_out_and_the_rest_found(shop: Shop) -> None:
    shop.item("Room 1", "room")
    shop.item("Laptop", "loan")
    shop.call("PATCH", f"/booking-types/{shop.booking_types['room']}", {"archived": True}, status=200)
    assert [item["name"] for item in _find(shop)["items"]] == ["Laptop"]
    assert _find(shop, category=shop.types["room"]) == {"items": [], "next_cursor": None}


def test_units_out_one_after_another_arent_added_up(shop: Shop) -> None:
    """One tripod out 10:00–11:00, another 11:00–12:00, one booked 10:00–11:00: asking two for 10:00–12:00 is short
    of what is booked, not of what is out (only one is out at any moment)."""
    tripods = shop.item("Tripods", "loan", capacity=3)
    for start, end in (("09", "10"), ("10", "11")):
        body = {"amount": 1, "start": f"2027-03-22T{start}:00:00Z", "end": f"2027-03-22T{end}:00:00Z"}
        shop.call("POST", f"{API}/items/{tripods}/out-of-service", body, status=201, user="desk")
    shop.book("loan", tripods, "2027-03-22T09:00:00Z", "2027-03-22T10:00:00Z")
    found = _by_name(_find(shop, start="2027-03-22T09:00:00Z", end="2027-03-22T11:00:00Z", amount=2))["Tripods"]
    assert _issues(found) == ["booking.conflict"]


def test_free_leaves_out_what_cant_be_booked_and_reads_on(shop: Shop) -> None:
    """120 rooms under a closed site, then two under an open one: the page is full of the free ones all the same."""
    closed = shop.call("POST", f"/workspaces/{shop.workspace}/nodes", {"label": "Annex"}, status=201)["id"]
    for number in range(120):
        made = shop.call(
            "POST", "/resources", {"resource_type_id": shop.types["room"], "name": f"A {number:03}"}, status=201
        )
        body = {"resource_id": made["id"], "parent_id": closed}
        shop.call("POST", f"/workspaces/{shop.workspace}/nodes", body, status=201)
    block = {"workspace_id": shop.workspace, "name": "Renovation", "node_ids": [closed], **NEXT_WEEK}
    shop.call("POST", "/blocked-periods", block, status=201, user="ada")
    open_rooms = {shop.item("Z 1", "room"), shop.item("Z 2", "room")}
    found = _find(shop, free=True, category=shop.types["room"], limit=5)
    assert {item["resource_id"] for item in found["items"]} == open_rooms
    assert found["next_cursor"] is None
    everything = _find(shop, category=shop.types["room"], limit=5)
    assert [item["name"] for item in everything["items"]] == ["A 000", "A 001", "A 002", "A 003", "A 004"]
    assert _issues(everything["items"][0]) == ["booking.blocked"]
    assert everything["items"][0]["path"] == ["Annex"]


def test_pages_join_without_gaps(shop: Shop) -> None:
    names = sorted(f"Item {n}" for n in range(7))
    for name in names:
        shop.item(name, "loan")
    seen: list[str] = []
    more: dict[str, Any] = {}
    while True:
        page = _find(shop, limit=3, **more)
        seen += [item["name"] for item in page["items"]]
        if page["next_cursor"] is None:
            break
        more = {"cursor": page["next_cursor"]}
    assert seen == names


def test_by_category_then_by_name(shop: Shop) -> None:
    shop.item("b room", "room")
    shop.item("Laptop", "loan")
    shop.item("A room", "room")
    shop.item("Scope", "instrument")
    found = [(item["category_id"], item["name"]) for item in _find(shop)["items"]]
    order = [c["resource_type_id"] for c in shop.call("GET", API, status=200, user="mia")["categories"]]
    assert found == sorted(found, key=lambda pair: (order.index(pair[0]), pair[1].casefold()))
    assert [name for _, name in found if _ == shop.types["room"]] == ["A room", "b room"]


def test_a_site_means_everything_under_it(shop: Shop) -> None:
    site = shop.call("POST", f"/workspaces/{shop.workspace}/nodes", {"label": "North"}, status=201)["id"]
    lab = shop.call("POST", f"/workspaces/{shop.workspace}/nodes", {"label": "Lab", "parent_id": site}, status=201)
    made = shop.call("POST", "/resources", {"resource_type_id": shop.types["instrument"], "name": "Deep"}, status=201)
    shop.call(
        "POST", f"/workspaces/{shop.workspace}/nodes", {"resource_id": made["id"], "parent_id": lab["id"]}, status=201
    )
    shop.item("Elsewhere")
    found = _find(shop, site=site)["items"]
    assert [(item["name"], item["path"]) for item in found] == [("Deep", ["North", "Lab"])]
    empty = shop.call("POST", f"/workspaces/{shop.workspace}/nodes", {"label": "South"}, status=201)["id"]
    assert _find(shop, site=empty) == {"items": [], "next_cursor": None}


def test_a_search_finds_a_part_of_the_name_or_of_the_place(shop: Shop) -> None:
    site = shop.call("POST", f"/workspaces/{shop.workspace}/nodes", {"label": "North wing"}, status=201)["id"]
    made = shop.call("POST", "/resources", {"resource_type_id": shop.types["loan"], "name": "Tripod"}, status=201)
    shop.call("POST", f"/workspaces/{shop.workspace}/nodes", {"resource_id": made["id"], "parent_id": site}, status=201)
    shop.item("Microscope")
    shop.item("Straße 1", "room")

    def names(q: str, **more: Any) -> list[str]:
        return [item["name"] for item in _find(shop, q=q, **more)["items"]]

    assert names("SCOPE") == ["Microscope"]  # ignoring case, anywhere in the name
    assert names("north") == ["Tripod"]  # the place it stands at
    assert names("STRASSE") == ["Straße 1"]
    assert names("%20micro%20") == ["Microscope"]  # spaces around it don't count
    assert names("%20") == ["Microscope", "Tripod", "Straße 1"]
    assert names("nothing") == []
    assert names("micro", category=shop.types["room"]) == []  # beside the other filters
    assert codes(_find(shop, q="x" * 201, status=422)) != []


def test_a_search_pages_through_what_it_finds(shop: Shop) -> None:
    for number in range(5):
        shop.item(f"Laptop {number}", "loan")
        shop.item(f"Camera {number}", "loan")
    first = _find(shop, q="laptop", limit=3)
    rest = _find(shop, q="laptop", limit=3, cursor=first["next_cursor"])
    assert [item["name"] for item in first["items"] + rest["items"]] == [f"Laptop {n}" for n in range(5)]
    assert rest["next_cursor"] is None


def test_an_item_retired_before_then_is_left_out(shop: Shop) -> None:
    shop.item("Old", active_until="2027-03-20")
    shop.item("Leaving", active_until="2027-03-22")
    assert [item["name"] for item in _find(shop)["items"]] == ["Leaving"]
    two_days: dict[str, Any] = {"start": "2027-03-22T09:00:00Z", "end": "2027-03-23T09:00:00Z"}
    assert _find(shop, **two_days)["items"] == []  # its last day is before the time ends


def test_a_qualification_it_needs_is_said_and_refuses_who_lacks_it(shop: Shop) -> None:
    scope = shop.item("Microscope")
    shop.call("PATCH", f"{API}/items/{scope}", {"qualification_required": True}, status=200, user="ada")
    item = _find(shop)["items"][0]
    assert (item["qualification_required"], _issues(item)) == (True, ["booking.refused"])
    shop.call(
        "POST",
        f"{API}/qualifications",
        {"user_id": "mia", "target_kind": "item", "target_id": scope},
        status=201,
        user="ada",
    )
    assert _issues(_find(shop)["items"][0]) == []


def test_a_category_or_site_it_doesnt_know_is_refused(shop: Shop) -> None:
    other = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
    assert codes(_find(shop, category=other, status=422)) == ["reference.not_found"]
    assert codes(_find(shop, site=other, status=422)) == ["reference.not_found"]
    assert codes(_find(shop, cursor="nonsense", status=422)) == ["value.invalid"]
