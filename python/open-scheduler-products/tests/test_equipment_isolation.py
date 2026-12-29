"""Tenant isolation of Equipment's routes (CLAUDE.md §4.12, mandatory for every endpoint): acme's admin with globex's
item, category, qualification or outage gets 404, lists never cross, and globex's records stay as they were."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.models import (
    EquipmentCategoryRow,
    EquipmentItemRow,
    EquipmentReminderRow,
    QualificationRow,
)

from .equipment_helpers import API, BASICS, EQUIPMENT, activate_equipment
from .helpers import OWNER
from .people_helpers import Place, place_at

HOURS: dict[str, Any] = {"weeks": [{"days": {"mon": [{"start": "01:00", "end": "02:00"}]}}]}
MARK = {"qualification_required": False}
WHEN = "start=2027-04-12T09:00:00Z&end=2027-04-12T10:00:00Z"
SOON = {"start": "2027-03-11T09:00:00Z", "end": "2027-03-11T10:00:00Z"}


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        activate_equipment(made)
        yield made


def _theirs(place: Place) -> dict[str, str]:
    """Globex with Equipment: an item marked and with its own hours, a qualification for it, and an outage."""

    def call(method: str, path: str, body: Any = None, *, status: int) -> Any:
        return place.call(method, path, body, status=status, tenant="globex")

    with place.scheduler.session("globex", User(id=OWNER)) as session:
        session.products.activate(EQUIPMENT, {}, parameters=BASICS)
    place.run_jobs()
    overview = call("GET", API, status=200)
    kind = next(c["resource_type_id"] for c in overview["categories"] if c["preset"] == "room")
    item = call("POST", "/resources", {"resource_type_id": kind, "name": "Room"}, status=201)["id"]
    site = call("POST", f"/workspaces/{overview['workspace_id']}/nodes", {"label": "North"}, status=201)["id"]
    body = {"resource_id": item, "parent_id": site}
    call("POST", f"/workspaces/{overview['workspace_id']}/nodes", body, status=201)
    room = next(c["booking_type_id"] for c in overview["categories"] if c["preset"] == "room")
    body = {"booking_type_id": room, "resources": [{"resource_id": item}], **SOON}
    booked = call("POST", "/bookings", body, status=201)["id"]  # the outage below overlaps it
    call("PATCH", f"{API}/items/{item}", {"qualification_required": True}, status=200)
    call("PUT", f"{API}/items/{item}/hours", HOURS, status=200)
    body = {"user_id": "mia", "target_kind": "item", "target_id": item}
    place.hooks.known.add("mia")
    held = call("POST", f"{API}/qualifications", body, status=201)["id"]
    outage = call("POST", f"{API}/items/{item}/out-of-service", {}, status=201)["id"]
    call("POST", f"{API}/categories", {"name": "Telescopes"}, status=201)
    return {"kind": kind, "item": item, "qualification": held, "outage": outage, "site": site, "booking": booked}


def _state(place: Place) -> list[Any]:
    paths = (API, f"{API}/hours", f"{API}/qualifications", f"{API}/outages", "/resources", "/calendars")
    return [place.call("GET", path, status=200, tenant="globex") for path in paths]


ROUTES: list[tuple[str, str, Any]] = [
    ("PATCH", "/categories/{kind}", MARK),
    ("PATCH", "/categories/{kind}", {"name": "Taken over"}),
    ("GET", "/categories/{kind}/hours", None),
    ("GET", "/items/{item}/hours", None),
    ("DELETE", "/categories/{kind}", None),
    ("PUT", "/categories/{kind}/hours", HOURS),
    ("DELETE", "/categories/{kind}/hours", None),
    ("GET", "/items/{item}", None),
    ("PATCH", "/items/{item}", MARK),
    ("PUT", "/items/{item}/hours", HOURS),
    ("PUT", "/categories/{kind}/rules", {"notice": {"min": "P1D"}, "duration": None}),
    ("PUT", "/items/{item}/rules", {"notice": {"min": "P1D"}, "duration": None}),
    ("POST", "/categories/{kind}/ids", None),
    ("DELETE", "/items/{item}/hours", None),
    ("POST", "/items/{item}/out-of-service", {}),
    ("POST", "/outages/{outage}/reopen", None),
    ("DELETE", "/groups/{site}", None),
    ("PATCH", "/qualifications/{qualification}", {"valid_until": None}),
    ("DELETE", "/qualifications/{qualification}", None),
]


def test_equipment_isolation(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place)
    for method, path, body in ROUTES:
        place.call(method, API + path.format(**ids), body, status=404)
    for kind, target in (("item", ids["item"]), ("category", ids["kind"])):
        body = {"user_id": "mia", "target_kind": kind, "target_id": target}
        place.call("POST", f"{API}/qualifications", body, status=422)
    imported = {"category_id": ids["kind"], "csv": "external_id,name\nr9,Room 9\n"}
    place.call("POST", f"{API}/items/import", imported, status=404)
    place.call("POST", f"{API}/import", {"parts": [imported]}, status=404)
    # an item of their category, or under their group, isn't made
    place.call("POST", f"{API}/items", {"category_id": ids["kind"], "name": "Mine"}, status=404)
    own = next(c["resource_type_id"] for c in place.call("GET", API, status=200)["categories"])
    body = {"category_id": own, "name": "Mine", "parent_id": ids["site"]}
    answer = place.call("POST", f"{API}/items", body, status=422)
    assert [(e["code"], e["path"]) for e in answer["errors"]] == [("reference.not_found", ["parent_id"])]
    assert place.call("GET", "/resources", status=200, params={"q": "Mine"})["items"] == []
    for key in ("category", "site"):
        place.call("GET", f"{API}/find?{WHEN}&{key}={ids['kind' if key == 'category' else 'site']}", status=422)
    assert _state(place) == before


def test_lists_and_settings_never_cross(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place)
    mine = place.call("GET", API, status=200)
    assert ids["kind"] not in {c["resource_type_id"] for c in mine["categories"]}
    assert mine["required_items"] == []
    assert place.call("GET", f"{API}/find?{WHEN}", status=200)["items"] == []
    for path in ("/qualifications", "/outages"):
        assert place.call("GET", f"{API}{path}", status=200)["items"] == []
    assert place.call("GET", f"{API}/qualifications/mine", status=200, user="mia")["items"] == []
    asked = f"{API}/out-of-service?booking_id={ids['booking']}"
    assert place.call("GET", asked, status=200, tenant="globex")["booking_ids"] == [ids["booking"]]
    assert place.call("GET", asked, status=200)["booking_ids"] == []
    listed = place.call("GET", f"{API}/qualifications", status=200, params={"current": True})
    assert listed["items"] == []
    closed = [{"start_date": "2027-03-15", "end_date": "2027-03-15"}]
    place.call("PUT", f"{API}/hours", {**HOURS, "holidays": [], "exceptions": closed}, status=200)
    place.call("POST", f"{API}/categories", {"name": "Cameras"}, status=201)
    place.call("POST", f"{API}/categories", {"name": "Telescopes"}, status=201)  # a name only globex has
    assert _state(place) == before


def test_deleting_a_tenant_leaves_no_row(place: Place) -> None:
    _theirs(place)
    place.scheduler.delete_tenant("globex")
    with place.scheduler.db.engine.connect() as connection:
        for model in (EquipmentCategoryRow, EquipmentItemRow, QualificationRow, EquipmentReminderRow):
            left = select(func.count()).select_from(model).where(model.tenant_id == "globex")
            assert connection.scalar(left) == 0
