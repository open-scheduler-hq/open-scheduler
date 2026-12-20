"""What People's permissions widen in the core (M10 spec §3.2, §4.1): people managers write people but not their
accounts, types, calendars or `active_until`; planners only Team, Job role and Skills; people managers see private
fields; directory search widens the principals search. Nothing else is widened."""

from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.storage import Database

from .people_helpers import Place, place_at


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        made.grant("hr", "products.people_manage")
        made.grant("planner", "products.people_manage_planning")
        yield made


def person_type(place: Place) -> Any:
    return place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]


def a_person(place: Place) -> Any:
    kind = person_type(place)
    body = {"resource_type_id": kind["id"], "name": "Anna", "fields": {"email": "anna@x.example"}}
    return place.call("POST", "/resources", body, status=201)


def test_a_planner_may_change_only_team_job_role_and_skills(place: Place) -> None:
    person = a_person(place)
    kind = person_type(place)
    team = next(d for d in kind["field_defs"] if d["key"] == "team")
    team["options"] = [{"value": "design", "label": "Design"}]
    place.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": kind["field_defs"]}, status=200)
    path = f"/resources/{person['id']}"
    place.call("PATCH", path, {"fields": {"team": "design"}}, status=200, user="planner")
    place.call("PATCH", path, {"fields": {"team": "design", "email": "x@x.example"}}, status=403, user="planner")
    place.call("PATCH", path, {"name": "Anne"}, status=403, user="planner")
    place.call("PATCH", path, {"capacity": 4}, status=403, user="planner")
    place.call("DELETE", path, status=403, user="planner")


def test_a_planner_cannot_change_a_custom_field(place: Place) -> None:
    kind = person_type(place)
    defs = [*kind["field_defs"], {"key": "desk", "label": "Desk", "type": "text"}]
    place.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": defs}, status=200)
    person = a_person(place)
    place.call("PATCH", f"/resources/{person['id']}", {"fields": {"desk": "4.12"}}, status=403, user="planner")


@pytest.mark.parametrize(
    "change",
    [{"user_id": "u-anna"}, {"active_until": "2027-12-31"}, {"calendar_id": "00000000-0000-0000-0000-000000000001"}],
)
def test_a_people_manager_cannot_set_derived_keys(place: Place, change: dict[str, Any]) -> None:
    person = a_person(place)
    place.call("PATCH", f"/resources/{person['id']}", change, status=403, user="hr")


def test_a_people_manager_cannot_move_a_person_to_another_type(place: Place) -> None:
    person = a_person(place)
    other = place.call("POST", "/resource-types", {"name": "Room"}, status=201)
    place.call("PATCH", f"/resources/{person['id']}", {"resource_type_id": other["id"]}, status=403, user="hr")


def test_a_people_manager_writes_people_and_nothing_else(place: Place) -> None:
    person = a_person(place)
    path = f"/resources/{person['id']}"
    place.call("PATCH", path, {"name": "Anne", "fields": {"email": "anne@x.example"}}, status=200, user="hr")
    place.call("POST", f"{path}/anonymize", status=403, user="hr")  # through People's remove only
    body = {"resource_type_id": person_type(place)["id"], "name": "Ben", "fields": {"email": "ben@x.example"}}
    place.call("POST", "/resources", body, status=201, user="hr")
    place.call("POST", "/resources", {**body, "name": "Cy", "user_id": "u-cy"}, status=403, user="hr")
    room_type = place.call("POST", "/resource-types", {"name": "Room"}, status=201)
    place.call("POST", "/resources", {"resource_type_id": room_type["id"], "name": "Room 1"}, status=403, user="hr")


def test_people_managers_see_private_fields_and_members_do_not(place: Place) -> None:
    person = a_person(place)
    path = f"/resources/{person['id']}"
    assert place.call("GET", path, status=200, user="hr")["fields"]["email"] == "anna@x.example"
    assert "email" not in place.call("GET", path, status=200, user="member")["fields"]


def test_a_people_manager_edits_options_but_not_the_built_in_fields(place: Place) -> None:
    kind = person_type(place)
    path = f"/resource-types/{kind['id']}"
    defs = [dict(d) for d in kind["field_defs"]]
    team = next(d for d in defs if d["key"] == "team")
    team["options"] = [{"value": "sales", "label": "Sales"}]
    place.call("PATCH", path, {"field_defs": defs}, status=200, user="hr")
    without_email = [d for d in defs if d["key"] != "email"]
    place.call("PATCH", path, {"field_defs": without_email}, status=403, user="hr")
    not_unique = [{**d, "unique": False} if d["key"] == "email" else d for d in defs]
    place.call("PATCH", path, {"field_defs": not_unique}, status=403, user="hr")
    added = [*defs, {"key": "desk", "label": "Desk", "type": "text"}]
    place.call("PATCH", path, {"field_defs": added}, status=403, user="hr")
    place.call("PATCH", path, {"name": "Human"}, status=403, user="hr")


def test_directory_search_widens_the_principals_search(place: Place) -> None:
    place.call("GET", "/principals", status=403, user="member", params={"query": "an"})
    place.grant("member", "products.directory_search")
    place.call("GET", "/principals", status=200, user="member", params={"query": "an"})
