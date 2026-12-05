"""`GET /v1/templates` and `GET /v1/templates/{template_id}` (M4 spec §13.4): the packs' templates, for any signed-in
user, summarized in the asked locale, and each document as its pack gives it."""

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.plugins import Template, hookimpl
from open_scheduler.storage import Database

from .build import call, problem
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
        {"id": "rooms.desks", "name": "Desks", "description": None, "parameters": []},
        {
            "id": "rooms.meeting",
            "name": "Meeting rooms",
            "description": "Rooms by building.",
            "parameters": [
                {
                    "key": "seats",
                    "label": "Seats per room",
                    "description": None,
                    "type": "number",
                    "required": True,
                    "options": None,
                    "private": False,
                    "settings": None,
                },
                {
                    "key": "kind",
                    "label": "Kind",
                    "description": None,
                    "type": "select",
                    "required": False,
                    "options": [{"value": "small", "label": "Small"}],
                    "private": False,
                    "settings": None,
                },
            ],
        },
    ]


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
