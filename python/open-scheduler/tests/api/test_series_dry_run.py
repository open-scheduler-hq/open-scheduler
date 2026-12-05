"""Dry runs of series writes (M5 spec §7.1): `POST` and `PATCH /v1/series` take `?dry_run=true`. Everything runs and
nothing is kept: no series, no occurrence, no event; the answer is the write's, with 200 and no `ETag`."""

from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import Lab, booking_body, call, create, lab, problem
from .conftest import HeaderHooks

DRY = {"dry_run": "true"}


def when(day: int, hour: int = 9) -> str:
    """A time in January 2030, ahead of any clock the tests run on (January 7, 2030 is a Monday)."""
    return f"2030-01-{day:02d}T{hour:02d}:00:00Z"


def series_body(place: Lab, rule: str = "FREQ=WEEKLY;COUNT=3", **extra: Any) -> dict[str, Any]:
    return {**booking_body(place, when(7), when(7, 11)), "rule": rule, "time_zone": "UTC", **extra}


def last_seq(db: Database) -> int:
    with db.session("acme") as s:
        return s.scalar(select(func.max(Event.seq))) or 0


def kept(client: TestClient, place: Lab) -> tuple[list[str], list[str]]:
    """The workspace's series and bookings, by id."""
    params = {"workspace_id": place.workspace}
    series = call(client, "GET", "/series", status=200, params=params)["items"]
    window = {**params, "from": "2030-01-01T00:00:00Z", "to": "2030-02-01T00:00:00Z"}
    bookings = call(client, "GET", "/bookings", status=200, params=window)["items"]
    return [s["id"] for s in series], [b["id"] for b in bookings]


def test_a_dry_run_create_answers_the_series_and_keeps_nothing(db: Database, client: TestClient) -> None:
    place = lab(client)
    seq = last_seq(db)
    response = client.post("/v1/series", params=DRY, json=series_body(place))
    assert response.status_code == 200, response.text
    assert "etag" not in response.headers
    answer = response.json()
    assert [b["start"] for b in answer["bookings"]] == [when(7), when(14), when(21)]
    assert (answer["rule"], answer["skipped"]) == ("FREQ=WEEKLY;COUNT=3", [])
    assert kept(client, place) == ([], [])
    assert last_seq(db) == seq


def test_a_dry_run_reports_collisions_as_the_write_would(client: TestClient) -> None:
    place = lab(client)
    taken = create(client, "/bookings", booking_body(place, when(14, 10), when(14, 12)))
    body = problem(client.post("/v1/series", params=DRY, json=series_body(place)), 409, "series.rejected")
    assert [o["recurrence_id"] for o in body["occurrences"]] == [when(14)]
    skipping = call(client, "POST", "/series", series_body(place, on_conflict="skip"), status=200, params=DRY)
    assert ([o["recurrence_id"] for o in skipping["skipped"]], len(skipping["bookings"])) == ([when(14)], 2)
    assert kept(client, place) == ([], [taken["id"]])


def test_a_dry_run_patch_answers_the_change_and_keeps_the_series(db: Database, client: TestClient) -> None:
    place = lab(client)
    made = create(client, "/series", series_body(place, description="Old"))
    before = kept(client, place)
    seq = last_seq(db)
    response = client.patch(f"/v1/series/{made['id']}", params=DRY, json={"description": "New"})
    assert response.status_code == 200, response.text
    assert "etag" not in response.headers
    assert {b["description"] for b in response.json()["bookings"]} == {"New"}
    stored = call(client, "GET", f"/series/{made['id']}", status=200)
    assert (stored["description"], stored["version"]) == ("Old", made["version"])

    moved = call(client, "PATCH", f"/series/{made['id']}", {"rule": "FREQ=WEEKLY;COUNT=2"}, status=200, params=DRY)
    assert moved["id"] != made["id"]  # a schedule change answers the new series
    assert call(client, "GET", f"/series/{made['id']}", status=200)["rule"] == "FREQ=WEEKLY;COUNT=3"
    assert kept(client, place) == before
    assert last_seq(db) == seq


def test_a_dry_run_honours_if_match_and_permissions(client: TestClient, hooks: HeaderHooks) -> None:
    place = lab(client)
    made = create(client, "/series", series_body(place))
    stale = client.patch(
        f"/v1/series/{made['id']}", params=DRY, json={"description": "New"}, headers={"If-Match": '"9"'}
    )
    problem(stale, 412, "series.stale")
    hooks.deny = {"booking.create"}
    problem(client.post("/v1/series", params=DRY, json=series_body(place)), 403, "forbidden")
    hooks.deny = {"booking.update"}
    problem(client.patch(f"/v1/series/{made['id']}", params=DRY, json={"description": "New"}), 403, "forbidden")
