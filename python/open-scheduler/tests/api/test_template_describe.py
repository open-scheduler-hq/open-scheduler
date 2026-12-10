"""`POST /v1/templates/describe` (M7 part H1 plan, decision 11): a template document's name, description and
parameters in a language, checked as applying checks it, for any signed-in user; nothing is read from or written to
the tenant. A screen offering "a template file" asks for the parameters it must fill in."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import call, problem
from .conftest import HeaderHooks
from .test_templates_api import MEETING, Rooms


@pytest.fixture
def alice(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, plugins=[Rooms()], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        yield client


def test_a_document_is_described_in_the_asked_locale(alice: TestClient) -> None:
    german = call(alice, "POST", "/templates/describe", {"template": MEETING, "locale": "de"}, status=200)
    assert (german["name"], german["description"]) == ("Besprechungsräume", "Räume nach Gebäude.")
    assert [p["label"] for p in german["parameters"]] == ["Plätze pro Raum", "Kind"]
    assert german["parameters"][1]["options"] == [{"value": "small", "label": "Klein"}]
    english = call(alice, "POST", "/templates/describe", {"template": MEETING}, status=200)
    assert (english["name"], english["parameters"][0]["label"]) == ("Meeting rooms", "Seats per room")
    bare = call(
        alice,
        "POST",
        "/templates/describe",
        {"template": {"format": 1, "name": "Desks", "workspace": {"name": "D"}}},
        status=200,
    )
    assert bare == {"name": "Desks", "description": None, "parameters": [], "defaults": {}}


def test_a_broken_document_is_refused_with_paths_into_it(alice: TestClient) -> None:
    bad = {**MEETING, "resources": [{"ref": "a", "type": {"$ref": "nowhere"}, "name": "A"}]}
    found = problem(alice.post("/v1/templates/describe", json={"template": bad}), 422, "validation_failed")
    assert [(e["path"], e["params"]["reason"]) for e in found["errors"]] == [
        (["template", "resources", 0, "type"], "unknown_ref")
    ]
    for template in ("rooms.meeting", 5, ["x"]):
        problem(alice.post("/v1/templates/describe", json={"template": template}), 422, "validation_failed")


def test_describing_writes_nothing(alice: TestClient) -> None:
    call(alice, "POST", "/templates/describe", {"template": MEETING}, status=200)
    assert call(alice, "GET", "/workspaces", status=200)["items"] == []
    assert call(alice, "GET", "/resource-types", status=200)["items"] == []


def test_describing_needs_a_signed_in_user(alice: TestClient) -> None:
    problem(
        alice.post("/v1/templates/describe", json={"template": MEETING}, headers={"X-User": ""}), 401, "unauthenticated"
    )
