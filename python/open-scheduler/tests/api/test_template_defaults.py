"""Parameter defaults in the template format (M8 part G plan, decision 1): a parameter may carry `default`, used when
the parameter isn't given; a given null leaves the `$param` out; a default its field refuses is the template's
mistake."""

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.plugins import PluginError, Template, hookimpl
from open_scheduler.storage import Database

from .build import call, problem
from .conftest import HeaderHooks


def rooms(**default: object) -> dict[str, Any]:
    return {
        "format": 1,
        "name": "Rooms",
        "parameters": [
            {"key": "seats", "label": "Seats", "type": "number", "required": True, **default},
            {"key": "site", "label": "Site", "type": "text", "default": "Erlangen"},
        ],
        "workspace": {"name": "Rooms", "description": {"$param": "site"}},
        "resource_types": [{"ref": "room", "name": "Room"}],
        "resources": [{"ref": "a", "type": {"$ref": "room"}, "name": "Room A", "capacity": {"$param": "seats"}}],
    }


class Pack:
    OPEN_SCHEDULER_NAME = "pack"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    def __init__(self, document: dict[str, Any]) -> None:
        self.document = document

    @hookimpl
    def templates(self) -> list[Template]:
        return [Template("pack.rooms", self.document)]


@pytest.fixture
def alice(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, plugins=[Pack(rooms(default=12))], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        yield client


def applied(client: TestClient, parameters: dict[str, Any]) -> tuple[Any, Any]:
    made = call(client, "POST", "/templates/apply", {"template": "pack.rooms", "parameters": parameters}, status=201)
    room = call(client, "GET", f"/resources/{made['refs']['a']}", status=200)
    return room["capacity"], made["workspace"]["description"]


def test_a_template_applies_with_its_defaults_and_a_given_value_wins(alice: TestClient) -> None:
    assert applied(alice, {}) == (12, "Erlangen")
    assert applied(alice, {"seats": 4, "site": "Nürnberg"}) == (4, "Nürnberg")


def test_a_given_null_leaves_the_param_out(alice: TestClient) -> None:
    assert applied(alice, {"site": None}) == (12, None)


def test_summaries_and_descriptions_carry_the_defaults(alice: TestClient) -> None:
    (summary,) = call(alice, "GET", "/templates", status=200)
    assert summary["defaults"] == {"seats": 12, "site": "Erlangen"}
    described = call(alice, "POST", "/templates/describe", {"template": rooms()}, status=200)
    assert described["defaults"] == {"site": "Erlangen"}
    assert [p["key"] for p in described["parameters"]] == ["seats", "site"]
    assert "default" not in described["parameters"][1]


def test_a_default_its_field_refuses_is_the_templates_mistake(alice: TestClient) -> None:
    body = problem(
        alice.post("/v1/templates/apply", json={"template": rooms(default="twelve")}), 422, "validation_failed"
    )
    assert [(i["path"], i["params"].get("reason")) for i in body["errors"]] == [
        (["template", "parameters", 0, "default"], "parameter_default")
    ]


def test_a_pack_with_a_bad_default_fails_at_startup(db: Database, hooks: HeaderHooks) -> None:
    with pytest.raises(PluginError, match="parameter_default"):
        create_app(db, hooks, plugins=[Pack(rooms(default="twelve"))], load_entry_points=False, run_jobs=False)


def test_a_required_parameter_without_a_default_is_still_required(db: Database, hooks: HeaderHooks) -> None:
    app = create_app(db, hooks, plugins=[Pack(rooms())], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        body = problem(client.post("/v1/templates/apply", json={"template": "pack.rooms"}), 422, "validation_failed")
        assert [i["path"] for i in body["errors"]] == [["parameters", "seats"]]
