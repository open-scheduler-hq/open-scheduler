"""A template whose resource type is the tenant's already (matched by `external_id`) brings the select options the type
lacks, so its resources' values fit whichever was made first (M10 spec §4.1: the People type starts without options,
a template's samples bring theirs). Nothing else of the type changes."""

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import call
from .conftest import HeaderHooks


def team_field(*values: str, label: str = "Team") -> dict[str, Any]:
    return {
        "key": "team",
        "label": label,
        "type": "select",
        "options": [{"value": value, "label": value.title()} for value in values],
    }


def staff(*teams: str) -> dict[str, Any]:
    return {
        "format": 1,
        "name": "Staff",
        "workspace": {"name": "Staff"},
        "resource_types": [
            {
                "ref": "person",
                "external_id": "t.person",
                "name": "Person",
                "field_defs": [
                    team_field(*teams, label="Team of the template"),
                    {"key": "note", "label": "Note", "type": "text"},
                ],
            }
        ],
        "resources": [
            {"ref": f"p_{team}", "type": {"$ref": "person"}, "name": f"Someone in {team}", "fields": {"team": team}}
            for team in teams
        ],
    }


@pytest.fixture
def alice(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        yield client


def the_type(client: TestClient) -> Any:
    return call(client, "GET", "/resource-types", status=200, params={"external_id": "t.person"})["items"][0]


def test_a_matched_type_gains_the_templates_missing_options(alice: TestClient) -> None:
    body = {"name": "Person", "external_id": "t.person", "field_defs": [team_field("a", "c")]}
    call(alice, "POST", "/resource-types", body, status=201)
    made = call(alice, "POST", "/templates/apply", {"template": staff("a", "b")}, status=201)
    assert [w for w in made["warnings"] if w["left_out"]] == []
    team = the_type(alice)["field_defs"][0]
    assert [option["value"] for option in team["options"]] == ["a", "c", "b"]
    person = call(alice, "GET", f"/resources/{made['refs']['p_b']}", status=200)
    assert person["fields"] == {"team": "b"}


def test_a_matched_types_other_definitions_are_kept(alice: TestClient) -> None:
    body = {"name": "Person", "external_id": "t.person", "field_defs": [{**team_field(), "private": True}]}
    created = call(alice, "POST", "/resource-types", body, status=201)
    call(alice, "POST", "/templates/apply", {"template": staff("a")}, status=201)
    found = the_type(alice)
    assert [d["key"] for d in found["field_defs"]] == ["team"]  # the template's `note` isn't added
    assert found["field_defs"][0]["label"] == "Team"
    assert found["field_defs"][0]["private"] is True
    assert found["updated_at"] != created["updated_at"]


def test_a_type_with_every_option_is_not_written(alice: TestClient) -> None:
    body = {"name": "Person", "external_id": "t.person", "field_defs": [team_field("a")]}
    created = call(alice, "POST", "/resource-types", body, status=201)
    call(alice, "POST", "/templates/apply", {"template": staff("a")}, status=201)
    assert the_type(alice)["updated_at"] == created["updated_at"]
