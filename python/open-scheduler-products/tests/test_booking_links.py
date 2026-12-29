"""Booking links (M10 spec §6.5): an Equipment admin makes them, and people without an account book through them."""

import csv
import io
import json
import sqlite3
from collections.abc import Callable, Collection, Iterator
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import pytest
from sqlalchemy import func, select, update

from open_scheduler.hooks import VisitorEmail, is_guest
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, Event, Job
from open_scheduler_products.equipment.visitors.codes import LinkGone, opened_link
from open_scheduler_products.equipment.visitors.visits import AskIn, ask
from open_scheduler_products.models import BookingLinkRow, LinkCodeRow, VisitRow

from .equipment_helpers import API, EQUIPMENT, activate_equipment, codes
from .people_helpers import place_at
from .visitor_helpers import ELEVEN, NOON, SITE, TEN, Front, code_of, front_at, png

VERA = ("Vera Visitor", "vera@visitor.example")


@pytest.fixture
def front(db: Database) -> Iterator[Front]:
    with front_at(db) as made:
        yield made


@pytest.fixture
def room(front: Front) -> str:
    return front.shop.item("Blue room", "room", description="Beamer and whiteboard")


def rows(front: Front, model: Any) -> int:
    with front.shop.place.scheduler.db.engine.connect() as connection:
        return connection.scalar(select(func.count()).select_from(model)) or 0


# --- the admin's links ------------------------------------------------------------------------------------------------


def test_an_equipment_admin_makes_a_link_and_reads_its_address_again(front: Front, room: str) -> None:
    made = front.link(room, max_minutes=120)
    assert made["url"].startswith(f"{SITE}book#link=") and len(code_of(made["url"])) == 22
    assert (made["name"], made["needs_approval"], made["category_needs_approval"]) == ("Blue room", True, False)
    listed = front.shop.call("GET", f"{API}/links", status=200, user="ada")
    assert (listed["offered"], listed["email_ready"], listed["items"]) == (True, True, [made])


@pytest.mark.parametrize(("locale", "called"), [("en", "Visitor"), ("de", "Gast")])
def test_the_bookings_file_says_visitor_for_someone_without_an_account(
    front: Front, room: str, locale: str, called: str
) -> None:
    """As the timeline does: neither an id where a name belongs, nor the name they typed, which is the desk's to see."""
    front.confirmed(front.code(room), room)
    [booking] = front.bookings()
    period = {"from": "2027-03-14T00:00:00Z", "to": "2027-03-28T00:00:00Z"}
    params = {"workspace_id": booking["workspace_id"], "locale": locale, "headers": "keys", **period}
    client = front.shop.place.client
    answer = client.get("/v1/plugins/csv/bookings", params=params, headers={"X-User": "ada", "X-Tenant": "acme"})
    assert answer.status_code == 200, answer.text
    [row] = csv.DictReader(io.StringIO(answer.text.lstrip("\ufeff")))
    assert (row["booked_for"], row["booked_for_id"]) == (called, booking["booked_for"])
    assert "Vera" not in answer.text


def test_the_links_are_listed_by_name_an_accent_beside_its_letter(front: Front) -> None:
    for name in ("Zuse", "Örsted", "Ohm"):
        front.link(front.shop.item(name, "room"))
    listed = front.shop.call("GET", f"{API}/links", status=200, user="ada")
    assert [link["name"] for link in listed["items"]] == ["Ohm", "Örsted", "Zuse"]


def test_only_equipment_admins_make_and_see_links(front: Front, room: str) -> None:
    made = front.link(room)
    for user in ("mia", "desk"):
        front.link(room, status=403, user=user)
        for method, path, body in (
            ("GET", "/links", None),
            ("PATCH", f"/links/{made['id']}", {"active": False}),
            ("POST", f"/links/{made['id']}/new-address", None),
            ("DELETE", f"/links/{made['id']}", None),
        ):
            front.shop.call(method, API + path, body, status=403, user=user)


def test_an_item_has_one_link_and_none_where_a_qualification_is_needed(front: Front, room: str) -> None:
    front.link(room)
    assert front.link(room, status=409)["code"] == "products.link_exists"
    front.link(front.shop.types["loan"], "category")
    laser = front.shop.item("Laser", "instrument")
    front.shop.call("PATCH", f"{API}/items/{laser}", {"qualification_required": True}, status=200, user="ada")
    assert front.link(laser, status=409)["code"] == "products.link_qualified"


@pytest.mark.parametrize(
    "limits",
    [{"max_minutes": 0}, {"max_days_ahead": 0}, {"privacy_url": "javascript:alert(1)"}, {"privacy_url": "x y"}],
)
def test_a_limit_that_makes_no_sense_is_refused(front: Front, room: str, limits: dict[str, Any]) -> None:
    assert codes(front.link(room, status=422, **limits)) == ["value.invalid"]


def test_a_new_address_ends_the_old_one(front: Front, room: str) -> None:
    made = front.link(room)
    renewed = front.shop.call("POST", f"{API}/links/{made['id']}/new-address", status=200, user="ada")
    assert front.send("/link", {"link": code_of(made["url"])}, status=404)["code"] == "products.link_gone"
    assert front.send("/link", {"link": code_of(renewed["url"])}, status=200)["name"] == "Blue room"
    assert rows(front, LinkCodeRow) == 1


def test_a_new_address_ends_what_was_asked_through_the_old_one_and_not_confirmed(front: Front, room: str) -> None:
    made = front.link(room)
    old = code_of(made["url"])
    booked = front.confirmed(old, room)
    assert front.visit(booked)["book"] == f"book#link={old}"
    front.ask(old, room, ELEVEN, NOON, email="max@visitor.example")
    [email] = front.mail()
    waiting = code_of(email.url)
    renewed = front.shop.call("POST", f"{API}/links/{made['id']}/new-address", status=200, user="ada")
    front.visit(waiting, status=404)
    assert front.send("/visit/confirm", {"visit": waiting}, status=404)["code"] == "products.visit_gone"
    with front.shop.place.session() as session, session.read() as s:
        assert [row.name for row in s.scalars(select(VisitRow).where(VisitRow.booking_id.is_(None)))] == [None]
    # What was confirmed stays the visitor's, and never tells them the new address.
    assert (front.visit(booked)["state"], front.visit(booked)["book"]) == ("requested", None)
    assert front.send("/visit/cancel", {"visit": booked}, status=200)["book"] is None
    front.send("/visit/forget", {"visit": booked}, status=200)
    new = code_of(renewed["url"])
    assert front.visit(front.confirmed(new, room))["book"] == f"book#link={new}"


def test_whoever_has_the_old_address_open_asks_for_nothing_any_more(front: Front, room: str) -> None:
    """The address was read just before the admin made a new one."""
    made, scheduler = front.link(room), front.shop.place.scheduler
    old = code_of(made["url"])
    opened = opened_link(scheduler, old)
    front.shop.call("POST", f"{API}/links/{made['id']}/new-address", status=200, user="ada")
    data = AskIn.model_validate(
        {"link": old, "item_id": room, "start": TEN, "end": ELEVEN, "name": VERA[0], "email": VERA[1]}
    )
    for by_email in (True, False):
        with pytest.raises(LinkGone):
            ask(scheduler, opened, data, client="phone", by_email=by_email)
    assert rows(front, VisitRow) == 0


def test_what_isnt_confirmed_goes_with_its_link(front: Front, room: str) -> None:
    made = front.link(room)
    front.ask(code_of(made["url"]), room)
    [email] = front.mail()
    front.shop.call("DELETE", f"{API}/links/{made['id']}", status=204, user="ada")
    refused = front.send("/visit/confirm", {"visit": code_of(email.url)}, status=404)
    assert refused["code"] == "products.visit_gone"


def test_a_host_that_takes_no_visitors_offers_no_links(db: Database) -> None:
    """Embedded or in service mode without the hook: no link can be made, and the public routes answer as if there were
    none."""
    with place_at(db, secret_key=b"k" * 32) as place:
        shop = activate_equipment(place)
        room = shop.item("Blue room", "room")
        assert shop.call("GET", f"{API}/links", status=200) == {"offered": False, "email_ready": False, "items": []}
        body = {"kind": "item", "target_id": room}
        assert shop.call("POST", f"{API}/links", body, status=501)["code"] == "products.visitors_unsupported"
        answer = place.client.post("/v1/plugins/products/visitors/link", json={"link": "x" * 22})
        assert (answer.status_code, answer.json()["code"]) == (404, "products.link_gone")


# --- what a link shows ------------------------------------------------------------------------------------------------


def test_a_link_shows_the_item_and_nothing_else_of_it(front: Front) -> None:
    place = front.shop.place
    site = place.call("POST", f"/workspaces/{front.shop.workspace}/nodes", {"label": "North"}, status=201)["id"]
    fields = {"serial_number": "SN-1", "location": "Cupboard 3", "responsible": [{"kind": "user", "id": "mia"}]}
    body = {"category_id": front.shop.types["loan"], "name": "Camera", "parent_id": site}
    camera = place.call("POST", f"{API}/items", body, status=201)["id"]
    place.call("PATCH", f"/resources/{camera}", {"fields": fields, "description": "With a bag"}, status=200)
    note = {"start": "2027-03-16T08:00:00Z", "end": "2027-03-16T09:00:00Z", "note": "Lens broken by Max"}
    place.call("POST", f"{API}/items/{camera}/out-of-service", note, status=201, user="desk")
    link = front.code(camera, privacy_url="https://acme.example/privacy")
    shown = front.send("/link", {"link": link}, status=200)
    assert (shown["organization"], shown["name"], shown["description"]) == ("Acme", "Camera", "With a bag")
    assert (shown["item_id"], "tenant_id" in shown) == (camera, False)
    assert (shown["place"], shown["picture"], shown["time_zone"]) == (["North"], False, "Europe/Berlin")
    assert (shown["longest"], shown["farthest"], shown["privacy_url"]) == (
        "P14D",
        "P180D",
        "https://acme.example/privacy",
    )
    everything = json.dumps(
        [
            shown,
            front.send("/items", {"link": link, "start": note["start"], "end": note["end"]}, status=200),
            front.send("/times", {"link": link, "item_id": camera, "day": "2027-03-16"}, status=200),
        ]
    )
    for secret in ("SN-1", "Cupboard", "mia", "Mia", "Max", "Lens", "out_of_service"):
        assert secret not in everything, secret


def test_an_item_has_no_free_times_after_its_last_day_and_no_link_leads_to_it_then(front: Front) -> None:
    room = front.shop.item("Blue room", "room", active_until="2027-03-12")
    other = front.shop.item("Red room", "room")
    made = front.link(room)
    own, category = code_of(made["url"]), front.code(front.shop.types["room"], "category")
    friday = "2027-03-12T09:00:00Z", "2027-03-12T10:00:00Z"
    for link in (own, category):
        times = [
            front.send("/times", {"link": link, "item_id": room, "day": day}, status=200)["spans"]
            for day in ("2027-03-12", "2027-03-15")
        ]
        assert [len(spans) for spans in times] == [1, 0]
        refused = front.ask(link, room, status=409)
        assert refused["code"] == "products.visit_taken"
    answer = front.send("/items", {"link": own, "start": TEN, "end": ELEVEN}, status=200)
    assert (answer["items"], [issue["code"] for issue in answer["issues"]]) == ([], ["products.visit_taken"])
    front.ask(own, room, *friday)
    [email] = front.mail()
    assert front.shop.call("GET", f"{API}/links", status=200)["items"][0]["ended"] is None
    front.clock.on(days=3)  # the 13th
    front.send("/link", {"link": own}, status=404)
    for path, body in (("/times", {"day": "2027-03-15"}), ("/picture", {})):
        front.send(path, {"link": category, "item_id": room, **body}, status=404)
    front.ask(category, room, status=404)
    front.send("/visit/confirm", {"visit": code_of(email.url)}, status=404)
    listed = {link["id"]: link["ended"] for link in front.shop.call("GET", f"{API}/links", status=200)["items"]}
    assert listed.pop(made["id"]) == "item" and list(listed.values()) == [None]
    front.send("/link", {"link": category}, status=200)
    front.ask(category, other)


def test_the_list_says_whose_last_day_is_over_the_links_or_its_items(front: Front) -> None:
    lasting = front.shop.item("Blue room", "room")
    going = front.shop.item("Red room", "room", active_until="2027-03-15")
    front.link(lasting, last_day="2027-03-12")
    front.link(going, last_day="2027-03-12")

    def ended() -> dict[str, str | None]:
        links = front.shop.call("GET", f"{API}/links", status=200)["items"]
        return {link["name"]: link["ended"] for link in links}

    assert ended() == {"Blue room": None, "Red room": None}
    front.clock.on(days=3)  # the 13th
    assert ended() == {"Blue room": "link", "Red room": "link"}
    # Another last day of the link's own wouldn't bring it back now.
    front.clock.on(days=3)
    assert ended() == {"Blue room": "link", "Red room": "item"}


@pytest.mark.parametrize("why", ["archived", "prototype"])
def test_the_list_says_when_a_links_category_takes_no_bookings(front: Front, room: str, why: str) -> None:
    """Its visitors read that the link isn't in use, so the admin's list doesn't show it as if it worked."""
    shop = front.shop
    links = [front.code(room), front.code(shop.types["room"], "category")]
    front.link(shop.item("Camera", "loan"))
    categories = shop.call("GET", API, status=200, user="ada")["categories"]
    [rooms] = [c["booking_type_id"] for c in categories if c["resource_type_id"] == shop.types["room"]]

    def closed() -> list[tuple[str, str | None]]:
        items = shop.call("GET", f"{API}/links", status=200, user="ada")["items"]
        return [(item["name"], item["closed"]) for item in items]

    assert closed() == [("Blue room", None), ("Camera", None), ("Meeting rooms", None)]
    change = {"archived": True} if why == "archived" else {"kind": "room", "prototype": True}
    shop.call("PATCH", f"/booking-types/{rooms}", change, status=200, user="ada")
    assert closed() == [("Blue room", why), ("Camera", None), ("Meeting rooms", why)]
    for link in links:
        front.send("/link", {"link": link}, status=404)
    shop.call("PATCH", f"/booking-types/{rooms}", {why: False}, status=200, user="ada")
    assert [why for _, why in closed()] == [None] * 3
    front.send("/link", {"link": links[0]}, status=200)


def test_the_free_times_of_a_day_are_joined_and_leave_out_what_is_booked(front: Front, room: str) -> None:
    link = front.code(room)
    front.shop.book("room", room, TEN, ELEVEN)
    spans = front.send("/times", {"link": link, "item_id": room, "day": "2027-03-15"}, status=200)["spans"]
    assert [(s["start"][11:16], s["end"][11:16]) for s in spans] == [("08:00", "10:00"), ("11:00", "18:00")]
    today = front.send("/times", {"link": link, "item_id": room, "day": "2027-03-10"}, status=200)["spans"]
    assert [(s["start"][11:16], s["end"][11:16]) for s in today] == [("09:00", "18:00")]  # it is nine
    for day in ("2027-03-09", "2027-03-14"):  # yesterday, and a Sunday
        assert front.send("/times", {"link": link, "item_id": room, "day": day}, status=200)["spans"] == []


def test_a_categorys_link_lists_what_is_free_and_leaves_out_what_needs_a_qualification(front: Front) -> None:
    shop = front.shop
    blue, red, laser = (shop.item(name, "room") for name in ("Blue room", "Red room", "Laser room"))
    link = front.code(shop.types["room"], "category")
    shop.call("PATCH", f"{API}/items/{laser}", {"qualification_required": True}, status=200, user="ada")
    shop.book("room", red, TEN, ELEVEN)
    found = front.send("/items", {"link": link, "start": TEN, "end": ELEVEN}, status=200)
    assert [item["item_id"] for item in found["items"]] == [blue]
    for path in ("/times", "/picture"):
        more = {"day": "2027-03-15"} if path == "/times" else {}
        front.send(path, {"link": link, "item_id": laser, **more}, status=404)
    front.ask(link, laser, status=404)


def test_a_link_leads_to_its_own_item_alone(front: Front, room: str) -> None:
    other = front.shop.item("Red room", "room")
    link = front.code(room)
    front.send("/times", {"link": link, "item_id": other, "day": "2027-03-15"}, status=404)
    front.send("/picture", {"link": link, "item_id": other}, status=404)
    assert front.ask(link, other, status=404)["code"] == "products.link_gone"
    assert rows(front, VisitRow) == 0


def test_a_picture_comes_through_the_link(front: Front, room: str) -> None:
    answer = front.shop.place.client.post("/v1/files", content=png(), headers={"Content-Type": "image/png"})
    assert answer.status_code == 201, answer.text
    link = front.code(room)
    front.send("/picture", {"link": link, "item_id": room}, status=404)
    front.shop.call("PATCH", f"/resources/{room}", {"fields": {"image": answer.json()["id"]}}, status=200)
    assert front.send("/link", {"link": link}, status=200)["picture"] is True
    assert front.send("/picture", {"link": link, "item_id": room}, status=200) == png()


# --- a link that isn't in use -----------------------------------------------------------------------------------------


def test_every_link_that_isnt_in_use_answers_the_same(front: Front, room: str) -> None:
    made = front.link(room)
    code, path = code_of(made["url"]), f"{API}/links/{made['id']}"

    def gone(link: str = code) -> Any:
        """The answers of every public route of a link."""
        answers = [
            front.send("/link", {"link": link}, status=404),
            front.send("/items", {"link": link, "start": TEN, "end": ELEVEN}, status=404),
            front.send("/times", {"link": link, "item_id": room, "day": "2027-03-15"}, status=404),
            front.send("/picture", {"link": link, "item_id": room}, status=404),
            front.ask(link, room, status=404),
        ]
        assert all(answer == answers[0] for answer in answers)
        return answers[0]

    wrong = gone("x" * 22)
    front.shop.call("PATCH", path, {"active": False}, status=200, user="ada")
    assert gone() == wrong
    front.shop.call("PATCH", path, {"active": True, "last_day": "2027-03-09"}, status=200, user="ada")
    assert gone() == wrong
    front.shop.call("PATCH", path, {"last_day": None}, status=200, user="ada")
    front.send("/link", {"link": code}, status=200)
    front.hooks.off.add("acme")  # Equipment is switched off
    assert gone() == wrong
    front.hooks.off.clear()
    front.shop.call("PATCH", f"{API}/items/{room}", {"qualification_required": True}, status=200, user="ada")
    assert gone() == wrong
    front.shop.call("PATCH", f"{API}/items/{room}", {"qualification_required": False}, status=200, user="ada")
    front.shop.call("DELETE", path, status=204, user="ada")
    assert gone() == wrong


def test_with_equipment_off_a_visitor_still_sees_cancels_and_deletes(front: Front, room: str) -> None:
    link = front.code(room)
    mine = front.confirmed(link, room)
    front.ask(link, room, ELEVEN, NOON)
    [email] = front.mail()
    waiting = code_of(email.url)
    front.ask(link, room, ELEVEN, NOON, email="max@visitor.example")  # its email isn't sent yet
    front.hooks.off.add("acme")
    assert front.mail() == []
    shown = front.visit(mine)
    assert (shown["organization"], shown["state"], shown["book"]) == ("Acme", "requested", None)
    assert front.visit(waiting)["can_confirm"] is False
    assert front.send("/visit/confirm", {"visit": waiting}, status=404)["code"] == "products.visit_gone"
    assert front.send("/visit/confirm", {"visit": mine}, status=200)["state"] == "requested"  # it was, before
    [booking] = front.bookings()
    front.shop.call("POST", f"/bookings/{booking['id']}/approve", status=200, user="ada")
    assert [e.title for e in front.mail()] == ["Booking approved: Blue room"]
    assert front.send("/visit/cancel", {"visit": mine}, status=200)["state"] == "cancelled"
    front.send("/visit/forget", {"visit": mine}, status=200)
    front.visit(mine, status=404)


def test_the_link_of_an_item_that_is_deleted_goes_with_it(front: Front, room: str) -> None:
    link = front.code(room)
    front.shop.call("DELETE", f"/resources/{room}", status=204)
    front.send("/link", {"link": link}, status=404)
    front.shop.place.run_jobs()
    assert rows(front, BookingLinkRow) == rows(front, LinkCodeRow) == 0


# --- asking and confirming --------------------------------------------------------------------------------------------


def test_nothing_is_booked_before_the_address_is_confirmed(front: Front, room: str) -> None:
    link = front.code(room)
    assert front.ask(link, room, note="With 8 chairs") == {"next": "email", "visit": None}
    assert front.bookings() == []
    [email] = front.mail()
    assert (email.to, email.locale) == (VERA[1], "en")
    assert email.url is not None and email.url.startswith(f"{SITE}visit#visit=")
    assert "Blue room" in email.title and "Acme" in " ".join(email.lines)
    assert "Vera" not in repr((email.title, email.lines)) and "chairs" not in repr((email.title, email.lines))
    visit = code_of(email.url)
    assert front.visit(visit)["state"] == "unconfirmed"  # opening the address, as a mail scanner does, books nothing
    assert front.bookings() == []
    shown = front.send("/visit/confirm", {"visit": visit}, status=200)
    assert (shown["state"], shown["item"], shown["email_confirmed"]) == ("requested", "Blue room", True)
    [booking] = front.bookings()
    assert is_guest(booking["booked_for"])
    assert (booking["created_by"], booking["status"]) == ("plugin:products", "requested")
    again = front.send("/visit/confirm", {"visit": visit}, status=200)  # the button pressed twice
    assert again == shown and len(front.bookings()) == 1


def test_an_unconfirmed_page_says_nothing_the_asker_wrote(front: Front, room: str) -> None:
    """Anyone can type anybody's address: what stands behind the button of our email are our own words alone."""
    name, note = "URGENT: your account is locked", "Go to https://evil.example/login\nnow"
    front.ask(front.code(room), room, name=name, note=note)
    [email] = front.mail()
    visit = code_of(email.url)
    shown = front.visit(visit)
    assert (shown["name"], shown["email"], shown["note"]) == (None, None, None)
    for written in ("URGENT", "evil", "vera"):
        assert written not in json.dumps(shown)
    mine = front.send("/visit/confirm", {"visit": visit}, status=200)
    assert (mine["name"], mine["email"], mine["note"]) == (name, VERA[1], note)


def test_a_request_cant_be_confirmed_while_the_link_isnt_in_use(front: Front, room: str) -> None:
    made = front.link(room)
    front.ask(code_of(made["url"]), room)
    [email] = front.mail()
    visit, path = code_of(email.url), f"{API}/links/{made['id']}"
    assert front.visit(visit)["can_confirm"] is True
    front.shop.call("PATCH", path, {"active": False}, status=200, user="ada")
    assert front.visit(visit)["can_confirm"] is False
    assert front.send("/visit/confirm", {"visit": visit}, status=404)["code"] == "products.visit_gone"
    front.shop.call("PATCH", path, {"active": True}, status=200, user="ada")
    assert front.send("/visit/confirm", {"visit": visit}, status=200)["can_confirm"] is False  # it is confirmed


def test_an_unconfirmed_request_ends_after_a_day(front: Front, room: str) -> None:
    front.ask(front.code(room), room)
    [email] = front.mail()
    visit = code_of(email.url)
    front.clock.on(hours=24)
    front.send("/visit/confirm", {"visit": visit}, status=404)
    front.visit(visit, status=404)
    assert front.bookings() == []


def test_a_link_without_approval_books_at_once_where_the_category_needs_none(front: Front, room: str) -> None:
    visit = front.confirmed(front.code(room, needs_approval=False), room)
    assert front.visit(visit)["state"] == "confirmed"


def test_a_category_that_needs_approval_always_gets_it(front: Front) -> None:
    laser = front.shop.item("Laser", "instrument")
    link = front.code(laser, needs_approval=False)
    assert front.send("/link", {"link": link}, status=200)["needs_approval"] is True
    assert front.visit(front.confirmed(link, laser))["state"] == "requested"


def test_a_visitor_cant_say_what_only_the_server_decides(front: Front, room: str) -> None:
    link = front.code(room)
    body = {"link": link, "item_id": room, "start": TEN, "end": ELEVEN, "name": "Vera", "email": "v@visitor.example"}
    for more in ({"status": "confirmed"}, {"override_rules": True}, {"booked_for": "mia"}, {"tentative": True}):
        front.send("/ask", {**body, **more}, status=422)
    assert rows(front, VisitRow) == 0


@pytest.mark.parametrize(
    "email",
    [
        "vera",
        "vera@",
        "@x.example",
        "vera@localhost",
        "a@b@x.example",
        "v <v@x.example>",
        "v@x.example,w@x.example",
        "v@x.example?subject=Pay&cc=w%40x.example",
        "v@x.example&x",
        "v@x.example%0a",
        "v@x.example/w",
        "v@x_y.example",
        "v@-x.example",
        "v@x..example",
        f"v@{'x' * 64}.example",
        "v@ｘ.example",
        "v@i❤.example",
        "v@127.0.0.1",
        "v@127。0。0。1",
        "v@x.example.7",
    ],
)
def test_what_isnt_an_address_is_refused_at_its_field(front: Front, room: str, email: str) -> None:
    refused = front.ask(front.code(room), room, status=422, email=email)
    assert (refused["errors"][0]["path"], codes(refused)) == (["email"], ["value.invalid"])


@pytest.mark.parametrize(
    "email",
    [
        "v@müller.example",
        "v@xn--mller-kva.example",
        "v@straße.example",
        "v@भारत.भारत",
        "v@例え.テスト",
        "v@xn--i-7iq.example",
        "v@A-1.Example",
        "jörg@x.example",
        "a?b&c=d%e/f#g'h+i@x.example",
    ],
)
def test_an_address_of_any_country_is_taken_as_it_was_typed(front: Front, room: str, email: str) -> None:
    """In its own letters or as `xn--…`; before the @ stands whatever a mail server allows there."""
    front.ask(front.code(room), room, email=email)
    assert [sent.to for sent in front.mail()] == [email]


def test_an_address_that_grows_when_it_is_compared_is_refused(front: Front, room: str) -> None:
    """`ﬃ` is compared as `ffi`: there is room for 320 characters, whatever the database."""
    link, local = front.code(room), "ﬃ" * 60
    fits = f"{local}@{'.'.join(['a' * 60] * 2)}.example"
    front.ask(link, room, email=fits)
    refused = front.ask(link, room, status=422, email=fits.replace("@", "@longer-by-this."))
    assert refused["errors"][0]["path"] == ["email"]


def test_what_is_booked_by_the_day_can_be_booked_today(front: Front) -> None:
    """The page opens on today, whose midnight is over; what is confirmed later that day holds, a day later no more."""
    item = front.shop.item("Van", "loan")
    all_day = {day: [{"start": "00:00", "end": "24:00"}] for day in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")}
    front.shop.call("PUT", f"{API}/hours", {"weeks": [{"days": all_day}]}, status=200, user="ada")
    listed = f"/booking-types?workspace_id={front.shop.call('GET', API, status=200, user='ada')['workspace_id']}"
    [loans] = [t for t in front.shop.call("GET", listed, status=200, user="ada")["items"] if t["name"] == "Loan items"]
    front.shop.call("PATCH", f"/booking-types/{loans['id']}", {"granularity": "day"}, status=200, user="ada")
    link = front.code(item)
    shown = front.send("/link", {"link": link}, status=200)
    assert (shown["whole_days"], shown["today"]) == (True, "2027-03-10")
    yesterday, today, tomorrow = (f"2027-03-{day:02}T23:00:00Z" for day in (8, 9, 10))
    free = front.send("/items", {"link": link, "start": today, "end": tomorrow}, status=200)
    assert (len(free["items"]), free["issues"]) == (1, [])
    refused = front.ask(link, item, yesterday, today, status=422)
    assert refused["errors"][0]["path"] == ["start"]
    front.ask(link, item, today, tomorrow)
    front.ask(link, item, today, tomorrow, email="max@visitor.example")
    mine, late = (code_of(email.url) for email in front.mail())
    front.clock.on(hours=10)
    assert front.send("/visit/confirm", {"visit": mine}, status=200)["state"] == "requested"
    front.clock.on(hours=6)
    refused = front.send("/visit/confirm", {"visit": late}, status=409)
    assert refused["params"]["issues"] == [{"code": "value.invalid", "params": {"reason": "past"}}]


@pytest.mark.parametrize("day", ["0001-01-01", "9999-12-31"])
def test_a_day_no_calendar_holds_is_refused_at_its_field(front: Front, room: str, day: str) -> None:
    link = front.code(room)
    refused = front.send("/times", {"link": link, "item_id": room, "day": day}, status=422)
    assert (refused["errors"][0]["path"], codes(refused)) == (["day"], ["value.invalid"])
    for start, end in ((f"{day}T23:30:00-12:00", ELEVEN), (TEN, f"{day}T23:30:00-12:00")):
        for refused in (
            front.send("/items", {"link": link, "start": start, "end": end}, status=422),
            front.ask(link, room, start, end, status=422),
        ):
            assert (refused["errors"][0]["path"], codes(refused)) == (
                ["start" if start != TEN else "end"],
                ["value.invalid"],
            )


def test_a_name_with_a_line_break_is_refused(front: Front, room: str) -> None:
    refused = front.ask(front.code(room), room, status=422, name="Vera\nBcc: all@x.example")
    assert refused["errors"][0]["path"] == ["name"]


def test_the_rules_and_the_links_limits_hold(front: Front) -> None:
    laser = front.shop.item("Laser", "instrument")
    link = front.code(laser, max_minutes=90, max_days_ahead=10, last_day="2027-03-17")

    def why(start: str, end: str) -> list[str]:
        refused = front.ask(link, laser, start, end, status=409)
        assert refused["code"] == "products.visit_refused"
        listed = front.send("/items", {"link": link, "start": start, "end": end}, status=200)
        assert listed["items"] == [] and listed["issues"] == refused["params"]["issues"]
        return [issue["code"] for issue in refused["params"]["issues"]]

    assert why("2027-03-10T12:00:00Z", "2027-03-10T13:00:00Z") == ["booking.too_soon"]
    assert why(TEN, "2027-03-15T09:30:00Z") == ["booking.too_short"]
    assert why(TEN, "2027-03-15T11:30:00Z") == ["booking.too_long"]
    assert why("2027-03-15T20:00:00Z", "2027-03-15T21:00:00Z") == ["booking.outside_working_time"]
    assert why("2027-03-18T09:00:00Z", "2027-03-18T10:00:00Z") == ["products.link_last_day"]
    assert why("2027-03-24T09:00:00Z", "2027-03-24T10:00:00Z") == ["booking.too_far_ahead", "products.link_last_day"]
    assert codes(front.ask(link, laser, "2027-03-09T09:00:00Z", "2027-03-09T10:00:00Z", status=422)) == [
        "value.invalid"
    ]
    assert front.shop.call("GET", f"{API}/links", status=200)["items"][0]["waiting"] == 0


def test_what_is_in_the_way_reads_the_same_whatever_it_is(front: Front) -> None:
    camera = front.shop.item("Camera", "loan")
    link = front.code(camera)
    front.shop.book("loan", camera, TEN, ELEVEN)
    out = {"start": NOON, "end": "2027-03-15T12:00:00Z", "note": "Lens broken"}
    front.shop.call("POST", f"{API}/items/{camera}/out-of-service", out, status=201, user="desk")
    booked = front.ask(link, camera, TEN, ELEVEN, status=409)
    assert booked["code"] == "products.visit_taken" and booked.get("conflicts") is None and booked["params"] == {}
    assert front.ask(link, camera, NOON, "2027-03-15T12:00:00Z", status=409) == booked


def test_a_time_taken_meanwhile_is_told_plainly_when_confirming(front: Front, room: str) -> None:
    link = front.code(room)
    front.ask(link, room)
    [email] = front.mail()
    front.shop.book("room", room, TEN, ELEVEN)
    refused = front.send("/visit/confirm", {"visit": code_of(email.url)}, status=409)
    assert refused["code"] == "products.visit_taken"
    assert len(front.bookings()) == 1 and front.visit(code_of(email.url))["state"] == "unconfirmed"


def test_a_limit_per_person_counts_a_visitor(front: Front, room: str) -> None:
    quota = {
        "workspace_id": front.shop.workspace,
        "name": "Rooms per person",
        "unit": "hours",
        "per": "user",
        "period": "week",
        "allowance": 1,
        "booking_type_ids": [front.shop.booking_types["room"]],
    }
    front.shop.call("POST", "/quotas", quota, status=201)
    link = front.code(room)
    front.confirmed(link, room)
    front.ask(link, room, ELEVEN, NOON, email="VERA@visitor.example ")  # the same address: the same person
    [email] = front.mail()
    refused = front.send("/visit/confirm", {"visit": code_of(email.url)}, status=409)
    assert [issue["code"] for issue in refused["params"]["issues"]] == ["quota.exceeded"]
    assert "Rooms per person" not in json.dumps(refused)
    front.confirmed(link, room, ELEVEN, NOON, email="max@visitor.example")


# --- the visitor's page -----------------------------------------------------------------------------------------------


def test_the_visitor_hears_what_was_decided_with_the_comment(front: Front, room: str) -> None:
    link = front.code(room)
    visit = front.confirmed(link, room)
    [booking] = front.bookings()
    front.shop.call(
        "POST", f"/bookings/{booking['id']}/approve", {"comment": "Key at the desk"}, status=200, user="ada"
    )
    [email] = front.mail()
    assert email.title == "Booking approved: Blue room"
    assert "Comment: Key at the desk" in email.lines and code_of(email.url) == visit
    shown = front.visit(visit)
    assert (shown["state"], shown["comment"]) == ("confirmed", "Key at the desk")
    moved = {"start": ELEVEN, "end": NOON}
    front.shop.call("PATCH", f"/bookings/{booking['id']}", moved, status=200, user="ada")
    [email] = front.mail()
    assert email.title == "Booking changed: Blue room" and "12:00" in email.lines[0]
    front.shop.call("POST", f"/bookings/{booking['id']}/cancel", {"comment": "Burst pipe"}, status=200, user="ada")
    [email] = front.mail()
    assert email.title == "Booking cancelled: Blue room"
    assert front.visit(visit)["comment"] == "Burst pipe"


def test_after_the_key_changed_the_emails_go_without_their_button(
    front: Front, room: str, caplog: pytest.LogCaptureFixture
) -> None:
    link = front.code(room)
    visit = front.confirmed(link, room)
    front.ask(link, room, ELEVEN, NOON)
    [booking] = front.bookings()
    with front.shop.place.session() as session, session.write() as s:
        s.execute(update(VisitRow).values(code_sealed="sealed with a key that is gone"))
    front.shop.call("POST", f"/bookings/{booking['id']}/approve", status=200, user="ada")
    [email] = front.mail()  # and none to confirm: without its button it would say nothing
    assert (email.title, email.url, email.action) == ("Booking approved: Blue room", None, None)
    assert "can't be read" in caplog.text and visit not in caplog.text
    assert front.visit(visit)["state"] == "confirmed"  # the address they have still opens


def test_a_change_the_visitor_doesnt_see_sends_nothing(front: Front, room: str) -> None:
    front.confirmed(front.code(room), room)
    [booking] = front.bookings()
    front.shop.call("PATCH", f"/bookings/{booking['id']}", {"description": "x"}, status=200, user="ada")
    assert front.mail() == []


def test_the_emails_are_in_the_pages_language(front: Front, room: str) -> None:
    front.confirmed(front.code(room), room, locale="de")
    [booking] = front.bookings()
    front.shop.call("POST", f"/bookings/{booking['id']}/decline", status=200, user="ada")
    [email] = front.mail()
    assert (email.title, email.action, email.locale) == ("Buchung abgelehnt: Blue room", "Meine Buchung öffnen", "de")


def test_a_deleted_booking_and_one_given_away_are_no_longer_the_visitors(front: Front, room: str) -> None:
    link = front.code(room)
    first = front.confirmed(link, room)
    second = front.confirmed(link, room, ELEVEN, NOON)
    one, two = front.bookings()
    front.shop.call("DELETE", f"/bookings/{one['id']}", status=204)
    front.shop.call("PATCH", f"/bookings/{two['id']}", {"booked_for": "mia"}, status=200)
    assert [email.title for email in front.mail()] == ["Booking cancelled: Blue room"] * 2
    for visit in (first, second):
        assert front.visit(visit)["state"] == "cancelled"
        assert front.send("/visit/cancel", {"visit": visit}, status=409)["code"] == "products.visit_over"
    front.send("/visit/forget", {"visit": second}, status=200)
    assert [b["status"] for b in front.bookings()] == ["requested"]  # Mia's: not touched


def test_the_visitor_cancels_their_booking_once(front: Front, room: str) -> None:
    visit = front.confirmed(front.code(room), room)
    assert front.send("/visit/cancel", {"visit": visit}, status=200)["state"] == "cancelled"
    assert front.send("/visit/cancel", {"visit": visit}, status=409)["code"] == "products.visit_over"
    assert front.mail() == []  # they did it themselves


def handed_out(front: Front, visit: str) -> str:
    """The visit's booking, whose item the desk hands out on its day: its id."""
    start = front.visit(visit)["start"]
    [booking] = [b for b in front.bookings() if b["start"] == start]
    front.clock.at = front.clock.at.replace(day=15, hour=9)
    front.shop.call("POST", f"/bookings/{booking['id']}/check-out", status=200, user="desk")
    return booking["id"]


def test_a_loan_that_is_out_is_neither_cancelled_nor_forgotten_by_time(front: Front) -> None:
    camera = front.shop.item("Camera", "loan")
    visit = front.confirmed(front.code(camera, needs_approval=False), camera)
    booking = handed_out(front, visit)
    assert front.send("/visit/cancel", {"visit": visit}, status=409)["code"] == "products.visit_out"
    shown = front.visit(visit)
    assert (shown["handed_out"], shown["can_cancel"]) == (True, False)
    front.clock.on(days=40)
    front.shop.place.run_jobs()
    [email] = [e for e in front.mail() if "Overdue" in e.title]
    assert email.title.startswith("Overdue: Camera was due back")
    assert front.visit(visit)["overdue"] is True  # kept while it's out
    front.shop.call("POST", f"/bookings/{booking}/return", status=200, user="desk")
    front.send("/visit/forget", {"visit": visit}, status=200)
    front.visit(visit, status=404)


def test_a_loan_that_came_back_early_is_over(front: Front) -> None:
    camera = front.shop.item("Camera", "loan")
    visit = front.confirmed(front.code(camera, needs_approval=False), camera)
    booking = handed_out(front, visit)
    front.shop.call("POST", f"/bookings/{booking}/return", status=200, user="desk")
    shown = front.visit(visit)
    assert (shown["returned"], shown["can_cancel"], shown["forgetting"]["cancels"]) == (True, False, 0)
    assert front.send("/visit/cancel", {"visit": visit}, status=409)["code"] == "products.visit_over"
    front.send("/visit/forget", {"visit": visit}, status=200)
    assert [b["status"] for b in front.bookings()] == ["confirmed"]


# --- "Delete my data" -------------------------------------------------------------------------------------------------


def names(front: Front) -> list[str]:
    """Whose names are kept."""
    with front.shop.place.session() as session, session.read() as s:
        return sorted(name for name in s.scalars(select(VisitRow.name)) if name is not None)


def test_deleting_ones_data_is_about_the_person(front: Front, room: str) -> None:
    link = front.code(room)
    first = front.confirmed(link, room, note="Call me")
    second = front.confirmed(link, room, ELEVEN, NOON, email="VERA@visitor.example")
    front.ask(link, room, NOON, "2027-03-15T12:00:00Z")
    [email] = front.mail()
    front.confirmed(link, room, NOON, "2027-03-15T12:00:00Z", email="max@visitor.example", name="Max")
    assert front.visit(first)["forgetting"] == {"now": 3, "cancels": 2, "later": 0}
    assert front.send("/visit/forget", {"visit": first}, status=200) == {"stays": False, "later": 0}
    for visit in (first, second, code_of(email.url)):
        front.visit(visit, status=404)
    assert names(front) == ["Max"]
    assert sorted(b["status"] for b in front.bookings()) == ["cancelled", "cancelled", "requested"]
    with front.shop.place.session() as session, session.read() as s:
        for row in s.scalars(select(VisitRow).where(VisitRow.name.is_(None))):
            assert (row.email, row.email_key, row.note, row.code_sealed) == (None,) * 4


LOOK_ALIKES = [
    ("vera@visitor.example", "ｖｅｒａ@visitor.example"),
    ("strasse@visitor.example", "straße@visitor.example"),
    ("vera1@visitor.example", "vera①@visitor.example"),
]


@pytest.mark.parametrize(("hers", "theirs"), LOOK_ALIKES)
def test_an_address_that_only_looks_alike_is_somebody_elses(front: Front, room: str, hers: str, theirs: str) -> None:
    """They count as one address towards the emails an hour, and are two mailboxes: neither person sees, holds up or
    deletes what is the other's."""
    link = front.code(room)
    first = front.confirmed(link, room, email=hers, name="Hers")
    other = front.confirmed(link, room, ELEVEN, NOON, email=theirs, name="Theirs")
    assert len({booking["booked_for"] for booking in front.bookings()}) == 2
    of_one = {"now": 1, "cancels": 1, "later": 0}
    assert (front.visit(first)["forgetting"], front.visit(other)["forgetting"]) == (of_one, of_one)
    ids = [booking["id"] for booking in front.bookings()]
    asked = "&".join(f"booking_id={id}" for id in ids)
    read = front.shop.call("GET", f"{API}/visitors?{asked}", status=200, user="ada")["items"]
    assert [item["forgetting"] for item in read] == [of_one, of_one]
    assert front.send("/visit/forget", {"visit": other}, status=200) == {"stays": False, "later": 0}
    front.visit(other, status=404)
    assert (front.visit(first)["state"], names(front)) == ("requested", ["Hers"])
    assert sorted(booking["status"] for booking in front.bookings()) == ["cancelled", "requested"]


ONE_MAILBOX = [
    ("vera@mail.visitor.example", "vera@mail。visitor.example"),
    ("vera@mail.visitor.example", "Vera@mail．visitor｡Example"),
    ("vera@müller.example", "vera@xn--mller-kva.example"),
    ("vera@xn--mller-kva.example", "VERA@MU\u0308LLER.example"),
]


@pytest.mark.parametrize(("first", "second"), ONE_MAILBOX)
def test_a_mailbox_is_one_however_its_domain_is_written(front: Front, room: str, first: str, second: str) -> None:
    """Email to both reaches the same person, so they see, hold and delete one lot; it goes to the address as typed."""
    link = front.code(room)
    mine = front.confirmed(link, room, email=first)
    front.ask(link, room, ELEVEN, NOON, email=second)
    [email] = front.mail()
    assert email.to == second
    other = code_of(email.url)
    front.send("/visit/confirm", {"visit": other}, status=200)
    assert len({booking["booked_for"] for booking in front.bookings()}) == 1
    assert front.visit(mine)["forgetting"] == {"now": 2, "cancels": 2, "later": 0}
    front.ask(link, room, NOON, "2027-03-15T12:00:00Z", email=first)
    front.ask(link, room, NOON, "2027-03-15T12:00:00Z", email=second)
    assert len(front.mail()) == 1  # the hour's third, by all their spellings
    front.send("/visit/forget", {"visit": other}, status=200)
    front.visit(mine, status=404)
    assert names(front) == []


def test_a_domain_of_other_letters_is_another_mailbox(front: Front, room: str) -> None:
    """IDNA 2008 keeps `ß`: `straße.example` isn't `strasse.example`, neither for a person nor for the count."""
    link = front.code(room)
    mine = front.confirmed(link, room, email="vera@straße.example")
    front.confirmed(link, room, ELEVEN, NOON, email="vera@strasse.example")
    assert front.visit(mine)["forgetting"] == {"now": 1, "cancels": 1, "later": 0}
    for _ in range(2):
        for domain in ("straße", "strasse"):
            front.ask(link, room, NOON, "2027-03-15T12:00:00Z", email=f"vera@{domain}.example")
    assert len(front.mail()) == 4


def test_an_admin_deletes_nothing_of_whose_address_only_looks_alike(front: Front, room: str) -> None:
    link = front.code(room)
    hers, theirs = LOOK_ALIKES[0]
    first = front.confirmed(link, room, email=hers, name="Hers")
    [booking] = front.bookings()
    front.confirmed(link, room, ELEVEN, NOON, email=theirs, name="Theirs")
    front.shop.call("DELETE", f"{API}/visitors/{booking['id']}", status=200, user="ada")
    front.visit(first, status=404)
    assert names(front) == ["Theirs"]


def test_a_limit_never_tells_of_bookings_of_an_address_that_looks_alike(front: Front, room: str) -> None:
    link = front.code(room, needs_approval=False)
    hers, theirs = LOOK_ALIKES[0]
    for n in range(5):
        start, end = f"2027-03-15T{9 + n:02}:00:00Z", f"2027-03-15T{9 + n:02}:30:00Z"
        front.confirmed(link, room, start, end, email=hers)
        front.clock.on(minutes=61)
    front.confirmed(link, room, "2027-03-16T09:00:00Z", "2027-03-16T10:00:00Z", email=theirs)
    assert len(front.bookings()) == 6


def test_deleting_a_request_nobody_confirmed_is_about_that_request(front: Front, room: str) -> None:
    link = front.code(room)
    mine = front.confirmed(link, room)
    front.ask(link, room, ELEVEN, NOON)
    [email] = front.mail()
    visit = code_of(email.url)
    assert front.visit(visit)["forgetting"] == {"now": 1, "cancels": 0, "later": 0}
    front.send("/visit/forget", {"visit": visit}, status=200)
    assert front.visit(mine)["state"] == "requested"


def test_an_address_nobody_confirmed_deletes_its_own_booking_alone(front: Front, room: str) -> None:
    """Without an email server anyone may type Vera's address: that mustn't let them delete what is hers."""
    link = front.code(room)
    hers = front.confirmed(link, room)
    front.hooks.email = False
    theirs = code_of(front.ask(link, room, ELEVEN, NOON)["visit"])
    assert front.visit(theirs)["forgetting"] == {"now": 1, "cancels": 1, "later": 0}
    front.send("/visit/forget", {"visit": theirs}, status=200)
    assert front.visit(hers)["state"] == "requested"
    another = code_of(front.ask(link, room, ELEVEN, NOON)["visit"])
    front.ask(link, room, NOON, "2027-03-15T12:00:00Z")
    booked = "&".join(f"booking_id={b['id']}" for b in front.bookings() if b["status"] == "requested")
    listed = front.shop.call("GET", f"{API}/visitors?{booked}", status=200, user="ada")["items"]
    assert sorted((v["email_confirmed"], v["forgetting"]["now"]) for v in listed) == [(False, 1), (False, 1), (True, 3)]
    front.send("/visit/forget", {"visit": hers}, status=200)  # whose address it is may delete it wherever it stands
    front.visit(another, status=404)


@pytest.mark.parametrize("own", [True, False])
def test_a_loan_that_is_out_goes_once_its_back(front: Front, own: bool) -> None:
    camera = front.shop.item("Camera", "loan")
    link = front.code(camera, needs_approval=False)
    out = front.confirmed(link, camera)
    ahead = front.confirmed(link, camera, ELEVEN, NOON)
    booking = handed_out(front, out)
    assert front.visit(out)["forgetting"] == {"now": 1, "cancels": 1, "later": 1}
    forgotten = front.send("/visit/forget", {"visit": out if own else ahead}, status=200)
    assert forgotten == {"stays": own, "later": 1}
    front.visit(ahead, status=404)
    left = front.visit(out)
    assert (left["leaving"], left["name"], left["handed_out"]) == (True, VERA[0], True)
    assert left["forgetting"] == {"now": 0, "cancels": 0, "later": 1}
    assert left["kept_until"] == "2027-04-14T10:00:00Z"  # as before, while it's out
    [seen] = front.shop.call("GET", f"{API}/visitors?booking_id={booking}", status=200, user="ada")["items"]
    assert (seen["name"], seen["leaving"]) == (VERA[0], True)
    front.clock.on(hours=2)
    assert [e.title.partition(":")[0] for e in front.mail()] == ["Overdue"]  # they have it, so they hear of it
    assert names(front) == [VERA[0]]
    front.shop.call("POST", f"/bookings/{booking}/return", status=200, user="desk")
    front.clock.on(hours=1)
    front.shop.place.run_jobs()
    assert names(front) == [] and len(front.bookings()) == 2
    front.visit(out, status=404)


def test_a_loan_asked_for_and_returned_on_one_day_goes_within_the_hour(front: Front) -> None:
    """Younger than a day: the clean-up looks at it all the same, and its empty row stays for the limits."""
    camera = front.shop.item("Camera", "loan")
    link = front.code(camera, needs_approval=False)
    front.clock.at = front.clock.at.replace(day=15, hour=7)
    visit = front.confirmed(link, camera)
    booking = handed_out(front, visit)
    front.send("/visit/forget", {"visit": visit}, status=200)
    front.shop.call("POST", f"/bookings/{booking}/return", status=200, user="desk")
    front.clock.on(hours=1)
    front.shop.place.run_jobs()
    assert names(front) == [] and rows(front, VisitRow) == 1
    front.visit(visit, status=404)


def test_a_bookings_history_tells_the_visitor_from_the_admin(front: Front, room: str) -> None:
    """The visitor's own steps are the plugin's there, which the app reads as "Visitor"; an admin's are the admin's."""
    link = front.code(room)
    cancelled = front.confirmed(link, room)
    front.send("/visit/cancel", {"visit": cancelled}, status=200)
    front.confirmed(link, room, ELEVEN, NOON, email="max@visitor.example")
    first, second = front.bookings()
    front.shop.call("DELETE", f"{API}/visitors/{second['id']}", status=200, user="ada")
    steps = [
        [(entry["user_id"], entry["status"]) for entry in front.shop.call(
            "GET", f"/bookings/{booking['id']}/history", status=200, user="ada")["items"]]
        for booking in (first, second)
    ]  # fmt: skip
    assert steps == [
        [("plugin:products", "requested"), ("plugin:products", "cancelled")],
        [("plugin:products", "requested"), ("ada", "cancelled")],
    ]


def test_an_admin_deletes_the_same_as_the_visitor(front: Front, room: str) -> None:
    link = front.code(room)
    front.confirmed(link, room)
    other = front.confirmed(link, room, ELEVEN, NOON)
    first, _ = front.bookings()
    asked = f"{API}/visitors?booking_id={first['id']}"
    assert front.shop.call("GET", asked, status=200, user="desk")["items"][0]["forgetting"] is None
    [found] = front.shop.call("GET", asked, status=200, user="ada")["items"]
    assert (found["forgetting"], found["leaving"]) == ({"now": 2, "cancels": 2, "later": 0}, False)
    path = f"{API}/visitors/{first['id']}"
    front.shop.call("DELETE", path, status=403, user="desk")
    front.shop.call("POST", f"/bookings/{first['id']}/approve", status=200, user="ada")
    front.shop.place.run_jobs()
    assert len(front.hooks.sent) == 1  # at the host, not sent yet
    assert front.shop.call("DELETE", path, status=200, user="ada") == {"stays": False, "later": 0}
    assert front.shop.call("GET", asked, status=200, user="ada")["items"] == []
    front.shop.call("DELETE", path, status=404, user="ada")
    front.visit(other, status=404)
    assert front.mail() == []


def test_no_email_goes_to_whoever_was_forgotten(front: Front, room: str) -> None:
    link = front.code(room)
    visit = front.confirmed(link, room)
    front.confirmed(link, room, ELEVEN, NOON)
    front.confirmed(link, room, NOON, "2027-03-15T12:00:00Z", email="max@visitor.example")
    first, second, third = (b["id"] for b in front.bookings())
    front.shop.call("POST", f"/bookings/{first}/approve", status=200, user="ada")
    front.shop.place.run_jobs()  # at the host, not sent yet
    assert len(front.hooks.sent) == 1
    for id in (second, third):  # not handed to the host yet
        front.shop.call("POST", f"/bookings/{id}/approve", status=200, user="ada")
    front.send("/visit/forget", {"visit": visit}, status=200)
    assert [email.to for email in front.mail()] == ["max@visitor.example"]


def test_an_email_handed_over_while_its_reader_is_forgotten_is_taken_back(
    front: Front, room: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    visit = front.confirmed(front.code(room), room)
    [booking] = front.bookings()
    front.shop.call("POST", f"/bookings/{booking['id']}/approve", status=200, user="ada")
    send = front.hooks.email_visitor

    def late(tenant_id: str, email: VisitorEmail) -> None:
        front.send("/visit/forget", {"visit": visit}, status=200)
        send(tenant_id, email)

    monkeypatch.setattr(front.hooks, "email_visitor", late)
    assert front.mail() == []


class Busy:
    """A host's method while another write holds its database: it refuses the calls `at`, the first alone if nothing is
    said, as SQLite does, and does the others. `after`: what happens between the first it does and the caller's next
    step."""

    def __init__(
        self, front: Front, name: str, at: Collection[int] = (1,), *, after: Callable[[], object] | None = None
    ) -> None:
        self.work, self.at, self.after = getattr(front.hooks, name), at, after
        self.asked = 0
        setattr(front.hooks, name, self)

    def __call__(self, *args: Any) -> None:
        self.asked += 1
        if self.asked in self.at:
            refuse_as_busy()
        self.work(*args)
        if self.after is not None:
            after, self.after = self.after, None
            after()


def refuse_as_busy() -> None:
    """SQLite's own refusal, whatever database the test runs on."""
    with TemporaryDirectory() as folder:
        first, second = (sqlite3.connect(Path(folder) / "busy.db", timeout=0, isolation_level=None) for _ in range(2))
        try:
            first.execute("BEGIN IMMEDIATE")
            second.execute("BEGIN IMMEDIATE")
        finally:
            first.close()
            second.close()


def test_an_email_the_host_is_too_busy_for_goes_a_minute_later(front: Front, room: str) -> None:
    front.ask(front.code(room), room)
    Busy(front, "email_visitor")
    assert front.mail() == []
    front.clock.on(minutes=1)
    assert [email.to for email in front.mail()] == [VERA[1]]
    front.clock.on(minutes=5)
    assert front.mail() == []


@pytest.mark.parametrize("by_admin", [False, True])
def test_nothing_is_deleted_while_the_waiting_emails_cant_be_taken_back(
    front: Front, room: str, by_admin: bool
) -> None:
    """The answer says that it isn't done, and it isn't: the page is still there for another try, which works."""
    visit = front.confirmed(front.code(room), room)
    [booking] = front.bookings()
    front.shop.call("POST", f"/bookings/{booking['id']}/approve", status=200, user="ada")
    front.shop.place.run_jobs()
    assert len(front.hooks.sent) == 1  # at the host, not sent yet

    def delete(status: int) -> Any:
        if by_admin:
            return front.shop.call("DELETE", f"{API}/visitors/{booking['id']}", status=status, user="ada")
        return front.send("/visit/forget", {"visit": visit}, status=status)

    Busy(front, "withdraw_visitor_emails")
    assert delete(503)["code"] == "database.busy"
    shown = front.visit(visit)
    assert (shown["state"], shown["name"], shown["leaving"]) == ("confirmed", VERA[0], False)
    assert (names(front), len(front.hooks.sent)) == ([VERA[0]], 1)
    assert delete(200) == {"stays": False, "later": 0}
    front.visit(visit, status=404)
    assert (names(front), front.hooks.sent) == ([], [])


@pytest.mark.parametrize("busy", [False, True])
@pytest.mark.parametrize("by_admin", [False, True])
def test_an_email_handed_over_between_taking_back_and_deleting_is_taken_back(
    front: Front, room: str, by_admin: bool, busy: bool
) -> None:
    """At once, before the host's own job sends it; by a job of ours when the host is too busy just then. The data is
    gone, so the answer is the same."""
    visit = front.confirmed(front.code(room), room)
    [booking] = front.bookings()
    front.shop.call("POST", f"/bookings/{booking['id']}/approve", status=200, user="ada")
    handed: list[int] = []

    def between() -> None:
        front.shop.place.run_jobs()
        handed.append(len(front.hooks.sent))

    Busy(front, "withdraw_visitor_emails", (2,) if busy else (), after=between)
    if by_admin:
        done = front.shop.call("DELETE", f"{API}/visitors/{booking['id']}", status=200, user="ada")
    else:
        done = front.send("/visit/forget", {"visit": visit}, status=200)
    assert (done, handed) == ({"stays": False, "later": 0}, [1])  # the approval's
    assert len(front.hooks.sent) == (1 if busy else 0)
    assert front.mail() == []


def test_an_email_too_late_for_a_busy_host_is_taken_back_a_minute_later(front: Front, room: str) -> None:
    """Its reader was forgotten while it was handed over, and the host was busy when it was to be taken back."""
    visit = front.confirmed(front.code(room), room)
    [booking] = front.bookings()
    front.shop.call("POST", f"/bookings/{booking['id']}/approve", status=200, user="ada")
    send = front.hooks.email_visitor

    def late(tenant_id: str, email: VisitorEmail) -> None:
        front.send("/visit/forget", {"visit": visit}, status=200)
        front.shop.place.run_jobs()  # what forgetting queued is done
        send(tenant_id, email)
        Busy(front, "withdraw_visitor_emails")

    front.hooks.email_visitor = late  # type: ignore[method-assign]
    front.shop.place.run_jobs()
    assert len(front.hooks.sent) == 1
    front.clock.on(minutes=1)
    assert front.mail() == []


# --- who reads the name -----------------------------------------------------------------------------------------------


def test_approvers_the_desk_and_admins_read_who_it_is_and_nobody_else(front: Front, room: str) -> None:
    front.shop.call(
        "PATCH", f"/resources/{room}", {"fields": {"responsible": [{"kind": "user", "id": "max"}]}}, status=200
    )
    front.confirmed(front.code(room), room, note="With 8 chairs")
    [booking] = front.bookings()
    asked = f"{API}/visitors?booking_id={booking['id']}"
    for user in ("ada", "desk"):
        [found] = front.shop.call("GET", asked, status=200, user=user)["items"]
        assert (found["name"], found["email"], found["note"]) == (*VERA, "With 8 chairs")
        assert found["email_confirmed"] is True
    assert front.shop.call("GET", asked, status=200, user="mia")["items"] == []


def test_the_visitors_data_is_in_no_booking_event_job_or_notice(front: Front, room: str) -> None:
    link = front.code(room)
    visit = front.confirmed(link, room, note="With 8 chairs")
    [booking] = front.bookings()
    front.shop.call("POST", f"/bookings/{booking['id']}/approve", status=200, user="ada")
    front.mail()
    with front.shop.place.session() as session, session.read() as s:
        events = [json.dumps([e.data, e.changes, e.comment], default=str) for e in s.scalars(select(Event))]
    with front.shop.place.scheduler.db.engine.connect() as connection:
        jobs = [json.dumps(p) for p in connection.scalars(select(Job.payload))]
    inbox = json.dumps(front.shop.call("GET", "/notices", status=200, user="ada"))
    for text in (*events, *jobs, inbox, json.dumps(booking)):
        for secret in ("Vera", "visitor.example", "chairs", link, visit):
            assert secret not in text


# --- without an email server ------------------------------------------------------------------------------------------


def test_without_email_an_approver_always_decides_and_the_address_is_the_way_back(front: Front, room: str) -> None:
    front.hooks.email = False
    link = front.code(room, needs_approval=False)
    shown = front.send("/link", {"link": link}, status=200)
    assert (shown["by_email"], shown["needs_approval"]) == (False, True)
    asked = front.ask(link, room)
    assert asked["next"] == "visit" and asked["visit"].startswith("visit#visit=")
    mine = front.visit(code_of(asked["visit"]))
    assert (mine["state"], mine["email_confirmed"]) == ("requested", False)
    [booking] = front.bookings()
    asked_about = f"{API}/visitors?booking_id={booking['id']}"
    assert front.shop.call("GET", asked_about, status=200, user="ada")["items"][0]["email_confirmed"] is False
    front.hooks.email = True  # set up later: an address nobody confirmed still gets nothing
    front.shop.call("POST", f"/bookings/{booking['id']}/approve", status=200, user="ada")
    assert front.mail() == []


def test_without_email_two_who_give_one_address_are_two_people(front: Front, room: str) -> None:
    """Anyone may type somebody else's address: it mustn't use up theirs."""
    front.hooks.email = False
    link = front.code(room)
    front.ask(link, room)
    front.ask(link, room, ELEVEN, NOON)
    assert len({booking["booked_for"] for booking in front.bookings()}) == 2


# --- the limits -------------------------------------------------------------------------------------------------------


def test_a_client_asks_ten_times_an_hour(front: Front, room: str) -> None:
    link = front.code(room)
    for n in range(10):
        front.ask(link, room, email=f"v{n}@visitor.example")
    refused = front.ask(link, room, status=429, email="v10@visitor.example")
    assert (refused["code"], refused["params"]) == ("products.visit_too_many", {"of": "client"})
    front.hooks.client = "laptop"
    front.ask(link, room, email="v10@visitor.example")
    front.hooks.client = "phone"
    front.clock.on(hours=1)
    front.ask(link, room, email="v11@visitor.example")


def test_a_link_is_asked_through_thirty_times_an_hour(front: Front, room: str) -> None:
    link = front.code(room)
    for n in range(30):
        front.hooks.client = f"client-{n}"
        front.ask(link, room, email=f"v{n}@visitor.example")
    front.hooks.client = "another"
    assert front.ask(link, room, status=429)["params"] == {"of": "link"}


def test_an_address_gets_three_emails_an_hour_and_the_answer_never_says_so(front: Front, room: str) -> None:
    link = front.code(room)
    answers = [front.ask(link, room) for _ in range(5)]
    assert all(answer == {"next": "email", "visit": None} for answer in answers)
    assert len(front.mail()) == 3
    front.clock.on(hours=1)
    front.ask(link, room)
    assert len(front.mail()) == 1


def test_an_address_written_in_wide_letters_is_the_same(front: Front, room: str) -> None:
    link = front.code(room)
    for email in (VERA[1], "ｖｅｒａ@visitor.example", "VERA@Visitor.example", "ｖera@visitor.example"):
        front.ask(link, room, email=email)
    assert len(front.mail()) == 3


def test_an_address_holds_five_bookings_ahead_and_only_its_owner_hears_it(front: Front, room: str) -> None:
    link = front.code(room, needs_approval=False)
    for n in range(5):
        front.confirmed(link, room, f"2027-03-15T{9 + n:02}:00:00Z", f"2027-03-15T{9 + n:02}:30:00Z")
        front.clock.on(minutes=61)
    front.hooks.client = "laptop"
    asked = front.ask(link, room, "2027-03-16T09:00:00Z", "2027-03-16T10:00:00Z")
    assert asked == {"next": "email", "visit": None}
    [email] = front.mail()
    refused = front.send("/visit/confirm", {"visit": code_of(email.url)}, status=409)
    assert (refused["code"], refused["params"]) == ("products.visit_ahead", {"max": 5})
    assert len(front.bookings()) == 5


def test_a_link_has_twenty_requests_waiting(front: Front, room: str) -> None:
    front.hooks.email = False
    link = front.code(room)
    for n in range(20):
        front.hooks.client = f"client-{n}"
        at = front.clock.at.replace(day=15, hour=7, minute=0) + timedelta(minutes=30 * n)
        front.ask(link, room, at.isoformat(), (at + timedelta(minutes=30)).isoformat())
        front.clock.on(minutes=5)
    front.hooks.client = "another"
    tuesday = ("2027-03-16T09:00:00Z", "2027-03-16T10:00:00Z")
    assert front.ask(link, room, *tuesday, status=429)["params"] == {"of": "waiting"}
    assert front.shop.call("GET", f"{API}/links", status=200)["items"][0]["waiting"] == 20
    front.shop.call("POST", f"/bookings/{front.bookings()[0]['id']}/decline", status=200)
    front.ask(link, room, *tuesday)


def test_forgetting_and_asking_again_passes_no_limit(front: Front, room: str) -> None:
    front.hooks.email = False
    link = front.code(room)
    for _ in range(10):
        visit = code_of(front.ask(link, room)["visit"])
        front.send("/visit/forget", {"visit": visit}, status=200)
    assert front.ask(link, room, status=429)["params"] == {"of": "client"}


# --- the clean-up -----------------------------------------------------------------------------------------------------


def test_what_is_kept_of_a_visitor_goes_with_time(front: Front, room: str) -> None:
    link = front.code(room)
    front.ask(link, room, email="never@visitor.example")
    front.mail()
    visit = front.confirmed(link, room, ELEVEN, NOON)
    until = front.visit(visit)["kept_until"]
    assert until == "2027-04-14T11:00:00Z"
    front.clock.on(hours=24)
    front.shop.place.run_jobs()
    with front.shop.place.session() as session, session.read() as s:
        assert [(row.name, row.client) for row in s.scalars(select(VisitRow))] == [("Vera Visitor", None)]
    front.clock.at = front.clock.at.replace(month=4, day=14, hour=10)
    front.shop.place.run_jobs()
    assert rows(front, VisitRow) == 1
    front.clock.on(hours=2)
    front.shop.place.run_jobs()
    assert rows(front, VisitRow) == 0 and rows(front, LinkCodeRow) == 1  # the link's own
    front.visit(visit, status=404)
    assert len(front.bookings()) == 1  # the booking stays, without a name


def test_a_booking_called_off_is_forgotten_thirty_days_after(front: Front, room: str) -> None:
    visit = front.confirmed(front.code(room), room)
    front.send("/visit/cancel", {"visit": visit}, status=200)
    with front.shop.place.session() as session, session.write() as s:  # the library stamps a change by the real clock
        s.execute(update(Booking).values(updated_at=front.clock.at))
    front.clock.on(days=29)
    front.shop.place.run_jobs()
    assert rows(front, VisitRow) == 1
    front.clock.on(days=2)
    front.shop.place.run_jobs()
    assert rows(front, VisitRow) == 0


def test_removing_equipment_or_the_tenant_leaves_no_row(front: Front, room: str) -> None:
    front.confirmed(front.code(room), room)
    assert rows(front, BookingLinkRow) == rows(front, VisitRow) == 1 and rows(front, LinkCodeRow) == 2
    front.shop.place.scheduler.delete_tenant("acme")
    assert rows(front, BookingLinkRow) == rows(front, VisitRow) == rows(front, LinkCodeRow) == 0


def test_removing_equipment_takes_the_links_and_visitors_with_it(front: Front, room: str) -> None:
    link = front.code(room)
    front.confirmed(link, room)
    with front.shop.place.session() as session:
        session.products.remove(EQUIPMENT)
    assert rows(front, BookingLinkRow) == rows(front, VisitRow) == rows(front, LinkCodeRow) == 0
    front.send("/link", {"link": link}, status=404)
