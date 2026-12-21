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
    call("POST", f"/workspaces/{overview['workspace_id']}/nodes", {"resource_id": item}, status=201)
    call("PATCH", f"{API}/items/{item}", {"qualification_required": True}, status=200)
    call("PUT", f"{API}/items/{item}/hours", HOURS, status=200)
    body = {"user_id": "mia", "target_kind": "item", "target_id": item}
    place.hooks.known.add("mia")
    held = call("POST", f"{API}/qualifications", body, status=201)["id"]
    outage = call("POST", f"{API}/items/{item}/out-of-service", {}, status=201)["id"]
    return {"kind": kind, "item": item, "qualification": held, "outage": outage}


def _state(place: Place) -> list[Any]:
    paths = (API, f"{API}/hours", f"{API}/qualifications", f"{API}/outages", "/resources", "/calendars")
    return [place.call("GET", path, status=200, tenant="globex") for path in paths]


ROUTES: list[tuple[str, str, Any]] = [
    ("PATCH", "/categories/{kind}", MARK),
    ("DELETE", "/categories/{kind}", None),
    ("PUT", "/categories/{kind}/hours", HOURS),
    ("DELETE", "/categories/{kind}/hours", None),
    ("PATCH", "/items/{item}", MARK),
    ("PUT", "/items/{item}/hours", HOURS),
    ("DELETE", "/items/{item}/hours", None),
    ("POST", "/items/{item}/out-of-service", {}),
    ("POST", "/outages/{outage}/reopen", None),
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
    assert _state(place) == before


def test_lists_and_settings_never_cross(place: Place) -> None:
    ids = _theirs(place)
    before = _state(place)
    mine = place.call("GET", API, status=200)
    assert ids["kind"] not in {c["resource_type_id"] for c in mine["categories"]}
    assert mine["required_items"] == []
    for path in ("/qualifications", "/outages"):
        assert place.call("GET", f"{API}{path}", status=200)["items"] == []
    assert place.call("GET", f"{API}/qualifications/mine", status=200, user="mia")["items"] == []
    place.call("PUT", f"{API}/hours", HOURS, status=200)
    place.call("POST", f"{API}/categories", {"name": "Cameras"}, status=201)
    assert _state(place) == before


def test_deleting_a_tenant_leaves_no_row(place: Place) -> None:
    _theirs(place)
    place.scheduler.delete_tenant("globex")
    with place.scheduler.db.engine.connect() as connection:
        for model in (EquipmentCategoryRow, EquipmentItemRow, QualificationRow, EquipmentReminderRow):
            left = select(func.count()).select_from(model).where(model.tenant_id == "globex")
            assert connection.scalar(left) == 0
