"""People's routes (M10 spec §4.1): adding and changing people as the caller, with the derived records kept by the
plugin; the list every member reads, without private fields for most; working hours; removing someone, deleted when
nothing uses them, else anonymized and kept as former staff."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_products.models import FormerRow

from .people_helpers import LOCATIONS, PEOPLE, Place, place_at

TEAMS = [{"value": "design", "label": "Design"}, {"value": "sales", "label": "Sales"}]
EARLY = [{"days": {d: [{"start": "07:00", "end": "15:00"}] for d in ("mon", "tue", "wed", "thu", "fri")}}]


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        kind = made.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]
        defs = [{**d, "options": TEAMS} if d["key"] == "team" else d for d in kind["field_defs"]]
        made.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": defs}, status=200)
        made.grant("hr", "products.people_manage")
        made.grant("planner", "products.people_manage_planning")
        yield made


def first_location(place: Place) -> Any:
    return place.call("GET", LOCATIONS, status=200)["items"][0]


def names(found: Any) -> list[str]:
    return [item["name"] for item in found["items"]]


def test_a_people_manager_adds_a_person_with_the_first_location(place: Place) -> None:
    zoe = place.person("Zoe", user="hr", email="  zoe@x.example ", team="design")
    assert zoe["fields"]["email"] == "zoe@x.example"
    assert zoe["location_id"] == first_location(place)["id"]
    assert (zoe["former"], zoe["weeks"], zoe["user_id"], zoe["link_conflict_user_id"]) == (False, [], None, None)
    calendar = place.call("GET", f"/calendars/{zoe['calendar_id']}", status=200)
    assert calendar["parent_id"] == zoe["location_id"]


def test_a_member_cannot_add_and_a_planner_cannot_either(place: Place) -> None:
    place.call("POST", PEOPLE, {"name": "Zoe"}, status=403, user="member")
    place.call("POST", PEOPLE, {"name": "Zoe"}, status=403, user="planner")


def test_the_list_is_by_name_whatever_its_case_and_accents(place: Place) -> None:
    for name in ("Zoe", "Ömer", "oskar", "Omar", "Omer"):
        place.person(name)
    paged: list[str] = []
    cursor: dict[str, str] = {}
    while True:
        page = place.call("GET", PEOPLE, status=200, params={"limit": 1, **cursor})
        paged += names(page)
        if page["next_cursor"] is None:
            break
        cursor = {"cursor": page["next_cursor"]}
    assert paged == ["Omar", "Ömer", "Omer", "oskar", "Zoe"]  # two alike by when they were made


def test_the_list_searches_filters_and_pages(place: Place) -> None:
    place.person("Cara", team="sales")
    place.person("Anna", team="design", email="anna@x.example")
    place.person("Ben", team="design")
    first = place.call("GET", PEOPLE, status=200, params={"limit": 2})
    assert names(first) == ["Anna", "Ben"]
    rest = place.call("GET", PEOPLE, status=200, params={"limit": 2, "cursor": first["next_cursor"]})
    assert (names(rest), rest["next_cursor"]) == (["Cara"], None)
    assert names(place.call("GET", PEOPLE, status=200, params={"team": "design"})) == ["Anna", "Ben"]
    assert names(place.call("GET", PEOPLE, status=200, params={"q": "anna@x"})) == ["Anna"]
    assert names(place.call("GET", PEOPLE, status=200, params={"q": "BE"})) == ["Ben"]
    main = first_location(place)["id"]
    assert len(place.call("GET", PEOPLE, status=200, params={"location": main})["items"]) == 3
    assert place.call("GET", PEOPLE, status=200, params={"location": str(uuid.uuid4())})["items"] == []
    place.call("GET", PEOPLE, status=422, params={"limit": 201})
    place.call("GET", PEOPLE, status=422, params={"cursor": "nonsense"})


def test_a_member_sees_no_private_field_and_cannot_search_by_email(place: Place) -> None:
    place.person("Anna", email="anna@x.example", joined="2026-01-01")
    found = place.call("GET", PEOPLE, status=200, user="member")
    [anna] = found["items"]
    assert "email" not in anna["fields"] and "joined" not in anna["fields"]
    assert anna["weeks"] == [] and anna["link_conflict_user_id"] is None  # a working week isn't private (L2)
    assert place.call("GET", PEOPLE, status=200, user="member", params={"q": "anna@x"})["items"] == []


def test_a_planners_change_answers_as_the_planner_sees_it(place: Place) -> None:
    anna = place.person("Anna", email="anna@x.example")
    changed = place.call("PATCH", f"{PEOPLE}/{anna['id']}", {"fields": {"team": "sales"}}, status=200, user="planner")
    assert changed["fields"]["team"] == "sales"
    assert "email" not in changed["fields"]  # a re-read as the planner (Review Focus 6)
    place.call("PATCH", f"{PEOPLE}/{anna['id']}", {"name": "Anne"}, status=403, user="planner")
    place.call("PATCH", f"{PEOPLE}/{anna['id']}", {"fields": {"team": "sales"}}, status=403, user="member")
    stored = place.call("GET", f"/resources/{anna['id']}", status=200)
    assert stored["fields"]["email"] == "anna@x.example"  # the planner's change kept it


def test_one_person_is_read_and_a_non_person_is_not_found(place: Place) -> None:
    anna = place.person("Anna")
    assert place.call("GET", f"{PEOPLE}/{anna['id']}", status=200, user="member")["name"] == "Anna"
    room = place.call("POST", "/resource-types", {"name": "Room"}, status=201)
    other = place.call("POST", "/resources", {"resource_type_id": room["id"], "name": "Room 1"}, status=201)
    for method, path, body in (
        ("GET", f"{PEOPLE}/{other['id']}", None),
        ("PATCH", f"{PEOPLE}/{other['id']}", {"name": "X"}),
        ("PUT", f"{PEOPLE}/{other['id']}/weeks", {"weeks": []}),
        ("POST", f"{PEOPLE}/{other['id']}/remove", None),
        ("GET", f"{PEOPLE}/{uuid.uuid4()}", None),
    ):
        assert place.call(method, path, body, status=404)["code"] == "products.not_a_person"


def test_only_people_managers_change_working_hours(place: Place) -> None:
    anna = place.person("Anna")
    path = f"{PEOPLE}/{anna['id']}/weeks"
    place.call("PUT", path, {"weeks": EARLY}, status=403, user="planner")
    place.call("PUT", path, {"weeks": EARLY}, status=403, user="member")
    changed = place.call("PUT", path, {"weeks": EARLY}, status=200, user="hr")
    assert changed["weeks"][0]["days"]["mon"] == [{"start": "07:00", "end": "15:00"}]
    assert place.call("GET", f"/calendars/{anna['calendar_id']}", status=200)["weeks"] == changed["weeks"]
    assert place.call("PUT", path, {"weeks": []}, status=200, user="hr")["weeks"] == []


def test_the_same_email_twice_is_refused(place: Place) -> None:
    place.person("Anna", email="anna@x.example")
    refused = place.call("POST", PEOPLE, {"name": "Ann", "fields": {"email": "anna@x.example"}}, status=422)
    assert refused["errors"][0]["code"] == "field.not_unique"


def book(place: Place, workspace_id: str, person_id: str) -> None:
    with place.session() as session:
        kinds = session.booking_types.list(uuid.UUID(workspace_id)).items
    body = {
        "booking_type_id": str(next(k.id for k in kinds if k.approval == "none")),
        "resources": [{"resource_id": person_id}],
        "start": "2027-03-14T23:00:00Z",  # whole days in Berlin
        "end": "2027-03-15T23:00:00Z",
    }
    place.call("POST", "/bookings", body, status=201)


def test_removing_deletes_or_anonymizes(place: Place) -> None:
    workspace = str(place.activate().workspace.id)
    anna = place.person("Anna", email="anna@x.example")
    ben = place.person("Ben", email="ben@x.example", team="sales")
    place.run_jobs()
    book(place, workspace, ben["id"])
    place.call("POST", f"{PEOPLE}/{anna['id']}/remove", status=403, user="planner")
    gone = place.call("POST", f"{PEOPLE}/{anna['id']}/remove", status=200, user="hr")
    assert gone == {"outcome": "deleted"}
    place.call("GET", f"/resources/{anna['id']}", status=404)
    place.call("GET", f"/calendars/{anna['calendar_id']}", status=404)
    kept = place.call("POST", f"{PEOPLE}/{ben['id']}/remove", status=200, user="hr")  # Review Focus 5
    assert kept == {"outcome": "anonymized"}
    former = place.call("GET", f"/resources/{ben['id']}", status=200)
    assert former["active_until"] == "2027-03-10" and former["name"] != "Ben"
    with place.session() as session, session.read() as s:
        assert list(s.scalars(select(FormerRow.resource_id))) == [uuid.UUID(ben["id"])]
    place.run_jobs()
    assert place.call("GET", f"/resources/{ben['id']}", status=200)["active_until"] == "2027-03-10"  # not synced


def test_former_staff_show_only_when_asked(place: Place) -> None:
    workspace = str(place.activate().workspace.id)
    ben = place.person("Ben")
    place.run_jobs()
    book(place, workspace, ben["id"])
    place.call("POST", f"{PEOPLE}/{ben['id']}/remove", status=200)
    assert "Ben" not in names(place.call("GET", PEOPLE, status=200))
    found = place.call("GET", PEOPLE, status=200, params={"include_former": "true"})
    assert [item["former"] for item in found["items"] if item["id"] == ben["id"]] == [True]


def test_removing_keeps_an_earlier_left_date(place: Place) -> None:
    workspace = str(place.activate().workspace.id)
    ben = place.person("Ben", left="2027-03-20")
    place.run_jobs()
    book(place, workspace, ben["id"])
    place.call("PATCH", f"{PEOPLE}/{ben['id']}", {"fields": {"left": "2027-03-01"}}, status=200)
    place.call("POST", f"{PEOPLE}/{ben['id']}/remove", status=200)
    assert place.call("GET", f"/resources/{ben['id']}", status=200)["active_until"] == "2027-03-01"


def test_a_location_key_of_another_type_doesnt_break_the_list(place: Place) -> None:
    kind = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]
    defs = [
        {"key": "location", "label": "Location", "type": "text"} if d["key"] == "location" else d
        for d in kind["field_defs"]
    ]
    place.drift_fields(kind["id"], defs)
    place.call(
        "POST",
        "/resources",
        {"resource_type_id": kind["id"], "name": "Anna", "fields": {"location": "Berlin"}},
        status=201,
    )
    [anna] = place.call("GET", PEOPLE, status=200)["items"]
    assert anna["location_id"] is None
