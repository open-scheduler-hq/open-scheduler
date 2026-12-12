"""`GET /v1/workspaces/{id}/bridge-days` (M8 spec §4.6; plan decision 25)."""

from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import call, create, error_items, problem
from .conftest import HeaderHooks

NOW = datetime(2027, 3, 1, 9, tzinfo=UTC)


@pytest.fixture
def client(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False, clock=lambda: NOW)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


def team(client: TestClient) -> tuple[str, str, str]:
    """A Berlin workspace, Alice in its tree on German holidays, and Bob outside it."""
    workspace = create(client, "/workspaces", {"name": "Team", "time_zone": "Europe/Berlin"})["id"]
    hours = [{"start": "09:00", "end": "17:00"}]
    days = {day: hours for day in ("mon", "tue", "wed", "thu", "fri")}
    body = {"name": "Germany", "time_zone": "Europe/Berlin", "weeks": [{"days": days}], "holidays": [{"country": "DE"}]}
    calendar = create(client, "/calendars", body)
    person = create(client, "/resource-types", {"name": "Person", "calendar_id": calendar["id"]})["id"]
    alice = create(client, "/resources", {"resource_type_id": person, "name": "Alice"})["id"]
    bob = create(client, "/resources", {"resource_type_id": person, "name": "Bob"})["id"]
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": alice})
    return workspace, alice, bob


def test_may_has_one_bridge_day(client: TestClient) -> None:
    workspace, alice, _ = team(client)
    params = {"resource": alice, "from": "2027-05-01", "to": "2027-05-31"}
    found = call(client, "GET", f"/workspaces/{workspace}/bridge-days", params=params, status=200)
    assert found == {
        "items": [
            {
                "take": ["2027-05-07"],
                "off": {"from": "2027-05-06", "to": "2027-05-09", "days": 4},
                "holidays": ["Ascension Day"],
            }
        ]
    }
    german = call(client, "GET", f"/workspaces/{workspace}/bridge-days", params=params | {"locale": "de"}, status=200)
    assert german["items"][0]["holidays"] == ["Christi Himmelfahrt"]


def test_the_refusals(client: TestClient, hooks: HeaderHooks) -> None:
    workspace, alice, bob = team(client)
    path = f"/v1/workspaces/{workspace}/bridge-days"
    backwards = client.get(path, params={"resource": alice, "from": "2027-06-01", "to": "2027-05-01"})
    assert error_items(backwards) == [("bridge.window", ["to"])]
    assert client.get(path, params={"resource": alice, "max_days": 4}).status_code == 422
    assert error_items(client.get(path)) == [("value.invalid", ["resource"])]
    problem(client.get(path, params={"resource": bob}), 404, "not_found")
    hooks.deny = {"workspace.view"}
    assert client.get(path, params={"resource": alice}).status_code in (403, 404)


def test_dates_at_the_ends_of_the_calendar_are_out_of_range(client: TestClient) -> None:
    """Deferred finding 323: the 14 days looked at around the window, or a year from a date given alone, went past
    year 1 or 9999: a 500."""
    workspace, alice, _ = team(client)
    path = f"/v1/workspaces/{workspace}/bridge-days"
    for params, at in (
        ({"from": "0001-01-01", "to": "0002-01-31"}, "from"),
        ({"from": "9998-06-01", "to": "9999-12-31"}, "to"),
        ({"from": "9999-06-01"}, "from"),
        ({"to": "0001-06-01"}, "to"),
    ):
        refused = client.get(path, params={"resource": alice, **params})
        assert error_items(refused) == [("value.invalid", [at])], params


def test_a_window_given_by_one_end_is_a_year_long_and_at_most_366_days(client: TestClient) -> None:
    """Deferred finding 325: a window given only by its first day ran to 31 December of this year, and one given only
    by its last day began on 1 January: refused when that was in another year. And 367 days passed."""
    workspace, alice, _ = team(client)
    path = f"/workspaces/{workspace}/bridge-days"
    for params in ({"from": "2028-03-01"}, {"to": "2026-06-30"}, {"from": "2027-01-01", "to": "2028-01-01"}):
        call(client, "GET", path, params={"resource": alice, **params}, status=200)
    too_long = client.get(f"/v1{path}", params={"resource": alice, "from": "2027-01-01", "to": "2028-01-02"})
    assert error_items(too_long) == [("bridge.window", ["to"])]
