"""Two writers at once (PostgreSQL only; SQLite writes one at a time): a People write that changes a person's row and
then makes their hours a day follow their working day (M10 spec §7.2) recounts the plan's quotas, so it takes them
before the person's row, in the lock order booking writes use (quotas, then resources). A booking on that person at
the same moment then waits for it instead of deadlocking with it."""

import threading
import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import nullcontext
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from open_scheduler.hooks import User
from open_scheduler.schemas import BookingIn
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database
from open_scheduler_products import background, importing, people
from open_scheduler_products.importing import PeopleImportIn, import_people
from open_scheduler_products.people import PersonPatch, update_person
from open_scheduler_products.planning import roles
from open_scheduler_products.planning.access import roles_check
from open_scheduler_products.sync import own_calendar_external_id

from .helpers import OWNER
from .people_helpers import LOCATIONS, PEOPLE, Place, place_at
from .planning_helpers import API, activate_planning
from .test_planning_capacity import NOW, allocate, capacity, day, location
from .test_sync import tree


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    with place_at(db, NOW) as made:
        yield made


def _waiting_for(db: Database, backend: int) -> bool:
    """Whether a transaction waits for a lock the one of PostgreSQL's `backend` holds."""
    with db.engine.connect() as connection:
        blocked = "SELECT count(*) FROM pg_stat_activity WHERE CAST(:backend AS integer) = ANY(pg_blocking_pids(pid))"
        return bool(connection.scalar(text(blocked), {"backend": backend}))


def holds_up(db: Database, s: Session, reached: threading.Event, until: threading.Event | None = None) -> bool:
    """Says that the write of `s` `reached` its place, and stays there until another transaction waits for a lock it
    holds (True), or for ten seconds, or `until`."""
    backend = int(s.scalar(text("SELECT pg_backend_pid()")) or 0)
    reached.set()
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and not (until and until.is_set()):
        if _waiting_for(db, backend):
            return True
        time.sleep(0.02)
    return False


def bookings(place: Place, person: str) -> list[Any]:
    window = {"resource_id": person, "from": day("2027-04-01"), "to": day("2027-06-01")}
    return list(place.call("GET", "/bookings", status=200, params=window)["items"])


def allocation(project: str, person: str) -> dict[str, Any]:
    """Two hours a day of `project` for the person, in the first week of May 2027."""
    return {
        "booking_type_id": project,
        "resources": [{"resource_id": person, "amount": 2}],
        "start": day("2027-05-03"),
        "end": day("2027-05-08"),
    }


def booking_meanwhile(
    place: Place,
    monkeypatch: pytest.MonkeyPatch,
    module: Any,
    write: Callable[[Any], Any],
    body: dict[str, Any],
    *,
    after: bool = False,
    at: str = "sync_person",
) -> dict[str, Any]:
    """`meanwhile` with a booking of `body` as the other write."""

    def book(session: SchedulerSession) -> Any:
        return session.bookings.create(BookingIn.model_validate(body))

    return meanwhile(place, monkeypatch, module, write, book, after=after, at=at)


def meanwhile(
    place: Place,
    monkeypatch: pytest.MonkeyPatch,
    module: Any,
    write: Callable[[Any], Any],
    other: Callable[[SchedulerSession], Any],
    *,
    after: bool = False,
    at: str = "sync_person",
) -> dict[str, Any]:
    """Run `write` in a session as the plugin's route has it and, once it has written the person's row, `other` in one
    of the owner's; the write goes on once `other` waits for a lock it holds. The row is written before the write's
    first `sync_person` in `module` (or what `at` names there), which comes right after, or, with `after`, by that
    `sync_person` itself. Each one's answer, or the error it raised, and `waited`: whether `other` waited for the
    write."""
    written, ended = threading.Event(), threading.Event()
    real = getattr(module, at)
    outcomes: dict[str, Any] = {"waited": False}

    def gated(session: Any, *given: Any, **named: Any) -> Any:
        if after:
            done = real(session, *given, **named)
            hold(session)
            return done
        hold(session)
        return real(session, *given, **named)

    def hold(session: Any) -> None:
        if written.is_set():
            return
        with nullcontext(session) if isinstance(session, Session) else session.write() as s:
            outcomes["waited"] = holds_up(place.scheduler.db, s, written, ended)

    monkeypatch.setattr(module, at, gated)

    def changing() -> None:
        try:
            with place.scheduler.session("acme", User(id=OWNER), plugin="products") as session:  # as its route
                outcomes["people"] = write(session)
        except Exception as error:
            outcomes["people"] = error

    def beside() -> None:
        written.wait(10)
        try:
            with place.scheduler.session("acme", User(id=OWNER)) as session:
                outcomes["other"] = other(session)
        except Exception as error:
            outcomes["other"] = error
        finally:
            ended.set()

    threads = [threading.Thread(target=changing), threading.Thread(target=beside)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    return outcomes


def test_a_move_and_a_booking_on_the_person_at_once_both_go_through(place: Place, monkeypatch: Any) -> None:
    plan = activate_planning(place)
    hamburg = location(place, "Hamburg", "08:00", "15:00")
    apollo = plan.project("Apollo", budget_hours=500)
    anna = plan.person("Anna")
    allocate(plan, apollo, anna, "2027-04-12", "2027-04-24", 3)

    def move(session: Any) -> Any:
        return update_person(session, uuid.UUID(anna), PersonPatch(fields={"location": hamburg}))

    outcomes = booking_meanwhile(place, monkeypatch, people, move, allocation(apollo, anna))
    assert outcomes["waited"] and not any(isinstance(o, Exception) for o in outcomes.values()), outcomes
    assert outcomes["people"].hours_per_day == 7
    assert capacity(place, anna) == 7
    assert len(bookings(place, anna)) == 2


def test_an_import_and_a_booking_on_the_person_at_once_both_go_through(place: Place, monkeypatch: Any) -> None:
    plan = activate_planning(place)
    location(place, "Hamburg", "08:00", "15:00")
    apollo = plan.project("Apollo", budget_hours=500)
    anna = plan.person("Anna", email="anna@x.example")
    allocate(plan, apollo, anna, "2027-04-12", "2027-04-24", 3)
    csv = "name,field.email,field.location\nAnna,anna@x.example,Hamburg\n"

    def imported(session: Any) -> Any:
        return import_people(session, PeopleImportIn(csv=csv))

    body = allocation(apollo, anna)
    outcomes = booking_meanwhile(place, monkeypatch, importing, imported, body, at="sync_people")
    assert outcomes["waited"] and not any(isinstance(o, Exception) for o in outcomes.values()), outcomes
    assert outcomes["people"].applied
    assert place.call("GET", f"{PEOPLE}/{anna}", status=200)["hours_per_day"] == 7
    assert len(bookings(place, anna)) == 2


def test_an_open_role_doesnt_wait_for_an_import_that_still_makes_its_people(place: Place, monkeypatch: Any) -> None:
    """Nobody can wait for a person who is only being made: the plan's tree is held once they all are."""
    plan = activate_planning(place)
    csv = "name,field.email,field.team\nBen,ben@x.example,\nCleo,cleo@x.example,\n"

    def imported(session: Any) -> Any:
        return import_people(session, PeopleImportIn(csv=csv))

    def role(_: SchedulerSession) -> Any:
        return place.call("POST", f"{API}/roles", {"name": "Designer"}, status=201)

    outcomes = meanwhile(place, monkeypatch, importing, imported, role, after=True, at="import_resources")
    assert not outcomes["waited"] and not any(isinstance(o, Exception) for o in outcomes.values()), outcomes
    assert outcomes["people"].applied
    assert tree(place, plan.workspace) == {None: ["Ben", "Cleo"], "Open roles": ["Designer"]}


def test_an_open_role_and_a_new_person_at_once_both_go_through(place: Place, monkeypatch: Any) -> None:
    """The role is made on the first location's calendar and placed in the plan. The person's write holds the plan's
    tree and then every calendar, for one of their own: so the role's holds the tree first too."""
    plan = activate_planning(place)

    def add(session: SchedulerSession) -> Any:
        with session.write():
            return roles.add_role(session, roles_check(session), roles.RoleIn(name="Designer"))

    def person(_: SchedulerSession) -> Any:
        return place.call("POST", PEOPLE, {"name": "Ben", "fields": {}}, status=201)

    outcomes = meanwhile(place, monkeypatch, roles, add, person, at="ensure_group")
    assert outcomes["waited"] and not any(isinstance(o, Exception) for o in outcomes.values()), outcomes
    assert tree(place, plan.workspace) == {None: ["Ben"], "Open roles": ["Designer"]}


def _location_deleted(place: Place, hamburg: str) -> Any:
    return place.call("DELETE", f"{LOCATIONS}/{hamburg}", status=204)


def _role_added(place: Place, _: str) -> Any:
    return place.call("POST", f"{API}/roles", {"name": "Designer"}, status=201)


@pytest.mark.parametrize("other", [_location_deleted, _role_added])
def test_a_person_deleted_under_advanced_is_cleaned_up_beside_another_write(
    place: Place, monkeypatch: Any, other: Any
) -> None:
    """The plugin's handler deletes their calendar, for which it holds every calendar, and their team's empty group:
    the directory and the trees come first, as in every write of People's."""
    plan = activate_planning(place)
    hamburg = location(place, "Hamburg", "08:00", "15:00")
    anna = plan.person("Anna", location=hamburg, team="Engineering")
    assert "Engineering" in tree(place, plan.workspace)
    place.call("DELETE", f"/resources/{anna}", status=204)

    def cleaned_up(_: SchedulerSession) -> Any:
        place.run_jobs()

    outcomes = meanwhile(place, monkeypatch, background, cleaned_up, lambda _: other(place, hamburg), at="sync_trees")
    assert outcomes["waited"] and not any(isinstance(o, Exception) for o in outcomes.values()), outcomes
    params = {"external_id": own_calendar_external_id(uuid.UUID(anna))}
    assert place.call("GET", "/calendars", status=200, params=params)["items"] == []
    assert "Engineering" not in tree(place, plan.workspace)
