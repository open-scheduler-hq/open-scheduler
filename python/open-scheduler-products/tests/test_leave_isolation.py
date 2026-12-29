"""Tenant isolation of Leave's routes (CLAUDE.md §4.12, mandatory for every endpoint): acme's admin with globex's
person, quota, location or leave type gets 404, the defaults never cross, and globex's rows stay as they were."""

from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.hooks import User
from open_scheduler.storage import Database

from .helpers import OWNER
from .leave_helpers import activate_leave
from .people_helpers import LOCATIONS, PEOPLE, Place, place_at

LEAVE_API = "/plugins/products/leave"


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        activate_leave(made)
        yield made


def theirs(place: Place) -> dict[str, Any]:
    """Globex with Leave: its person, quota, location and a leave type."""
    with place.scheduler.session("globex", User(id=OWNER)) as session:
        workspace = session.products.activate(
            "products.leave", {}, parameters={"country": "DE", "time_zone": "Europe/Berlin", "language": "en"}
        ).workspace
    place.run_jobs()
    person = place.call("POST", PEOPLE, {"name": "Gina"}, status=201, tenant="globex")
    [location] = place.call("GET", LOCATIONS, status=200, tenant="globex")["items"]
    [quota] = place.call("GET", "/quotas", status=200, tenant="globex", params={"workspace_id": str(workspace.id)})[
        "items"
    ]
    types = place.call("GET", "/booking-types", status=200, tenant="globex", params={"workspace_id": str(workspace.id)})
    return {"person": person["id"], "quota": quota["id"], "location": location["id"], "type": types["items"][0]["id"]}


ROUTES = [
    ("PUT", "/defaults/{quota}/{location}", {"amount": 1}),
    ("GET", "/people/{person}/allowances", None),
    ("PUT", "/people/{person}/allowances/{quota}", {"amount": 1}),
    ("DELETE", "/people/{person}/allowances/{quota}", None),
    ("PUT", "/types/{type}/allowance", {}),
    ("PUT", "/types/{type}/allowance", {"own": {"amount": 5}}),
]


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
def test_leave_isolation(place: Place, method: str, path: str, body: Any) -> None:
    ids = theirs(place)
    place.call(method, LEAVE_API + path.format(**ids), body, status=404)
    defaults = place.call("GET", f"{LEAVE_API}/defaults", status=200, tenant="globex")["items"]
    assert [d["amount"] for d in defaults if d["quota_id"] == ids["quota"]] == [30]
    mine = place.call("GET", f"{LEAVE_API}/defaults", status=200)["items"]
    assert ids["quota"] not in {d["quota_id"] for d in mine}


def test_a_type_never_counts_against_another_organizations_allowance(place: Place) -> None:
    ids = theirs(place)
    [mine] = place.call("GET", "/quotas", status=200, params={"workspace_id": _leave(place)})["items"]
    body = {"quota_id": ids["quota"]}
    path = f"{LEAVE_API}/types/{mine['booking_type_ids'][0]}/allowance"
    for query in ("", "?dry_run=true"):
        assert place.call("PUT", path + query, body, status=404)["code"] == "products.not_a_leave_quota"
    place.call("POST", f"{LEAVE_API}/types", {"name": "Sabbatical", "allowance": body}, status=404)
    kept = place.call("GET", f"/quotas/{ids['quota']}", status=200, tenant="globex")
    assert mine["booking_type_ids"][0] not in kept["booking_type_ids"]


def test_the_leave_year_is_the_callers_organizations_alone(place: Place) -> None:
    ids = theirs(place)
    before = place.call("GET", f"/quotas/{ids['quota']}", status=200, tenant="globex")
    body = {"year_start_month": 4, "part_time_days": 4}
    [changed] = place.call("PUT", f"{LEAVE_API}/year", body, status=200)["items"]
    assert changed["workspace_id"] == _leave(place) and changed["year_start_month"] == 4
    assert place.call("GET", f"/quotas/{ids['quota']}", status=200, tenant="globex") == before
    missing = place.call("PUT", f"{LEAVE_API}/year", body, status=409, tenant="initech")
    assert missing["code"] == "products.leave_not_active"


def _leave(place: Place) -> str:
    with place.session() as session:
        return str(session.products.workspace_ids()["products.leave"])
