"""The Equipment & rooms product (M10 spec §6): its wizard, its categories, its templates and roles."""

import json
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.errors import ValidationFailed
from open_scheduler.storage import Database
from open_scheduler_products.equipment import product_template, samples_template
from open_scheduler_products.equipment.presets import match_categories
from open_scheduler_products.models import EquipmentCategoryRow
from open_scheduler_products.plugin import HERE
from open_scheduler_products.texts import MESSAGES

from .equipment_helpers import API, EQUIPMENT, Shop, activate_equipment, codes
from .people_helpers import Place, place_at

DOCUMENT = json.loads((HERE / "equipment.json").read_text(encoding="utf-8"))
HOURS = "products.equipment_hours"


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _types(shop: Shop) -> dict[str, Any]:
    found = shop.call("GET", "/booking-types", status=200, params={"workspace_id": shop.workspace})["items"]
    return {t["name"]: t for t in found}


def _calendar(shop: Shop, external_id: str) -> Any:
    (found,) = shop.call("GET", "/calendars", status=200, params={"external_id": external_id})["items"]
    return found


def test_the_wizards_names_match_the_presets_in_any_language() -> None:
    assert match_categories(["Instruments", " geräte ", "", "Kameras", "kameras", "MEETING ROOMS"]) == [
        ("Instruments", "instrument"),
        ("Kameras", "loan"),
        ("MEETING ROOMS", "room"),
    ]


def test_activation_makes_the_categories_with_a_booking_type_each(shop: Shop) -> None:
    assert set(shop.types) == {"instrument", "loan", "room"}
    types = _types(shop)
    assert set(types) == {"Instruments", "Loan items", "Meeting rooms", "Maintenance"}
    for preset, name in (("instrument", "Instruments"), ("loan", "Loan items"), ("room", "Meeting rooms")):
        assert types[name]["id"] == shop.booking_types[preset]
        assert types[name]["resource_type_ids"] == [shop.types[preset]]
        assert types[name]["kind"] == "equipment"
        assert "products.qualified" in [r.get("name") for r in types[name]["rules"]]
    assert set(types["Maintenance"]["resource_type_ids"]) == set(shop.types.values())
    assert (types["Maintenance"]["on_conflict"], types["Maintenance"]["blocks"]) == ("warn", "everywhere")


def test_german_basics_give_german_names(place: Place) -> None:
    shop = activate_equipment(place, language="de")
    assert set(_types(shop)) == {"Geräte", "Leihgeräte", "Besprechungsräume", "Wartung"}
    kind = shop.call("GET", f"/resource-types/{shop.types['room']}", status=200)
    # "Lage", not "Standort": in German a site is a Standort.
    assert [f["label"] for f in kind["field_defs"]] == ["Bild", "Plätze", "Lage", "Verantwortlich"]


def test_only_the_categories_listed_are_made(place: Place) -> None:
    shop = activate_equipment(place, {"categories": ["Meeting rooms", "Cameras"]})
    assert set(_types(shop)) == {"Meeting rooms", "Cameras", "Maintenance"}
    assert _types(shop)["Cameras"]["handover"] == "staff"  # as loan items


def test_a_microscope_cant_be_booked_with_the_rooms_type(shop: Shop) -> None:
    scope = shop.item("Microscope")
    refused = shop.book("room", scope, "2027-03-15T09:00:00Z", "2027-03-15T10:00:00Z", status=422)
    assert codes(refused) == ["booking.resource_type"]


def test_a_room_books_in_15_minutes_without_approval(shop: Shop) -> None:
    room = shop.item("Room 1", "room", fields={"seats": 8})
    made = shop.book("room", room, "2027-03-15T09:00:00Z", "2027-03-15T09:15:00Z")
    assert made["status"] == "confirmed"
    shop.book("room", room, "2027-03-15T10:00:00Z", "2027-03-15T10:10:00Z", status=422)


def test_an_instrument_waits_for_its_responsible(shop: Shop) -> None:
    shop.place.hooks.known.add("rita")
    scope = shop.item("Microscope", fields={"responsible": [{"kind": "user", "id": "rita"}]})
    made = shop.book("instrument", scope, "2027-03-15T09:00:00Z", "2027-03-15T11:00:00Z")
    assert (made["status"], made["approval_stage"]) == ("requested", "responsible")
    shop.call("POST", f"/bookings/{made['id']}/approve", {}, status=403, user="max")
    shop.call("POST", f"/bookings/{made['id']}/approve", {}, status=200, user="rita")


def test_the_opening_hours_are_the_answers_with_the_countrys_holidays(place: Place) -> None:
    shop = activate_equipment(place, {"opening": "07:00", "closing": "20:00"})
    hours = _calendar(shop, HOURS)
    assert hours["weeks"][0]["days"]["mon"] == [{"start": "07:00", "end": "20:00"}]
    assert "sat" not in hours["weeks"][0]["days"]
    assert [(h["country"], h["subdivision"]) for h in hours["holidays"]] == [("DE", "BY")]
    room = shop.item("Room 1", "room")
    shop.book("room", room, "2027-03-15T18:00:00Z", "2027-03-15T18:30:00Z")  # 19:00 in Berlin
    good_friday = shop.book("room", room, "2027-03-26T09:00:00Z", "2027-03-26T10:00:00Z", status=422)
    assert codes(good_friday) == ["booking.outside_working_time"]


def test_closing_before_opening_is_refused(place: Place) -> None:
    with place.session() as session, pytest.raises(ValidationFailed) as refused:
        session.products.activate(EQUIPMENT, {"opening": "18:00", "closing": "08:00"})
    assert {i.path for i in refused.value.issues} == {("answers", "closing")}


def test_each_site_is_a_top_level_group(place: Place) -> None:
    shop = activate_equipment(place, {"sites": ["Berlin", "berlin", "Munich"]})
    nodes = shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200)
    assert [(n["label"], n["parent_id"]) for n in nodes] == [("Berlin", None), ("Munich", None)]


def test_everyone_borrows(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    shop.book("room", room, "2027-03-15T09:00:00Z", "2027-03-15T10:00:00Z", user="max")


def test_the_product_template_holds_no_items_and_leaves_the_full_one_alone() -> None:
    made = product_template(DOCUMENT)
    for section in ("resource_types", "resources", "tree", "bookings", "quotas", "assignments"):
        assert section not in made
    assert [t["ref"] for t in made["booking_types"]] == ["maintenance"]
    assert made["calendars"][0]["external_id"] == HOURS
    assert DOCUMENT["calendars"][0]["external_id"] == "products.opening_hours"
    assert "qualified" not in json.dumps(samples_template(DOCUMENT)["resource_types"])


def test_the_samples_fill_the_products_own_categories(place: Place) -> None:
    shop = activate_equipment(place, samples=True)
    assert set(shop.types) == {"instrument", "loan", "room"}
    assert set(_types(shop)) == {"Instruments", "Loan items", "Meeting rooms", "Maintenance"}
    items = shop.call("GET", "/resources", status=200)["items"]
    held = {i["resource_type_id"] for i in items}
    assert held == set(shop.types.values())
    found = shop.call(
        "GET",
        "/bookings",
        status=200,
        params={"workspace_id": shop.workspace, "from": "2027-03-01T00:00:00Z", "to": "2027-06-01T00:00:00Z"},
    )["items"]
    by_type = [b["booking_type_id"] for b in found]
    maintenance = _types(shop)["Maintenance"]["id"]
    assert by_type.count(maintenance) == 3  # none dropped by its own rule
    assert {shop.booking_types[p] for p in ("instrument", "loan", "room")} <= set(by_type)


def test_the_product_keeps_apart_from_the_advanced_template(place: Place) -> None:
    body = {"template": EQUIPMENT, "samples": False, "parameters": {"opening": "10:00", "closing": "12:00"}}
    place.call("POST", "/templates/apply", body, status=201)
    shop = activate_equipment(place, {"opening": "07:00", "closing": "20:00"})
    assert _calendar(shop, HOURS)["weeks"][0]["days"]["mon"] == [{"start": "07:00", "end": "20:00"}]
    old = _calendar(shop, "products.opening_hours")
    assert old["weeks"][0]["days"]["mon"] == [{"start": "10:00", "end": "12:00"}]


def test_activating_twice_changes_nothing(place: Place, shop: Shop) -> None:
    again = activate_equipment(place, {"categories": ["Cameras"]})
    assert (again.workspace, again.types) == (shop.workspace, shop.types)


def test_removing_the_product_and_adding_it_again_takes_its_types_and_new_hours(place: Place, shop: Shop) -> None:
    item = shop.item("Microscope")
    with place.session() as session:
        session.products.remove(EQUIPMENT)
        with session.read() as s:
            assert list(s.scalars(select(EquipmentCategoryRow))) == []
    again = activate_equipment(place, {"opening": "06:00"})
    assert again.types == shop.types and again.workspace != shop.workspace
    assert _calendar(again, HOURS)["weeks"][0]["days"]["mon"][0]["start"] == "06:00"
    assert again.call("GET", f"/resources/{item}", status=200)["name"] == "Microscope"


def test_adding_it_again_adopts_the_categories_left_behind(place: Place, shop: Shop) -> None:
    """Every category an earlier Equipment left (its resource type stays with its items) is a category again, under
    its own name and preset, with a new booking type; a name the wizard lists that one of them has makes no second."""
    body = {"name": "Mikroskope", "preset": "instrument"}
    custom = shop.call("POST", f"{API}/categories", body, status=201, user="ada")
    kind = custom["resource_type_id"]
    item = {"category_id": kind, "name": "Scope 1", "parent_id": None}
    scope = shop.call("POST", f"{API}/items", item, status=201, user="ada")["id"]
    shop.call("PATCH", f"{API}/categories/{shop.types['loan']}", {"name": "Laptops"}, status=200, user="ada")
    with place.session() as session:
        session.products.remove(EQUIPMENT)
    again = activate_equipment(place, {"categories": [" mikroskope", "Instruments", "Cameras"]})
    listed = {c["name"]: c for c in again.call("GET", API, status=200, user="ada")["categories"]}
    assert list(listed) == ["Cameras", "Instruments", "Laptops", "Meeting rooms", "Mikroskope"]
    kinds = [t["name"] for t in again.call("GET", "/resource-types", status=200, params={"limit": 100})["items"]]
    assert sorted(n for n in kinds if n.casefold() == "mikroskope") == ["Mikroskope"]
    adopted = listed["Mikroskope"]
    assert (adopted["resource_type_id"], adopted["preset"]) == (kind, "instrument")
    for name, preset in (("Instruments", "instrument"), ("Laptops", "loan"), ("Meeting rooms", "room")):
        assert (listed[name]["resource_type_id"], listed[name]["preset"]) == (shop.types[preset], preset)
    booked = again.call("GET", f"/booking-types/{adopted['booking_type_id']}", status=200)
    assert (booked["name"], booked["workspace_id"], booked["resource_type_ids"]) == (
        "Mikroskope",
        again.workspace,
        [kind],
    )
    assert (booked["kind"], booked["approval"]) == ("equipment", "required")  # an instrument's
    assert _types(again)["Laptops"]["handover"] == "staff"  # a loan's, under the name it was given
    maintenance = _types(again)["Maintenance"]["resource_type_ids"]
    assert {c["resource_type_id"] for c in listed.values()} <= set(maintenance)
    assert again.call("GET", f"{API}/items/{scope}", status=200)["category_id"] == kind
    again.call("POST", f"/workspaces/{again.workspace}/nodes", {"resource_id": scope}, status=201)
    when = {"start": "2027-04-12T09:00:00Z", "end": "2027-04-12T10:00:00Z", "category": kind}
    found = again.call("GET", f"{API}/find", status=200, user="mia", params=when)["items"]
    assert [i["resource_id"] for i in found] == [scope]


def test_a_type_made_under_advanced_with_a_categorys_id_is_left_as_it_is(place: Place) -> None:
    """A resource type an admin made under Advanced whose external id looks like a category's, without the fields
    Equipment gives a category, isn't one an earlier Equipment left: adding Equipment makes the wizard's categories
    and leaves it alone."""
    body = {"name": "Company cars", "external_id": "products.category.loan.fleet"}
    made = place.call("POST", "/resource-types", body, status=201)
    shop = activate_equipment(place, {"categories": ["Laptops"]})
    listed = shop.call("GET", API, status=200, user="ada")["categories"]
    assert [(c["name"], c["preset"]) for c in listed] == [("Laptops", "loan")]
    kept = place.call("GET", f"/resource-types/{made['id']}", status=200)
    assert (kept["name"], kept["external_id"], kept["field_defs"]) == ("Company cars", body["external_id"], [])
    assert made["id"] not in _types(shop)["Maintenance"]["resource_type_ids"]


def test_the_notices_speak_of_equipment(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    booking = shop.book("room", room, "2027-03-15T09:00:00Z", "2027-03-15T10:00:00Z", user="desk", booked_for="mia")
    shop.place.run_jobs()
    told = shop.call("GET", "/notices", status=200, user="mia")["items"]
    assert [(n["subject_id"], n["title"]) for n in told] == [(booking["id"], "Booked for you: Room 1 (Meeting rooms)")]


def test_the_notices_name_the_item(shop: Shop) -> None:
    """Spec §6.4: whom a notice reaches may look after many items or have booked several: each names the item (the
    core's `{resource}`), with its category."""
    shop.place.hooks.known.add("rita")
    scope = shop.item("Microscope", fields={"responsible": [{"kind": "user", "id": "rita"}]})
    asked = shop.book("instrument", scope, "2027-03-15T09:00:00Z", "2027-03-15T11:00:00Z")
    other = shop.book("instrument", scope, "2027-03-16T09:00:00Z", "2027-03-16T11:00:00Z")
    shop.call("POST", f"/bookings/{asked['id']}/approve", {}, status=200, user="rita")
    shop.call("POST", f"/bookings/{other['id']}/decline", {}, status=200, user="rita")
    shop.place.run_jobs()
    titles = {user: [n["title"] for n in shop.call("GET", "/notices", status=200, user=user)["items"]]
              for user in ("rita", "mia")}  # fmt: skip
    item = "Microscope (Instruments)"
    assert titles["rita"] == [f"A request to book is waiting for you: {item}"] * 2
    assert sorted(titles["mia"]) == [f"Booking approved: {item}", f"Booking declined: {item}"]


ITEM_TEXTS = (
    "products.permission.equipment_out_of_service",
    "products.not_an_item",
    "products.category_in_use",
    "products.maintenance_by_desk",
    "products.equipment.q.sites.help",
    "products.equipment.q.opening.help",
)


@pytest.mark.parametrize("key", ITEM_TEXTS)
def test_german_calls_an_item_a_gegenstand_as_the_pages_do(key: str) -> None:
    german = MESSAGES["de"][key]
    assert "Gerät" not in german and "Gegenst" in german, german


@pytest.mark.parametrize("language", ["en", "de"])
def test_maintenance_gone_says_no_engine_word(language: str) -> None:
    text = MESSAGES[language]["products.maintenance_gone"]
    assert not any(word in text for word in ("booking type", "Buchungsart", "Buchungstyp")), text
    assert ("taken out of service" if language == "en" else "außer Betrieb") in text


def test_there_is_no_such_item_in_german() -> None:
    assert MESSAGES["de"]["products.not_an_item"] == "Diesen Gegenstand gibt es nicht."
