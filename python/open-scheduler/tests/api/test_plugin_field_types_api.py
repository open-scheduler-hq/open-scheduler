"""Plugin field types over HTTP (M4 spec §7): definitions with settings, values checked by the plugin's check, and the
problems a client gets."""

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.plugins import CustomFieldType, hookimpl
from open_scheduler.storage import Database

from ..plugins.kinds import KINDS
from .build import at, book, booking_body, call, create, lab, problem
from .conftest import HeaderHooks

TICKET = {"key": "ticket", "label": "Ticket", "type": "kinds.code", "settings": {"pattern": "[A-Z]+-[0-9]+"}}


def client_with(db: Database, hooks: HeaderHooks, *plugins: object) -> TestClient:
    app = create_app(db, hooks, plugins=list(plugins), load_entry_points=False, run_jobs=False)  # pyright: ignore[reportArgumentType]
    return TestClient(app, headers={"X-User": "alice"})


@pytest.fixture
def alice(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    with client_with(db, hooks, KINDS) as client:
        yield client


def test_a_plugin_fields_values_are_checked_with_its_settings(alice: TestClient) -> None:
    room = lab(alice, field_defs=[TICKET])
    stored = call(alice, "GET", f"/booking-types/{room.booking_type}", status=200)["field_defs"]
    assert stored == [
        {
            **TICKET,
            "description": None,
            "required": False,
            "options": None,
            "multiple": False,
            "private": False,
            "unique": False,
            "resource_type_ids": None,
        }
    ]
    assert book(alice, room, at(9), at(10), fields={"ticket": "OPS-12"})["fields"] == {"ticket": "OPS-12"}
    body = problem(
        alice.post("/v1/bookings", json=booking_body(room, at(11), at(12), fields={"ticket": "12"})),
        422,
        "validation_failed",
    )
    assert body["errors"] == [
        {
            "code": "kinds.code.invalid",
            "path": ["fields", "ticket"],
            "params": {"pattern": "[A-Z]+-[0-9]+"},
            "overridable": False,
        }
    ]


def test_settings_are_checked_and_sized(alice: TestClient) -> None:
    workspace = create(alice, "/workspaces", {"name": "Lab"})["id"]

    def field_problems(definition: dict[str, object]) -> list[dict[str, Any]]:
        response = alice.post(
            "/v1/booking-types", json={"workspace_id": workspace, "name": "T", "field_defs": [definition]}
        )
        return problem(response, 422, "validation_failed")["errors"]

    [item] = field_problems({**TICKET, "settings": {"pattern": "x" * 5000}})
    assert (item["code"], item["path"], item["params"]) == (
        "value.invalid",
        ["field_defs", 0, "settings"],
        {"max_bytes": 4096},
    )
    [item] = field_problems({**TICKET, "settings": {"pattern": "("}})
    assert (item["code"], item["path"], item["params"]["reason"]) == (
        "value.invalid",
        ["field_defs", 0, "settings", "pattern"],
        "value_error",
    )
    [item] = field_problems({**TICKET, "type": "text"})
    assert item == {
        "code": "value.invalid",
        "path": ["field_defs", 0, "settings"],
        "params": {"reason": "settings_not_allowed"},
        "overridable": False,
    }
    [item] = field_problems({**TICKET, "type": "nosuch.code"})
    assert item == {
        "code": "field.unknown_type",
        "path": ["field_defs", 0, "type"],
        "params": {"type": "nosuch.code"},
        "overridable": False,
    }


def test_without_the_plugin_a_field_is_read_only(db: Database, hooks: HeaderHooks) -> None:
    with client_with(db, hooks, KINDS) as alice:
        room = lab(alice, field_defs=[TICKET])
        made = book(alice, room, at(9), at(10), fields={"ticket": "OPS-12"})
    with client_with(db, hooks) as alice:
        assert call(alice, "GET", f"/bookings/{made['id']}", status=200)["fields"] == {"ticket": "OPS-12"}
        kept = call(alice, "PATCH", f"/bookings/{made['id']}", {"fields": {}}, status=200)
        assert kept["fields"] == {"ticket": "OPS-12"}
        response = alice.patch(f"/v1/bookings/{made['id']}", json={"fields": {"ticket": "OPS-13"}})
        assert problem(response, 422, "validation_failed")["errors"] == [
            {
                "code": "field.type_unavailable",
                "path": ["fields", "ticket"],
                "params": {"type": "kinds.code"},
                "overridable": False,
            }
        ]


def anything(value: object, settings: object) -> tuple[str, dict[str, object]] | None:  # pyright: ignore[reportUnusedParameter]
    return None


class BlobsPlugin:
    """A field type whose check takes any value: only the core's cap limits it."""

    OPEN_SCHEDULER_NAME = "blobs"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def field_types(self) -> list[CustomFieldType]:
        return [CustomFieldType("blobs.anything", anything)]


def test_a_plugin_fields_value_is_json_of_at_most_16_kib(db: Database, hooks: HeaderHooks) -> None:
    """As metadata is: a type's check needn't guard the database against a value of megabytes."""
    blob = {"key": "blob", "label": "Blob", "type": "blobs.anything"}
    with client_with(db, hooks, BlobsPlugin()) as alice:
        room = lab(alice, field_defs=[blob])
        fits = "x" * 16_000
        assert book(alice, room, at(9), at(10), fields={"blob": fits})["fields"] == {"blob": fits}
        body = problem(
            alice.post("/v1/bookings", json=booking_body(room, at(11), at(12), fields={"blob": "x" * 17_000})),
            422,
            "validation_failed",
        )
        assert body["errors"] == [
            {"code": "value.invalid", "path": ["fields", "blob"], "params": {"max_bytes": 16384}, "overridable": False}
        ]
