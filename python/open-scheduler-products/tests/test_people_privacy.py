"""Who reads and changes a person's private fields (M10 spec §1.4 item 8, §4.1): an equipment-only account (a
borrower, desk staff, an Equipment admin) sees a person's name, Team, Job role, Skills and Location, never their Email,
Manager, Joined or Left, through People's routes, the core's resource routes or the resources' CSV; HR in Leave,
without being an organization admin, changes People."""

from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.storage import Database

from .equipment_helpers import activate_equipment
from .leave_helpers import LEAVE, activate_leave, linked, role_id
from .people_helpers import PEOPLE, Place, place_at

PRIVATE = ("email", "manager", "joined", "left")
EQUIPMENT_ONLY = ("mia", "desk", "ada")  # a borrower (every member is one), desk staff, an Equipment admin


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        activate_equipment(made)
        yield made


def staff(place: Place) -> tuple[Any, Any]:
    """Ben, and Anna whom he manages, with every private field set; Anna is linked to an account."""
    ben = place.person("Ben", email="ben@x.example")
    place.hooks.verified["anna@x.example"] = "u-anna"
    anna = place.person("Anna", email="anna@x.example", manager=ben["id"], joined="2026-01-01", left="2027-12-31")
    place.run_jobs()
    return ben, anna


def hidden(fields: dict[str, Any]) -> list[str]:
    """The private fields `fields` shows."""
    return [key for key in PRIVATE if key in fields]


def test_the_owner_sees_the_private_fields(place: Place) -> None:
    _, anna = staff(place)
    found = place.call("GET", f"{PEOPLE}/{anna['id']}", status=200)
    assert hidden(found["fields"]) == list(PRIVATE)


@pytest.mark.parametrize("user", EQUIPMENT_ONLY)
def test_an_equipment_only_account_reads_no_private_field_through_people(place: Place, user: str) -> None:
    ben, anna = staff(place)
    listed = place.call("GET", PEOPLE, status=200, user=user, params={"include_former": True})["items"]
    assert {p["name"] for p in listed} == {"Anna", "Ben"}
    for person in listed:
        assert hidden(person["fields"]) == [], (user, person["name"])
        # A working week isn't private: the timeline shades it for everyone (their location's: `[]`).
        assert (person["weeks"], person["link_conflict_user_id"], person["email_differs"]) == ([], None, None)
    for term in ("anna@x", "x.example"):
        assert place.call("GET", PEOPLE, status=200, user=user, params={"q": term})["items"] == [], term
    for person in (anna, ben):
        found = place.call("GET", f"{PEOPLE}/{person['id']}", status=200, user=user)
        assert hidden(found["fields"]) == [] and found["weeks"] == []
        assert found["email_differs"] is None
    place.call("GET", f"{PEOPLE}/check", status=403, user=user)


@pytest.mark.parametrize("user", EQUIPMENT_ONLY)
def test_an_equipment_only_account_reads_no_private_field_through_the_core(place: Place, user: str) -> None:
    _, anna = staff(place)
    for person in place.call("GET", "/resources", status=200, user=user, params={"limit": 200})["items"]:
        assert hidden(person["fields"]) == [], (user, person["name"])
    assert place.call("GET", "/resources", status=200, user=user, params={"q": "anna@x"})["items"] == []
    found = place.call("GET", f"/resources/{anna['id']}", status=200, user=user)
    assert hidden(found["fields"]) == []
    response = place.client.get("/v1/plugins/csv/resources", headers={"X-User": user})
    assert response.status_code == 200, response.text
    assert "anna@x.example" not in response.text and "2026-01-01" not in response.text


@pytest.mark.parametrize("user", EQUIPMENT_ONLY)
def test_an_equipment_only_account_changes_no_one_in_people(place: Place, user: str) -> None:
    _, anna = staff(place)
    path = f"{PEOPLE}/{anna['id']}"
    place.call("PATCH", path, {"fields": {"email": "x@x.example"}}, status=403, user=user)
    place.call("PATCH", path, {"name": "Anne"}, status=403, user=user)
    place.call("PUT", f"{path}/weeks", {"weeks": []}, status=403, user=user)
    place.call("POST", PEOPLE, {"name": "Zoe"}, status=403, user=user)
    place.call("PATCH", f"/resources/{anna['id']}", {"fields": {"joined": "2020-01-01"}}, status=403, user=user)


def test_hr_in_leave_changes_people_without_being_an_organization_admin(place: Place) -> None:
    workspace = str(activate_leave(place).workspace.id)
    for scope, where in (("hr", workspace), ("hr:organization", None)):
        body = {"role_id": role_id(place, f"product:{LEAVE}:{scope}"), "principal": {"kind": "user", "id": "hr"}}
        place.call("POST", "/role-assignments", {**body, "workspace_id": where}, status=201)
    place.call(
        "POST", "/roles", {"name": "Mine", "permissions": []}, status=403, user="hr"
    )  # not an organization admin
    place.call("POST", "/resource-types", {"name": "Room"}, status=403, user="hr")
    ben, anna = staff(place)
    found = place.call("GET", f"{PEOPLE}/{anna['id']}", status=200, user="hr")
    assert found["fields"]["email"] == "anna@x.example" and found["fields"]["manager"] == ben["id"]
    cara = linked(place, "Cara", "u-cara")
    change = {"name": "Anne", "fields": {"email": "anne@x.example", "manager": cara["id"], "joined": "2026-02-01"}}
    changed = place.call("PATCH", f"{PEOPLE}/{anna['id']}", change, status=200, user="hr")
    assert changed["name"] == "Anne"
    assert {k: changed["fields"][k] for k in ("email", "manager", "joined")} == change["fields"]
    week = {"days": {d: [{"start": "08:00", "end": "12:00"}] for d in ("mon", "tue", "wed")}}
    assert place.call("PUT", f"{PEOPLE}/{anna['id']}/weeks", {"weeks": [week]}, status=200, user="hr")["weeks"]
    made = place.call("POST", PEOPLE, {"name": "Dan", "fields": {"email": "dan@x.example"}}, status=201, user="hr")
    assert made["fields"]["email"] == "dan@x.example"
    place.call("GET", f"{PEOPLE}/check", status=200, user="hr")
    assert place.call("POST", f"{PEOPLE}/{made['id']}/remove", status=200, user="hr")["outcome"] == "deleted"
