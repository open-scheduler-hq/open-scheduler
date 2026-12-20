"""Who People invites (M10 spec §4.2): `invitation_targets` reads each chosen person's name, Email and whether they
are linked, for holders of `products.people_invite` only, and leaves out what isn't a current person."""

import uuid
from collections.abc import Iterator
from datetime import timedelta

import pytest

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_products.invites import InviteTarget, invitation_targets

from .helpers import NOW
from .people_helpers import PEOPLE, Place, place_at


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        made.grant("hr", "products.people_invite")
        yield made


def test_invitation_targets_read_emails_for_inviters_only(place: Place) -> None:
    place.hooks.verified["ben@x.example"] = "u-ben"
    anna = place.person("Anna", email="anna@x.example")
    ben = place.person("Ben", email="ben@x.example")
    place.run_jobs()
    kind = place.call("POST", "/resource-types", {"name": "Room"}, status=201)
    room = place.call("POST", "/resources", {"name": "Room 1", "resource_type_id": kind["id"]}, status=201)
    ids = [uuid.UUID(ben["id"]), uuid.UUID(room["id"]), uuid.UUID(anna["id"]), uuid.uuid4()]
    with place.scheduler.session("acme", User(id="hr"), plugin="products") as session:
        found = invitation_targets(session, ids)
    assert found == [
        InviteTarget(person_id=uuid.UUID(ben["id"]), name="Ben", email="ben@x.example", linked=True),
        InviteTarget(person_id=uuid.UUID(anna["id"]), name="Anna", email="anna@x.example", linked=False),
    ]
    with place.scheduler.session("acme", User(id="member"), plugin="products") as session, pytest.raises(Forbidden):
        invitation_targets(session, ids)


def test_a_leaver_is_invited_until_they_have_left(place: Place) -> None:
    """A Left date in the future is someone still working here (a fixed-term contract, a notice given); a past one,
    or a person removed and kept as former staff, isn't invited."""
    soon = place.person("Temp", email="temp@x.example", left=(NOW + timedelta(days=30)).date().isoformat())
    gone = place.person("Gone", email="gone@x.example", left=(NOW - timedelta(days=30)).date().isoformat())
    removed = place.person("Rem", email="rem@x.example")
    place.call("POST", f"{PEOPLE}/{removed['id']}/remove", status=200)
    ids = [uuid.UUID(person["id"]) for person in (soon, gone, removed)]
    with place.scheduler.session("acme", User(id="hr"), plugin="products") as session:
        found = invitation_targets(session, ids)
    assert [target.name for target in found] == ["Temp"]
