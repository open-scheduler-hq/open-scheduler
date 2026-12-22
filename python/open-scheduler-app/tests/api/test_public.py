"""The routes without a session (M7 spec §6.1): sign-up, email verification, the password
reset, invitations, and the Origin every write without a session must come from."""

import threading
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from open_scheduler_app import invitations
from open_scheduler_app.api import render_app_openapi
from open_scheduler_app.storage import MembershipRow, UserRow, reading, writing

from ..helpers import LOCAL, PASSWORD
from .conftest import World, fragment_code, problem

NEW_PASSWORD = "another long passphrase"


def users(world: World) -> int:
    with reading(world.database) as s:
        return s.scalar(select(func.count()).select_from(UserRow)) or 0


def sign_up(world: World, email: str, **more: Any) -> Any:
    body = {"email": email, "password": PASSWORD, "name": "Someone", **more}
    return world.call("POST", "/api/app/v1/auth/sign-up", body)


def test_status_without_a_session(world: World) -> None:
    body = world.client.get("/api/app/v1/status").json()
    assert body == {
        "setup_required": True,
        "instance_name": "Open Scheduler",
        "sign_up": False,
        "providers": [],
        "smtp": False,
        "locales": ["en", "de"],
    }


# --- sign-up ----------------------------------------------------------------------------------------------------------


def test_sign_up_is_closed_by_default(world: World) -> None:
    problem(sign_up(world, "new@x.example"), 403, "sign_up.closed")
    assert users(world) == 0


def test_an_open_sign_up_answers_alike_for_new_and_taken_emails(world: World) -> None:
    world.settings("instance", {"sign_up": True})
    world.user("taken@x.example", "Taken")
    before = world.hasher.hashed
    new = sign_up(world, "new@x.example")
    after_new = world.hasher.hashed
    taken = sign_up(world, "TAKEN@x.example")
    assert (new.status_code, new.json()) == (202, {"status": "check_email"})
    assert (taken.status_code, taken.json()) == (new.status_code, new.json())
    assert dict(taken.headers) == dict(new.headers) and "set-cookie" not in new.headers
    assert after_new - before == 1 and world.hasher.hashed - after_new == 1  # one hash on each path
    with reading(world.database) as s:
        made = s.scalar(select(UserRow).where(UserRow.email == "new@x.example"))
        assert made is not None and made.email_verified_at is None
        assert s.scalar(select(func.count()).select_from(MembershipRow).where(MembershipRow.user_id == made.id)) == 0
    assert [(m.kind, m.to) for m in world.outbox.sent] == [
        ("verify_email", "new@x.example"),
        ("sign_up_existing", "taken@x.example"),
    ]
    login = world.login("new@x.example")
    assert login.status_code == 200
    problem(world.client.get("/api/v1/me"), 403, "organization.none")


def test_the_verification_code_verifies_once(world: World) -> None:
    world.settings("instance", {"sign_up": True})
    sign_up(world, "new@x.example")
    code = fragment_code(world.outbox.last("verify_email").values["link"])
    assert world.outbox.last("verify_email").values["link"].startswith(f"{LOCAL}/verify-email#code=")
    with reading(world.database) as s:
        made = s.scalar(select(UserRow).where(UserRow.email == "new@x.example"))
    assert made is not None
    session = world.sign_in(made)
    done = world.call("POST", "/api/app/v1/auth/verify-email", {"code": code}, session=session)  # its holder's
    assert (done.status_code, done.json()) == (200, {"status": "verified"})
    problem(world.call("POST", "/api/app/v1/auth/verify-email", {"code": code}, session=session), 400, "code.invalid")
    with reading(world.database) as s:
        assert s.scalar(select(UserRow.email_verified_at).where(UserRow.email == "new@x.example")) is not None


def test_asking_for_a_new_verification_email_is_limited(world: World) -> None:
    bob = world.user("bob@x.example", verified=False)
    session = world.sign_in(bob)
    answers = [world.call("POST", "/api/app/v1/me/verify-email", session=session).status_code for _ in range(4)]
    assert answers == [202, 202, 202, 202]
    assert len([m for m in world.outbox.sent if m.kind == "verify_email"]) == 3  # three an hour per address
    alice = world.user("alice@x.example")
    problem(world.call("POST", "/api/app/v1/me/verify-email", session=world.sign_in(alice)), 409, "email.verified")


# --- the password reset -----------------------------------------------------------------------------------------------


def test_forgot_and_reset(world: World) -> None:
    alice = world.user("alice@x.example")
    other = world.sign_in(alice)
    for email in ("alice@x.example", "nobody@x.example"):
        response = world.call("POST", "/api/app/v1/auth/forgot-password", {"email": email})
        assert (response.status_code, response.json()) == (202, {"status": "check_email"})
    assert [(m.kind, m.to) for m in world.outbox.sent] == [("reset_password", "alice@x.example")]
    link = world.outbox.last("reset_password").values["link"]
    assert link.startswith(f"{LOCAL}/reset-password#code=")
    assert world.outbox.last("reset_password").to_name == alice.display_name  # the To header's name (part E)
    code = fragment_code(link)
    world.client.cookies.clear()
    reset = world.call("POST", "/api/app/v1/auth/reset-password", {"code": code, "password": NEW_PASSWORD})
    assert reset.status_code == 200 and reset.json()["status"] == "signed_in"
    assert "os_session=" in reset.headers["set-cookie"]
    assert world.client.get("/api/app/v1/session").status_code == 200
    assert [item["how"] for item in world.client.get("/api/app/v1/me/sessions").json()["items"]] == ["reset"]
    world.use_cookie(other.session_id)
    problem(world.client.get("/api/app/v1/session"), 401, "auth.required")  # every other session ended
    problem(
        world.call("POST", "/api/app/v1/auth/reset-password", {"code": code, "password": NEW_PASSWORD}),
        400,
        "code.invalid",
    )
    problem(world.login("alice@x.example"), 401, "auth.invalid")
    assert world.login("alice@x.example", NEW_PASSWORD).status_code == 200


def test_a_reset_code_issued_before_a_password_change_stops_working(world: World) -> None:
    alice = world.user("alice@x.example")
    world.call("POST", "/api/app/v1/auth/forgot-password", {"email": "alice@x.example"})
    code = fragment_code(world.outbox.last("reset_password").values["link"])
    session = world.sign_in(alice)
    changed = world.call("POST", "/api/app/v1/me/password", {"current": PASSWORD, "new": NEW_PASSWORD}, session=session)
    assert changed.status_code == 204
    world.client.cookies.clear()
    problem(
        world.call("POST", "/api/app/v1/auth/reset-password", {"code": code, "password": "third long passphrase"}),
        400,
        "code.invalid",
    )


def test_a_disabled_users_reset_code_does_nothing(world: World) -> None:
    alice = world.user("alice@x.example")
    world.call("POST", "/api/app/v1/auth/forgot-password", {"email": "alice@x.example"})
    code = fragment_code(world.outbox.last("reset_password").values["link"])
    with writing(world.database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None
        stored.disabled_at = world.clock.now()
    response = world.call("POST", "/api/app/v1/auth/reset-password", {"code": code, "password": NEW_PASSWORD})
    problem(response, 400, "code.invalid")
    assert "set-cookie" not in response.headers


def test_forgot_password_mails_the_stored_address(world: World) -> None:
    world.user("STRASSE@x.example")
    world.call("POST", "/api/app/v1/auth/forgot-password", {"email": "straße@x.example"})
    assert [m.to for m in world.outbox.sent] == ["STRASSE@x.example"]


def test_emails_go_out_only_after_the_request_succeeded(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    world.settings("instance", {"sign_up": True})
    from open_scheduler_app.api import routes_public

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("the write failed")

    monkeypatch.setattr(routes_public, "create_user", broken)
    with pytest.raises(RuntimeError):
        sign_up(world, "new@x.example")
    assert world.outbox.sent == []


# --- invitations ------------------------------------------------------------------------------------------------------


def invite(world: World, organization: Any, email: str, by: Any) -> str:
    """An invitation by `by`, the organization's owner in the library: accepting checks the inviter may still give
    it (part D)."""
    world.state.scheduler.bootstrap_owner(str(organization), str(by))
    with writing(world.database) as s:
        return invitations.create(s, organization_id=organization, email=email, invited_by=by, clock=world.clock)[1]


def test_inspecting_an_invitation_leaves_it_usable(world: World) -> None:
    alice = world.user("alice@x.example", "Alice")
    acme = world.organization("Acme", alice)
    code = invite(world, acme, "bob@x.example", alice.id)
    for _ in range(2):
        found = world.call("POST", "/api/app/v1/invitations/inspect", {"code": code})
        assert found.json() == {"organization_name": "Acme", "email": "bob@x.example", "invited_by": "Alice"}
    problem(world.call("POST", "/api/app/v1/invitations/inspect", {"code": "wrong"}), 400, "invitation.invalid")


def test_accepting_an_invitation(world: World) -> None:
    alice = world.user("alice@x.example")
    acme = world.organization("Acme", alice)
    bob = world.user("bob@x.example", verified=False)
    carol = world.user("carol@x.example")
    code = invite(world, acme, "bob@x.example", alice.id)
    problem(
        world.call("POST", "/api/app/v1/invitations/accept", {"code": code}, session=world.sign_in(carol)),
        403,
        "invitation.email_mismatch",
    )
    session = world.sign_in(bob)
    accepted = world.call("POST", "/api/app/v1/invitations/accept", {"code": code}, session=session)
    assert accepted.status_code == 200 and accepted.json() == {"organization_id": str(acme)}
    problem(
        world.call("POST", "/api/app/v1/invitations/accept", {"code": code}, session=session), 409, "invitation.used"
    )
    with reading(world.database) as s:
        assert s.scalar(select(UserRow.email_verified_at).where(UserRow.id == bob.id)) is not None
    assert [item["id"] for item in world.client.get("/api/app/v1/session").json()["organizations"]] == [str(acme)]


def test_signing_up_with_an_invitation(world: World) -> None:
    alice = world.user("alice@x.example")
    acme = world.organization("Acme", alice)
    code = invite(world, acme, "bob@x.example", alice.id)
    problem(sign_up(world, "eve@x.example", invitation=code), 403, "invitation.email_mismatch")
    assert users(world) == 1
    joined = sign_up(world, "Bob@x.example", invitation=code)  # sign-up is closed, the invitation opens it
    assert joined.status_code == 200 and joined.json()["status"] == "signed_in"
    session = world.client.get("/api/app/v1/session").json()
    assert session["current_organization"] == str(acme) and session["user"]["email_verified"] is True
    assert [item["how"] for item in world.client.get("/api/app/v1/me/sessions").json()["items"]] == ["invitation"]
    problem(sign_up(world, "bob@x.example", invitation=code), 400, "invitation.invalid")


# --- Origin, for every write without a session ------------------------------------------------------------------------


def unsafe_routes() -> list[tuple[str, str]]:
    import json

    document = json.loads(render_app_openapi())
    return [
        (method.upper(), path)
        for path, operations in document["paths"].items()
        for method in operations
        if method in ("post", "put", "patch", "delete")
    ]


@pytest.mark.parametrize(("method", "path"), unsafe_routes())
@pytest.mark.parametrize("origin", ["http://evil.example", "null", None])
def test_every_write_without_a_session_comes_from_the_apps_origin(
    world: World, method: str, path: str, origin: str | None
) -> None:
    headers = {"Origin": origin} if origin else {}
    if origin is None:
        world.client.headers.pop("Origin")
    response = world.client.request(method, f"/api/app{path}", json={}, headers=headers)
    problem(response, 403, "origin.mismatch")


def test_sign_up_with_an_invitation_is_not_counted_against_a_closed_sign_up(world: World) -> None:
    world.clock.advance(timedelta(seconds=1))
    problem(sign_up(world, "x@x.example", invitation="not-a-code"), 400, "invitation.invalid")


def test_sign_ups_racing_for_one_new_email_all_answer_alike(world: World) -> None:
    """On PostgreSQL the losers of the race hit the unique email and answered 500, with the new
    password's hash in the error's text."""
    world.settings("instance", {"sign_up": True})
    for round_ in range(3):
        email = f"race{round_}@x.example"
        barrier = threading.Barrier(6)
        answers: list[object] = []
        lock = threading.Lock()

        def attempt(
            email: str = email,
            barrier: threading.Barrier = barrier,
            answers: list[object] = answers,
            lock: threading.Lock = lock,
        ) -> None:
            barrier.wait()
            try:
                found: object = sign_up(world, email).status_code
            except Exception as error:
                found = repr(error)
            with lock:
                answers.append(found)

        threads = [threading.Thread(target=attempt) for _ in range(6)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        assert answers == [202] * 6
    assert users(world) == 3


def test_a_failed_statement_shows_none_of_its_values(world: World) -> None:
    """The app's database leaves the values out of an error's text, so a password's hash in an insert
    that fails can't reach a log through the error."""
    alice = world.user("alice@x.example")
    marker = "$argon2id$v=19$m=65536,t=3,p=4$MARKERMARKER"
    with pytest.raises(IntegrityError) as raised, writing(world.state.database) as s:
        s.add(
            UserRow(
                email="twin@x.example",
                email_key=alice.email_key,
                display_name="Twin",
                password_hash=marker,
                created_at=world.clock.now(),
            )
        )
        s.flush()
    assert "MARKERMARKER" not in str(raised.value)
    assert "twin@x.example" not in str(raised.value)
