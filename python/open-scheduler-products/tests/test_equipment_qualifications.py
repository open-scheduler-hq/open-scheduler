"""Qualifications (M10 spec §6.2): who may book what until when, the rule that enforces it, and its marks."""

from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.storage import Database
from open_scheduler_products.equipment.qualifications import valid_for

from .equipment_helpers import API, Shop, activate_equipment, codes
from .people_helpers import Place, place_at

QUALIFICATIONS = f"{API}/qualifications"
NINE, TEN, NOON = "2027-03-15T09:00:00Z", "2027-03-15T10:00:00Z", "2027-03-15T12:00:00Z"


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _marked(shop: Shop, name: str = "Room 1") -> str:
    """A meeting room that needs a qualification: rooms are booked without approval."""
    room = shop.item(name, "room")
    shop.call("PATCH", f"{API}/items/{room}", {"qualification_required": True}, status=200, user="ada")
    return room


def _give(
    shop: Shop, user: str, target: str, until: str | None = None, *, kind: str = "item", status: int = 201
) -> Any:
    body = {"user_id": user, "target_kind": kind, "target_id": target, "valid_until": until}
    return shop.call("POST", QUALIFICATIONS, body, status=status, user="ada")


def _refusal(answer: Any) -> tuple[str, dict[str, Any]]:
    (error,) = answer["errors"]
    return error["code"], {k: v for k, v in error["params"].items() if k != "resource_name"}


def _book(shop: Shop, item: str, start: str = NINE, end: str = TEN, **more: Any) -> Any:
    return shop.book("room", item, start, end, **more)


# --- the rule ---------------------------------------------------------------------------------------------------------


def test_a_marked_item_needs_a_qualification(shop: Shop) -> None:
    room = _marked(shop)
    refused = _book(shop, room, status=422)
    assert _refusal(refused) == ("products.not_qualified", {"resource_id": room})
    assert refused["errors"][0]["path"][-2:] == ["resources", 0]
    _give(shop, "mia", room)
    _book(shop, room)
    _book(shop, room, TEN, NOON, status=422, user="max")
    _book(shop, shop.item("Room 2", "room"), user="max")  # not marked


def test_a_categorys_qualification_covers_its_items(shop: Shop) -> None:
    room, kind = shop.item("Room 1", "room"), shop.types["room"]
    shop.call("PATCH", f"{API}/categories/{kind}", {"qualification_required": True}, status=200, user="ada")
    _book(shop, room, status=422)
    _give(shop, "mia", kind, kind="category")
    _book(shop, room)
    marked = _marked(shop, "Room 2")  # the item's own mark is met by its category's qualification too
    _book(shop, marked)


def test_the_booking_is_checked_for_the_person_its_for(shop: Shop) -> None:
    room = _marked(shop)
    _book(shop, room, status=422, user="desk", booked_for="mia")
    _give(shop, "mia", room)
    made = _book(shop, room, user="desk", booked_for="mia")
    _book(shop, room, TEN, NOON, status=422, user="desk")  # desk staff themselves aren't qualified
    shop.call("PATCH", f"/bookings/{made['id']}", {"booked_for": "max"}, status=422, user="desk")


def test_it_must_be_valid_to_the_bookings_end(shop: Shop) -> None:
    room = _marked(shop)
    _give(shop, "mia", room, "2027-03-15")
    _book(shop, room)
    late = _book(shop, room, "2027-03-16T09:00:00Z", "2027-03-16T10:00:00Z", status=422)
    assert _refusal(late) == ("products.qualification_expired", {"resource_id": room, "valid_until": "2027-03-15"})


def test_the_longest_of_two_qualifications_counts(shop: Shop) -> None:
    room = _marked(shop)
    _give(shop, "mia", room, "2027-03-01")
    _give(shop, "mia", shop.types["room"], kind="category")
    _book(shop, room)


def test_an_expired_qualification_blocks_only_what_moves_the_booking(shop: Shop) -> None:
    room = _marked(shop)
    held = _give(shop, "mia", room)
    path = f"/bookings/{_book(shop, room, NINE, NOON)['id']}"
    shop.call("PATCH", f"{QUALIFICATIONS}/{held['id']}", {"valid_until": "2027-03-01"}, status=200, user="ada")
    shop.call("PATCH", path, {"description": "With the new lens"}, status=200, user="mia")
    shop.call("PATCH", path, {"end": "2027-03-15T11:00:00Z"}, status=200, user="mia")  # shorter
    shop.call("PATCH", path, {"start": TEN}, status=200, user="mia")  # shorter from its start
    shop.call("PATCH", path, {"end": NOON}, status=422, user="mia")  # longer
    shop.call("PATCH", path, {"start": NINE, "end": TEN}, status=422, user="mia")  # moved


def test_an_admin_may_override(shop: Shop) -> None:
    room = _marked(shop)
    _book(shop, room, status=403, user="mia", override_rules=True)
    _book(shop, room, user="ada", booked_for="mia", override_rules=True)


def test_the_marks_agree_with_the_check(shop: Shop) -> None:
    path = f"/workspaces/{shop.workspace}/allowed-resources"
    marked, free, expired, kind = _marked(shop), shop.item("Room 2", "room"), _marked(shop, "Room 3"), "room"
    _give(shop, "mia", expired, "2027-03-09")  # yesterday
    asked = {"booking_type_id": shop.booking_types[kind]}

    def refused(caller: str, **more: str) -> set[str]:
        answer = shop.call("GET", path, status=200, user=caller, params={**asked, **more})
        return {r["resource_id"] for r in answer["refused"]}

    assert refused("mia") == {marked, expired}
    assert refused("desk", user="mia") == {marked, expired}
    _give(shop, "mia", marked, "2027-03-10")  # through today
    assert refused("mia") == {expired} and free not in refused("max")


# --- who reads and changes them ---------------------------------------------------------------------------------------


def test_only_admins_read_others_qualifications(shop: Shop) -> None:
    room = _marked(shop)
    given_ = _give(shop, "mia", room, "2027-12-31")
    _give(shop, "max", room)
    for user in ("desk", "mia"):
        shop.call("GET", QUALIFICATIONS, status=403, user=user)
        shop.call("PATCH", f"{QUALIFICATIONS}/{given_['id']}", {"valid_until": None}, status=403, user=user)
        shop.call("DELETE", f"{QUALIFICATIONS}/{given_['id']}", status=403, user=user)
        body = {"user_id": user, "target_kind": "item", "target_id": room}
        shop.call("POST", QUALIFICATIONS, body, status=403, user=user)
    mine = shop.call("GET", f"{QUALIFICATIONS}/mine", status=200, user="mia")["items"]
    assert mine == [
        {"id": given_["id"], "user_id": "mia", "target_kind": "item", "target_id": room, "valid_until": "2027-12-31"}
    ]


def test_desk_staff_learn_only_that_a_booking_is_refused(shop: Shop) -> None:
    room = _marked(shop)
    _give(shop, "mia", room, "2027-03-01")
    refused = _book(shop, room, status=422, user="desk", booked_for="mia")
    assert _refusal(refused) == ("products.qualification_expired", {"resource_id": room})


def test_the_list_is_soonest_first_filtered_and_paged(shop: Shop) -> None:
    rooms = [_marked(shop, f"Room {n}") for n in range(3)]
    for room, until in zip(rooms, ["2027-06-30", None, "2027-03-20"], strict=True):
        _give(shop, "mia", room, until)
    _give(shop, "max", rooms[0], "2027-06-30")
    _give(shop, "max", rooms[1], "2027-03-01")

    def listed(**params: Any) -> list[Any]:
        found: list[Any] = []
        cursor: str | None = None
        while True:
            page = shop.call(
                "GET",
                QUALIFICATIONS,
                status=200,
                user="ada",
                params={"limit": 2, **params, **({"cursor": cursor} if cursor else {})},
            )
            found += [(q["user_id"], q["valid_until"]) for q in page["items"]]
            cursor = page["next_cursor"]
            if cursor is None:
                return found

    assert [until for _, until in listed()] == ["2027-03-01", "2027-03-20", "2027-06-30", "2027-06-30", None]
    assert listed(user_id="max") == [("max", "2027-03-01"), ("max", "2027-06-30")]
    assert listed(expiring_days=30) == [("mia", "2027-03-20")]
    assert [until for _, until in listed(current=True)] == ["2027-03-20", "2027-06-30", "2027-06-30", None]
    assert listed(user_id="max", current=True) == [("max", "2027-06-30")]
    assert len(listed(target_id=rooms[0])) == 2
    shop.call("GET", QUALIFICATIONS, status=422, user="ada", params={"cursor": "nonsense"})


def test_only_a_known_account_and_an_item_or_category_are_taken(place: Place, shop: Shop) -> None:
    place.directory()
    room, anna = _marked(shop), place.person("Anna")["id"]
    for refused in (
        _give(shop, "nobody", room, status=422),
        _give(shop, "mia", anna, status=422),
        _give(shop, "mia", room, kind="category", status=422),
        _give(shop, "mia", shop.types["room"], status=422),
    ):
        assert codes(refused) == ["reference.not_found"]
    _give(shop, "mia", room)
    assert _give(shop, "mia", room, status=409)["code"] == "products.qualification_exists"


def test_taking_a_qualification_away_counts_the_bookings_it_leaves(shop: Shop) -> None:
    room = _marked(shop)
    held = _give(shop, "mia", room)
    path = f"{QUALIFICATIONS}/{held['id']}"
    _book(shop, room)
    _book(shop, room, "2027-03-22T09:00:00Z", "2027-03-22T10:00:00Z", user="desk", booked_for="mia")
    cancelled = _book(shop, room, "2027-03-23T09:00:00Z", "2027-03-23T10:00:00Z")
    shop.call("POST", f"/bookings/{cancelled['id']}/cancel", {}, status=200, user="mia")
    _book(shop, shop.item("Room 2", "room"))  # needs none
    answer = shop.call("PATCH", path, {"valid_until": "2027-03-15"}, status=200, user="ada")
    assert (answer["valid_until"], answer["future_bookings"]) == ("2027-03-15", 1)
    assert shop.call("DELETE", path, status=200, user="ada") == {"future_bookings": 2}
    shop.call("DELETE", path, status=404, user="ada")


def test_deleting_an_item_or_a_category_removes_its_qualifications(shop: Shop) -> None:
    made = shop.call("POST", f"{API}/categories", {"name": "Cameras"}, status=201, user="ada")["resource_type_id"]
    _give(shop, "mia", made, kind="category")
    room = _marked(shop)
    _give(shop, "mia", room)
    shop.call("DELETE", f"{API}/categories/{made}", status=204, user="ada")
    shop.call("DELETE", f"/resources/{room}", status=204, user="ada")
    shop.place.run_jobs()
    assert shop.call("GET", f"{QUALIFICATIONS}/mine", status=200, user="mia")["items"] == []


def test_purging_an_account_removes_its_qualifications(place: Place, shop: Shop) -> None:
    _give(shop, "mia", _marked(shop))
    with place.session() as session:
        session.purge_user("mia")
    assert shop.call("GET", QUALIFICATIONS, status=200, user="ada")["items"] == []


# --- the last day -----------------------------------------------------------------------------------------------------

ZONES = ("UTC", "Europe/Berlin", "America/New_York", "Asia/Kolkata", "Pacific/Kiritimati", "Pacific/Pago_Pago")


@given(
    until=st.dates(date(2026, 1, 1), date(2028, 12, 31)),
    minutes=st.integers(-3 * 24 * 60, 3 * 24 * 60),
    zone=st.sampled_from(ZONES),
)
def test_valid_through_its_last_day(until: date, minutes: int, zone: str) -> None:
    """Against a model: the qualification ends as the day after `until` begins on that zone's clocks."""
    tz = ZoneInfo(zone)
    after = datetime.combine(until + timedelta(days=1), datetime.min.time(), tzinfo=tz).astimezone(UTC)
    end = after + timedelta(minutes=minutes)
    assert valid_for(until, end, tz) is (minutes <= 0)
    assert valid_for(None, end, tz)
