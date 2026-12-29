"""Importing people from a CSV file (M10 spec §4.1, §3.13): the core's resource import of the Person type, matched by
Email, with a location by its name or id, all rows or none; then what's derived, as for anyone added."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.importing import PeopleImportIn, import_people

from .helpers import OWNER
from .people_helpers import LOCATIONS, PEOPLE, Place, place_at
from .planning_helpers import activate_planning
from .test_leave_allowances import World

IMPORT = f"{PEOPLE}/import"


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        kind = made.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]
        options = [{"value": "design", "label": "Design"}]
        defs = [{**d, "options": options} if d["key"] == "team" else d for d in kind["field_defs"]]
        made.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": defs}, status=200)
        made.grant("hr", "products.people_manage")
        made.grant("planner", "products.people_manage_planning")
        yield made


def everyone(place: Place) -> dict[str, Any]:
    return {p["name"]: p for p in place.call("GET", PEOPLE, status=200)["items"]}


def test_an_import_adds_people_with_managers_in_either_order(place: Place) -> None:
    csv = (
        "name,field.email,field.manager,field.team\n"
        "Ben,ben@x.example,anna@x.example,Design\n"
        "Anna,anna@x.example,,design\n"
    )
    answer = place.call("POST", IMPORT, {"csv": csv}, status=200, user="hr")
    assert answer["applied"] is True
    assert [row["outcome"] for row in answer["rows"]] == ["create", "create"]
    found = everyone(place)
    assert found["Ben"]["fields"]["manager"] == found["Anna"]["id"]
    assert found["Ben"]["fields"]["team"] == "design"
    assert found["Anna"]["location_id"] == place.call("GET", LOCATIONS, status=200)["items"][0]["id"]
    assert found["Anna"]["calendar_id"] is not None


def test_thirty_people_with_their_managers_by_email_in_one_import(place: Place) -> None:
    """Spec §1.4 item 1's file: 30 people, five teams of six, each team's first the others' manager, given by email,
    managers listed after their people."""
    lines = ["name,field.email,field.manager,field.team"]
    for team in range(5):
        lead = f"lead{team}@x.example"
        lines += [f"Person {team}-{n},p{team}-{n}@x.example,{lead},Design" for n in range(1, 6)]
        lines.append(f"Lead {team},{lead},,Design")
    answer = place.call("POST", IMPORT, {"csv": "\n".join(lines) + "\n"}, status=200, user="hr")
    assert answer["applied"] is True
    assert [row["outcome"] for row in answer["rows"]] == ["create"] * 30
    found = everyone(place)
    assert len(found) == 30
    for team in range(5):
        lead = found[f"Lead {team}"]["id"]
        assert [found[f"Person {team}-{n}"]["fields"]["manager"] for n in range(1, 6)] == [lead] * 5
        assert found[f"Lead {team}"]["fields"].get("manager") is None


def test_a_reimport_updates_by_email(place: Place) -> None:
    place.call("POST", IMPORT, {"csv": "name,field.email\nAnna,anna@x.example\n"}, status=200)
    again = place.call("POST", IMPORT, {"csv": "name;field.email\nAnna Berg; anna@x.example \n"}, status=200)
    assert [row["outcome"] for row in again["rows"]] == ["update"]
    found = everyone(place)
    assert list(found) == ["Anna Berg"]
    assert found["Anna Berg"]["fields"]["email"] == "anna@x.example"  # trimmed


def test_a_location_by_name_or_an_unknown_one(place: Place) -> None:
    vienna = place.call("POST", LOCATIONS, {"name": "Vienna", "time_zone": "Europe/Vienna"}, status=201)
    csv = "name,field.email,Standort\nAnna,anna@x.example, vienna \nBen,ben@x.example,Nowhere\n"
    columns = {"Standort": "field.location"}
    refused = place.call("POST", IMPORT, {"csv": csv, "columns": columns}, status=200)
    assert refused["applied"] is False
    assert refused["rows"][0]["errors"] == []
    assert [e["code"] for e in refused["rows"][1]["errors"]] == ["products.location_unknown"]
    assert everyone(place) == {}
    csv = f"name,field.email,Standort\nAnna,anna@x.example,Vienna\nBen,ben@x.example,{vienna['id']}\n"
    assert place.call("POST", IMPORT, {"csv": csv, "columns": columns}, status=200)["applied"] is True
    assert {p["location_id"] for p in everyone(place).values()} == {vienna["id"]}


def test_a_dry_run_keeps_nothing_and_says_so(place: Place) -> None:
    answer = place.call("POST", IMPORT, {"csv": "name,field.email\nAnna,anna@x.example\n", "dry_run": True}, status=200)
    assert (answer["applied"], answer["rows"][0]["outcome"]) == (False, "create")
    assert everyone(place) == {}


def test_imported_people_land_in_the_trees_and_link(place: Place) -> None:
    workspace = place.activate().workspace.id
    place.hooks.verified["zoe@x.example"] = "u-anna"
    place.call("POST", IMPORT, {"csv": "name,field.email,field.team\nZoe,zoe@x.example,design\n"}, status=200)
    place.run_jobs()
    zoe = everyone(place)["Zoe"]
    assert zoe["user_id"] == "u-anna"
    with place.session() as session:
        nodes = session.nodes.list(workspace)
    [mine] = [n for n in nodes if n.resource_id == uuid.UUID(zoe["id"])]
    assert next(n for n in nodes if n.id == mine.parent_id).label == "Design"


def test_a_planner_or_member_cannot_import(place: Place) -> None:
    body = {"csv": "name,field.email\nAnna,anna@x.example\n"}
    place.call("POST", IMPORT, body, status=403, user="planner")
    place.call("POST", IMPORT, body, status=403, user="member")


def test_a_file_without_an_email_column_is_refused(place: Place) -> None:
    refused = place.call("POST", IMPORT, {"csv": "name\nAnna\n"}, status=422)
    assert refused["errors"][0]["code"] == "csv.missing_column"


def test_the_queries_dont_grow_with_the_people(db: Database) -> None:
    """Everyone's calendar, places and allowances are written together, for new people and for those who change."""
    with place_at(db) as place:
        world = World(place)
        world.default(world.munich, 20)
        activate_planning(place, time_zone="Europe/Berlin")
        statements = 0

        def count(*_: Any) -> None:
            nonlocal statements
            statements += 1

        def imported(name: str, people: int, *, location: str, team: str) -> int:
            nonlocal statements
            rows = [f"{name} {n},{name}{n}@x.example,{location},{team}" for n in range(people)]
            statements = 0
            with place.scheduler.session("acme", User(id=OWNER), plugin="products") as session:
                csv = "\n".join(["name,field.email,field.location,field.team", *rows])
                assert import_people(session, PeopleImportIn(csv=csv)).applied
            return statements

        def queries(name: str, people: int) -> tuple[int, int]:
            """For new people, and for the same when they move to another location and another team."""
            return (
                imported(name, people, location="Munich", team="Engineering"),
                imported(name, people, location="Hamburg", team="Sales"),
            )

        event.listen(db.engine, "before_cursor_execute", count)
        try:
            queries("first", 1)  # makes the teams' groups
            (few_new, few_changed), (new, changed) = queries("few", 3), queries("many", 63)
        finally:
            event.remove(db.engine, "before_cursor_execute", count)
        # what is left for each: whether their location is one, and their own row's change
        assert new - few_new <= 60 + 10, (few_new, new)
        assert changed - few_changed <= 2 * 60 + 10, (few_changed, changed)
