"""`GET /v1/templates` and `GET /v1/templates/{template_id}` (M4 spec §13.4): the packs' templates, for any signed-in
user, summarized in the asked locale, and each document as its pack gives it."""

from collections.abc import Iterator
from typing import Any

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.plugins import Template, hookimpl
from open_scheduler.storage import Database

from ..plugins.product_plugin import TEMPLATE, Shelf
from .build import call, create, problem
from .conftest import HeaderHooks

MEETING: dict[str, Any] = {
    "format": 1,
    "name": {"en": "Meeting rooms", "de": "Besprechungsräume"},
    "description": {"en": "Rooms by building.", "de": "Räume nach Gebäude."},
    "parameters": [
        {
            "key": "seats",
            "label": {"en": "Seats per room", "de": "Plätze pro Raum"},
            "type": "number",
            "required": True,
        },
        {
            "key": "kind",
            "label": "Kind",
            "type": "select",
            "options": [{"value": "small", "label": {"en": "Small", "de": "Klein"}}],
        },
    ],
    "workspace": {"name": {"en": "Rooms", "de": "Räume"}, "time_zone": "Europe/Berlin"},
    "resource_types": [{"ref": "room", "name": {"en": "Room", "de": "Raum"}}],
    "resources": [{"ref": "a", "type": {"$ref": "room"}, "name": "Room A", "capacity": {"$param": "seats"}}],
    "tree": [{"label": "Building A", "children": [{"resource": {"$ref": "a"}}]}],
}
DESKS: dict[str, Any] = {"format": 1, "name": "Desks", "workspace": {"name": "Desks"}}


class Rooms:
    OPEN_SCHEDULER_NAME = "rooms"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def templates(self) -> list[Template]:
        return [Template("rooms.meeting", MEETING), Template("rooms.desks", DESKS)]


@pytest.fixture
def alice(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, plugins=[Rooms()], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        yield client


def test_plugins_lists_each_plugins_templates(alice: TestClient) -> None:
    [rooms] = [p for p in call(alice, "GET", "/plugins", status=200) if p["name"] == "rooms"]
    assert rooms["templates"] == ["rooms.meeting", "rooms.desks"]
    assert all(p["templates"] == [] for p in call(alice, "GET", "/plugins", status=200) if p["name"] != "rooms")


def test_templates_are_summarized_in_english_by_id(alice: TestClient) -> None:
    assert call(alice, "GET", "/templates", status=200) == [
        {
            "id": "rooms.desks",
            "name": "Desks",
            "description": None,
            "product": None,
            "parameters": [],
            "defaults": {},
        },
        {
            "id": "rooms.meeting",
            "name": "Meeting rooms",
            "description": "Rooms by building.",
            "product": None,
            "parameters": [
                {
                    "key": "seats",
                    "label": "Seats per room",
                    "description": None,
                    "type": "number",
                    "required": True,
                    "options": None,
                    "multiple": False,
                    "private": False,
                    "unique": False,
                    "resource_type_ids": None,
                    "settings": None,
                },
                {
                    "key": "kind",
                    "label": "Kind",
                    "description": None,
                    "type": "select",
                    "required": False,
                    "options": [{"value": "small", "label": "Small"}],
                    "multiple": False,
                    "private": False,
                    "unique": False,
                    "resource_type_ids": None,
                    "settings": None,
                },
            ],
            "defaults": {},
        },
    ]


def test_a_products_own_templates_name_it(db: Database, hooks: HeaderHooks) -> None:
    """Its workspace is made by adding the product: a list to start a workspace from leaves them out."""

    class Shelves(Shelf):
        @hookimpl
        def templates(self) -> list[Template]:
            return [Template(name, TEMPLATE) for name in ("shelf.desk", "shelf.filled", "shelf.loose")]

    plugins = [Shelves(samples="shelf.filled")]
    app = create_app(db, hooks, plugins=plugins, load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        listed = call(client, "GET", "/templates", status=200)
    assert {item["id"]: item["product"] for item in listed} == {
        "shelf.desk": "shelf.desk",
        "shelf.filled": "shelf.desk",
        "shelf.loose": None,
    }


@pytest.mark.parametrize("locale", ["de", "de-AT", "DE", "de_AT"])
def test_templates_are_summarized_in_the_asked_locale(alice: TestClient, locale: str) -> None:
    meeting = call(alice, "GET", "/templates", status=200, params={"locale": locale})[1]
    assert (meeting["name"], meeting["description"]) == ("Besprechungsräume", "Räume nach Gebäude.")
    assert [p["label"] for p in meeting["parameters"]] == ["Plätze pro Raum", "Kind"]
    assert meeting["parameters"][1]["options"] == [{"value": "small", "label": "Klein"}]


def test_a_template_is_given_as_its_pack_gives_it(alice: TestClient) -> None:
    assert call(alice, "GET", "/templates/rooms.meeting", status=200) == MEETING


def test_an_unknown_template_is_not_found_and_a_malformed_id_invalid(alice: TestClient) -> None:
    problem(alice.get("/v1/templates/rooms.nothing"), 404, "not_found")
    for malformed in ("Rooms.meeting", "meeting", "rooms.meeting.x", "r" * 60 + ".meeting"):
        problem(alice.get(f"/v1/templates/{malformed}"), 422, "validation_failed")
    for locale in ("d", "1x", "de-", "d" * 40):
        problem(alice.get("/v1/templates", params={"locale": locale}), 422, "validation_failed")


def test_templates_need_a_signed_in_user(alice: TestClient) -> None:
    problem(alice.get("/v1/templates", headers={"X-User": ""}), 401, "unauthenticated")
    problem(alice.get("/v1/templates/rooms.meeting", headers={"X-User": ""}), 401, "unauthenticated")


# --- applying (M4 spec §13.3) ----------------------------------------------------------------------------------------


def test_a_pack_template_applies_by_id(alice: TestClient) -> None:
    applied = call(
        alice, "POST", "/templates/apply", {"template": "rooms.meeting", "parameters": {"seats": 4}}, status=201
    )
    assert (applied["workspace"]["name"], applied["dry_run"], applied["warnings"]) == ("Rooms", False, [])
    assert list(applied["refs"]) == ["room", "a"]
    room = call(alice, "GET", f"/resources/{applied['refs']['a']}", status=200)
    assert (room["capacity"], room["resource_type_id"]) == (4, applied["refs"]["room"])


def test_a_document_applies_in_the_asked_locale_and_a_dry_run_keeps_nothing(alice: TestClient) -> None:
    body = {"template": MEETING, "parameters": {"seats": 2}, "locale": "de"}
    dry = call(alice, "POST", "/templates/apply", {**body, "dry_run": True}, status=200)
    assert dry["dry_run"] and dry["workspace"]["name"] == "Räume"
    assert call(alice, "GET", "/workspaces", status=200)["items"] == []
    made = call(alice, "POST", "/templates/apply", body, status=201)
    assert [w["name"] for w in call(alice, "GET", "/workspaces", status=200)["items"]] == ["Räume"]
    assert made["refs"].keys() == dry["refs"].keys()


def test_applying_errors_are_paths_into_the_body(alice: TestClient) -> None:
    body = problem(alice.post("/v1/templates/apply", json={"template": "rooms.meeting"}), 422, "validation_failed")
    assert [(e["code"], e["path"]) for e in body["errors"]] == [("field.required", ["parameters", "seats"])]
    unknown = problem(alice.post("/v1/templates/apply", json={"template": "rooms.nothing"}), 422, "validation_failed")
    assert [(e["code"], e["path"]) for e in unknown["errors"]] == [("reference.not_found", ["template"])]
    bad = {**MEETING, "resources": [{"ref": "a", "type": {"$ref": "nowhere"}, "name": "A"}]}
    found = problem(alice.post("/v1/templates/apply", json={"template": bad}), 422, "validation_failed")
    assert [(e["path"], e["params"]["reason"]) for e in found["errors"]] == [
        (["template", "resources", 0, "type"], "unknown_ref")
    ]
    for template in ("Rooms", 5, ["rooms.meeting"]):
        problem(alice.post("/v1/templates/apply", json={"template": template}), 422, "validation_failed")


def test_a_document_over_1_mib_or_nested_too_deep_is_refused(alice: TestClient) -> None:
    big = {**MEETING, "workspace": {"name": "Rooms", "metadata": {"text": "x" * 1_048_576}}}
    found = problem(alice.post("/v1/templates/apply", json={"template": big}), 422, "validation_failed")
    assert [(e["path"], e["params"]["reason"]) for e in found["errors"]] == [(["template"], "too_large")]
    text = '{"template": {"format": 1, "name": "Deep", "workspace": {"name": "Deep", "metadata": {"deep": %s}}}}'

    def nested(depth: int) -> httpx.Response:  # sent as text: the client's own encoder would recurse
        deep = "[" * depth + '"bottom"' + "]" * depth
        return alice.post("/v1/templates/apply", content=text % deep, headers={"Content-Type": "application/json"})

    found = problem(nested(100), 422, "validation_failed")
    assert [e["params"]["reason"] for e in found["errors"]] == ["too_deep"]
    # Deeper than some Pythons parse JSON (3.11 stops near 1,000 levels; 3.15 reads 10,000): a body the server can't
    # read is 400, as any; one it reads is refused by the depth check.
    response = nested(10_000)
    if response.status_code == 400:
        problem(response, 400, "bad_request")
    else:
        found = problem(response, 422, "validation_failed")
        assert [e["params"]["reason"] for e in found["errors"]] == ["too_deep"]


def test_applying_needs_a_signed_in_user(alice: TestClient) -> None:
    response = alice.post("/v1/templates/apply", json={"template": DESKS}, headers={"X-User": ""})
    problem(response, 401, "unauthenticated")


def test_a_workspace_exports_as_a_template_that_applies_again(alice: TestClient) -> None:
    made = call(
        alice, "POST", "/templates/apply", {"template": "rooms.meeting", "parameters": {"seats": 4}}, status=201
    )
    path = f"/workspaces/{made['workspace']['id']}/template"
    exported = call(alice, "GET", path, status=200, params={"resources": "true"})
    room, a = made["refs"]["room"], made["refs"]["a"]
    assert [(r["id"], r["type"]) for r in exported["resources"]] == [(a, {"$ref": "room"})]
    assert [t["id"] for t in exported["resource_types"]] == [room]
    again = call(alice, "POST", "/templates/apply", {"template": exported}, status=201)
    assert again["refs"]["room"] == room  # the type and the room are used again, not made
    assert (
        call(alice, "GET", f"/workspaces/{again['workspace']['id']}/template", status=200, params={"resources": True})
        == exported
    )
    without = call(alice, "GET", path, status=200)
    assert without["resources"] == [] and without["tree"] == [{"label": "Building A"}]


def test_views_and_handover_travel_with_the_template(alice: TestClient) -> None:
    """A workspace's `views` and a booking type's `handover` export and apply again."""
    made = call(
        alice, "POST", "/templates/apply", {"template": "rooms.meeting", "parameters": {"seats": 4}}, status=201
    )
    workspace = made["workspace"]["id"]
    views = {"range": "week", "utilization": "left", "host": {"today": True}}
    call(alice, "PATCH", f"/workspaces/{workspace}", {"views": views}, status=200)
    create(alice, "/booking-types", {"workspace_id": workspace, "name": "Loan", "handover": "staff"})
    exported = call(alice, "GET", f"/workspaces/{workspace}/template", status=200)
    assert exported["workspace"]["views"] == views
    assert exported["booking_types"][0]["handover"] == "staff"
    again = call(alice, "POST", "/templates/apply", {"template": exported}, status=201)
    assert again["workspace"]["views"] == {"default": None, "group_by": None} | views  # reads give every key
    copied = call(alice, "GET", "/booking-types", status=200, params={"workspace_id": again["workspace"]["id"]})
    assert copied["items"][0]["handover"] == "staff"


def test_staffing_settings_travel_with_the_template(alice: TestClient) -> None:
    """A booking type's `tentative`, `category` and `archived` export and apply again;
    defaults stay out of the export."""
    made = call(
        alice, "POST", "/templates/apply", {"template": "rooms.meeting", "parameters": {"seats": 4}}, status=201
    )
    workspace = made["workspace"]["id"]
    body = {"workspace_id": workspace, "name": "Apollo", "tentative": True, "category": "Acme", "archived": True}
    create(alice, "/booking-types", body)
    exported = call(alice, "GET", f"/workspaces/{workspace}/template", status=200)
    apollo = next(t for t in exported["booking_types"] if t["name"] == "Apollo")
    assert (apollo["tentative"], apollo["category"], apollo["archived"]) == (True, "Acme", True)
    assert not {"tentative", "category", "archived"} & {
        key for t in exported["booking_types"] if t["name"] != "Apollo" for key in t
    }
    again = call(alice, "POST", "/templates/apply", {"template": exported}, status=201)
    copied = call(alice, "GET", "/booking-types", status=200, params={"workspace_id": again["workspace"]["id"]})
    twin = next(t for t in copied["items"] if t["name"] == "Apollo")
    assert (twin["tentative"], twin["category"], twin["archived"]) == (True, "Acme", True)


def test_an_export_in_a_locale_and_a_malformed_locale(alice: TestClient) -> None:
    made = call(
        alice, "POST", "/templates/apply", {"template": "rooms.meeting", "parameters": {"seats": 4}}, status=201
    )
    path = f"/workspaces/{made['workspace']['id']}/template"
    assert call(alice, "GET", path, status=200, params={"locale": "de"})["workspace"]["name"] == {"de": "Rooms"}
    problem(alice.get(f"/v1{path}", params={"locale": "d"}), 422, "validation_failed")


def test_an_export_takes_only_a_locale_its_document_can_hold(alice: TestClient) -> None:
    """Localized text takes a language of 2 or 3 letters (`fil`, `de-AT`), so an export in
    `engl` would make a document that doesn't apply: it's refused, and one in `fil` applies again."""
    made = call(
        alice, "POST", "/templates/apply", {"template": "rooms.meeting", "parameters": {"seats": 4}}, status=201
    )
    path = f"/workspaces/{made['workspace']['id']}/template"
    problem(alice.get(f"/v1{path}", params={"locale": "engl"}), 422, "validation_failed")
    exported = call(alice, "GET", path, status=200, params={"locale": "fil-PH"})
    assert exported["workspace"]["name"] == {"fil-PH": "Rooms"}
    call(alice, "POST", "/templates/apply", {"template": exported}, status=201)


def test_an_export_needs_workspace_admin_and_a_known_workspace(alice: TestClient, hooks: HeaderHooks) -> None:
    made = call(alice, "POST", "/templates/apply", {"template": DESKS}, status=201)
    path = f"/v1/workspaces/{made['workspace']['id']}/template"
    problem(alice.get(path, headers={"X-User": ""}), 401, "unauthenticated")
    problem(alice.get("/v1/workspaces/00000000-0000-4000-8000-000000000000/template"), 404, "not_found")
    hooks.deny.add("workspace.admin")
    problem(alice.get(path), 403, "forbidden")


def test_a_user_without_tenant_admin_is_refused_before_the_document_is_read(
    alice: TestClient, hooks: HeaderHooks
) -> None:
    """Checking a document costs time and memory, so a user who may not apply one is told 403 first."""
    hooks.deny.add("tenant.admin")
    big = {"format": 1, "name": "Big", "workspace": {"name": "W", "metadata": {"x": "y" * 1_100_000}}}
    for template in (big, {"format": 2}, "acme.unknown"):
        problem(alice.post("/v1/templates/apply", json={"template": template}), 403, "forbidden")
