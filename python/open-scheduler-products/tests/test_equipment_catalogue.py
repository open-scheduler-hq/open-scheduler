"""Equipment's catalogue (M10 spec §6.1, §6.2): what an equipment admin may change and what they may not, the
categories, the opening hours, and the marks "qualification required"."""

import struct
import zlib
from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.storage import Database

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
    shop.call("PATCH", f"/booking-types/{shop.booking_types['room']}", named, status=200, user="ada")
    shop.call("PATCH", f"/resources/{person['id']}", {"name": "Other"}, status=403, user="ada")
    shop.call("DELETE", f"/resources/{person['id']}", status=403, user="ada")
    shop.call("PATCH", f"/resource-types/{kind}", {"name": "Other"}, status=403, user="ada")
    shop.call("POST", "/resources", {"resource_type_id": kind, "name": "New"}, status=403, user="ada")


def _person_type(place: Place) -> str:
    found = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"]
    return str(found[0]["id"])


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
    linked = shop.item("Max", "loan", user_id="max")  # by a tenant admin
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
