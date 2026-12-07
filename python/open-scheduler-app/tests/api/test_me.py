"""The user's own account and sessions (M7 spec §5.1, §6.2; part C plan, decision 15)."""

import uuid

from ..helpers import PASSWORD
from .conftest import World, problem

NEW_PASSWORD = "another long passphrase"


def test_reading_and_changing_the_account(world: World) -> None:
    alice = world.user("alice@x.example", "Alice")
    session = world.sign_in(alice)
    me = world.call("GET", "/api/app/v1/me", session=session).json()
    assert me["id"] == str(alice.id) and me["email"] == "alice@x.example" and me["display_name"] == "Alice"
    assert me["email_verified"] is True and me["locale"] is None and me["time_zone"] is None
    changed = world.call(
        "PATCH",
        "/api/app/v1/me",
        {"display_name": "Alice A.", "locale": "de-AT", "time_zone": "Europe/Vienna"},
        session=session,
    )
    assert changed.status_code == 200, changed.text
    assert (changed.json()["display_name"], changed.json()["locale"], changed.json()["time_zone"]) == (
        "Alice A.",
        "de-AT",
        "Europe/Vienna",
    )
    assert world.call("GET", "/api/v1/me", session=session).status_code == 403  # in no organization: the library's
    cleared = world.call("PATCH", "/api/app/v1/me", {"locale": None, "time_zone": None}, session=session).json()
    assert (cleared["locale"], cleared["time_zone"], cleared["display_name"]) == (None, None, "Alice A.")


def test_what_the_account_refuses(world: World) -> None:
    session = world.sign_in(world.user("alice@x.example"))
    for body in (
        {"email": "not an address"},  # a new email is part D's (test_email_change.py)
        {"display_name": ""},
        {"display_name": "a\nb"},
        {"locale": "not a locale"},
        {"time_zone": "Mars/Olympus"},
    ):
        problem(world.call("PATCH", "/api/app/v1/me", body, session=session), 422, "validation_failed")


def test_changing_the_password_ends_the_other_sessions(world: World) -> None:
    alice = world.user("alice@x.example")
    other = world.sign_in(alice)
    this = world.sign_in(alice)
    problem(
        world.call(
            "POST", "/api/app/v1/me/password", {"current": "wrong password!", "new": NEW_PASSWORD}, session=this
        ),
        403,
        "password.wrong",
    )
    short = world.call("POST", "/api/app/v1/me/password", {"current": PASSWORD, "new": "short"}, session=this)
    assert problem(short, 422, "validation_failed")["errors"][0]["code"] == "password.too_short"
    changed = world.call("POST", "/api/app/v1/me/password", {"current": PASSWORD, "new": NEW_PASSWORD}, session=this)
    assert changed.status_code == 204
    assert world.call("GET", "/api/app/v1/session", session=this).status_code == 200
    world.use_cookie(other.session_id)
    problem(world.client.get("/api/app/v1/session"), 401, "auth.required")


def test_listing_and_ending_sessions(world: World) -> None:
    alice = world.user("alice@x.example")
    bob = world.user("bob@x.example")
    bobs = world.sign_in(bob)
    first = world.sign_in(alice)
    second = world.sign_in(alice)
    listed = world.call("GET", "/api/app/v1/me/sessions", session=second).json()["items"]
    assert len(listed) == 2
    assert {item["id"] for item in listed} == {str(first.row_id), str(second.row_id)}
    assert [item["current"] for item in listed if item["id"] == str(second.row_id)] == [True]
    assert set(listed[0]) == {"id", "how", "address", "user_agent", "created_at", "last_seen_at", "current"}
    problem(world.call("DELETE", f"/api/app/v1/me/sessions/{bobs.row_id}", session=second), 404, "session.not_found")
    problem(world.call("DELETE", f"/api/app/v1/me/sessions/{uuid.uuid4()}", session=second), 404, "session.not_found")
    assert world.call("DELETE", f"/api/app/v1/me/sessions/{first.row_id}", session=second).status_code == 204
    assert [item["id"] for item in world.call("GET", "/api/app/v1/me/sessions", session=second).json()["items"]] == [
        str(second.row_id)
    ]
    third = world.sign_in(alice)
    assert world.call("DELETE", "/api/app/v1/me/sessions", session=third).status_code == 204
    assert [item["id"] for item in world.call("GET", "/api/app/v1/me/sessions", session=third).json()["items"]] == [
        str(third.row_id)
    ]
    world.use_cookie(bobs.session_id)
    assert world.client.get("/api/app/v1/session").status_code == 200  # Bob's own stays


def test_ending_this_session_signs_out(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    ended = world.call("DELETE", f"/api/app/v1/me/sessions/{session.row_id}", session=session)
    assert ended.status_code == 204 and "Max-Age=0" in ended.headers["set-cookie"]
    problem(world.client.get("/api/app/v1/session"), 401, "auth.required")
