"""Two writers at once (PostgreSQL only; SQLite writes one at a time): setting People up twice at the same moment
makes one directory, and two imports at once make one group per team (M10 spec §4.1, Review Focus 4)."""

import threading
import uuid
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.directory import ensure_directory
from open_scheduler_products.importing import PeopleImportIn, import_people
from open_scheduler_products.models import DirectoryRow, LocationRow, TeamNodeRow
from open_scheduler_products.sync import sync_trees

from .helpers import OWNER
from .people_helpers import BERLIN, Place, place_at


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    with place_at(db) as made:
        yield made


def at_once(*work: Callable[[], Any]) -> list[Any]:
    barrier = threading.Barrier(len(work))
    outcomes: list[Any] = []

    def run(job: Callable[[], Any]) -> None:
        barrier.wait()
        try:
            outcomes.append(job())
        except Exception as error:
            outcomes.append(error)

    threads = [threading.Thread(target=run, args=(job,)) for job in work]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return outcomes


def test_two_directories_at_once_make_one(place: Place) -> None:
    def make() -> Any:
        with place.scheduler.session("acme", User(id=OWNER)) as session:
            return ensure_directory(session, BERLIN)

    outcomes = at_once(make, make)
    assert len(set(outcomes)) == 1 and not any(isinstance(o, Exception) for o in outcomes), outcomes
    found = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"]
    assert len(found) == 1
    with place.session() as session, session.read() as s:
        assert len(list(s.scalars(select(DirectoryRow)))) == 1
        assert len(list(s.scalars(select(LocationRow)))) == 1


def test_two_imports_at_once_make_one_group_per_team(place: Place) -> None:
    place.directory()
    place.activate()
    files = (
        "name,field.email,field.team\nZoe,zoe@x.example,design\n",
        "name,field.email,field.team\nYan,yan@x.example,design\n",
    )

    def importing(csv: str) -> Callable[[], Any]:
        def run() -> Any:
            with place.scheduler.session("acme", User(id=OWNER), plugin="products") as session:  # as its route
                return import_people(session, PeopleImportIn(csv=csv)).applied

        return run

    outcomes = at_once(*(importing(csv) for csv in files))
    assert outcomes == [True, True], outcomes
    with place.session() as session, session.read() as s:
        teams = [row.team for row in s.scalars(select(TeamNodeRow))]
    assert sorted(teams) == ["design", "engineering", "sales"]


def test_two_syncs_at_once_make_one_group(place: Place) -> None:
    """What only the directory lock settles: two placements of a new team's people at once."""
    place.directory()
    workspace = place.activate().workspace.id
    kind = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]
    defs = [
        {**d, "options": [*d["options"], {"value": "support", "label": "Support"}]} if d["key"] == "team" else d
        for d in kind["field_defs"]
    ]
    place.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": defs}, status=200)
    ids = [
        place.call(
            "POST",
            "/resources",
            {"resource_type_id": kind["id"], "name": name, "fields": {"team": "support"}},
            status=201,
        )["id"]
        for name in ("Zoe", "Yan")
    ]  # no jobs run: nobody placed them yet

    def placing(person_id: str) -> Callable[[], Any]:
        def run() -> Any:
            with place.scheduler.session("acme", User(id=OWNER), plugin="products") as session, session.write():
                session.authorize("products.people_write")
                with session.as_plugin():
                    return sync_trees(session, [uuid.UUID(person_id)])

        return run

    outcomes = at_once(*(placing(id) for id in ids))
    assert not any(isinstance(o, Exception) for o in outcomes), outcomes
    with place.session() as session:
        groups = [n for n in session.nodes.list(workspace) if n.label == "Support"]
    assert len(groups) == 1
