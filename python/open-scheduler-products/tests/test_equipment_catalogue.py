"""Equipment's catalogue (M10 spec §6.1, §6.2): what an equipment admin may change and what they may not, the
categories, the opening hours, and the marks "qualification required"."""

import json
import struct
import uuid
import zlib
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import update

from open_scheduler.storage import Database
from open_scheduler.storage.models import BookingType
from open_scheduler_products.equipment.categories import PER_GROUP, PER_PERSON

from .equipment_helpers import API, EQUIPMENT, Shop, activate_equipment, codes
from .people_helpers import Place, place_at

MONDAY = "2027-03-15"
EARLY = [{"days": {"mon": [{"start": "05:00", "end": "07:00"}]}}]


OWN_HOURS = {"weeks": [{"days": {"mon": [{"start": "10:00", "end": "11:00"}]}}]}


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _png() -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    head = struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(b"\0\0")) + chunk(b"IEND", b"")


def _overview(shop: Shop, user: str = "ada") -> Any:
    return shop.call("GET", API, status=200, user=user)


def _category(shop: Shop, preset: str) -> Any:
    return next(c for c in _overview(shop)["categories"] if c["resource_type_id"] == shop.types[preset])


# --- items ------------------------------------------------------------------------------------------------------------


def test_an_equipment_admin_adds_edits_and_removes_an_item(shop: Shop) -> None:
    item = shop.item("Microscope", user="ada", fields={"location": "Lab 1"})
    shop.call("PATCH", f"/resources/{item}", {"name": "Microscope A"}, status=200, user="ada")
    shop.call("PATCH", f"/resources/{item}", {"resource_type_id": shop.types["loan"]}, status=200, user="ada")
    shop.call("DELETE", f"/resources/{item}", status=204, user="ada")


def test_an_equipment_admin_retires_an_item_that_was_booked(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    shop.book("room", room, f"{MONDAY}T09:00:00Z", f"{MONDAY}T10:00:00Z")
    refused = shop.call("DELETE", f"/resources/{room}", status=409, user="ada")
    assert refused["code"] == "resource.in_use"
    shop.call("PATCH", f"/resources/{room}", {"active_until": "2027-03-31"}, status=200, user="ada")


def test_the_organizations_permission_alone_is_enough(place: Place, shop: Shop) -> None:
    place.hooks.known.add("cat")
    place.grant("cat", "products.catalogue_manage")
    place.grant("cat", "workspace.view", workspace_id=shop.workspace)
    shop.item("Microscope", user="cat")


def test_naming_person_in_a_booking_type_gives_no_write_on_people(place: Place, shop: Shop) -> None:
    place.directory()
    person = place.person("Anna")
    kind = person["resource_type_id"] if "resource_type_id" in person else _person_type(place)
    named = {"resource_type_ids": [shop.types["room"], kind]}
    refused = shop.call("PATCH", f"/booking-types/{shop.booking_types['room']}", named, status=409, user="ada")
    assert refused["code"] == "products.equipment_no_people"
    shop.call("PATCH", f"/resources/{person['id']}", {"name": "Other"}, status=403, user="ada")
    shop.call("DELETE", f"/resources/{person['id']}", status=403, user="ada")
    shop.call("PATCH", f"/resource-types/{kind}", {"name": "Other"}, status=403, user="ada")
    shop.call("POST", "/resources", {"resource_type_id": kind, "name": "New"}, status=403, user="ada")


def _person_type(place: Place) -> str:
    found = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"]
    return str(found[0]["id"])


@pytest.mark.parametrize("user", ["ada", None])  # an equipment admin; the organization's owner too
def test_equipment_never_books_people(place: Place, shop: Shop, user: str | None) -> None:
    """Neither a booking type of Equipment nor its tree takes people (M10 spec §6.1): an equipment admin, who may
    edit both, can't point them at People, and book a person as an item."""
    place.directory()
    anna = place.person("Anna")
    who = {"user": user} if user else {}
    kind = _person_type(place)
    for type_id in (shop.booking_types["room"], shop.booking_types["instrument"]):
        named = {"resource_type_ids": [shop.types["room"], kind]}
        refused = shop.call("PATCH", f"/booking-types/{type_id}", named, status=409, **who)
        assert refused["code"] == "products.equipment_no_people"
    made = {"workspace_id": shop.workspace, "name": "People", "color": "#336699", "resource_type_ids": [kind]}
    assert shop.call("POST", "/booking-types", made, status=409, **who)["code"] == "products.equipment_no_people"
    refused = shop.call("POST", f"/workspaces/{shop.workspace}/nodes", {"resource_id": anna["id"]}, status=409, **who)
    assert refused["code"] == "products.equipment_no_people"
    assert shop.call("GET", f"/booking-types/{shop.booking_types['room']}", status=200)["resource_type_ids"] == [
        shop.types["room"]
    ]
    item = shop.item("Room 9", "room", user="ada")  # items still go in, and borrowers still book them
    shop.book("room", item, f"{MONDAY}T09:00:00Z", f"{MONDAY}T10:00:00Z", user="mia")
    room = uuid.UUID(shop.booking_types["room"])
    with place.session() as session, session.write() as s:  # one that names People from before the guard
        s.execute(
            update(BookingType).where(BookingType.id == room).values(resource_type_ids=[shop.types["room"], kind])
        )
    copied = shop.call("POST", f"/booking-types/{room}/copy", {"name": "Rooms 2"}, status=409, **who)
    assert copied["code"] == "products.equipment_no_people"


def test_an_item_cant_become_a_person_nor_somebodys_row(place: Place, shop: Shop) -> None:
    place.directory()
    item = shop.item("Microscope")
    path = f"/resources/{item}"
    shop.call("PATCH", path, {"resource_type_id": _person_type(place)}, status=403, user="ada")
    shop.call("PATCH", path, {"user_id": "mia"}, status=403, user="ada")
    body = {"resource_type_id": shop.types["room"], "name": "Room", "user_id": "mia"}
    shop.call("POST", "/resources", body, status=403, user="ada")
    shop.call("POST", f"{path}/anonymize", status=403, user="ada")
    shop.call("PATCH", path, {"user_id": "mia"}, status=200)  # a tenant admin may; from then on it's somebody's row
    shop.call("PATCH", path, {"name": "Mia"}, status=403, user="ada")
    shop.call("DELETE", path, status=403, user="ada")


@pytest.mark.parametrize("user", ["desk", "mia"])
def test_desk_staff_and_borrowers_cant_change_the_catalogue(shop: Shop, user: str) -> None:
    item = shop.item("Microscope")
    kind = shop.types["instrument"]
    hours: dict[str, Any] = {"weeks": EARLY}
    mark = {"qualification_required": True}
    writes: list[tuple[str, str, Any]] = [
        ("PATCH", f"/resources/{item}", {"name": "X"}),
        ("DELETE", f"/resources/{item}", None),
        ("PATCH", f"/resource-types/{kind}", {"name": "X"}),
        ("POST", f"/workspaces/{shop.workspace}/nodes", {"label": "X"}),
        ("POST", f"{API}/categories", {"name": "X", "preset": "loan"}),
        ("DELETE", f"{API}/categories/{kind}", None),
        ("PATCH", f"{API}/categories/{kind}", mark),
        ("PATCH", f"{API}/categories/{kind}", {"name": "X"}),
        ("POST", f"{API}/items", {"category_id": kind, "name": "X"}),
        ("PATCH", f"{API}/items/{item}", mark),
        ("PUT", f"{API}/hours", hours),
        ("PUT", f"{API}/categories/{kind}/hours", hours),
        ("DELETE", f"{API}/categories/{kind}/hours", None),
        ("PUT", f"{API}/items/{item}/hours", hours),
        ("DELETE", f"{API}/items/{item}/hours", None),
    ]
    for method, path, body in writes:
        shop.call(method, path, body, status=403, user=user)


def test_an_equipment_admin_imports_items_from_csv(place: Place, shop: Shop) -> None:
    place.directory()
    path = "/plugins/csv/resources/import"
    body = {"csv": "external_id,name,path\nm1,Microscope 1,Main site\n", "match": "external_id"}
    into = {"resource_type_id": shop.types["instrument"], "workspace_id": shop.workspace}
    answer = shop.call("POST", path, {**body, **into}, status=200, user="ada")
    assert answer["applied"] is True
    people = shop.call("POST", path, {**body, "resource_type_id": _person_type(place)}, status=200, user="ada")
    assert people["applied"] is False and people["rows"][0]["errors"]


def test_an_equipment_admin_uploads_a_picture(shop: Shop) -> None:
    def upload(user: str) -> Any:
        headers = {"Content-Type": "image/png", "X-User": user}
        return shop.place.client.post("/v1/files", content=_png(), headers=headers)

    assert upload("mia").status_code == 403
    made = upload("ada")
    assert made.status_code == 201, made.text
    shop.item("Microscope", user="ada", fields={"image": made.json()["id"]})


def test_a_category_is_edited_but_not_made_or_deleted_through_the_core(shop: Shop) -> None:
    path = f"/resource-types/{shop.types['loan']}"
    shop.call("PATCH", path, {"name": "Laptops"}, status=200, user="ada")
    shop.call("PATCH", path, {"external_id": "products.person"}, status=403, user="ada")
    shop.call("DELETE", path, status=403, user="ada")
    shop.call("POST", "/resource-types", {"name": "X"}, status=403, user="ada")
    kept = shop.call("DELETE", path, status=409)  # nor by a tenant admin: its booking type would be left behind
    assert kept["code"] == "products.category_kept"
    kept = shop.call("DELETE", f"/booking-types/{shop.booking_types['loan']}", status=409, user="ada")
    assert kept["code"] == "products.category_kept"


# --- categories -------------------------------------------------------------------------------------------------------


def test_the_overview_tells_the_categories_and_what_the_caller_may_do(shop: Shop) -> None:
    seen = _overview(shop, "mia")
    assert (seen["workspace_id"], seen["can"]) == (shop.workspace, [])
    assert {c["preset"]: c["booking_type_id"] for c in seen["categories"]} == shop.booking_types
    assert seen["maintenance_type_id"]
    assert "products.equipment_catalogue" in _overview(shop)["can"]


def test_a_category_is_added_and_removed(shop: Shop) -> None:
    made = shop.call("POST", f"{API}/categories", {"name": "Cameras", "preset": "loan"}, status=201, user="ada")
    kind = made["resource_type_id"]
    maintenance = f"/booking-types/{_overview(shop)['maintenance_type_id']}"
    assert kind in shop.call("GET", maintenance, status=200)["resource_type_ids"]
    body = {"resource_type_id": kind, "name": "Camera"}
    camera = shop.call("POST", "/resources", body, status=201, user="ada")["id"]
    refused = shop.call("DELETE", f"{API}/categories/{kind}", status=409, user="ada")
    assert refused["code"] == "products.category_in_use"
    shop.call("DELETE", f"/resources/{camera}", status=204, user="ada")
    shop.call("PUT", f"{API}/categories/{kind}/hours", {"weeks": EARLY}, status=200, user="ada")
    shop.call("DELETE", f"{API}/categories/{kind}", status=204, user="ada")
    shop.call("GET", f"/resource-types/{kind}", status=404)
    shop.call("GET", f"/booking-types/{made['booking_type_id']}", status=404)
    assert kind not in shop.call("GET", maintenance, status=200)["resource_type_ids"]
    hours = {"external_id": f"products.equipment_hours.{kind}"}
    assert shop.call("GET", "/calendars", status=200, params=hours)["items"] == []
    shop.call("DELETE", f"{API}/categories/{kind}", status=404, user="ada")


def test_a_category_whose_items_moved_away_stays_while_bookings_use_it(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    shop.book("room", room, f"{MONDAY}T09:00:00Z", f"{MONDAY}T10:00:00Z")
    shop.call("PATCH", f"/resources/{room}", {"resource_type_id": shop.types["loan"]}, status=200, user="ada")
    refused = shop.call("DELETE", f"{API}/categories/{shop.types['room']}", status=409, user="ada")
    assert refused["code"] == "products.category_in_use"
    assert _category(shop, "room")["booking_type_id"] == shop.booking_types["room"]


def test_without_equipment_the_routes_say_so(place: Place) -> None:
    for method, path in (("GET", API), ("GET", f"{API}/hours")):
        assert place.call(method, path, status=409)["code"] == "products.equipment_not_active"


# --- opening hours ----------------------------------------------------------------------------------------------------


def test_the_opening_hours_are_read_and_changed(shop: Shop) -> None:
    assert shop.call("GET", f"{API}/hours", status=200, user="mia")["weeks"][0]["days"]["mon"][0]["start"] == "08:00"
    shop.call("PUT", f"{API}/hours", {"weeks": EARLY}, status=200, user="ada")
    room = shop.item("Room 1", "room")
    shop.book("room", room, f"{MONDAY}T04:30:00Z", f"{MONDAY}T05:30:00Z")  # 05:30 to 06:30 in Berlin
    shop.call("PUT", f"{API}/hours", {"weeks": []}, status=422, user="ada")  # never open would be a mistake


def test_an_items_own_hours_replace_the_categorys_and_go_again(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    early, late = (f"{MONDAY}T04:30:00Z", f"{MONDAY}T05:30:00Z"), (f"{MONDAY}T09:00:00Z", f"{MONDAY}T10:00:00Z")
    midday = [{"days": {"mon": [{"start": "09:00", "end": "12:00"}]}}]
    shop.call("PUT", f"{API}/categories/{shop.types['room']}/hours", {"weeks": midday}, status=200, user="ada")
    assert _category(shop, "room")["own_hours"] is True
    own = shop.call("PUT", f"{API}/items/{room}/hours", {"weeks": EARLY}, status=200, user="ada")
    assert shop.call("GET", f"/resources/{room}", status=200)["calendar_id"] == own["calendar_id"]
    shop.book("room", room, *late, status=422)
    shop.book("room", room, *early)
    shop.call("PUT", f"{API}/items/{room}/hours", {"weeks": midday}, status=200, user="ada")
    shop.book("room", room, *late)
    shop.call("DELETE", f"{API}/items/{room}/hours", status=204, user="ada")
    shop.call("DELETE", f"{API}/items/{room}/hours", status=204, user="ada")  # none left: nothing to do
    assert shop.call("GET", f"/resources/{room}", status=200)["calendar_id"] is None
    shop.call("GET", f"/calendars/{own['calendar_id']}", status=404)
    shop.call("DELETE", f"{API}/categories/{shop.types['room']}/hours", status=204, user="ada")
    assert _category(shop, "room")["own_hours"] is False


def test_own_hours_keep_the_public_holidays(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    friday = [{"days": {"fri": [{"start": "05:00", "end": "07:00"}]}}]
    shop.call("PUT", f"{API}/items/{room}/hours", {"weeks": friday}, status=200, user="ada")
    refused = shop.book("room", room, "2027-03-26T04:30:00Z", "2027-03-26T05:30:00Z", status=422)  # Good Friday
    assert codes(refused) == ["booking.outside_working_time"]


# --- marks ------------------------------------------------------------------------------------------------------------


def test_marking_an_item_and_a_category(shop: Shop) -> None:
    item, kind = shop.item("Microscope"), shop.types["instrument"]
    mark = {"qualification_required": True}
    shop.call("PATCH", f"{API}/items/{item}", mark, status=200, user="ada")
    shop.call("PATCH", f"{API}/items/{item}", mark, status=200, user="ada")
    shop.call("PATCH", f"{API}/categories/{kind}", mark, status=200, user="ada")
    assert _overview(shop, "mia")["required_items"] == [item]
    assert _category(shop, "instrument")["qualification_required"] is True
    off = {"qualification_required": False}
    shop.call("PATCH", f"{API}/items/{item}", off, status=200, user="ada")
    shop.call("PATCH", f"{API}/categories/{kind}", off, status=200, user="ada")
    assert _overview(shop)["required_items"] == []


def test_marking_restores_a_removed_rule(shop: Shop) -> None:
    item = shop.item("Microscope")
    path = f"/booking-types/{shop.booking_types['instrument']}"
    kept = [r for r in shop.call("GET", path, status=200)["rules"] if r.get("name") != "products.qualified"]
    shop.call("PATCH", path, {"rules": kept}, status=200, user="ada")
    shop.call("PATCH", f"{API}/items/{item}", {"qualification_required": True}, status=200, user="ada")
    rules = shop.call("GET", path, status=200)["rules"]
    assert [r["kind"] for r in rules] == [*(r["kind"] for r in kept), "plugin"]


def test_only_items_of_a_category_are_marked_or_given_hours(place: Place, shop: Shop) -> None:
    place.directory()
    anna = place.person("Anna")["id"]
    for method, path, body in (
        ("PATCH", f"items/{anna}", {"qualification_required": True}),
        ("PUT", f"items/{anna}/hours", {"weeks": EARLY}),
        ("PATCH", f"categories/{_person_type(place)}", {"qualification_required": True}),
    ):
        shop.call(method, f"{API}/{path}", body, status=404, user="ada")


def test_deleting_an_item_in_advanced_removes_its_rows(shop: Shop) -> None:
    item = shop.item("Microscope")
    shop.call("PATCH", f"{API}/items/{item}", {"qualification_required": True}, status=200, user="ada")
    own = shop.call("PUT", f"{API}/items/{item}/hours", {"weeks": EARLY}, status=200, user="ada")
    shop.call("DELETE", f"/resources/{item}", status=204)
    shop.place.run_jobs()
    assert _overview(shop)["required_items"] == []
    shop.call("GET", f"/calendars/{own['calendar_id']}", status=404)


def test_deleting_an_item_whose_hours_another_uses_still_removes_its_rows(shop: Shop) -> None:
    gone, other = shop.item("Laser", "loan"), shop.item("Beamer", "loan")
    shop.call("PATCH", f"{API}/items/{gone}", {"qualification_required": True}, status=200, user="ada")
    hours = shop.call("PUT", f"{API}/items/{gone}/hours", OWN_HOURS, status=200, user="ada")["calendar_id"]
    shop.call("PATCH", f"/resources/{other}", {"calendar_id": hours}, status=200)  # by a tenant admin
    shop.call("DELETE", f"/resources/{gone}", status=204, user="ada")
    ran = shop.place.scheduler.run_due_jobs()
    assert (ran.retried, ran.failed) == (0, 0)
    assert shop.call("GET", API, status=200)["required_items"] == []
    assert shop.call("GET", f"/resources/{other}", status=200)["calendar_id"] == hours  # kept: it's in use


def test_somebodys_row_in_a_category_isnt_an_item(place: Place, shop: Shop) -> None:
    place.hooks.known.add("max")
    linked = shop.item("Max", "loan")  # linked once in the tree, which doesn't take a linked row (L1)
    shop.call("PATCH", f"/resources/{linked}", {"user_id": "max"}, status=200)  # by a tenant admin
    shop.call("PATCH", f"{API}/items/{linked}", {"qualification_required": True}, status=404, user="ada")
    shop.call("PUT", f"{API}/items/{linked}/hours", OWN_HOURS, status=404, user="ada")
    shop.call("POST", f"{API}/items/{linked}/out-of-service", {}, status=404, user="desk")


def test_an_item_sent_with_no_account_is_added(shop: Shop) -> None:
    body = {"resource_type_id": shop.types["loan"], "name": "Beamer", "user_id": None}
    shop.call("POST", "/resources", body, status=201, user="ada")
    shop.call("POST", "/resources", {**body, "user_id": "max"}, status=403, user="ada")


def test_removing_the_product_ends_the_widening(place: Place, shop: Shop) -> None:
    item = shop.item("Microscope")
    with place.session() as session:
        session.products.remove(EQUIPMENT)
    shop.call("PATCH", f"/resources/{item}", {"name": "X"}, status=403, user="ada")


# --- D3: categories by name, renaming ---------------------------------------------------------------------------------


def _add(shop: Shop, name: str, preset: str = "loan", *, status: int = 201) -> Any:
    return shop.call("POST", f"{API}/categories", {"name": name, "preset": preset}, status=status, user="ada")


def test_categories_come_by_name_in_the_overview_and_in_find(shop: Shop) -> None:
    microscopes = _add(shop, "Mikroskope", "instrument")
    beamers = _add(shop, "beamer")
    assert microscopes["name"] == "Mikroskope"
    listed = [c["name"] for c in _overview(shop, "mia")["categories"]]
    assert listed == ["beamer", "Instruments", "Loan items", "Meeting rooms", "Mikroskope"]
    for kind, name in ((microscopes, "Scope"), (beamers, "Beamer 1")):
        body = {"resource_type_id": kind["resource_type_id"], "name": name}
        made = shop.call("POST", "/resources", body, status=201, user="ada")["id"]
        shop.call("POST", f"/workspaces/{shop.workspace}/nodes", {"resource_id": made}, status=201, user="ada")
    when = {"start": "2027-04-12T09:00:00Z", "end": "2027-04-12T10:00:00Z"}
    found = shop.call("GET", f"{API}/find", status=200, user="mia", params=when)["items"]
    assert [i["name"] for i in found] == ["Beamer 1", "Scope"]


def test_categories_and_items_come_in_alphabetical_order_with_umlauts_among_their_letters(shop: Shop) -> None:
    for name in ("Zangen", "Öfen", "äxte", "Oszilloskope"):
        _add(shop, name)
    listed = [c["name"] for c in _overview(shop, "mia")["categories"]]
    assert listed == ["äxte", "Instruments", "Loan items", "Meeting rooms", "Öfen", "Oszilloskope", "Zangen"]
    for name in ("Zange", "Ölpumpe", "abzug", "Ofen"):
        shop.item(name, "loan", user="ada")
    when = {"start": "2027-04-12T09:00:00Z", "end": "2027-04-12T10:00:00Z", "category": shop.types["loan"]}
    found = shop.call("GET", f"{API}/find", status=200, user="mia", params=when)["items"]
    assert [i["name"] for i in found] == ["abzug", "Ofen", "Ölpumpe", "Zange"]


def test_a_category_is_renamed_with_its_booking_type_and_hours(shop: Shop) -> None:
    kind = shop.types["room"]
    shop.call("PUT", f"{API}/categories/{kind}/hours", OWN_HOURS, status=200, user="ada")
    body = {"name": "  Rooms ", "qualification_required": True}
    renamed = shop.call("PATCH", f"{API}/categories/{kind}", body, status=200, user="ada")  # not a tenant admin
    assert (renamed["name"], renamed["qualification_required"], renamed["own_hours"]) == ("Rooms", True, True)
    assert renamed["resource_type_id"] == kind and renamed["booking_type_id"] == shop.booking_types["room"]
    assert shop.call("GET", f"/resource-types/{kind}", status=200)["name"] == "Rooms"
    assert shop.call("GET", f"/booking-types/{shop.booking_types['room']}", status=200)["name"] == "Rooms"
    own = shop.call("GET", "/calendars", status=200, params={"external_id": f"products.equipment_hours.{kind}"})
    assert [c["name"] for c in own["items"]] == ["Rooms"]
    again = shop.call("PATCH", f"{API}/categories/{kind}", {"name": "rooms"}, status=200, user="ada")  # its own name
    assert (again["name"], again["qualification_required"]) == ("rooms", True)
    assert _category(shop, "loan")["name"] == "Loan items"


def test_a_refused_rename_changes_neither_type(place: Place, shop: Shop) -> None:
    kind, booked = shop.types["loan"], shop.booking_types["loan"]
    for name in ("", "   ", "x" * 201):
        answer = shop.call("PATCH", f"{API}/categories/{kind}", {"name": name}, status=422, user="ada")
        assert codes(answer) == ["value.invalid"]
    shop.call("PATCH", f"{API}/categories/{kind}", {"name": "X", "preset": "room"}, status=422, user="ada")
    taken = shop.call("PATCH", f"{API}/categories/{kind}", {"name": " meeting ROOMS"}, status=409, user="ada")
    assert taken["code"] == "products.category_name_taken"
    # the organization's permission alone renames no booking type of Equipment's workspace
    place.hooks.known.add("cat")
    place.grant("cat", "products.catalogue_manage")
    place.grant("cat", "workspace.view", workspace_id=shop.workspace)
    shop.call("PATCH", f"{API}/categories/{kind}", {"name": "Cameras"}, status=403, user="cat")
    assert shop.call("GET", f"/resource-types/{kind}", status=200)["name"] == "Loan items"
    assert shop.call("GET", f"/booking-types/{booked}", status=200)["name"] == "Loan items"


def test_a_new_category_needs_a_name_of_its_own(shop: Shop) -> None:
    assert _add(shop, " INSTRUMENTS ", status=409)["code"] == "products.category_name_taken"
    assert _add(shop, "Instruments 2")["name"] == "Instruments 2"


def test_a_category_cant_take_another_types_name(place: Place, shop: Shop) -> None:
    place.directory()
    person = shop.call("GET", f"/resource-types/{_person_type(place)}", status=200)["name"]
    maintenance = shop.call("GET", f"/booking-types/{_overview(shop)['maintenance_type_id']}", status=200)["name"]
    shop.call("POST", "/resource-types", {"name": "Vehicles"}, status=201)
    kind, booked = shop.types["loan"], shop.booking_types["loan"]
    for name in (f" {person.upper()} ", maintenance.lower(), "VEHICLES"):
        taken = shop.call("PATCH", f"{API}/categories/{kind}", {"name": name}, status=409, user="ada")
        assert taken["code"] == "products.category_name_taken", name
        assert _add(shop, name, status=409)["code"] == "products.category_name_taken", name
    elsewhere = shop.call("POST", "/workspaces", {"name": "Elsewhere"}, status=201)["id"]
    shop.call("POST", "/booking-types", {"workspace_id": elsewhere, "name": "Holidays"}, status=201)
    assert _add(shop, "Holidays")["name"] == "Holidays"  # another workspace's booking type
    # the category's own names stay its own, its booking type's too
    shop.call("PATCH", f"/booking-types/{booked}", {"name": "Lending"}, status=200)
    assert shop.call("PATCH", f"{API}/categories/{kind}", {"name": "lending"}, status=200, user="ada")["name"]
    shop.call("PATCH", f"{API}/categories/{shop.types['room']}", {"name": "LENDING"}, status=409, user="ada")
    assert _add(shop, " Lending ", status=409)["code"] == "products.category_name_taken"


# --- D3: a category's fields that stay --------------------------------------------------------------------------------


@pytest.mark.parametrize("user", ["ada", None])
def test_a_categorys_picture_and_responsible_stay(shop: Shop, user: str | None) -> None:
    who = {"user": user} if user else {}
    path = f"/resource-types/{shop.types['instrument']}"
    defs = shop.call("GET", path, status=200)["field_defs"]
    for key in ("image", "responsible"):
        left = [d for d in defs if d["key"] != key]
        refused = shop.call("PATCH", path, {"field_defs": left}, status=409, **who)
        assert (refused["code"], refused["params"]) == ("products.field_kept", {"key": key})
        other = [{**d, "type": "text"} if d["key"] == key else d for d in defs]
        other = [{k: v for k, v in d.items() if k != "description"} for d in other]
        assert shop.call("PATCH", path, {"field_defs": other}, status=409, **who)["code"] == "products.field_kept"
    fewer = [d for d in defs if d["key"] != "serial_number"]
    more = [*fewer, {"key": "colour", "label": "Colour", "type": "text"}]
    assert [d["key"] for d in shop.call("PATCH", path, {"field_defs": more}, status=200, **who)["field_defs"]] == [
        "image",
        "location",
        "responsible",
        "colour",
    ]


# --- D3: deleting a category's limits ---------------------------------------------------------------------------------


def test_deleting_a_category_deletes_the_quotas_only_it_counts(shop: Shop) -> None:
    made = _add(shop, "Cameras")
    booked = made["booking_type_id"]
    quota = {"workspace_id": shop.workspace, "unit": "working_hours", "per": "user", "period": "week"}
    alone = shop.call("POST", "/quotas", {**quota, "name": "Cameras", "booking_type_ids": [booked]}, status=201)
    both = [booked, shop.booking_types["loan"]]
    shared = shop.call("POST", "/quotas", {**quota, "name": "Both", "booking_type_ids": both}, status=201)
    shop.call("DELETE", f"{API}/categories/{made['resource_type_id']}", status=204, user="ada")
    shop.call("GET", f"/quotas/{alone['id']}", status=404)
    shop.call("GET", f"/quotas/{shared['id']}", status=200)


def test_a_limit_shared_with_other_categories_counts_them_alone_once_one_is_deleted(shop: Shop) -> None:
    cameras, beamers = _add(shop, "Cameras"), _add(shop, "Beamers")
    quota = {"workspace_id": shop.workspace, "unit": "hours", "per": "user", "period": "week", "allowance": 10}
    loan = shop.booking_types["loan"]
    kinds = [cameras["booking_type_id"], loan, beamers["booking_type_id"]]
    shared = shop.call("POST", "/quotas", {**quota, "name": "Lending", "booking_type_ids": kinds}, status=201)
    pair = [cameras["booking_type_id"], beamers["booking_type_id"]]
    both = shop.call("POST", "/quotas", {**quota, "name": "Pair", "booking_type_ids": pair}, status=201)
    shop.call("DELETE", f"{API}/categories/{cameras['resource_type_id']}", status=204, user="ada")
    assert shop.call("GET", f"/quotas/{shared['id']}", status=200)["booking_type_ids"] == [loan, pair[1]]
    assert shop.call("GET", f"/quotas/{both['id']}", status=200)["booking_type_ids"] == [pair[1]]
    shop.call("DELETE", f"{API}/categories/{beamers['resource_type_id']}", status=204, user="ada")
    assert shop.call("GET", f"/quotas/{shared['id']}", status=200)["booking_type_ids"] == [loan]
    shop.call("GET", f"/quotas/{both['id']}", status=404)  # it counted nothing else


def test_a_shared_limit_named_after_a_deleted_category_takes_a_remaining_ones_name(shop: Shop) -> None:
    """A limit that counts other categories too keeps counting them once one is deleted; when it was named after the
    deleted one, it is named after the first remaining category it counts, in the same pattern."""
    category = _add(shop, "Cameras")
    cameras = category["booking_type_id"]
    quota = {"workspace_id": shop.workspace, "unit": "bookings", "per": "user", "period": "none", "allowance": 2}
    room, loan = shop.booking_types["room"], shop.booking_types["loan"]
    made = [
        shop.call("POST", "/quotas", {**quota, "name": name, "booking_type_ids": ids}, status=201)["id"]
        for name, ids in (
            ("Cameras per person", [cameras, room]),
            ("cameras  pro Person", [cameras, room]),
            ("Cameras", [cameras, loan, room]),
            ("Lending", [cameras, room]),  # an admin's own name
        )
    ]
    shop.call("DELETE", f"{API}/categories/{category['resource_type_id']}", status=204, user="ada")
    found = [shop.call("GET", f"/quotas/{id}", status=200) for id in made]
    assert [q["name"] for q in found] == [
        "Meeting rooms per person",
        "Meeting rooms pro Person",
        "Loan items",
        "Lending",
    ]
    assert [q["booking_type_ids"] for q in found] == [[room], [room], [loan, room], [room]]


def test_a_limit_named_after_its_category_follows_a_rename(shop: Shop) -> None:
    kind, booked = shop.types["loan"], shop.booking_types["loan"]
    quota = {"workspace_id": shop.workspace, "unit": "hours", "per": "user", "period": "week", "allowance": 10}
    both = [booked, shop.booking_types["instrument"]]
    made = {
        name: shop.call("POST", "/quotas", {**quota, "name": name, "booking_type_ids": ids}, status=201)["id"]
        for name, ids in (
            ("Loan items per person", [booked]),  # Settings' name for a category's limit, in English
            ("Loan items pro Person", [booked]),  # and in German
            ("Loan items", [booked]),
            ("Loan items per person ", both),  # spaces aside, the same name
            ("Lending hours", [booked]),  # an admin's own name
            ("Instruments per person", [shop.booking_types["instrument"]]),  # another category's
        )
    }
    shop.call("PATCH", f"{API}/categories/{kind}", {"name": "Laptops"}, status=200, user="ada")
    names = [shop.call("GET", f"/quotas/{id}", status=200)["name"] for id in made.values()]
    assert names == [
        "Laptops per person",
        "Laptops pro Person",
        "Laptops",
        "Laptops per person",
        "Lending hours",
        "Instruments per person",
    ]
    long = "L" * 200
    shop.call("PATCH", f"{API}/categories/{kind}", {"name": long}, status=200, user="ada")
    assert shop.call("GET", f"/quotas/{made['Loan items per person']}", status=200)["name"] == long


def test_a_limit_per_group_goes_with_its_category(shop: Shop) -> None:
    """Settings' limit per group is named after its category as the one per person is: it follows a rename in either
    language, keeping its groups, and is deleted with the category."""
    category = _add(shop, "Cameras")
    cameras, room = category["booking_type_id"], shop.booking_types["room"]
    quota = {
        "workspace_id": shop.workspace,
        "unit": "hours",
        "per": "group",
        "group_ids": ["lab-a", "lab-b"],
        "period": "week",
        "allowance": 40,
    }
    own, german, shared = (
        shop.call("POST", "/quotas", {**quota, "name": name, "booking_type_ids": ids}, status=201)["id"]
        for name, ids in (
            ("Cameras per group", [cameras]),
            ("Cameras pro Gruppe", [cameras]),
            ("cameras per group", [cameras, room]),
        )
    )
    path = f"{API}/categories/{category['resource_type_id']}"
    shop.call("PATCH", path, {"name": "Lenses"}, status=200, user="ada")
    found = [shop.call("GET", f"/quotas/{id}", status=200) for id in (own, german, shared)]
    assert [q["name"] for q in found] == ["Lenses per group", "Lenses pro Gruppe", "Lenses per group"]
    assert [q["group_ids"] for q in found] == [["lab-a", "lab-b"]] * 3
    shop.call("DELETE", path, status=204, user="ada")
    for id in (own, german):
        shop.call("GET", f"/quotas/{id}", status=404)
    left = shop.call("GET", f"/quotas/{shared}", status=200)
    assert (left["name"], left["booking_type_ids"], left["group_ids"]) == (
        "Meeting rooms per group",
        [room],
        ["lab-a", "lab-b"],
    )


@pytest.mark.parametrize(("patterns", "key"), [(PER_PERSON, "perPersonName"), (PER_GROUP, "perGroupName")])
def test_the_limits_name_is_the_one_settings_gives_it(patterns: Mapping[str, str], key: str) -> None:
    """The server's patterns for a category's limits are the web's (`app.equipment.settings.perPersonName`, …)."""
    root = Path(__file__).resolve().parents[3] / "js" / "app-web" / "src" / "i18n"
    if not root.is_dir():
        pytest.skip("the web app's texts aren't beside this package")
    for language, pattern in patterns.items():
        texts = json.loads((root / f"{language}.json").read_text(encoding="utf-8"))
        assert texts[f"app.equipment.settings.{key}"] == pattern, language


# --- D3: an item in one write -----------------------------------------------------------------------------------------


ITEMS = f"{API}/items"


def _site(shop: Shop, label: str = "Lab B") -> str:
    return str(shop.call("POST", f"/workspaces/{shop.workspace}/nodes", {"label": label}, status=201)["id"])


def _named(shop: Shop, name: str) -> list[Any]:
    return shop.call("GET", "/resources", status=200, params={"q": name})["items"]


def test_an_item_is_made_with_its_place_in_one_write(shop: Shop) -> None:
    site = _site(shop)
    body = {
        "category_id": shop.types["instrument"],
        "name": "Microscope",
        "capacity": 2,
        "fields": {"serial_number": "S-1"},
        "description": "Upstairs",
        "parent_id": site,
    }
    made = shop.call("POST", ITEMS, body, status=201, user="ada")
    assert (made["name"], made["capacity"], made["fields"]["serial_number"], made["description"]) == (
        "Microscope",
        2,
        "S-1",
        "Upstairs",
    )
    assert made["resource_type_id"] == shop.types["instrument"]
    assert len(made["external_id"]) == 13 and made["external_id"].startswith("eq-")
    assert int(made["external_id"][3:], 16) >= 0 and made["external_id"] == made["external_id"].lower()
    nodes = shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200)
    placed = [n for n in (nodes["items"] if isinstance(nodes, dict) else nodes) if n["resource_id"] == made["id"]]
    assert [n["parent_id"] for n in placed] == [site]
    assert made["id"] not in _overview(shop)["required_items"]
    top = {"category_id": shop.types["room"], "name": "Room 9", "parent_id": None, "qualification_required": True}
    room = shop.call("POST", ITEMS, top, status=201, user="ada")
    assert room["capacity"] == 1 and room["external_id"] != made["external_id"]
    assert _overview(shop)["required_items"] == [room["id"]]


def test_an_item_goes_under_a_group_not_under_an_item(shop: Shop) -> None:
    other = shop.item("Microscope")
    nodes = shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200)
    node = next(n["id"] for n in (nodes["items"] if isinstance(nodes, dict) else nodes) if n["resource_id"] == other)
    body = {"category_id": shop.types["instrument"], "name": "Lens", "parent_id": node}
    refused = shop.call("POST", ITEMS, body, status=422, user="ada")
    assert [(e["code"], e["path"], e["params"].get("reason")) for e in refused["errors"]] == [
        ("value.invalid", ["parent_id"], "not_a_group")
    ]
    assert _named(shop, "Lens") == []


def test_an_items_external_id_is_kept_and_must_be_free(shop: Shop) -> None:
    body = {"category_id": shop.types["loan"], "name": "Camera", "external_id": "cam-1"}
    assert shop.call("POST", ITEMS, body, status=201, user="ada")["external_id"] == "cam-1"
    taken = shop.call("POST", ITEMS, {**body, "name": "Camera 2"}, status=409, user="ada")
    assert taken["code"] == "external_id.taken"
    assert _named(shop, "Camera 2") == []


def test_an_item_that_cant_be_made_leaves_nothing(place: Place, shop: Shop) -> None:
    other = shop.call("POST", "/workspaces", {"name": "Elsewhere"}, status=201)["id"]
    away = shop.call("POST", f"/workspaces/{other}/nodes", {"label": "There"}, status=201)["id"]
    body = {"category_id": shop.types["loan"], "name": "Camera", "parent_id": away}
    refused = shop.call("POST", ITEMS, body, status=422, user="ada")
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("reference.not_found", ["parent_id"])]
    unknown = "00000000-0000-7000-8000-000000000000"
    shop.call("POST", ITEMS, {**body, "parent_id": unknown}, status=422, user="ada")
    refused = shop.call("POST", ITEMS, {**body, "parent_id": None, "fields": {"colour": "red"}}, status=422, user="ada")
    assert codes(refused) == ["field.unknown"]
    assert _named(shop, "Camera") == []
    place.directory()
    for category in (_person_type(place), unknown):
        answer = shop.call("POST", ITEMS, {**body, "category_id": category}, status=404, user="ada")
        assert answer["code"] == "products.not_a_category"
    shop.call("POST", ITEMS, {**body, "parent_id": None, "user_id": "mia"}, status=422, user="ada")
    for user in ("desk", "mia"):
        shop.call("POST", ITEMS, {**body, "parent_id": None}, status=403, user=user)
    assert _named(shop, "Camera") == []


# --- D3: opening hours with holidays and closed days ------------------------------------------------------------------


CLOSED = [{"start_date": "2027-03-15", "end_date": "2027-03-15", "name": "Inventory"}]
REGIONS = [{"country": "DE", "subdivision": "BY"}]


def test_the_hours_save_their_holidays_and_closed_days(shop: Shop) -> None:
    read = shop.call("GET", f"{API}/hours", status=200, user="mia")
    assert read["holidays"][0]["country"] == "DE" and read["exceptions"] == []
    body = {"weeks": read["weeks"], "holidays": REGIONS, "exceptions": CLOSED}
    saved = shop.call("PUT", f"{API}/hours", body, status=200, user="ada")
    assert (saved["holidays"][0]["subdivision"], saved["exceptions"][0]["name"]) == ("BY", "Inventory")
    kept = shop.call("PUT", f"{API}/hours", {"weeks": EARLY, "exceptions": None}, status=200, user="ada")
    assert (kept["weeks"][0]["days"]["mon"][0]["start"], kept["exceptions"], kept["holidays"]) == (
        "05:00",
        saved["exceptions"],
        saved["holidays"],
    )
    cleared = shop.call(
        "PUT", f"{API}/hours", {"weeks": EARLY, "holidays": [], "exceptions": []}, status=200, user="ada"
    )
    assert (cleared["holidays"], cleared["exceptions"]) == ([], [])
    assert shop.call("GET", f"{API}/hours", status=200)["holidays"] == []
    bad = {"weeks": EARLY, "exceptions": [{"start_date": "2027-03-16", "end_date": "2027-03-15"}]}
    shop.call("PUT", f"{API}/hours", bad, status=422, user="ada")


def test_a_closed_day_closes_an_item_with_hours_of_its_own(shop: Shop) -> None:
    room = shop.item("Room 1", "room")
    shop.call("PUT", f"{API}/items/{room}/hours", {"weeks": EARLY}, status=200, user="ada")
    weeks = shop.call("GET", f"{API}/hours", status=200)["weeks"]
    shop.call("PUT", f"{API}/hours", {"weeks": weeks, "exceptions": CLOSED}, status=200, user="ada")
    refused = shop.book("room", room, f"{MONDAY}T04:30:00Z", f"{MONDAY}T05:30:00Z", status=422)
    assert codes(refused) == ["booking.outside_working_time"]
    shop.book("room", room, "2027-03-22T04:30:00Z", "2027-03-22T05:30:00Z")  # a Monday that is open


def test_a_category_or_item_says_which_hours_it_follows(shop: Shop) -> None:
    product = shop.call("GET", f"{API}/hours", status=200)
    kind, room = shop.types["room"], shop.item("Room 1", "room")

    def hours(path: str) -> tuple[bool, str, Any]:
        found = shop.call("GET", f"{API}/{path}/hours", status=200, user="ada")
        return found["own"], found["calendar_id"], found["weeks"]

    follows = (False, product["calendar_id"], product["weeks"])
    assert hours(f"categories/{kind}") == follows
    assert hours(f"items/{room}") == follows
    category = shop.call("PUT", f"{API}/categories/{kind}/hours", OWN_HOURS, status=200, user="ada")
    assert hours(f"categories/{kind}") == (True, category["calendar_id"], category["weeks"])
    assert hours(f"items/{room}") == (False, category["calendar_id"], category["weeks"])
    item = shop.call("PUT", f"{API}/items/{room}/hours", {"weeks": EARLY}, status=200, user="ada")
    assert hours(f"items/{room}") == (True, item["calendar_id"], item["weeks"])
    assert item["weeks"][0]["days"] == EARLY[0]["days"]
    # a calendar without weeks of its own follows its parent's (Advanced may leave it so)
    shop.call("PATCH", f"/calendars/{item['calendar_id']}", {"weeks": []}, status=200)
    assert hours(f"items/{room}") == (True, item["calendar_id"], product["weeks"])
    for user in ("desk", "mia"):
        shop.call("GET", f"{API}/categories/{kind}/hours", status=403, user=user)
        shop.call("GET", f"{API}/items/{room}/hours", status=403, user=user)
    shop.call("GET", f"{API}/categories/{shop.booking_types['room']}/hours", status=404, user="ada")
    shop.call("GET", f"{API}/items/{kind}/hours", status=404, user="ada")
