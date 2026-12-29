"""`POST /v1/quotas/{id}/carry-over`: a workspace admin carries one period over on demand."""

from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import call, error_items, problem
from .conftest import HeaderHooks
from .test_quotas_api import annual_leave, office

NOW = datetime(2028, 1, 10, 9, tzinfo=UTC)


@pytest.fixture
def client(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False, clock=lambda: NOW)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


def test_an_admin_carries_last_year_over(client: TestClient) -> None:
    team = office(client)
    quota = annual_leave(client, team, carry_over={"max": 5}, allowance=25)
    found = call(client, "POST", f"/quotas/{quota['id']}/carry-over", {"period": "2027-06-01"}, status=200)
    assert found == {"created": 1, "updated": 0, "unchanged": 0}
    grants = call(client, "GET", f"/quotas/{quota['id']}/grants", status=200)["items"]
    assert [(g["amount"], g["carried_from"], g["valid_until"]) for g in grants] == [(5, "2027-01-01", None)]
    assert grants[0]["note"] == "Carried over from 2027"
    problem(client.patch(f"/v1/quota-grants/{grants[0]['id']}", json={"amount": 1}), 409, "grant.carried_over")
    problem(client.delete(f"/v1/quota-grants/{grants[0]['id']}"), 409, "grant.carried_over")
    again = call(client, "POST", f"/quotas/{quota['id']}/carry-over", {}, status=200)  # default: the year before
    assert again == {"created": 0, "updated": 0, "unchanged": 1}


def test_the_refusals(client: TestClient, hooks: HeaderHooks) -> None:
    team = office(client)
    plain = annual_leave(client, team)
    problem(
        client.post(f"/v1/quotas/{plain['id']}/carry-over", json={"period": "2027-06-01"}), 409, "quota.no_carry_over"
    )
    quota = annual_leave(client, team, name="Carried", carry_over={})
    assert error_items(client.post(f"/v1/quotas/{quota['id']}/carry-over", json={"period": "2028-01-01"})) == [
        ("value.invalid", ["period"])
    ]
    assert client.post(f"/v1/quotas/{quota['id']}/carry-over", json={"period": "soon"}).status_code == 422
    hooks.deny = {"quota.write"}
    problem(client.post(f"/v1/quotas/{quota['id']}/carry-over", json={"period": "2027-06-01"}), 403, "forbidden")


def test_the_answer_has_no_counts_when_they_would_tell_about_private_bookings(
    client: TestClient, hooks: HeaderHooks
) -> None:
    team = office(client)
    quota = annual_leave(client, team, carry_over={"max": 5}, allowance=25)
    call(client, "PATCH", f"/booking-types/{quota['booking_type_ids'][0]}", {"privacy": "private"}, status=200)
    hooks.deny = {"workspace.view_private"}
    path = f"/quotas/{quota['id']}/carry-over"
    done = call(client, "POST", path, {"period": "2027-06-01"}, status=200)
    assert done == {"created": None, "updated": None, "unchanged": None}
    hooks.deny = set()
    assert call(client, "POST", path, {}, status=200) == {"created": 0, "updated": 0, "unchanged": 1}


def test_the_core_schedule_runs_for_the_callers_tenant(client: TestClient) -> None:
    response = client.post("/v1/schedules/quotas.carry_over/run")
    assert response.status_code == 202, response.text
    assert response.json()["name"] == "quotas.carry_over"


def test_the_next_years_balance_shows_what_was_carried_over(client: TestClient) -> None:
    team = office(client)
    quota = annual_leave(client, team, carry_over={"max": 5}, allowance=25)
    call(client, "POST", f"/quotas/{quota['id']}/carry-over", {"period": "2027-06-01"}, status=200)
    balance = call(client, "GET", f"/quotas/{quota['id']}/balances?date=2028-01-10", status=200)["items"][0]
    assert (balance["granted"], balance["carried_over"]) == (5, 5)  # M10 spec §3.10
