"""API tokens through the app (M7 spec §1.4 done-when 10, §5.4; part D plan, decisions 11 and 12, Review Focus 2):
made, listed and revoked with a session; a token acts as its user in its organization on the library's API and on
two of the app's reads; a read-only one writes nothing; an ended, revoked, disabled, removed or reset one is 401. A
calendar feed's address, the other standing credential, ends with a reset and a disabling too."""

import json
import re
import uuid
from datetime import timedelta
from typing import Any
from urllib.parse import urlsplit

import pytest
from sqlalchemy import delete, event, select, update

from open_scheduler_app.api import render_app_openapi
from open_scheduler_app.org_settings import OrganizationSettings, store_settings
from open_scheduler_app.sessions import SessionStarted
from open_scheduler_app.storage import ApiTokenRow, MembershipRow, OrganizationRow, UserRow, reading, writing
from open_scheduler_app.tokens import TOKEN_ROUTES

from .conftest import ORG, World, fragment_code, problem

APP = "/api/app/v1"
UNSAFE = ["POST", "PUT", "PATCH", "DELETE"]


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def make_token(world: World, session: SessionStarted, **body: Any) -> str:
    made = world.call("POST", f"{APP}/me/tokens", {"name": "Integration", **body}, session=session)
    assert made.status_code == 201, made.text
    token: str = made.json()["token"]
    world.secrets.secret(token)
    return token


def as_token(world: World, method: str, path: str, token: str, body: Any = None, **headers: str) -> Any:
    return world.call(method, path, body, headers={**bearer(token), **headers})


def alice_in_acme(world: World) -> tuple[UserRow, uuid.UUID, SessionStarted]:
    alice = world.user("alice@x.example", "Alice")
    acme = world.organization("Acme", alice)
    world.state.scheduler.bootstrap_owner(str(acme), str(alice.id))
    return alice, acme, world.sign_in(alice, acme)


def test_done_when_10_api_tokens(world: World) -> None:
    _, _, session = alice_in_acme(world)
    full = make_token(world, session)
    reader = make_token(world, session, name="Reader", read_only=True)
    listed = as_token(world, "GET", "/api/v1/workspaces", full)
    assert listed.status_code == 200, listed.text
    made = as_token(world, "POST", "/api/v1/workspaces", full, {"name": "Lab"})
    assert made.status_code == 201, made.text
    workspace = made.json()["id"]
    read = as_token(world, "GET", f"/api/v1/workspaces/{workspace}", reader)
    assert read.status_code == 200 and read.json()["name"] == "Lab"
    for method in UNSAFE:
        problem(
            as_token(world, method, f"/api/v1/workspaces/{workspace}", reader, {"name": "X"}), 403, "token.read_only"
        )
    problem(as_token(world, "POST", "/api/v1/workspaces", reader, {"name": "X"}), 403, "token.read_only")
    tokens = world.call("GET", f"{APP}/me/tokens", session=session).json()["items"]
    first = next(item for item in tokens if item["name"] == "Integration")
    assert world.call("DELETE", f"{APP}/me/tokens/{first['id']}", session=session).status_code == 204
    revoked = as_token(world, "GET", "/api/v1/workspaces", full)
    problem(revoked, 401, "token.invalid")
    assert revoked.headers["www-authenticate"].startswith("Bearer")
    assert as_token(world, "GET", "/api/v1/workspaces", reader).status_code == 200
    world.call("POST", f"{APP}/auth/forgot-password", {"email": "alice@x.example"})
    code = fragment_code(world.outbox.last("reset_password").values["link"])
    reset = world.call("POST", f"{APP}/auth/reset-password", {"code": code, "password": "a brand new passphrase"})
    assert reset.status_code == 200, reset.text
    problem(as_token(world, "GET", "/api/v1/workspaces", reader), 401, "token.invalid")


# --- making, listing, revoking ----------------------------------------------------------------------------------------


def test_the_token_appears_once(world: World) -> None:
    _, acme, session = alice_in_acme(world)
    made = world.call("POST", f"{APP}/me/tokens", {"name": "CI", "read_only": True}, session=session)
    assert made.status_code == 201, made.text
    body = made.json()
    world.secrets.secret(body["token"])
    assert set(body) == {
        "id",
        "name",
        "hint",
        "organization_id",
        "organization_name",
        "read_only",
        "created_at",
        "last_used_at",
        "ends_at",
        "token",
    }
    assert body["hint"] == body["token"][5:13] and re.fullmatch(r"osat_[A-Za-z0-9_-]{43}", body["token"])
    assert (body["organization_id"], body["organization_name"], body["read_only"]) == (str(acme), "Acme", True)
    listed = world.call("GET", f"{APP}/me/tokens", session=session)
    assert body["token"] not in listed.text
    assert [{key: item[key] for key in ("id", "hint", "name")} for item in listed.json()["items"]] == [
        {"id": body["id"], "hint": body["hint"], "name": "CI"}
    ]
    with reading(world.database) as s:
        stored = s.scalars(select(ApiTokenRow)).one()
        assert body["token"] not in json.dumps([str(getattr(stored, c.key)) for c in ApiTokenRow.__table__.columns])


def test_making_a_token_asks_for_a_recent_proof(world: World) -> None:
    _, _, session = alice_in_acme(world)
    world.clock.advance(timedelta(minutes=11))
    problem(world.call("POST", f"{APP}/me/tokens", {"name": "CI"}, session=session), 403, "reauth.required")


def test_the_organization_is_the_sessions_or_one_of_hers(world: World) -> None:
    alice, _, session = alice_in_acme(world)
    globex = world.organization("Globex", alice)
    initech = world.organization("Initech", world.user("bob@x.example"))
    made = world.call("POST", f"{APP}/me/tokens", {"name": "CI", "organization_id": str(globex)}, session=session)
    assert made.status_code == 201 and made.json()["organization_id"] == str(globex)
    world.secrets.secret(made.json()["token"])
    body = {"name": "CI", "organization_id": str(initech)}
    problem(world.call("POST", f"{APP}/me/tokens", body, session=session), 403, "organization.not_member")


def test_the_organizations_cap(world: World) -> None:
    _, acme, session = alice_in_acme(world)
    with writing(world.database) as s:
        row = s.get(OrganizationRow, acme)
        assert row is not None
        store_settings(row, OrganizationSettings(token_max_days=30))
    made = world.call("POST", f"{APP}/me/tokens", {"name": "CI"}, session=session)
    assert made.status_code == 201
    world.secrets.secret(made.json()["token"])
    assert made.json()["ends_at"] == (world.clock.now() + timedelta(days=30)).isoformat().replace("+00:00", "Z")
    later = (world.clock.now() + timedelta(days=31)).isoformat()
    body = problem(
        world.call("POST", f"{APP}/me/tokens", {"name": "CI", "ends_at": later}, session=session),
        422,
        "validation_failed",
    )
    assert [error["code"] for error in body["errors"]] == ["token.ends_invalid"]


def test_revoking_someone_elses_token_is_404(world: World) -> None:
    _, _, session = alice_in_acme(world)
    bob = world.user("bob@x.example")
    globex = world.organization("Globex", bob)
    bobs = world.sign_in(bob, globex)
    make_token(world, bobs)
    with reading(world.database) as s:
        token_id = s.scalars(select(ApiTokenRow.id)).one()
    problem(world.call("DELETE", f"{APP}/me/tokens/{token_id}", session=session), 404, "token.not_found")
    problem(world.call("DELETE", f"{APP}/me/tokens/{uuid.uuid4()}", session=session), 404, "token.not_found")


# --- what a token reaches ---------------------------------------------------------------------------------------------


def test_the_app_api_gives_a_token_two_reads(world: World) -> None:
    alice, _, session = alice_in_acme(world)
    token = make_token(world, session)
    me = as_token(world, "GET", f"{APP}/me", token)
    assert me.status_code == 200 and me.json()["id"] == str(alice.id)
    people = as_token(world, "GET", f"{APP}/organization/people", token)
    assert people.status_code == 200 and [item["id"] for item in people.json()["items"]] == [str(alice.id)]
    document = json.loads(render_app_openapi())
    walked = 0
    for path, operations in document["paths"].items():
        concrete = re.sub(r"\{[^}]+\}", str(uuid.uuid4()), f"/api/app{path}")
        for method in operations:
            walked += 1
            response = as_token(world, method.upper(), concrete, token)
            if (method.upper(), f"/api/app{path}") in TOKEN_ROUTES:
                assert response.status_code == 200, (method, path, response.text)
            else:
                problem(response, 403, "token.session_required")
    assert walked > 20


def test_a_read_only_token_writes_nothing_on_either_api(world: World) -> None:
    _, acme, session = alice_in_acme(world)
    made = world.call("POST", "/api/v1/workspaces", {"name": "Lab"}, session=session, organization=acme)
    assert made.status_code == 201, made.text
    workspace = made.json()["id"]
    reader = make_token(world, session, read_only=True)
    feed = {"name": "Mine", "workspace_ids": [workspace]}
    problem(as_token(world, "POST", "/api/v1/plugins/ics/feeds", reader, feed), 403, "token.read_only")
    for method in UNSAFE:
        problem(as_token(world, method, f"{APP}/me", reader, {}), 403, "token.read_only")
        problem(as_token(world, method, "/api/v1/workspaces", reader, {}), 403, "token.read_only")
    overridden = as_token(
        world, "POST", "/api/v1/workspaces", reader, {"name": "X"}, **{"X-HTTP-Method-Override": "GET"}
    )
    problem(overridden, 403, "token.read_only")
    for method in ("GET", "HEAD", "OPTIONS"):
        response = as_token(world, method, "/api/v1/workspaces", reader)
        assert response.status_code != 403, (method, response.status_code)
    full = make_token(world, session)
    assert as_token(world, "POST", "/api/v1/plugins/ics/feeds", full, feed).status_code == 201


def test_a_token_with_a_cookie_is_the_token_alone(world: World) -> None:
    alice, _, session = alice_in_acme(world)
    bob = world.user("bob@x.example", "Bob")
    globex = world.organization("Globex", bob)
    world.state.scheduler.bootstrap_owner(str(globex), str(bob.id))
    bobs = world.sign_in(bob, globex)
    token = make_token(world, session)
    world.client.cookies.clear()
    world.client.cookies.set("os_session", bobs.session_id)
    me = world.client.get(f"{APP}/me", headers=bearer(token))
    assert me.status_code == 200 and me.json()["id"] == str(alice.id)
    made = world.client.post("/api/v1/workspaces", json={"name": "No CSRF needed"}, headers=bearer(token))
    assert made.status_code == 201, made.text
    listed = world.client.get("/api/v1/workspaces", headers=bearer(token)).json()
    assert "No CSRF needed" in json.dumps(listed)
    invalid = world.client.get(f"{APP}/me", headers={**bearer("osat_" + "A" * 43), "X-CSRF-Token": bobs.csrf_token})
    problem(invalid, 401, "token.invalid")


def test_a_header_naming_another_organization_is_refused(world: World) -> None:
    alice, acme, session = alice_in_acme(world)
    globex = world.organization("Globex", alice)
    token = make_token(world, session)
    problem(as_token(world, "GET", "/api/v1/workspaces", token, **{ORG: str(globex)}), 403, "token.other_organization")
    problem(as_token(world, "GET", "/api/v1/workspaces", token, **{ORG: "not an id"}), 403, "token.other_organization")
    assert as_token(world, "GET", "/api/v1/workspaces", token, **{ORG: str(acme)}).status_code == 200


@pytest.mark.parametrize(
    "given", ["Bearer", "Bearer ", "Bearer osat_", "bearer eyJhbGciOiJIUzI1NiJ9.e30.x", "BEARER x y"]
)
def test_a_malformed_bearer_is_401(world: World, given: str) -> None:
    for path in ("/api/v1/workspaces", f"{APP}/me", f"{APP}/status"):
        response = world.call("GET", path, headers={"Authorization": given})
        problem(response, 401, "token.invalid")


def test_a_non_ascii_bearer_is_401(world: World) -> None:
    world.client.cookies.clear()
    response = world.client.get("/api/v1/workspaces", headers=[(b"authorization", "Bearer osat_é".encode())])
    problem(response, 401, "token.invalid")


def test_what_ends_a_token(world: World) -> None:
    alice, acme, session = alice_in_acme(world)
    ending = make_token(world, session, ends_at=(world.clock.now() + timedelta(hours=1)).isoformat())
    assert as_token(world, "GET", "/api/v1/workspaces", ending).status_code == 200
    world.clock.advance(timedelta(hours=1))
    problem(as_token(world, "GET", "/api/v1/workspaces", ending), 401, "token.invalid")
    session = world.sign_in(alice, acme)
    disabled = make_token(world, session)
    with writing(world.database) as s:
        s.execute(update(UserRow).where(UserRow.id == alice.id).values(disabled_at=world.clock.now()))
    problem(as_token(world, "GET", "/api/v1/workspaces", disabled), 401, "token.invalid")
    with writing(world.database) as s:
        s.execute(update(UserRow).where(UserRow.id == alice.id).values(disabled_at=None))
    assert as_token(world, "GET", "/api/v1/workspaces", disabled).status_code == 200
    with writing(world.database) as s:
        s.execute(delete(MembershipRow).where(MembershipRow.user_id == alice.id, MembershipRow.organization_id == acme))
    with reading(world.database) as s:
        assert s.scalars(select(ApiTokenRow)).all() == []  # the foreign key took them
    problem(as_token(world, "GET", "/api/v1/workspaces", disabled), 401, "token.invalid")


def make_feed(world: World, session: SessionStarted, organization: uuid.UUID, *, workspace: bool = True) -> str:
    """A calendar feed of the caller's (after a workspace of theirs), and the path of its address."""
    if workspace:
        made = world.call("POST", "/api/v1/workspaces", {"name": "Lab"}, session=session, organization=organization)
        assert made.status_code == 201, made.text
    body = {"name": "Mine", "mine": False, "details": True}
    feed = world.call("POST", "/api/v1/plugins/ics/feeds", body, session=session, organization=organization)
    assert feed.status_code == 201, feed.text
    path = urlsplit(feed.json()["url"]).path
    assert world.call("GET", path).status_code == 200
    return path


def test_a_reset_ends_the_calendar_feeds_addresses(world: World) -> None:
    """Whoever held the account may have made a feed and kept its address: a reset ends those as it ends tokens, in
    every organization, and the feed's owner gets a new address by rotating it (the whole-project review, A1)."""
    alice, acme, session = alice_in_acme(world)
    globex = world.organization("Globex", alice)
    world.state.scheduler.bootstrap_owner(str(globex), str(alice.id))
    in_acme = make_feed(world, session, acme)
    in_globex = make_feed(world, world.sign_in(alice, globex), globex)
    bob = world.user("bob@x.example", "Bob")
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=acme, user_id=bob.id, joined_at=world.clock.now()))
    bobs = make_feed(world, world.sign_in(bob, acme), acme, workspace=False)
    world.call("POST", f"{APP}/auth/forgot-password", {"email": "alice@x.example"})
    code = fragment_code(world.outbox.last("reset_password").values["link"])
    reset = world.call("POST", f"{APP}/auth/reset-password", {"code": code, "password": "a brand new passphrase"})
    assert reset.status_code == 200, reset.text
    assert world.call("GET", in_acme).status_code == 404
    assert world.call("GET", in_globex).status_code == 404
    assert world.call("GET", bobs).status_code == 200  # someone else's stays
    session = world.sign_in(alice, acme)
    [feed] = world.call("GET", "/api/v1/plugins/ics/feeds", session=session, organization=acme).json()["items"]
    rotated = world.call("POST", f"/api/v1/plugins/ics/feeds/{feed['id']}/rotate", session=session, organization=acme)
    assert rotated.status_code == 200, rotated.text
    assert world.call("GET", urlsplit(rotated.json()["url"]).path).status_code == 200


def test_disabling_ends_the_calendar_feeds_addresses_for_good(world: World) -> None:
    alice, acme, session = alice_in_acme(world)
    path = make_feed(world, session, acme)
    ivan = world.user("ivan@x.example", "Ivan Admin", instance_admin=True)
    ivans = world.sign_in(ivan)
    disabled = world.call("PATCH", f"{APP}/instance/users/{alice.id}", {"disabled": True}, session=ivans)
    assert disabled.status_code == 200, disabled.text
    assert world.call("GET", path).status_code == 404
    enabled = world.call("PATCH", f"{APP}/instance/users/{alice.id}", {"disabled": False}, session=ivans)
    assert enabled.status_code == 200, enabled.text
    assert world.call("GET", path).status_code == 404  # enabling it again brings none back, as with tokens


def test_use_is_written_at_most_once_a_minute(world: World) -> None:
    _, _, session = alice_in_acme(world)
    token = make_token(world, session)
    writes: list[str] = []

    def count(*args: Any) -> None:
        if str(args[2]).lstrip().upper().startswith("UPDATE OSA_API_TOKEN"):
            writes.append(str(args[2]))

    event.listen(world.state.database.engine, "before_cursor_execute", count)
    try:
        for _ in range(3):
            assert as_token(world, "GET", "/api/v1/workspaces", token).status_code == 200
        assert len(writes) == 1
        world.clock.advance(timedelta(minutes=1))
        as_token(world, "GET", f"{APP}/me", token)
        assert len(writes) == 2
    finally:
        event.remove(world.state.database.engine, "before_cursor_execute", count)
    listed = world.call("GET", f"{APP}/me/tokens", session=session).json()["items"]
    assert listed[0]["last_used_at"] == world.clock.now().isoformat().replace("+00:00", "Z")
