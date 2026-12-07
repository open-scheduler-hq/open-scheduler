"""`POST /api/app/v1/setup` (M7 spec §4.6; part C plan, done-when 5): the code the app logged at its start makes the
instance admin and the first organization, and signs them in; then setup is done for good."""

import pytest

from open_scheduler_app.housekeeping import housekeeping

from ..conftest import Secrets
from ..helpers import PASSWORD
from .conftest import World, problem

BODY = {"name": "Ada Admin", "email": "ada@x.example", "password": PASSWORD, "organization": "Acme"}


def test_setup_through_the_route(world: World, secrets: Secrets, caplog: pytest.LogCaptureFixture) -> None:
    code = world.state.started.setup_code
    assert code is not None
    assert world.client.get("/api/app/v1/status").json()["setup_required"] is True
    problem(
        world.call("POST", "/api/app/v1/setup", {**BODY, "code": "WRONG-CODE-0000-0000"}), 403, "setup.code_invalid"
    )
    done = world.call("POST", "/api/app/v1/setup", {**BODY, "code": code})
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "signed_in" and "os_session=" in done.headers["set-cookie"]
    session = world.client.get("/api/app/v1/session").json()
    assert [item["how"] for item in world.client.get("/api/app/v1/me/sessions").json()["items"]] == ["setup"]
    assert session["instance_admin"] is True and session["user"]["email_verified"] is True
    acme = session["current_organization"]
    assert [item["name"] for item in session["organizations"]] == ["Acme"]
    made = world.client.post(
        "/api/v1/workspaces",
        json={"name": "Lab"},
        headers={"X-CSRF-Token": done.json()["csrf_token"], "X-Open-Scheduler-Organization": acme},
    )
    assert made.status_code == 201, made.text
    assert world.client.get("/api/app/v1/status").json()["setup_required"] is False
    problem(world.call("POST", "/api/app/v1/setup", {**BODY, "code": code}), 409, "setup.done")
    caplog.clear()
    housekeeping(world.state)
    assert not [record for record in caplog.records if "setup code" in record.getMessage()]
    assert world.state.started.setup_code is None


def test_the_body_is_validated(world: World) -> None:
    code = world.state.started.setup_code
    response = world.call("POST", "/api/app/v1/setup", {**BODY, "code": code, "email": "nope"})
    assert problem(response, 422, "validation_failed")["errors"][0]["code"] == "email.invalid"
