"""Tenant isolation of People (CLAUDE.md §4.12, mandatory for every endpoint): acme's people manager with globex's
person or location gets 404, lists and reports never cross, and purges touch only their tenant."""

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.directory import ensure_directory
from open_scheduler_products.models import DirectoryRow, LinkConflictRow, LocationRow

from .helpers import OWNER
from .people_helpers import BERLIN, LOCATIONS, PEOPLE, Place, place_at


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        with made.scheduler.session("globex", User(id=OWNER)) as session:
            ensure_directory(session, BERLIN)
        made.run_jobs()
        made.grant("hr", "products.people_manage", "products.location_manage")
        yield made


def theirs(place: Place) -> tuple[Any, Any]:
    """Globex's person and location."""
    person = place.call(
        "POST", PEOPLE, {"name": "Gina", "fields": {"email": "gina@globex.example"}}, status=201, tenant="globex"
    )
    [location] = place.call("GET", LOCATIONS, status=200, tenant="globex")["items"]
    return person, location


ROUTES = [
    ("GET", "{people}/{person}", None),
    ("PATCH", "{people}/{person}", {"name": "X"}),
    ("PUT", "{people}/{person}/weeks", {"weeks": []}),
    ("POST", "{people}/{person}/remove", None),
    ("POST", "{people}/{person}/link", {"user_id": "u-anna"}),
    ("POST", "{people}/{person}/unlink", None),
    ("PATCH", "{locations}/{location}", {"name": "X"}),
    ("DELETE", "{locations}/{location}", None),
]


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
def test_people_isolation(place: Place, method: str, path: str, body: Any) -> None:
    person, location = theirs(place)
    url = path.format(people=PEOPLE, locations=LOCATIONS, person=person["id"], location=location["id"])
    place.call(method, url, body, status=404, user="hr")
    assert place.call("GET", f"{PEOPLE}/{person['id']}", status=200, tenant="globex")["name"] == "Gina"


def test_lists_reports_and_imports_never_cross(place: Place) -> None:
    person, location = theirs(place)
    place.person("Anna")
    assert [p["name"] for p in place.call("GET", PEOPLE, status=200, user="hr")["items"]] == ["Anna"]
    assert [x["id"] for x in place.call("GET", LOCATIONS, status=200, user="hr")["items"]] != [location["id"]]
    csv = f"name,field.email,field.location\nGina,gina@globex.example,{location['id']}\n"
    refused = place.call("POST", f"{PEOPLE}/import", {"csv": csv}, status=200, user="hr")
    assert [e["code"] for e in refused["rows"][0]["errors"]] == ["products.location_unknown"]
    csv = "name,field.email\nGina A,gina@globex.example\n"
    made = place.call("POST", f"{PEOPLE}/import", {"csv": csv}, status=200, user="hr")
    assert made["rows"][0]["outcome"] == "create"  # globex's Gina isn't matched
    assert place.call("GET", f"{PEOPLE}/{person['id']}", status=200, tenant="globex")["name"] == "Gina"


def test_purge_tenant_and_user(place: Place, db: Database) -> None:
    for tenant in ("acme", "globex"):
        with place.scheduler.session(tenant, User(id=OWNER)) as session, session.write() as s:
            s.add(LinkConflictRow(resource_id=uuid.uuid4(), user_id="u-anna", found_at=session.now()))
    place.scheduler.purge_user("acme", "u-anna")
    with place.scheduler.session("globex", User(id=OWNER)) as session, session.read() as s:
        assert [r.user_id for r in s.scalars(select(LinkConflictRow))] == ["u-anna"]
    with place.scheduler.session("acme", User(id=OWNER)) as session, session.read() as s:
        assert list(s.scalars(select(LinkConflictRow))) == []
    place.scheduler.delete_tenant("acme")
    with place.scheduler.session("acme", User(id=OWNER)) as session, session.read() as s:
        assert list(s.scalars(select(DirectoryRow))) == [] and list(s.scalars(select(LocationRow))) == []
    with place.scheduler.session("globex", User(id=OWNER)) as session, session.read() as s:
        assert len(list(s.scalars(select(DirectoryRow)))) == 1
