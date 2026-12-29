"""An import beside other writes of the same resources (PostgreSQL; SQLite runs one write at a time): it holds what it
changes from its start, in the order every write takes its locks, and imports of one type take turns. So none of them
ends up waiting for another that waits for it, which PostgreSQL ends by refusing one of the two."""

import threading
import time
import uuid
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from typing import Any

import pytest

import open_scheduler.data_out.csv_import as csv_import
from open_scheduler.data_out.csv_import import ImportTree, import_resources
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.hooks import User
from open_scheduler.schemas import ConcurrentRuleIn, ResourceIn, ResourcePatch, ResourceTypeIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from ..service.build import at, book, booking_type, place, workspace

OWNER = User(id="owner")
EMAIL = FieldDef(key="email", label="Email", type=FieldType.TEXT, unique=True)
Work = Callable[[SchedulerSession], Any]


@pytest.fixture(autouse=True)
def _before_the_bookings(before_the_bookings: None) -> None:
    """The process runs from 2026-12-01 (../conftest.py)."""


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    return Scheduler(db, load_entry_points=False)


@dataclass
class Paused:
    """The first import from now on stops before its first row, holding what it holds from its start, until `go`."""

    began: threading.Event = field(default_factory=threading.Event)
    go: threading.Event = field(default_factory=threading.Event)


@pytest.fixture
def paused(monkeypatch: pytest.MonkeyPatch) -> Iterator[Paused]:
    paused = Paused()
    hold = csv_import._Needs.hold  # pyright: ignore[reportPrivateUsage]

    def slowly(self: Any, *given: Any) -> set[uuid.UUID]:
        gone = hold(self, *given)
        if not paused.began.is_set():
            paused.began.set()
            paused.go.wait(10)
        return gone

    monkeypatch.setattr(csv_import._Needs, "hold", slowly)  # pyright: ignore[reportPrivateUsage]
    yield paused
    paused.go.set()


def beside(scheduler: Scheduler, paused: Paused, first: Work, *others: Work, waits: bool = True) -> list[Any]:
    """What `first`, an import that is `paused`, and then the `others` came to: an answer, or an error's name. `waits`:
    whether the others wait for it."""
    outcomes: list[Any] = [None] * (1 + len(others))

    def run(index: int, work: Work) -> None:
        try:
            with scheduler.session("acme", OWNER) as s:
                outcomes[index] = work(s)
        except Exception as error:
            outcomes[index] = f"{type(error).__name__}: {str(error)[:100]}"

    threads = [threading.Thread(target=run, args=each) for each in enumerate((first, *others))]
    threads[0].start()
    assert paused.began.wait(10)
    for thread in threads[1:]:
        thread.start()
    for thread in threads[1:]:
        thread.join(0.5 if waits else 10)
    waited = [thread.is_alive() for thread in threads[1:]]
    paused.go.set()
    for thread in threads:
        thread.join(20)
    assert waited == [waits] * len(others), outcomes
    return outcomes


def device(s: SchedulerSession, name: str = "Device") -> uuid.UUID:
    return s.resource_types.create(ResourceTypeIn(name=name, field_defs=[EMAIL])).id


def stored(s: SchedulerSession, kind: uuid.UUID, *keys: str) -> list[Any]:
    """A resource for each key, its external id, in the order of their ids: the one every write locks them in."""
    made = [s.resources.create(ResourceIn(resource_type_id=kind, name=key, external_id=key)) for key in keys]
    return sorted(made, key=lambda r: r.id)


def rows(names: Sequence[tuple[str, str]]) -> str:
    return "external_id,name\n" + "".join(f"{key},{name}\n" for key, name in names)


def importing(kind: uuid.UUID, csv: str, **options: Any) -> Work:
    def work(s: SchedulerSession) -> list[str]:
        answer = import_resources(s, csv=csv, resource_type_id=kind, match="external_id", **options)
        return [row.outcome for row in answer.rows]

    return work


def test_a_booking_of_two_items_waits_for_an_import_that_changes_them_the_other_way_round(
    scheduler: Scheduler, paused: Paused
) -> None:
    with scheduler.session("acme", OWNER) as s:
        a, b = stored(s, device(s), "one", "two")
        kind = a.resource_type_id
        ws = workspace(s)
        for item in (a, b):
            place(s, ws, item)
        loan = booking_type(s, ws)
    file = rows([(b.external_id, "B"), (a.external_id, "A")])
    outcomes = beside(scheduler, paused, importing(kind, file), lambda s: book(s, loan, at(9), at(10), a, b).status)
    assert outcomes == [["update", "update"], "confirmed"]


def test_a_booking_whose_type_counts_what_is_booked_waits_for_an_import_that_places_items(
    scheduler: Scheduler, paused: Paused
) -> None:
    """Such a booking holds the workspace first, then its item; so does the import."""
    with scheduler.session("acme", OWNER) as s:
        [a] = stored(s, device(s), "one")
        kind = a.resource_type_id
        ws = workspace(s)
        place(s, ws, a)
        rule = ConcurrentRuleIn(kind="concurrent", max=5, scope="workspace", booking_type_ids=[], on_violation="reject")
        loan = booking_type(s, ws, rules=[rule])
    file = rows([("one", "A"), ("new", "New")])
    outcomes = beside(
        scheduler,
        paused,
        importing(kind, file, workspace_id=ws.id),
        lambda s: book(s, loan, at(9), at(10), a).status,
    )
    assert outcomes == [["update", "create"], "confirmed"]


def test_a_unique_value_changed_beside_an_import_waits_for_it(scheduler: Scheduler, paused: Paused) -> None:
    """A write of a unique value holds the type's unique values first, then its resource; so does the import."""
    with scheduler.session("acme", OWNER) as s:
        a, b = stored(s, device(s), "one", "two")
    file = f"external_id,name,field.email\n{a.external_id},A,\n{b.external_id},B,b@example.org\n"
    patch = ResourcePatch(fields={"email": "other@example.org"})
    outcomes = beside(
        scheduler,
        paused,
        importing(a.resource_type_id, file),
        lambda s: s.resources.update(b.id, patch).fields["email"],
    )
    assert outcomes == [["update", "update"], "other@example.org"]


@pytest.mark.parametrize("there", [True, False], ids=["changed", "new"])
def test_two_imports_of_one_types_items_in_two_orders_take_turns(
    scheduler: Scheduler, paused: Paused, there: bool
) -> None:
    with scheduler.session("acme", OWNER) as s:
        kind = device(s)
        if there:
            stored(s, kind, "one", "two")
    outcomes = beside(
        scheduler,
        paused,
        importing(kind, rows([("one", "A"), ("two", "B")])),
        importing(kind, rows([("two", "B"), ("one", "A")])),
        importing(kind, rows([("two", "C"), ("one", "D")]), dry_run=True),
    )
    first = "update" if there else "create"
    assert outcomes == [[first, first], ["unchanged", "unchanged"], ["update", "update"]]


def test_a_file_of_several_types_is_held_whole_before_its_first_row(scheduler: Scheduler, paused: Paused) -> None:
    """A caller that imports several files in one write says so first."""
    with scheduler.session("acme", OWNER) as s:
        first, second = device(s), device(s, "Room")
        [one], [two] = stored(s, first, "one"), stored(s, second, "two")
        ws = workspace(s)
        for item in (one, two):
            place(s, ws, item)
        loan = booking_type(s, ws)
    files = [(first, rows([("one", "A")])), (second, rows([("two", "B")]))]
    if one.id < two.id:
        files.reverse()  # the import's order is never the booking's

    def both(s: SchedulerSession) -> list[bool]:
        with s.write():
            csv_import.hold_for_import(s, [*files, (first, "no,such\ncolumn,here\n")], workspace_id=ws.id)
            tree = ImportTree(s, ws.id)
            return [
                import_resources(
                    s, csv=csv, resource_type_id=kind, match="external_id", workspace_id=ws.id, tree=tree
                ).applied
                for kind, csv in files
            ]

    outcomes = beside(scheduler, paused, both, lambda s: book(s, loan, at(9), at(10), one, two).status)
    assert outcomes == [[True, True], "confirmed"]


def test_whoever_books_an_item_the_import_leaves_as_it_is_doesnt_wait(scheduler: Scheduler, paused: Paused) -> None:
    """A list read again after a change or two names every item: only those it changes are held."""
    with scheduler.session("acme", OWNER) as s:
        a, b = stored(s, device(s), "one", "two")
        ws = workspace(s)
        for item in (a, b):
            place(s, ws, item)
        loan = booking_type(s, ws)
    file = rows([(a.external_id, "A"), (b.external_id, b.name)])
    started = time.monotonic()
    outcomes = beside(
        scheduler,
        paused,
        importing(a.resource_type_id, file, workspace_id=ws.id),
        lambda s: book(s, loan, at(9), at(10), b).status,
        waits=False,
    )
    assert outcomes == [["update", "unchanged"], "confirmed"]
    assert time.monotonic() - started < 10
