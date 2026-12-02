"""Calendar writes that race (M2 spec §3.2). PostgreSQL only: SQLite runs one write at a time.

Each test holds one side at the point where a missing lock would let the other slip in, so it fails without the lock
instead of passing by luck.
"""

import threading
import time
from collections.abc import Callable, Iterator

import pytest

import open_scheduler.service.calendars as calendars_service
from open_scheduler.errors import InUse, ValidationFailed
from open_scheduler.schemas import CalendarIn, CalendarPatch, ResourceIn, ResourceTypeIn
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Calendar, Resource

from .build import calendar, resource_type
from .conftest import ALICE


@pytest.fixture
def scheduler(db: Database) -> Iterator[Scheduler]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    yield Scheduler(db, load_entry_points=False)


def run(*calls: Callable[[], object]) -> list[object]:
    """Run each call in its own thread; return what each returned or raised."""
    outcomes: list[object] = [None] * len(calls)

    def runner(index: int, call: Callable[[], object]) -> None:
        try:
            outcomes[index] = call()
        except Exception as error:
            outcomes[index] = error

    threads = [threading.Thread(target=runner, args=(i, call)) for i, call in enumerate(calls)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(20)
    return outcomes


def codes(outcome: object) -> list[str]:
    assert isinstance(outcome, ValidationFailed), outcome
    return [issue.code for issue in outcome.issues]


def test_two_parent_changes_that_would_make_a_cycle(scheduler: Scheduler, monkeypatch: pytest.MonkeyPatch) -> None:
    with scheduler.session("acme", ALICE) as s:
        a, b = calendar(s, "A"), calendar(s, "B")
    checked = calendars_service.placement_issues

    def slow_check(*args: object, **kwargs: object) -> object:
        found = checked(*args, **kwargs)  # pyright: ignore[reportArgumentType]
        time.sleep(0.3)  # the other change runs its check now, unless the lock holds it back
        return found

    monkeypatch.setattr(calendars_service, "placement_issues", slow_check)

    def set_parent(target_id: object, parent_id: object) -> object:
        with scheduler.session("acme", ALICE) as s:
            return s.calendars.update(target_id, CalendarPatch(parent_id=parent_id))  # pyright: ignore[reportArgumentType]

    outcomes = run(lambda: set_parent(a.id, b.id), lambda: set_parent(b.id, a.id))
    failures = [o for o in outcomes if isinstance(o, Exception)]
    assert len(failures) == 1, outcomes
    assert codes(failures[0]) == ["calendar.cycle"]


def holding_the_calendar_lock_then(db: Database, finish: Callable[..., None]) -> Callable[[], None]:
    """A writer that locks the tenant's calendars, waits while the other side starts, then finishes and commits."""

    def hold() -> None:
        with db.session("acme") as held:
            db.begin_write(held)
            db.lock_calendars(held)
            time.sleep(0.4)
            finish(held)
            held.commit()

    return hold


def test_a_resource_naming_a_calendar_that_is_being_deleted(scheduler: Scheduler, db: Database) -> None:
    with scheduler.session("acme", ALICE) as s:
        office = calendar(s)
        person = resource_type(s, "Person")

    def delete_office(held: object) -> None:
        held.delete(held.get(Calendar, office.id))  # type: ignore[attr-defined]

    def create_resource() -> object:
        time.sleep(0.1)
        with scheduler.session("acme", ALICE) as s:
            return s.resources.create(ResourceIn(resource_type_id=person.id, name="Alice", calendar_id=office.id))

    _, outcome = run(holding_the_calendar_lock_then(db, delete_office), create_resource)
    assert codes(outcome) == ["reference.not_found"]


def test_a_resource_type_naming_a_calendar_that_is_being_deleted(scheduler: Scheduler, db: Database) -> None:
    with scheduler.session("acme", ALICE) as s:
        office = calendar(s)

    def delete_office(held: object) -> None:
        held.delete(held.get(Calendar, office.id))  # type: ignore[attr-defined]

    def create_type() -> object:
        time.sleep(0.1)
        with scheduler.session("acme", ALICE) as s:
            return s.resource_types.create(ResourceTypeIn(name="Person", calendar_id=office.id))

    _, outcome = run(holding_the_calendar_lock_then(db, delete_office), create_type)
    assert codes(outcome) == ["reference.not_found"]


def test_a_child_of_a_calendar_that_is_being_deleted(scheduler: Scheduler, db: Database) -> None:
    with scheduler.session("acme", ALICE) as s:
        office = calendar(s)

    def delete_office(held: object) -> None:
        held.delete(held.get(Calendar, office.id))  # type: ignore[attr-defined]

    def create_child() -> object:
        time.sleep(0.1)
        with scheduler.session("acme", ALICE) as s:
            return s.calendars.create(CalendarIn(name="Part-time", parent_id=office.id))

    _, outcome = run(holding_the_calendar_lock_then(db, delete_office), create_child)
    assert codes(outcome) == ["reference.not_found"]


def test_deleting_a_calendar_that_a_new_resource_is_naming(scheduler: Scheduler, db: Database) -> None:
    with scheduler.session("acme", ALICE) as s:
        office = calendar(s)
        person = resource_type(s, "Person")
    resource_added = threading.Event()

    def add_resource() -> None:
        with db.session("acme") as held:
            db.begin_write(held)
            held.add(Resource(resource_type_id=person.id, name="Alice", capacity=1, calendar_id=office.id))
            held.flush()  # the foreign key check now holds the calendar's row
            resource_added.set()
            time.sleep(0.4)
            held.commit()

    def delete_office() -> object:
        assert resource_added.wait(10)
        with scheduler.session("acme", ALICE) as s:
            return s.calendars.delete(office.id)

    _, outcome = run(add_resource, delete_office)
    assert isinstance(outcome, InUse) and outcome.code == "calendar.in_use", outcome
