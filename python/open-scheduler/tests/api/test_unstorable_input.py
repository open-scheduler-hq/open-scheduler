"""Input the databases can't store, or Python can't convert to UTC, is a 422 on both databases, never a 500.

PostgreSQL refuses NUL characters in text and NaN or Infinity in JSON, where SQLite would store them; a timestamp
whose offset takes it out of the years 1–9999 has no UTC value. `tests/test_schemas.py` covers every input field;
these tests check the HTTP answers, including the query filters.
"""

from fastapi.testclient import TestClient

from .build import at, booking_body, error_items, lab

JSON = {"Content-Type": "application/json"}


def test_nul_characters_are_invalid(client: TestClient) -> None:
    response = client.post("/v1/workspaces", json={"name": "Lab\u0000A"})
    assert error_items(response) == [("value.invalid", ["name"])]
    assert response.json()["errors"][0]["params"] == {"reason": "nul_character"}
    for metadata in ({"note": "a\u0000b"}, {"no\u0000te": 1}, {"deep": [{"note": "\u0000"}]}):
        response = client.post("/v1/workspaces", json={"name": "Lab", "metadata": metadata})
        assert error_items(response) == [("value.invalid", ["metadata"])], metadata


def test_nul_characters_are_invalid_in_filters(client: TestClient) -> None:
    ids = lab(client)
    lists = [
        ("/v1/workspaces", {}),
        ("/v1/resource-types", {}),
        ("/v1/resources", {}),
        ("/v1/booking-types", {"workspace_id": ids.workspace}),
        ("/v1/bookings", {"workspace_id": ids.workspace}),
    ]
    for path, params in lists:
        response = client.get(path, params={**params, "external_id": "ext\u0000"})
        assert error_items(response) == [("value.invalid", ["external_id"])], path
    assert error_items(client.get("/v1/resources", params={"q": "Micro\u0000"})) == [("value.invalid", ["q"])]


def test_nul_characters_are_invalid_in_quota_subjects(client: TestClient) -> None:
    """A balance's subjects are checked per quota (resource ids, user ids), the lists' subject filters as text."""
    ids = lab(client)
    for per, subject in (("user", "alice"), ("resource", ids.resource)):
        body = {"workspace_id": ids.workspace, "name": per, "booking_type_ids": [ids.booking_type], "unit": "bookings"}
        quota = client.post("/v1/quotas", json={**body, "per": per, "period": "year", "allowance": 3}).json()["id"]
        response = client.get(f"/v1/quotas/{quota}/balances", params={"subject": [subject, "a\u0000b"]})
        assert error_items(response) == [("value.invalid", ["subject", 1])], per
        assert response.json()["errors"][0]["params"] == {"reason": "nul_character"}
        for path in (f"/v1/quotas/{quota}/grants", f"/v1/quotas/{quota}/allowances"):
            assert error_items(client.get(path, params={"subject": "a\u0000b"})) == [("value.invalid", ["subject"])]


def test_numbers_json_doesnt_allow_are_invalid(client: TestClient) -> None:
    """Python's JSON parser reads NaN, Infinity and -Infinity, and reads 1e400 as Infinity."""
    ids = lab(client)
    for number in ("NaN", "Infinity", "-Infinity", "1e400"):
        raw = f'{{"name": "Lab", "metadata": {{"x": {number}}}}}'
        response = client.post("/v1/workspaces", content=raw, headers=JSON)
        assert error_items(response) == [("value.invalid", ["metadata"])], number
        raw = f'{{"resource_type_id": "{ids.resource_type}", "name": "Scope", "fields": {{"x": [{number}]}}}}'
        response = client.post("/v1/resources", content=raw, headers=JSON)
        assert error_items(response) == [("value.invalid", ["fields"])], number


def test_a_timestamp_outside_the_years_1_to_9999_in_utc_is_invalid(client: TestClient) -> None:
    ids = lab(client)
    early, late = "0001-01-01T00:00:00+01:00", "9999-12-31T23:59:59-01:00"
    response = client.post("/v1/bookings", json=booking_body(ids, early, at(10)))
    assert error_items(response) == [("value.invalid", ["start"])]
    assert response.json()["errors"][0]["params"] == {"reason": "out_of_range"}
    assert error_items(client.post("/v1/bookings", json=booking_body(ids, at(9), late))) == [("value.invalid", ["end"])]
    timeline = f"/v1/workspaces/{ids.workspace}/timeline"
    assert error_items(client.get(timeline, params={"from": early, "to": at(10)})) == [("value.invalid", ["from"])]


def test_the_first_and_last_hours_in_utc_are_fine(client: TestClient) -> None:
    ids = lab(client)
    first = client.post("/v1/bookings", json=booking_body(ids, "0001-01-01T00:00:00Z", "0001-01-01T01:00:00Z"))
    assert first.status_code == 201, first.text
    last = client.post("/v1/bookings", json=booking_body(ids, "9999-12-31T22:00:00+00:00", "9999-12-31T23:00:00Z"))
    assert last.status_code == 201, last.text
    assert (last.json()["start"], last.json()["end"]) == ("9999-12-31T22:00:00Z", "9999-12-31T23:00:00Z")
    timeline = f"/v1/workspaces/{ids.workspace}/timeline"
    window = client.get(timeline, params={"from": "0001-01-01T00:00:00Z", "to": "0001-01-02T00:00:00Z"})
    assert window.status_code == 200, window.text
    assert [b["id"] for b in window.json()["bookings"]] == [first.json()["id"]]
