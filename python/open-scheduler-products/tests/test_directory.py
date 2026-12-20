"""People's directory (M10 spec §4.1, §4.3): the Person type with its built-in fields and the first location, made once
per organization, shared with the templates whichever comes first."""

import json
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.errors import Forbidden
from open_scheduler.storage import Database
from open_scheduler_products.directory import PERSON_FIELDS, ensure_directory
from open_scheduler_products.models import DirectoryRow, LocationRow
from open_scheduler_products.plugin import HERE

from .helpers import apply
from .people_helpers import BERLIN, PEOPLE, place_at


def person_types(place: Any) -> list[Any]:
    found = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})
    return found["items"]


def test_the_directory_is_made_once_with_the_first_location(db: Database) -> None:
    with place_at(db) as place:
        place.directory()
        place.directory()
        [kind] = person_types(place)
        assert [d["key"] for d in kind["field_defs"]] == list(PERSON_FIELDS)
        assert all(d["options"] == [] for d in kind["field_defs"] if d["type"] == "select")
        email = kind["field_defs"][0]
        assert (email["type"], email["unique"], email["private"]) == ("text", True, True)
        manager = next(d for d in kind["field_defs"] if d["key"] == "manager")
        assert (manager["type"], manager["resource_type_ids"], manager["private"]) == ("resource", [kind["id"]], True)
        with place.session() as session, session.read() as s:
            rows = list(s.scalars(select(LocationRow)))
            [directory] = list(s.scalars(select(DirectoryRow)))
        assert len(rows) == 1 and directory.person_type_id is not None
        calendar = place.call("GET", f"/calendars/{rows[0].calendar_id}", status=200)
        assert calendar["name"] == "Main office"
        assert calendar["time_zone"] == "Europe/Berlin"
        assert [(h["country"], h["subdivision"]) for h in calendar["holidays"]] == [("DE", "BY")]
        days = calendar["weeks"][0]["days"]
        assert sorted(days) == ["fri", "mon", "thu", "tue", "wed"]
        assert days["mon"] == [{"start": "09:00", "end": "17:00"}]


def test_a_template_made_type_is_adopted(db: Database) -> None:
    with place_at(db) as place:
        made = apply(place.client, "staffing")
        place.directory()
        [kind] = person_types(place)
        assert [d["key"] for d in kind["field_defs"]] == list(PERSON_FIELDS)
        anna = place.call("GET", f"/resources/{made['refs']['anna']}", status=200)
        assert anna["fields"]["team"] == "engineering"  # the sample's values are kept


def test_a_template_after_the_directory_brings_its_options_and_samples(db: Database) -> None:
    with place_at(db) as place:
        place.directory()
        made = apply(place.client, "staffing")
        [kind] = person_types(place)
        team = next(d for d in kind["field_defs"] if d["key"] == "team")
        assert "engineering" in [o["value"] for o in team["options"]]
        assert place.call("GET", f"/resources/{made['refs']['anna']}", status=200)["fields"]["team"] == "engineering"


def test_people_routes_answer_409_before_the_directory(db: Database) -> None:
    with place_at(db) as place:
        found = place.call("GET", PEOPLE, status=409)
        assert found["code"] == "products.people_not_ready"


def test_only_a_tenant_admin_makes_the_directory(db: Database) -> None:
    with place_at(db) as place, place.session("member") as session, pytest.raises(Forbidden):
        ensure_directory(session, BERLIN)


@pytest.mark.parametrize("name", ["leave", "planning"])
def test_the_templates_person_type_is_the_directorys(db: Database, name: str) -> None:
    document = json.loads((HERE / f"{name}.json").read_text())
    [kind] = [t for t in document["resource_types"] if t["external_id"] == "products.person"]

    def shape(definitions: list[Any]) -> list[tuple[Any, ...]]:
        return [(d["key"], d["type"], d.get("private", False), d.get("unique", False)) for d in definitions]

    with place_at(db) as place:
        place.directory()
        [made] = person_types(place)
    assert shape(kind["field_defs"]) == shape(made["field_defs"])


def budgets(place: Any, workspace_id: str) -> dict[str, tuple[Any, Any]]:
    quotas = place.call("GET", "/quotas", status=200, params={"workspace_id": workspace_id})["items"]
    found: dict[str, tuple[Any, Any]] = {}
    for quota in quotas:
        [balance] = place.call("GET", f"/quotas/{quota['id']}/balances", status=200)["items"]
        found[quota["name"]] = (balance["used"], balance["allowance"])
    return found


def test_a_person_counts_on_the_first_locations_week_until_they_have_a_calendar(db: Database) -> None:
    """The Person type People makes works the first location's week, so a person made outside People's routes (a
    template's samples) is never counted as working round the clock while they wait for a calendar of their own."""
    with place_at(db) as place:
        place.directory()
        [kind] = person_types(place)
        with place.session() as session, session.read() as s:
            [directory] = list(s.scalars(select(DirectoryRow)))
        assert kind["calendar_id"] == str(directory.first_location_id)
        made = apply(place.client, "staffing")
        used = budgets(place, made["workspace"]["id"])
        assert used and all(spent <= allowance for spent, allowance in used.values()), used


def test_an_adopted_type_keeps_its_calendar(db: Database) -> None:
    with place_at(db) as place:
        apply(place.client, "staffing")
        [before] = person_types(place)
        place.directory()
        [kind] = person_types(place)
        assert before["calendar_id"] is not None and kind["calendar_id"] == before["calendar_id"]
