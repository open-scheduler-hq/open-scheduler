"""Two writers at once (PostgreSQL only; SQLite writes one at a time): a write that changes a person's row and then
brings their allowances in step with their location's default (M10 spec §5.2) writes allowance rows, which lock their
leave quotas, so it takes those quotas before the person's row, in the lock order booking writes use (the directory,
then quotas, then resources). A leave request on that person at the same moment then waits for it instead of
deadlocking with it: People's edit, the import, and the plugin's handler of a person changed under Advanced."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.storage import Database
from open_scheduler_products import background, importing, people
from open_scheduler_products.importing import PeopleImportIn, import_people
from open_scheduler_products.people import PersonPatch, update_person

from .leave_helpers import types_of
from .people_helpers import Place, place_at
from .test_leave_allowances import NEXT_YEAR, THIS_YEAR, World
from .test_planning_capacity_concurrency import booking_meanwhile, bookings


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    with place_at(db) as made:
        yield made


def vacation(world: World, person: Any) -> dict[str, Any]:
    """Vacation for the person, Monday 3 to Wednesday 5 May 2027 in Berlin: counted by the leave quota."""
    return {
        "booking_type_id": types_of(world.place, world.workspace)["Vacation"]["id"],
        "resources": [{"resource_id": person["id"]}],
        "start": "2027-05-02T22:00:00Z",
        "end": "2027-05-05T22:00:00Z",
    }


def went_through(outcomes: dict[str, Any]) -> None:
    assert outcomes["waited"] and not any(isinstance(o, Exception) for o in outcomes.values()), outcomes


@pytest.fixture
def world(place: Place) -> World:
    made = World(place)
    made.default(made.munich, 20)
    return made


def test_a_move_and_a_leave_request_on_the_person_at_once_both_go_through(world: World, monkeypatch: Any) -> None:
    anna = world.person("Anna")

    def move(session: Any) -> Any:
        return update_person(session, uuid.UUID(anna["id"]), PersonPatch(fields={"location": world.munich}))

    went_through(booking_meanwhile(world.place, monkeypatch, people, move, vacation(world, anna)))
    world.place.run_jobs()
    assert world.rows(anna) == [(THIS_YEAR, 30), (NEXT_YEAR, 20)]
    assert len(bookings(world.place, anna["id"])) == 1


def test_an_import_and_a_leave_request_on_the_person_at_once_both_go_through(world: World, monkeypatch: Any) -> None:
    anna = world.person("Anna", email="anna@x.example")
    csv = "name,field.email,field.location\nAnna,anna@x.example,Munich\n"

    def imported(session: Any) -> Any:
        return import_people(session, PeopleImportIn(csv=csv))

    outcomes = booking_meanwhile(world.place, monkeypatch, importing, imported, vacation(world, anna))
    went_through(outcomes)
    assert outcomes["people"].applied
    world.place.run_jobs()
    assert world.rows(anna) == [(THIS_YEAR, 30), (NEXT_YEAR, 20)]
    assert len(bookings(world.place, anna["id"])) == 1


def test_a_change_under_advanced_and_a_leave_request_at_once_both_go_through(world: World, monkeypatch: Any) -> None:
    """A person moved under Advanced, their last day set with it: the plugin's handler writes their row (its
    `sync_person` gives them that last day as `active_until`) and then their allowances."""
    anna = world.person("Anna")
    fields = world.place.call("GET", f"/resources/{anna['id']}", status=200)["fields"]
    moved = {**fields, "location": world.munich, "left": "2027-12-31"}
    world.place.call("PATCH", f"/resources/{anna['id']}", {"fields": moved}, status=200)

    def handled(_: Any) -> None:
        world.place.run_jobs()

    went_through(booking_meanwhile(world.place, monkeypatch, background, handled, vacation(world, anna), after=True))
    world.place.run_jobs()
    assert world.place.call("GET", f"/resources/{anna['id']}", status=200)["active_until"] == "2027-12-31"
    assert world.rows(anna) == [(THIS_YEAR, 30), (NEXT_YEAR, 20)]
    assert len(bookings(world.place, anna["id"])) == 1
