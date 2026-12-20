"""Locations (M10 spec §4.3): each a calendar with its holidays, week, extra days off and time zone, managed with
`products.location_manage`, read by every member; one people work at, or the last, isn't deleted."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.directory import ensure_directory
from open_scheduler_products.models import DirectoryRow, LocationRow

from .helpers import OWNER
from .people_helpers import BERLIN, LOCATIONS, Place, place_at

MON_TO_FRI = {day: [{"start": "08:00", "end": "16:00"}] for day in ("mon", "tue", "wed", "thu", "fri")}
VIENNA: dict[str, Any] = {
    "name": "Vienna",
    "country": "AT",
    "region": None,
    "time_zone": "Europe/Vienna",
    "weeks": [{"days": MON_TO_FRI}],
    "days_off": [{"start_date": "2027-12-24", "end_date": "2027-12-24", "name": "Christmas Eve"}],
}


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        made.grant("hr", "products.location_manage")
        yield made


def person_type_id(place: Place) -> str:
    found = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})
    return found["items"][0]["id"]


def test_a_location_manager_adds_and_edits_a_location(place: Place) -> None:
    made = place.call("POST", LOCATIONS, VIENNA, status=201, user="hr")
    assert {k: made[k] for k in ("name", "country", "region", "time_zone", "position", "people")} == {
        "name": "Vienna",
        "country": "AT",
        "region": None,
        "time_zone": "Europe/Vienna",
        "position": 1,
        "people": 0,
    }
    assert made["days_off"][0]["start_date"] == "2027-12-24"
    calendar = place.call("GET", f"/calendars/{made['id']}", status=200)
    assert [(h["country"], h["subdivision"]) for h in calendar["holidays"]] == [("AT", None)]
    listed = place.call("GET", LOCATIONS, status=200, user="member")["items"]
    assert [item["name"] for item in listed] == ["Main office", "Vienna"]
    changed = place.call("PATCH", f"{LOCATIONS}/{made['id']}", {"name": "Wien", "region": "9"}, status=200, user="hr")
    assert (changed["name"], changed["region"]) == ("Wien", "9")
    moved = place.call("PATCH", f"{LOCATIONS}/{made['id']}", {"position": 0}, status=200, user="hr")
    assert moved["position"] == 0
    assert [item["name"] for item in place.call("GET", LOCATIONS, status=200)["items"]] == ["Wien", "Main office"]


def test_a_member_reads_but_cannot_change_locations(place: Place) -> None:
    place.call("POST", LOCATIONS, VIENNA, status=403, user="member")
    [main] = place.call("GET", LOCATIONS, status=200, user="member")["items"]
    place.call("PATCH", f"{LOCATIONS}/{main['id']}", {"name": "X"}, status=403, user="member")
    place.call("DELETE", f"{LOCATIONS}/{main['id']}", status=403, user="member")


def test_a_location_in_use_or_the_last_cannot_be_deleted(place: Place) -> None:
    [main] = place.call("GET", LOCATIONS, status=200)["items"]
    assert place.call("DELETE", f"{LOCATIONS}/{main['id']}", status=409, user="hr")["code"] == "products.location_last"
    vienna = place.call("POST", LOCATIONS, VIENNA, status=201, user="hr")
    body = {"resource_type_id": person_type_id(place), "name": "Anna", "fields": {"location": vienna["id"]}}
    anna = place.call("POST", "/resources", body, status=201)
    assert place.call("GET", LOCATIONS, status=200)["items"][1]["people"] == 1
    gone = place.call("DELETE", f"{LOCATIONS}/{vienna['id']}", status=409, user="hr")
    assert gone["code"] == "products.location_in_use"
    place.call("PATCH", f"/resources/{anna['id']}", {"fields": {"location": main["id"]}}, status=200)
    place.call("DELETE", f"{LOCATIONS}/{vienna['id']}", status=204, user="hr")
    place.call("GET", f"/calendars/{vienna['id']}", status=404)
    place.call("DELETE", f"{LOCATIONS}/{uuid.uuid4()}", status=404, user="hr")


def test_deleting_the_first_location_makes_the_next_one_first(place: Place) -> None:
    [main] = place.call("GET", LOCATIONS, status=200)["items"]
    vienna = place.call("POST", LOCATIONS, VIENNA, status=201, user="hr")
    place.call("DELETE", f"{LOCATIONS}/{main['id']}", status=204, user="hr")
    with place.session() as session, session.read() as s:
        assert s.scalars(select(DirectoryRow.first_location_id)).one() == uuid.UUID(vienna["id"])


def test_the_location_field_refuses_an_unknown_or_foreign_id(place: Place) -> None:
    with place.scheduler.session("globex", User(id=OWNER)) as session:
        ensure_directory(session, BERLIN)
        with session.read() as s:
            foreign = s.scalars(select(LocationRow.calendar_id)).one()
    for value in (str(uuid.uuid4()), str(foreign), "Vienna"):
        body = {"resource_type_id": person_type_id(place), "name": "Anna", "fields": {"location": value}}
        refused = place.call("POST", "/resources", body, status=422)
        assert refused["errors"][0]["code"] == "products.location_unknown"


def test_a_location_only_former_staff_worked_at_can_be_deleted(place: Place) -> None:
    workspace = str(place.activate().workspace.id)
    vienna = place.call("POST", LOCATIONS, VIENNA, status=201, user="hr")
    anna = place.call(
        "POST", "/plugins/products/people", {"name": "Anna", "fields": {"location": vienna["id"]}}, status=201
    )
    place.run_jobs()
    with place.session() as session:
        kinds = session.booking_types.list(uuid.UUID(workspace)).items
    body = {
        "booking_type_id": str(next(k.id for k in kinds if k.approval == "none")),
        "resources": [{"resource_id": anna["id"]}],
        "start": "2027-03-14T23:00:00Z",
        "end": "2027-03-15T23:00:00Z",
    }
    place.call("POST", "/bookings", body, status=201)
    place.call("POST", f"/plugins/products/people/{anna['id']}/remove", status=200)
    place.call("DELETE", f"{LOCATIONS}/{vienna['id']}", status=204, user="hr")
    main = place.call("GET", LOCATIONS, status=200)["items"][0]
    assert place.call("GET", f"/calendars/{anna['calendar_id']}", status=200)["parent_id"] == main["id"]
