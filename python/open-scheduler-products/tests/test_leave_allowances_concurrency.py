"""Two writers at once (PostgreSQL only; SQLite writes one at a time). A write that changes a person's row and then
brings their allowances in step with their location's default (M10 spec §5.2) writes allowance rows, which lock their
leave quotas, so it takes those quotas before the person's row, in the lock order booking writes use (the directory,
then quotas, then resources). A leave request on that person at the same moment then waits for it instead of
deadlocking with it: People's edit, the import, and the plugin's handler of a person changed under Advanced.

A change of what a leave type counts against holds the counting before any quota, as booking writes do, also when it
deletes an allowance first, and what it says of booked leave was read after that."""

import threading
import uuid
from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.hooks import User
from open_scheduler.schemas import BookingIn
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database
from open_scheduler_products import background, importing, people
from open_scheduler_products.importing import PeopleImportIn, import_people
from open_scheduler_products.leave import counting
from open_scheduler_products.leave.counting import CountsAgainst, CountsAgainstOut, count_against
from open_scheduler_products.leave.routes import SETTINGS
from open_scheduler_products.people import PersonPatch, update_person

from .helpers import OWNER
from .leave_helpers import types_of
from .people_helpers import Place, place_at
from .test_leave_allowances import LEAVE_API, NEXT_YEAR, THIS_YEAR, World
from .test_planning_capacity_concurrency import booking_meanwhile, bookings, holds_up


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    with place_at(db) as made:
        yield made


def vacation(world: World, person: Any, leave_type: str = "Vacation") -> dict[str, Any]:
    """Vacation for the person, Monday 3 to Wednesday 5 May 2027 in Berlin: counted by the leave quota."""
    return {
        "booking_type_id": types_of(world.place, world.workspace)[leave_type]["id"],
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


# --- what a leave type counts against ---------------------------------------------------------------------------------


def training_to(world: World, target: CountsAgainst, *, dry_run: bool = False) -> Any:
    """The write that makes Training count against `target`, in a session, as the plugin's route has it."""
    training = types_of(world.place, world.workspace)["Training"]["id"]

    def write(session: SchedulerSession) -> CountsAgainstOut:
        workspace = uuid.UUID(world.workspace)
        with session.write():
            session.authorize(SETTINGS, workspace_id=workspace)
            with session.as_plugin():
                leave_type = session.booking_types.get(uuid.UUID(training))
                return count_against(session, workspace, leave_type, target, delete_unused=True, dry_run=dry_run)

    return write


def used(world: World, quota: str, person: Any) -> Any:
    path = f"/quotas/{quota}/balances"
    params = {"subject": person["id"], "date": "2027-05-03"}
    return world.place.call("GET", path, status=200, params=params)["items"][0]["used"]


@pytest.mark.parametrize("dry_run", [True, False])
def test_an_allowance_deleted_and_a_leave_request_of_its_type_at_once_both_go_through(
    world: World, monkeypatch: Any, dry_run: bool
) -> None:
    anna = world.person("Anna")
    path = f"{LEAVE_API}/types/{types_of(world.place, world.workspace)['Training']['id']}/allowance"
    world.place.call("PUT", path, {"own": {"amount": 5}}, status=200)
    world.place.run_jobs()
    quotas = world.place.call("GET", "/quotas", status=200, params={"workspace_id": world.workspace})["items"]
    (own,) = [q["id"] for q in quotas if q["name"] == "Training"]
    to_vacation = training_to(world, CountsAgainst(quota_id=uuid.UUID(world.quota["id"])), dry_run=dry_run)
    body = vacation(world, anna, "Training")
    # `drop_quota` comes right after the allowance is deleted, before the type joins the other.
    went_through(booking_meanwhile(world.place, monkeypatch, counting, to_vacation, body, at="drop_quota"))
    assert used(world, own if dry_run else world.quota["id"], anna) == 3


def test_leave_being_saved_when_a_type_stops_counting_is_in_what_the_change_says(world: World) -> None:
    anna = world.person("Anna")
    against_vacation = training_to(world, CountsAgainst(quota_id=uuid.UUID(world.quota["id"])))
    with world.place.scheduler.session("acme", User(id=OWNER), plugin="products") as session:
        against_vacation(session)
    body = BookingIn.model_validate(vacation(world, anna, "Training"))
    booked = threading.Event()
    outcomes: dict[str, Any] = {"waited": False}

    def book() -> None:
        with world.place.scheduler.session("acme", User(id=OWNER)) as session, session.write() as s:
            session.bookings.create(body)
            outcomes["waited"] = holds_up(world.place.scheduler.db, s, booked)

    booking = threading.Thread(target=book)
    booking.start()
    assert booked.wait(10)
    with world.place.scheduler.session("acme", User(id=OWNER), plugin="products") as session:
        said = training_to(world, CountsAgainst())(session)
    booking.join(30)
    assert outcomes["waited"]
    assert [(gone.amount, gone.people) for gone in said.leaves] == [(3, 1)]
    assert used(world, world.quota["id"], anna) == 0
