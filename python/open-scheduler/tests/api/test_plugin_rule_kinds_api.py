"""Plugin rule kinds over HTTP (M4 spec §8): a plugin rule in a type's `rules`, its findings in a booking's errors or
warnings, and an unknown kind refused."""

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.storage import Database

from ..plugins.kinds import KINDS
from .build import at, book, booking_body, call, create, lab, problem
from .conftest import HeaderHooks
from .test_plugin_field_types_api import client_with

WEEKENDS = {"kind": "plugin", "name": "kinds.weekdays", "on_violation": "reject", "params": {"days": ["sat", "sun"]}}
TUESDAY, SATURDAY = 15, 19  # December 2026


@pytest.fixture
def alice(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    with client_with(db, hooks, KINDS) as client:
        yield client


def test_a_plugin_rule_refuses_a_tuesday_unless_overridden(alice: TestClient) -> None:
    pager = lab(alice, rules=[WEEKENDS])
    assert call(alice, "GET", f"/booking-types/{pager.booking_type}", status=200)["rules"] == [
        {**WEEKENDS, "resource_ids": []}
    ]
    assert book(alice, pager, at(9, day=SATURDAY), at(17, day=SATURDAY))["warnings"] == []
    tuesday = booking_body(pager, at(9, day=TUESDAY), at(17, day=TUESDAY))
    assert problem(alice.post("/v1/bookings", json=tuesday), 422, "validation_failed")["errors"] == [
        {"code": "kinds.weekdays.outside", "path": ["start"], "params": {"days": ["sat", "sun"]}, "overridable": True}
    ]
    saved = call(alice, "POST", "/bookings", {**tuesday, "override_rules": True}, status=201)
    assert [(w["code"], w["params"], w["overridden"]) for w in saved["warnings"]] == [
        ("kinds.weekdays.outside", {"days": ["sat", "sun"]}, True)
    ]


def test_an_unknown_kind_and_bad_params_are_refused(alice: TestClient) -> None:
    workspace = create(alice, "/workspaces", {"name": "Lab"})["id"]

    def errors(*rules: dict[str, object]) -> list[dict[str, Any]]:
        body = {"workspace_id": workspace, "name": "T", "rules": list(rules)}
        return problem(alice.post("/v1/booking-types", json=body), 422, "validation_failed")["errors"]

    assert errors({"kind": "plugin", "name": "nope.x"}) == [
        {"code": "rule.unknown_kind", "path": ["rules", 0, "name"], "params": {"name": "nope.x"}, "overridable": False}
    ]
    assert errors({**WEEKENDS, "params": {"days": ["fri"], "x": 1}}) == [
        {
            "code": "value.invalid",
            "path": ["rules", 0, "params", "x"],
            "params": {"reason": "extra_forbidden"},
            "overridable": False,
        }
    ]
    [item] = errors({**WEEKENDS, "params": {"days": ["sat"], "pad": "x" * 5000}})
    assert (item["code"], item["path"], item["params"]) == (
        "value.invalid",
        ["rules", 0, "params"],
        {"max_bytes": 4096},
    )
