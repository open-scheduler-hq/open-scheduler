"""The vacation and staffing templates share their people (M8 spec §8.3 "Shared people"; part G plan, decision 5):
one Person type, one working week and eight people per tenant, whichever is applied first and however often; another
tenant gets its own; leave in the vacation workspace lowers capacity in staffing."""

import pytest
from fastapi.testclient import TestClient

from open_scheduler.storage import Database

from .helpers import apply, call, client_at

PEOPLE = ("anna", "ben", "chiara", "david", "elif", "felix", "grace", "hannah")


def shared(client: TestClient, tenant: str = "acme") -> tuple[list[str], list[str], list[str]]:
    headers = {"X-Tenant": tenant}
    types = call(client, "GET", "/resource-types", status=200, params={"limit": 100}, headers=headers)["items"]
    calendars = call(client, "GET", "/calendars", status=200, params={"limit": 100}, headers=headers)["items"]
    resources = call(client, "GET", "/resources", status=200, params={"limit": 500}, headers=headers)["items"]
    return (
        [t["external_id"] for t in types if t["external_id"] == "templates.person"],
        [c["external_id"] for c in calendars if c["external_id"] == "templates.working_week"],
        sorted(r["external_id"] for r in resources if (r["external_id"] or "").startswith("templates.person.")),
    )


EXPECTED = (["templates.person"], ["templates.working_week"], [f"templates.person.{k}" for k in PEOPLE])


@pytest.mark.parametrize("order", [("vacation", "staffing"), ("staffing", "vacation"), ("vacation", "vacation")])
def test_one_set_of_people_whatever_the_order(db: Database, order: tuple[str, str]) -> None:
    with client_at(db) as client:
        first = apply(client, order[0])
        second = apply(client, order[1], left_out=True)
        assert shared(client) == EXPECTED
        assert [second["refs"][k] for k in PEOPLE] == [first["refs"][k] for k in PEOPLE]


def test_each_tenant_has_its_own(db: Database) -> None:
    with client_at(db) as client:
        acme = apply(client, "vacation")
        globex = call(
            client,
            "POST",
            "/templates/apply",
            {"template": "templates.staffing"},
            status=201,
            headers={"X-Tenant": "globex"},
        )
        assert shared(client) == EXPECTED and shared(client, "globex") == EXPECTED
        assert {acme["refs"][k] for k in PEOPLE}.isdisjoint(globex["refs"][k] for k in PEOPLE)


def test_vacation_lowers_staffing_capacity(db: Database) -> None:
    with client_at(db) as client:
        vacation = apply(client, "vacation", samples=False)
        staffing = apply(client, "staffing", samples=False)
        body = {
            "booking_type_id": vacation["refs"]["vacation"],
            "resources": [{"resource_id": vacation["refs"]["anna"]}],
            "start": "2027-04-12T22:00:00Z",
            "end": "2027-04-13T22:00:00Z",
            "status": "confirmed",
        }
        call(client, "POST", "/bookings", body, status=201)
        params = {"from": "2027-04-12T22:00:00Z", "to": "2027-04-13T22:00:00Z"}
        read = call(client, "GET", f"/workspaces/{staffing['workspace']['id']}/utilization", status=200, params=params)
        (anna,) = [r for r in read["resources"] if r["resource_id"] == staffing["refs"]["anna"]]
        assert [v["state"] for v in anna["values"]] == ["away"]
