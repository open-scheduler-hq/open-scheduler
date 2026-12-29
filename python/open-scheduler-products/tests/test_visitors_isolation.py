"""Tenant isolation of the booking links' routes (CLAUDE.md §4.12, M10 spec §6.5): acme's admin with globex's link or
visitor gets 404 or nothing. A public route has no tenant but its code's: globex's link, with acme's item in the body,
leads nowhere, and no code opens the other kind's routes."""

from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.hooks import User
from open_scheduler.storage import Database

from .equipment_helpers import API, BASICS, EQUIPMENT
from .helpers import OWNER
from .visitor_helpers import ELEVEN, TEN, Front, code_of, front_at


@pytest.fixture
def front(db: Database) -> Iterator[Front]:
    with front_at(db) as made:
        yield made


def _theirs(front: Front) -> dict[str, str]:
    """Globex with Equipment, a room with a link, and a visitor's request through it."""

    def call(method: str, path: str, body: Any = None, *, status: int) -> Any:
        return front.shop.place.call(method, path, body, status=status, tenant="globex")

    with front.shop.place.scheduler.session("globex", User(id=OWNER)) as session:
        session.products.activate(EQUIPMENT, {}, parameters=BASICS)
    front.shop.place.run_jobs()
    kind = next(c["resource_type_id"] for c in call("GET", API, status=200)["categories"] if c["preset"] == "room")
    item = call("POST", f"{API}/items", {"category_id": kind, "name": "Their room"}, status=201)["id"]
    link = call("POST", f"{API}/links", {"kind": "item", "target_id": item}, status=201)
    visit = front.confirmed(code_of(link["url"]), item)
    [booking] = front.bookings("globex")
    return {
        "kind": kind,
        "item": item,
        "link": link["id"],
        "code": code_of(link["url"]),
        "visit": visit,
        "visitor": booking["id"],
    }


def _state(front: Front) -> list[Any]:
    place = front.shop.place
    booking = front.bookings("globex")
    asked = f"{API}/visitors?booking_id={booking[0]['id']}"
    return [booking, *(place.call("GET", path, status=200, tenant="globex") for path in (f"{API}/links", asked))]


ROUTES: list[tuple[str, str, Any]] = [
    ("PATCH", "/links/{link}", {"active": False}),
    ("POST", "/links/{link}/new-address", None),
    ("DELETE", "/links/{link}", None),
    ("DELETE", "/visitors/{visitor}", None),
]


def test_another_organizations_links_and_visitors_are_out_of_reach(front: Front) -> None:
    ids = _theirs(front)
    before = _state(front)
    for method, path, body in ROUTES:
        front.shop.call(method, API + path.format(**ids), body, status=404)
    front.link(ids["item"], status=404, user=OWNER)
    front.link(ids["kind"], "category", status=404, user=OWNER)
    assert front.shop.call("GET", f"{API}/links", status=200)["items"] == []
    assert front.shop.call("GET", f"{API}/visitors?booking_id={ids['visitor']}", status=200)["items"] == []
    assert _state(front) == before


def test_a_code_opens_its_own_organization_alone(front: Front) -> None:
    ids = _theirs(front)
    before = _state(front)
    room = front.shop.item("Our room", "room")
    ours = front.code(room)
    for code, item in ((ours, ids["item"]), (ids["code"], room)):
        front.send("/times", {"link": code, "item_id": item, "day": "2027-03-15"}, status=404)
        front.send("/picture", {"link": code, "item_id": item}, status=404)
        front.ask(code, item, status=404)
    assert front.send("/link", {"link": ours}, status=200)["organization"] == "Acme"
    assert front.send("/link", {"link": ids["code"]}, status=200)["organization"] == "Globex"
    listed = front.send("/items", {"link": ours, "start": TEN, "end": ELEVEN}, status=200)["items"]
    assert [item["name"] for item in listed] == ["Our room"]
    front.hooks.off.add("globex")  # theirs is switched off: ours isn't
    front.send("/link", {"link": ours}, status=200)
    front.send("/link", {"link": ids["code"]}, status=404)
    front.hooks.off.clear()
    assert _state(front) == before


def test_deleting_ones_data_here_leaves_what_another_organization_keeps(front: Front) -> None:
    """The same address there: each organization keeps its own."""
    ids = _theirs(front)
    before = _state(front)
    room = front.shop.item("Our room", "room")
    ours = front.confirmed(front.code(room), room)
    assert front.visit(ours)["email"] == front.visit(ids["visit"])["email"]
    assert front.visit(ours)["forgetting"]["now"] == 1
    front.send("/visit/forget", {"visit": ours}, status=200)
    front.visit(ours, status=404)
    assert _state(front) == before


def test_a_links_code_opens_no_visit_and_a_visits_no_link(front: Front) -> None:
    room = front.shop.item("Our room", "room")
    link = front.code(room)
    visit = front.confirmed(link, room)
    for path in ("/visit", "/visit/confirm", "/visit/cancel", "/visit/forget"):
        assert front.send(path, {"visit": link}, status=404)["code"] == "products.visit_gone"
    assert front.send("/link", {"link": visit}, status=404)["code"] == "products.link_gone"
    assert front.visit(visit)["state"] == "requested"
