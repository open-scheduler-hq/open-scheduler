"""`POST /v1/templates/describe`: a template document's name, description and
parameters in a language, checked as applying checks it: a pack's for any signed-in user, a whole document for one
who may apply it (`tenant.admin`); nothing is read from or written to the tenant. A screen offering "a template file"
asks for the parameters it must fill in."""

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
    assert {key: bare[key] for key in ("name", "description", "parameters", "defaults")} == {
        "name": "Desks",
        "description": None,
        "parameters": [],
        "defaults": {},
    }
    assert bare["preview"]["workspace"]["name"] == "D" and bare["preview"]["samples"] == 0


def test_a_broken_document_is_refused_with_paths_into_it(alice: TestClient) -> None:
    bad = {**MEETING, "resources": [{"ref": "a", "type": {"$ref": "nowhere"}, "name": "A"}]}
    found = problem(alice.post("/v1/templates/describe", json={"template": bad}), 422, "validation_failed")
    assert [(e["path"], e["params"]["reason"]) for e in found["errors"]] == [
        (["template", "resources", 0, "type"], "unknown_ref")
    ]
    for template in ("rooms.nowhere", 5, ["x"]):
        problem(alice.post("/v1/templates/describe", json={"template": template}), 422, "validation_failed")


def test_describing_writes_nothing(alice: TestClient) -> None:
    call(alice, "POST", "/templates/describe", {"template": MEETING}, status=200)
    assert call(alice, "GET", "/workspaces", status=200)["items"] == []
    assert call(alice, "GET", "/resource-types", status=200)["items"] == []


def test_describing_needs_a_signed_in_user(alice: TestClient) -> None:
    problem(
        alice.post("/v1/templates/describe", json={"template": MEETING}, headers={"X-User": ""}), 401, "unauthenticated"
    )


def test_a_pack_is_described_by_its_id_with_the_same_preview_as_its_document(alice: TestClient) -> None:
    """A pack's template by id: the same answer as its document, preview included."""
    by_id = call(alice, "POST", "/templates/describe", {"template": "rooms.meeting", "locale": "de"}, status=200)
    by_document = call(alice, "POST", "/templates/describe", {"template": MEETING, "locale": "de"}, status=200)
    assert by_id == by_document
    assert by_id["preview"]["resource_types"][0]["name"] == "Raum"


def test_the_preview_follows_the_parameters(alice: TestClient) -> None:
    """`parameters` are checked as values (decision 21): a missing required one isn't an error, and shows absent; a
    given one fills its `$param`; an unknown key or an invalid value is refused at its place."""
    without = call(alice, "POST", "/templates/describe", {"template": MEETING}, status=200)
    assert without["preview"]["tree"][0]["children"][0]["resource"] == "Room A"
    given = call(alice, "POST", "/templates/describe", {"template": MEETING, "parameters": {"seats": 12}}, status=200)
    assert given["preview"]["resource_types"][0]["resources"] == 1
    unknown = problem(
        alice.post("/v1/templates/describe", json={"template": MEETING, "parameters": {"chairs": 3}}),
        422,
        "validation_failed",
    )
    assert [e["path"] for e in unknown["errors"]] == [["parameters", "chairs"]]
    invalid = problem(
        alice.post("/v1/templates/describe", json={"template": MEETING, "parameters": {"seats": "many"}}),
        422,
        "validation_failed",
    )
    assert [e["path"] for e in invalid["errors"]] == [["parameters", "seats"]]


def test_a_whole_document_needs_tenant_admin_as_applying_it_does(alice: TestClient, hooks: HeaderHooks) -> None:
    """A pack's template, by id, is for any signed-in user, as listing them is; a whole document, which takes time
    and memory to check and preview, only for one who could apply it, refused before it's read."""
    hooks.deny = {"tenant.admin"}
    bob = alice.post("/v1/templates/describe", json={"template": "rooms.meeting"}, headers={"X-User": "bob"})
    assert bob.status_code == 200 and "preview" in bob.json()
    problem(
        alice.post("/v1/templates/describe", json={"template": MEETING}, headers={"X-User": "bob"}), 403, "forbidden"
    )
    broken = alice.post("/v1/templates/describe", json={"template": {"format": 1}}, headers={"X-User": "bob"})
    problem(broken, 403, "forbidden")
    assert [c.action for c in hooks.checks] == ["tenant.admin", "tenant.admin"]
