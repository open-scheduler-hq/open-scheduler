"""Changing one's email (M7 spec §4.5, §6.2): the answer comes first and is the same
whether the address is free or taken; the email changes only with the code sent to the new address, while that
address is still free; the old address hears of it; a password reset or change stops a change asked before it."""

from typing import Any

from sqlalchemy import event
from starlette.testclient import TestClient

from open_scheduler_app.storage import UserRow, reading

from ..helpers import LOCAL, PASSWORD, writes
from .conftest import World, fragment_code, problem, watched

NEW_PASSWORD = "a brand new passphrase"


def change(world: World, session: Any, email: str) -> Any:
    return world.call("PATCH", "/api/app/v1/me", {"email": email}, session=session)


def code_sent_to(world: World, address: str) -> str:
    sent = [message for message in world.outbox.sent if message.kind == "change_email" and message.to == address]
    assert sent, [(message.kind, message.to) for message in world.outbox.sent]
    return fragment_code(sent[-1].values["link"])


def email_of(world: World, user: UserRow) -> tuple[str, bool]:
    with reading(world.database) as s:
        stored = s.get(UserRow, user.id)
        assert stored is not None
        return stored.email, stored.email_verified_at is not None


def test_the_email_changes_with_the_code_sent_to_the_new_address(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    answer = change(world, session, "Alice.New@x.example")
    assert answer.status_code == 200 and answer.json()["email"] == "alice@x.example"  # as it is, for now
    assert email_of(world, alice) == ("alice@x.example", True)
    code = code_sent_to(world, "Alice.New@x.example")
    verified = world.call("POST", "/api/app/v1/auth/verify-email", {"code": code}, session=session)  # the holder's
    assert verified.status_code == 200, verified.text
    assert email_of(world, alice) == ("Alice.New@x.example", True)
    notice = world.outbox.last("email_changed")
    assert notice.to == "alice@x.example"
    problem(world.call("POST", "/api/app/v1/auth/verify-email", {"code": code}), 400, "code.invalid")
    assert world.login("alice.new@x.example").json()["status"] == "signed_in"


def test_a_taken_address_answers_the_same_and_gets_a_note(world: World) -> None:
    alice = world.user("alice@x.example")
    world.user("bob@x.example")
    session = world.sign_in(alice)
    free = change(world, session, "carol@x.example")
    taken = change(world, session, "bob@x.example")
    assert (free.status_code, free.json()) == (taken.status_code, taken.json())
    assert [message.kind for message in world.outbox.sent if message.to == "bob@x.example"] == ["change_email_taken"]
    assert email_of(world, alice)[0] == "alice@x.example"


def test_the_answer_comes_before_the_work(world: World) -> None:
    alice = world.user("alice@x.example")
    world.user("bob@x.example")
    session = world.sign_in(alice)
    events: list[str] = []
    event.listen(world.state.database.engine, "before_cursor_execute", lambda *_: events.append("sql"))
    client = TestClient(watched(world.client.app, events), base_url=LOCAL, headers={"Origin": LOCAL})
    client.cookies.set("os_session", session.session_id)
    before_answer: dict[str, list[str]] = {}
    sent_before: dict[str, int] = {}
    for email in ("carol@x.example", "bob@x.example"):
        events.clear()
        count = len(world.outbox.sent)
        response = client.patch("/api/app/v1/me", json={"email": email}, headers=writes(session))
        assert response.status_code == 200
        before_answer[email] = events[: events.index("answer")]
        sent_before[email] = len(world.outbox.sent) - count
    assert before_answer["carol@x.example"] == before_answer["bob@x.example"]
    assert sent_before == {"carol@x.example": 1, "bob@x.example": 1}  # each sent, after the answer


def test_an_address_taken_meanwhile_is_409(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    change(world, session, "carol@x.example")
    code = code_sent_to(world, "carol@x.example")
    world.user("carol@x.example")
    problem(world.call("POST", "/api/app/v1/auth/verify-email", {"code": code}, session=session), 409, "email.taken")
    assert email_of(world, alice)[0] == "alice@x.example"


def test_a_password_change_stops_a_change_asked_before_it(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    change(world, session, "carol@x.example")
    code = code_sent_to(world, "carol@x.example")
    body = {"current": PASSWORD, "new": NEW_PASSWORD}
    assert world.call("POST", "/api/app/v1/me/password", body, session=session).status_code == 204
    problem(world.call("POST", "/api/app/v1/auth/verify-email", {"code": code}), 400, "code.invalid")


def test_a_reset_stops_a_change_asked_before_it(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    change(world, session, "carol@x.example")
    code = code_sent_to(world, "carol@x.example")
    world.call("POST", "/api/app/v1/auth/forgot-password", {"email": "alice@x.example"})
    reset = fragment_code(world.outbox.last("reset_password").values["link"])
    assert (
        world.call("POST", "/api/app/v1/auth/reset-password", {"code": reset, "password": NEW_PASSWORD}).status_code
        == 200
    )
    problem(world.call("POST", "/api/app/v1/auth/verify-email", {"code": code}), 400, "code.invalid")


def test_the_email_change_stops_the_other_codes(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    world.call("POST", "/api/app/v1/auth/forgot-password", {"email": "alice@x.example"})
    reset = fragment_code(world.outbox.last("reset_password").values["link"])
    change(world, session, "carol@x.example")
    assert (
        world.call(
            "POST", "/api/app/v1/auth/verify-email", {"code": code_sent_to(world, "carol@x.example")}, session=session
        ).status_code
        == 200
    )
    problem(
        world.call("POST", "/api/app/v1/auth/reset-password", {"code": reset, "password": NEW_PASSWORD}),
        400,
        "code.invalid",
    )


def test_a_bad_address_is_422_and_the_same_one_changes_nothing(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    body = problem(change(world, session, "not an address"), 422, "validation_failed")
    assert [(error["code"], error["path"]) for error in body["errors"]] == [("email.invalid", ["body", "email"])]
    count = len(world.outbox.sent)
    assert change(world, session, "ALICE@x.example").status_code == 200
    assert len(world.outbox.sent) == count
