"""Signing in and the session (M7 spec §5.1, §5.2, §6.2; part C plan, done-when 6, Review Focus 1 and 2)."""

import re

from ..helpers import PASSWORD
from .conftest import ORG, World, problem


def test_alice_signs_in_reads_both_apis_writes_with_the_token_and_signs_out(world: World) -> None:
    alice = world.user("alice@x.example", "Alice")
    acme = world.organization("Acme", alice)
    world.state.scheduler.bootstrap_owner(str(acme), str(alice.id))
    response = world.login("alice@x.example")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "signed_in" and len(body["csrf_token"]) >= 32
    cookie = response.headers["set-cookie"]
    assert cookie.startswith("os_session=") and "HttpOnly" in cookie and "SameSite=lax" in cookie
    assert "Path=/" in cookie and "Secure" not in cookie  # http on localhost
    session_id = re.match(r"os_session=([^;]+)", cookie)[1]  # type: ignore[index]
    assert world.client.get("/api/v1/me").json()["user"]["id"] == str(alice.id)
    session = world.client.get("/api/app/v1/session").json()
    assert session["user"]["id"] == str(alice.id) and session["user"]["email"] == "alice@x.example"
    assert session["organizations"] == [{"id": str(acme), "name": "Acme"}]
    assert session["current_organization"] == str(acme)
    assert session["csrf_token"] == body["csrf_token"]
    assert session["instance_admin"] is False and session["second_factor_required"] is False

    workspace = {"name": "Lab"}
    problem(world.client.post("/api/v1/workspaces", json=workspace, headers={ORG: str(acme)}), 403, "csrf.failed")
    headers = {ORG: str(acme), "X-CSRF-Token": body["csrf_token"]}
    assert world.client.post("/api/v1/workspaces", json=workspace, headers=headers).status_code == 201
    problem(
        world.client.post("/api/v1/workspaces", json=workspace, headers={"X-CSRF-Token": body["csrf_token"]}),
        403,
        "organization.required",
    )

    out = world.client.post("/api/app/v1/auth/logout", headers={"X-CSRF-Token": body["csrf_token"]})
    assert out.status_code == 204
    assert 'os_session=""' in out.headers["set-cookie"] and "Max-Age=0" in out.headers["set-cookie"]
    world.use_cookie(session_id)  # the old cookie, sent again
    problem(world.client.get("/api/v1/me"), 401, "unauthenticated")
    problem(world.client.get("/api/app/v1/session"), 401, "auth.required")


def test_signing_in_again_ends_the_session_the_request_came_with(world: World) -> None:
    world.user("alice@x.example")
    token = world.login("alice@x.example").json()["csrf_token"]
    first = world.client.cookies.get("os_session")
    again = world.client.post(
        "/api/app/v1/auth/login",
        json={"email": "alice@x.example", "password": PASSWORD},
        headers={"X-CSRF-Token": token},
    )
    assert again.status_code == 200
    second = world.client.cookies.get("os_session")
    assert first and second and first != second
    world.use_cookie(first)
    problem(world.client.get("/api/app/v1/session"), 401, "auth.required")


def test_two_tabs_write_into_the_organizations_they_name(world: World) -> None:
    alice = world.user("alice@x.example", "Alice")
    acme = world.organization("Acme", alice)
    globex = world.organization("Globex", alice)
    for organization in (acme, globex):
        world.state.scheduler.bootstrap_owner(str(organization), str(alice.id))
    session = world.sign_in(alice, acme)
    for n in range(3):
        for tab in (acme, globex):
            other = globex if tab == acme else acme
            switched = world.call(
                "PUT", "/api/app/v1/session/organization", {"organization_id": str(other)}, session=session
            )
            assert switched.status_code == 200, switched.text
            made = world.call("POST", "/api/v1/workspaces", {"name": f"{tab} {n}"}, session=session, organization=tab)
            assert made.status_code == 201, made.text
    for organization in (acme, globex):
        names = [
            item["name"]
            for item in world.call("GET", "/api/v1/workspaces", organization=organization, session=session).json()[
                "items"
            ]
        ]
        assert sorted(names) == [f"{organization} {n}" for n in range(3)]


def test_switching_the_current_organization(world: World) -> None:
    alice = world.user("alice@x.example")
    mallory = world.user("mallory@x.example")
    acme = world.organization("Acme", alice)
    globex = world.organization("Globex", alice)
    initech = world.organization("Initech", mallory)
    session = world.sign_in(alice, acme)
    switched = world.call("PUT", "/api/app/v1/session/organization", {"organization_id": str(globex)}, session=session)
    assert switched.json()["current_organization"] == str(globex)
    assert world.client.get("/api/app/v1/session").json()["current_organization"] == str(globex)
    refused = world.call("PUT", "/api/app/v1/session/organization", {"organization_id": str(initech)}, session=session)
    problem(refused, 403, "organization.not_member")
    problem(
        world.call("PUT", "/api/app/v1/session/organization", {"organization_id": "nope"}, session=session),
        422,
        "validation_failed",
    )


def test_the_session_routes_need_a_session(world: World) -> None:
    for method, path in (("GET", "/session"), ("GET", "/me"), ("GET", "/me/sessions"), ("GET", "/organization/people")):
        problem(world.call(method, f"/api/app/v1{path}"), 401, "auth.required")
