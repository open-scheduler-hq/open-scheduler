"""Guessing and telling accounts apart, through the routes (M7 spec §5.5; part C plan, done-when 7, Review Focus 3 and
6): an unknown email, a wrong password and a disabled account answer alike, each after one argon2 verification;
guesses wait once they pass the limits; the owner keeps signing in from her own address during an attack."""

import threading
from datetime import timedelta
from typing import Any

from sqlalchemy import event
from starlette.testclient import TestClient
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from open_scheduler_app.storage import UserRow, writing

from ..helpers import LOCAL, PASSWORD
from .conftest import World, problem


def answer(response: Any) -> tuple[int, Any, dict[str, str]]:
    return response.status_code, response.json(), dict(response.headers)


def test_unknown_wrong_and_disabled_answer_alike_after_one_verification(world: World) -> None:
    world.user("alice@x.example")
    carol = world.user("carol@x.example")
    with writing(world.database) as s:
        stored = s.get(UserRow, carol.id)
        assert stored is not None
        stored.disabled_at = world.clock.now()
    answers = []
    for email, password in (
        ("nobody@x.example", PASSWORD),
        ("alice@x.example", "wrong password!"),
        ("carol@x.example", PASSWORD),
    ):
        before = world.hasher.verified
        response = world.login(email, password, address=f"192.0.2.{len(answers) + 1}")
        assert world.hasher.verified - before == 1, email
        problem(response, 401, "auth.invalid")
        answers.append(answer(response))
    assert answers[0] == answers[1] == answers[2]


def test_a_pair_waits_after_five_guesses(world: World) -> None:
    world.user("alice@x.example")
    for _ in range(5):
        problem(world.login("alice@x.example", "wrong password!"), 401, "auth.invalid")
    before = world.hasher.verified
    waited = world.login("alice@x.example", PASSWORD)
    problem(waited, 429, "throttle.wait")
    assert waited.headers["retry-after"] == "60" and waited.json()["params"] == {"seconds": 60}
    assert world.hasher.verified == before  # refused before the password is checked
    assert world.login("alice@x.example", PASSWORD, address="198.51.100.9").status_code == 200  # another address
    world.clock.advance(timedelta(minutes=1))
    assert world.login("alice@x.example", PASSWORD).status_code == 200


def test_the_owner_signs_in_from_her_address_during_an_attack(world: World) -> None:
    world.user("alice@x.example")
    assert world.login("alice@x.example", address="198.51.100.1").status_code == 200
    refused = 0
    for n in range(200):
        world.clock.advance(timedelta(seconds=36))
        response = world.login("alice@x.example", "wrong password!", address=f"10.{n // 250}.{n % 250}.1")
        refused += response.status_code == 429
        if n % 20 == 0:
            assert world.login("alice@x.example", address="198.51.100.1").status_code == 200
    assert refused > 0


def test_many_accounts_from_one_address_wait_a_quarter_hour(world: World) -> None:
    for n in range(100):
        problem(world.login(f"user{n}@x.example", address="203.0.113.9"), 401, "auth.invalid")
    waited = world.login("user100@x.example", address="203.0.113.9")
    problem(waited, 429, "throttle.wait")
    assert waited.headers["retry-after"] == "900"


def test_parallel_guesses_verify_at_most_five_times(world: World) -> None:
    world.user("alice@x.example")
    barrier = threading.Barrier(20)
    statuses: list[int] = []
    lock = threading.Lock()

    def guess() -> None:
        barrier.wait()
        response = world.login("alice@x.example", "wrong password!")
        with lock:
            statuses.append(response.status_code)

    before = world.hasher.verified
    threads = [threading.Thread(target=guess) for _ in range(20)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert world.hasher.verified - before <= 5
    assert sorted(set(statuses)) == [401, 429] and statuses.count(401) <= 5


def test_codes_are_throttled_per_address(world: World) -> None:
    for _ in range(5):
        problem(world.call("POST", "/api/app/v1/auth/verify-email", {"code": "guess"}), 400, "code.invalid")
    problem(world.call("POST", "/api/app/v1/auth/verify-email", {"code": "guess"}), 429, "throttle.wait")
    for path, body in (
        ("/auth/reset-password", {"code": "guess", "password": "a long passphrase"}),
        ("/invitations/inspect", {"code": "guess"}),
    ):
        for _ in range(5):
            assert world.call("POST", f"/api/app/v1{path}", body).status_code == 400
        problem(world.call("POST", f"/api/app/v1{path}", body), 429, "throttle.wait")


def watched(app: ASGIApp, events: list[str]) -> ASGIApp:
    """The app, noting in `events` when its answer starts."""

    async def wrapper(scope: Scope, receive: Receive, send: Send) -> None:
        async def sending(message: Message) -> None:
            if message["type"] == "http.response.start":
                events.append("answer")
            await send(message)

        await app(scope, receive, sending)

    return wrapper


def test_forgot_password_answers_before_it_looks_the_email_up(world: World) -> None:
    """Review I1: a known email made the answer wait for two writes, an unknown one for none, so the time told
    whether an account exists. The answer now comes first, the same for both; the work follows it."""
    world.user("alice@x.example")
    events: list[str] = []
    event.listen(world.state.database.engine, "before_cursor_execute", lambda *_: events.append("sql"))
    client = TestClient(watched(world.client.app, events), base_url=LOCAL, headers={"Origin": LOCAL})
    before_answer: dict[str, list[str]] = {}
    for email in ("alice@x.example", "nobody@x.example"):
        events.clear()
        response = client.post("/api/app/v1/auth/forgot-password", json={"email": email})
        assert response.status_code == 202 and response.json() == {"status": "check_email"}
        before_answer[email] = events[: events.index("answer")]
    assert before_answer["alice@x.example"] == before_answer["nobody@x.example"]
    assert [email.kind for email in world.outbox.sent] == ["reset_password"]  # Alice's link still went
