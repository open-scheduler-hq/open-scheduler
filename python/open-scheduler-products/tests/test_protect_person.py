"""The Person type and its built-in fields can't be deleted (M10 spec §4.1): the products plugin's guard refuses
deleting the type, removing a built-in field, or changing one from its built-in type, for everyone, the owner
included; its own fields come and go, and a wrong-typed built-in field can be set back to its type."""

from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.storage import Database

from .people_helpers import Place, place_at


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        yield made


def the_type(place: Place) -> Any:
    return place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]


def defs_without(kind: Any, key: str) -> list[Any]:
    return [d for d in kind["field_defs"] if d["key"] != key]


def test_the_person_type_cant_be_deleted(place: Place) -> None:
    kind = the_type(place)
    refused = place.call("DELETE", f"/resource-types/{kind['id']}", status=409)
    assert refused["code"] == "products.person_type_kept"
    assert the_type(place)["id"] == kind["id"]


def test_a_member_is_still_refused_with_403(place: Place) -> None:
    kind = the_type(place)
    place.call("DELETE", f"/resource-types/{kind['id']}", status=403, user="member")


def test_a_built_in_field_cant_be_removed(place: Place) -> None:
    kind = the_type(place)
    refused = place.call(
        "PATCH", f"/resource-types/{kind['id']}", {"field_defs": defs_without(kind, "email")}, status=409
    )
    assert (refused["code"], refused["params"]) == ("products.person_field_kept", {"key": "email"})


def test_a_built_in_fields_type_cant_change(place: Place) -> None:
    kind = the_type(place)
    changed = [{**d, "type": "text", "options": None} if d["key"] == "team" else d for d in kind["field_defs"]]
    refused = place.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": changed}, status=409)
    assert refused["params"] == {"key": "team"}


def test_own_fields_come_and_go(place: Place) -> None:
    kind = the_type(place)
    badge = {"key": "badge", "label": "Badge", "type": "text"}
    place.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": [*kind["field_defs"], badge]}, status=200)
    place.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": kind["field_defs"]}, status=200)


def test_a_wrong_typed_built_in_field_can_be_repaired(db: Database) -> None:
    with place_at(db) as place:
        early = place.call(
            "POST",
            "/resource-types",
            {
                "name": "Person",
                "external_id": "products.person",
                "field_defs": [{"key": "team", "label": "Team", "type": "text"}],
            },
            status=201,
        )
        place.directory()  # the type keeps its text `team`, reported by the check
        kind = the_type(place)
        assert kind["id"] == early["id"]
        repaired = [
            {**d, "type": "select", "options": [{"value": "ops", "label": "Ops"}]} if d["key"] == "team" else d
            for d in kind["field_defs"]
        ]
        place.call("PATCH", f"/resource-types/{kind['id']}", {"field_defs": repaired}, status=200)


def test_a_template_may_add_options(place: Place) -> None:
    template = {
        "format": 1,
        "name": "Staff",
        "workspace": {"name": "Staff"},
        "resource_types": [
            {
                "ref": "person",
                "external_id": "products.person",
                "name": "Person",
                "field_defs": [
                    {"key": "team", "label": "Team", "type": "select", "options": [{"value": "ops", "label": "Ops"}]}
                ],
            }
        ],
    }
    place.call("POST", "/templates/apply", {"template": template}, status=201)
    [team] = [d for d in the_type(place)["field_defs"] if d["key"] == "team"]
    assert [option["value"] for option in team["options"]] == ["ops"]
