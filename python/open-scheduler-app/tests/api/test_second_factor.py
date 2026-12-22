"""Signing in with a second factor through the API (M7 spec §5.3, done-when 9): the pending sign-in reads and writes
nothing, is bound to its user, dies after 5 minutes or 5 guesses, and is used once; a reset asks for the second factor
in the same request."""

import threading
import uuid
from datetime import timedelta

from sqlalchemy import func, select

from open_scheduler_app.storage import ApiTokenRow, OrganizationRow, SessionRow, UserRow, reading, writing
from open_scheduler_app.totp import code_at, step_at

from ..helpers import PASSWORD
from .conftest import World, fragment_code, pending_of, problem

NEW_PASSWORD = "a brand new passphrase"


def sessions_of(world: World, user: UserRow) -> int:
    with reading(world.database) as s:
        return s.scalar(select(func.count()).select_from(SessionRow).where(SessionRow.user_id == user.id)) or 0


def add_token(world: World, user: UserRow, organization: uuid.UUID) -> None:
    """An API token row, made directly."""
    with writing(world.database) as s:
        s.add(
            ApiTokenRow(
                user_id=user.id,
                organization_id=organization,
                name="ci",
                token_hash=uuid.uuid4().hex * 2,
                hint="abcdefgh",
                read_only=False,
                created_at=world.clock.now(),
            )
        )


def tokens_of(world: World, user: UserRow) -> int:
    with reading(world.database) as s:
        return s.scalar(select(func.count()).select_from(ApiTokenRow).where(ApiTokenRow.user_id == user.id)) or 0


def reset_code(world: World, email: str) -> str:
    world.call("POST", "/api/app/v1/auth/forgot-password", {"email": email})
    return fragment_code(world.outbox.last("reset_password").values["link"])


def code_now(world: World, user: UserRow) -> str:
    """The user's code for the clock's step, without moving the clock."""
    return code_at(world.totp[user.id], step_at(world.clock.now()))


def wrong(world: World, user: UserRow) -> str:
    """A code that isn't the user's, now or in the steps around it."""
    step = step_at(world.clock.now())
    near = {code_at(world.totp[user.id], step + offset) for offset in (-1, 0, 1, 2)}
    return next(code for code in ("000000", "111111", "222222", "333333", "444444", "555555") if code not in near)


def test_done_when_9_the_second_factor(world: World) -> None:
    alice = world.user("alice@x.example")
    organization = world.organization("Acme", alice)
    world.totp_for(alice)
    before = sessions_of(world, alice)
    add_token(world, alice, organization)
    response = world.login("alice@x.example")
    pending = pending_of(response)
    assert "os_session" not in response.headers["set-cookie"]
    code = world.next_code(alice)
    signed = world.second_factor(pending, {"code": code})
    assert signed.status_code == 200 and signed.json()["status"] == "signed_in", signed.text
    assert "os_session=" in signed.headers["set-cookie"]
    assert world.client.get("/api/app/v1/session").status_code == 200
    again = pending_of(world.login("alice@x.example"))
    problem(world.second_factor(again, {"code": code}), 403, "second_factor.invalid")  # that code, once more
    code_of_reset = reset_code(world, "alice@x.example")
    world.client.cookies.clear()
    refused = world.call("POST", "/api/app/v1/auth/reset-password", {"code": code_of_reset, "password": NEW_PASSWORD})
    problem(refused, 403, "second_factor.required")
    assert "set-cookie" not in refused.headers
    assert sessions_of(world, alice) == before + 1 and tokens_of(world, alice) == 1
    pending_of(world.login("alice@x.example"))  # the password is unchanged
    body = {"code": code_of_reset, "password": NEW_PASSWORD, "totp_code": world.next_code(alice)}
    reset = world.call("POST", "/api/app/v1/auth/reset-password", body)
    assert reset.status_code == 200 and reset.json()["status"] == "signed_in", reset.text
    assert sessions_of(world, alice) == 1 and tokens_of(world, alice) == 0
    pending_of(world.login("alice@x.example", NEW_PASSWORD))


def test_the_pending_cookie_reads_nothing_and_writes_nothing(world: World) -> None:
    alice = world.user("alice@x.example")
    world.organization("Acme", alice)
    world.totp_for(alice)
    pending = pending_of(world.login("alice@x.example"))
    world.client.cookies.clear()
    world.client.cookies.set("os_pending", pending)
    problem(world.client.get("/api/app/v1/session"), 401, "auth.required")
    problem(world.client.get("/api/app/v1/me"), 401, "auth.required")
    assert world.client.get("/api/v1/me").status_code == 401
    problem(world.client.patch("/api/app/v1/me", json={"display_name": "Mallory"}), 401, "auth.required")
    problem(world.client.post("/api/app/v1/me/totp"), 401, "auth.required")
    with reading(world.database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None and stored.display_name == "Alice"


def test_five_wrong_codes_spend_the_pending_sign_in(world: World) -> None:
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    pending = pending_of(world.login("alice@x.example"))
    for _ in range(5):
        response = world.second_factor(pending, {"code": wrong(world, alice)}, address=f"198.51.100.{_}")
        problem(response, 403, "second_factor.invalid")
    problem(world.second_factor(pending, {"code": world.next_code(alice)}), 401, "second_factor.expired")


def test_five_wrong_codes_at_once_spend_it_too(world: World) -> None:
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    pending = pending_of(world.login("alice@x.example"))
    world.client.cookies.clear()
    guess = wrong(world, alice)
    barrier = threading.Barrier(8)
    answers: list[int] = []
    lock = threading.Lock()

    def attempt(n: int) -> None:
        barrier.wait()
        response = world.client.post(
            "/api/app/v1/auth/login/second-factor",
            json={"code": guess},
            headers={"Cookie": f"os_pending={pending}", "X-Test-Address": f"198.51.100.{n}"},
        )
        with lock:
            answers.append(response.status_code)

    threads = [threading.Thread(target=attempt, args=(n,)) for n in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(answers) == [401] * 3 + [403] * 5
    problem(world.second_factor(pending, {"code": world.next_code(alice)}), 401, "second_factor.expired")


def test_a_pending_sign_in_ends_after_five_minutes(world: World) -> None:
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    pending = pending_of(world.login("alice@x.example"))
    world.clock.advance(timedelta(minutes=5))
    problem(world.second_factor(pending, {"code": world.next_code(alice)}), 401, "second_factor.expired")
    problem(world.second_factor(None, {"code": world.next_code(alice)}), 401, "second_factor.expired")
    problem(world.second_factor("made-up", {"code": world.next_code(alice)}), 401, "second_factor.expired")


def test_bobs_pending_sign_in_with_alices_code_fails(world: World) -> None:
    alice = world.user("alice@x.example")
    bob = world.user("bob@x.example")
    world.totp_for(alice)
    world.totp_for(bob)
    bobs = pending_of(world.login("bob@x.example"))
    code = world.next_code(alice)
    if code != code_now(world, bob):  # one in a million: their codes agree
        problem(world.second_factor(bobs, {"code": code}), 403, "second_factor.invalid")


def test_a_recovery_code_signs_in_once(world: World) -> None:
    alice = world.user("alice@x.example")
    codes = world.totp_for(alice)
    signed = world.second_factor(pending_of(world.login("alice@x.example")), {"recovery_code": codes[0].lower()})
    assert signed.status_code == 200 and signed.json()["status"] == "signed_in", signed.text
    pending = pending_of(world.login("alice@x.example"))
    problem(world.second_factor(pending, {"recovery_code": codes[0]}), 403, "second_factor.invalid")
    assert world.second_factor(pending, {"recovery_code": codes[1]}).status_code == 200


def test_exactly_one_proof(world: World) -> None:
    alice = world.user("alice@x.example")
    codes = world.totp_for(alice)
    pending = pending_of(world.login("alice@x.example"))
    for body in ({}, {"code": world.next_code(alice), "recovery_code": codes[0]}, {"code": ""}):
        problem(world.second_factor(pending, body), 422, "validation_failed")


def test_second_factor_guesses_past_the_throttle_wait(world: World) -> None:
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    answers: list[int] = []
    for _ in range(2):
        pending = pending_of(world.login("alice@x.example"))
        for _ in range(5):
            answers.append(world.second_factor(pending, {"code": wrong(world, alice)}).status_code)
    pending = pending_of(world.login("alice@x.example"))
    problem(world.second_factor(pending, {"code": wrong(world, alice)}), 429, "throttle.wait")
    assert answers.count(403) == 5 and answers.count(429) == 5  # past five a quarter hour from one address


def test_the_route_needs_the_apps_origin(world: World) -> None:
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    pending = pending_of(world.login("alice@x.example"))
    response = world.second_factor(
        pending, {"code": world.next_code(alice)}, headers={"Origin": "https://evil.example"}
    )
    problem(response, 403, "origin.mismatch")


def test_disabled_or_switched_off_between_the_password_and_the_code(world: World) -> None:
    alice = world.user("alice@x.example")
    bob = world.user("bob@x.example")
    world.totp_for(alice)
    world.totp_for(bob)
    alices = pending_of(world.login("alice@x.example"))
    bobs = pending_of(world.login("bob@x.example"))
    with writing(world.database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None
        stored.disabled_at = world.clock.now()
    problem(world.second_factor(alices, {"code": world.next_code(alice)}), 401, "second_factor.expired")
    session = world.sign_in(bob)  # signing in is a proof: no confirming needed for ten minutes
    code = code_now(world, bob)
    assert world.call("DELETE", "/api/app/v1/me/totp", session=session).status_code == 204
    problem(world.second_factor(bobs, {"code": code}), 401, "second_factor.expired")


def test_signing_in_keeps_the_previous_session_until_the_second_factor(world: World) -> None:
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    previous = world.sign_in(alice)
    world.client.cookies.clear()
    response = world.client.post(
        "/api/app/v1/auth/login",
        json={"email": "alice@x.example", "password": PASSWORD},
        headers={"Cookie": f"os_session={previous.session_id}", "X-CSRF-Token": previous.csrf_token},
    )
    pending_of(response)
    with reading(world.database) as s:
        assert s.get(SessionRow, previous.row_id) is not None


def test_a_resets_five_wrong_codes_spend_the_reset_code(world: World) -> None:
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    code = reset_code(world, "alice@x.example")
    for n in range(5):
        body = {"code": code, "password": NEW_PASSWORD, "totp_code": wrong(world, alice)}
        response = world.call("POST", "/api/app/v1/auth/reset-password", body, address=f"198.51.100.{n}")
        problem(response, 403, "second_factor.invalid")
    body = {"code": code, "password": NEW_PASSWORD, "totp_code": world.next_code(alice)}
    problem(world.call("POST", "/api/app/v1/auth/reset-password", body, address="198.51.100.9"), 400, "code.invalid")
    pending_of(world.login("alice@x.example"))  # the password is unchanged


def test_a_reset_with_a_recovery_code(world: World) -> None:
    alice = world.user("alice@x.example")
    codes = world.totp_for(alice)
    body = {"code": reset_code(world, "alice@x.example"), "password": NEW_PASSWORD, "recovery_code": codes[3]}
    reset = world.call("POST", "/api/app/v1/auth/reset-password", body)
    assert reset.status_code == 200 and reset.json()["status"] == "signed_in", reset.text


def test_a_reset_deletes_the_tokens(world: World) -> None:
    alice = world.user("alice@x.example")
    organization = world.organization("Acme", alice)
    add_token(world, alice, organization)
    add_token(world, alice, organization)
    body = {"code": reset_code(world, "alice@x.example"), "password": NEW_PASSWORD}
    assert world.call("POST", "/api/app/v1/auth/reset-password", body).status_code == 200
    assert tokens_of(world, alice) == 0
    with reading(world.database) as s:
        assert s.get(OrganizationRow, organization) is not None


def test_twenty_wrong_codes_from_rotating_addresses_lock_the_second_factor_for_a_day(world: World) -> None:
    """Past 20 wrong codes in a day the account takes no code from a place it hasn't passed the second factor from
    (the reviewer's L1: rotating addresses had over a thousand guesses a day); its owner hears of it once, her own
    place still signs in, and a reset with her code ends the lockout."""
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    home = "192.0.2.7"
    world.second_factor(
        pending_of(world.login("alice@x.example", address=home)), {"code": world.next_code(alice)}, address=home
    )
    answers: list[int] = []
    for n in range(6):
        where = f"198.51.100.{n}"
        pending = pending_of(world.login("alice@x.example", address=where))
        for _ in range(4):
            answers.append(world.second_factor(pending, {"code": wrong(world, alice)}, address=where).status_code)
    assert answers.count(403) == 20 and answers.count(429) == 4
    locked = [message for message in world.outbox.sent if message.kind == "second_factor_locked"]
    assert [message.to for message in locked] == ["alice@x.example"]
    assert locked[0].values["link"].endswith("/settings/password")
    where = "198.51.100.77"
    refused = world.second_factor(
        pending_of(world.login("alice@x.example", address=where)), {"code": world.next_code(alice)}, address=where
    )
    problem(refused, 429, "throttle.wait")
    assert int(refused.headers["Retry-After"]) > 23 * 3600
    signed = world.second_factor(
        pending_of(world.login("alice@x.example", address=home)), {"code": world.next_code(alice)}, address=home
    )
    assert signed.status_code == 200, signed.text  # her own place
    body = {"code": reset_code(world, "alice@x.example"), "password": NEW_PASSWORD, "totp_code": world.next_code(alice)}
    reset = world.call("POST", "/api/app/v1/auth/reset-password", body, address="198.51.100.88")
    assert reset.status_code == 200, reset.text  # the reset code proved the mailbox: no lockout for it
    where = "198.51.100.99"
    pending = pending_of(world.login("alice@x.example", NEW_PASSWORD, address=where))
    signed = world.second_factor(pending, {"code": world.next_code(alice)}, address=where)
    assert signed.status_code == 200, signed.text  # the reset ended the lockout
    assert len([message for message in world.outbox.sent if message.kind == "second_factor_locked"]) == 1
