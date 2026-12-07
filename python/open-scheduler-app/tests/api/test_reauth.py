"""Re-authentication and the second factor's own routes (M7 spec §5.3, §6.2; part D plan, decisions 5 and 8): a
session is a proof for ten minutes after it began or was confirmed; the routes that change how one signs in ask for a
fresh one."""

from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler_app.storage import SessionRow, ThrottleRow, reading
from open_scheduler_app.totp import code_at, step_at

from ..helpers import PASSWORD
from .conftest import World, problem

LATER = timedelta(minutes=11)


def confirm(world: World, session: Any, body: dict[str, str]) -> Any:
    return world.call("POST", "/api/app/v1/auth/confirm", body, session=session)


def test_confirming_moves_the_proof_on(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    world.clock.advance(LATER)
    confirmed = confirm(world, session, {"password": PASSWORD})
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json() == {"until": (world.clock.now() + timedelta(minutes=10)).isoformat().replace("+00:00", "Z")}
    with reading(world.database) as s:
        row = s.get(SessionRow, session.row_id)
        assert row is not None and row.reauthenticated_at == world.clock.now()


def test_a_wrong_password_is_refused_and_counted(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    with reading(world.database) as s:
        before = len(s.scalars(select(ThrottleRow)).all())
    problem(confirm(world, session, {"password": "not the password"}), 401, "auth.invalid")
    with reading(world.database) as s:
        assert len(s.scalars(select(ThrottleRow)).all()) > before
    for _ in range(4):
        confirm(world, session, {"password": "not the password"})
    problem(confirm(world, session, {"password": PASSWORD}), 429, "throttle.wait")


def test_with_a_second_factor_the_code_is_needed_and_wrong_ones_counted(world: World) -> None:
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    session = world.sign_in(alice)
    problem(confirm(world, session, {"password": PASSWORD}), 403, "second_factor.required")
    secret = world.totp[alice.id]
    near = {code_at(secret, step_at(world.clock.now()) + offset) for offset in (-1, 0, 1, 2)}
    guess = next(code for code in ("000000", "111111", "222222", "333333") if code not in near)
    for _ in range(5):
        problem(confirm(world, session, {"password": PASSWORD, "code": guess}), 403, "second_factor.invalid")
    problem(confirm(world, session, {"password": PASSWORD, "code": world.next_code(alice)}), 429, "throttle.wait")
    world.clock.advance(timedelta(minutes=15))
    assert confirm(world, session, {"password": PASSWORD, "code": world.next_code(alice)}).status_code == 200


def test_a_user_without_a_password_confirms_through_a_provider(world: World) -> None:
    bob = world.user("bob@x.example", password=None)
    session = world.sign_in(bob)
    problem(confirm(world, session, {"password": "anything at all"}), 409, "reauth.needs_provider")


ROUTES: list[tuple[str, str, Any]] = [
    ("POST", "/api/app/v1/me/totp", None),
    ("POST", "/api/app/v1/me/totp/confirm", {"code": "123456"}),
    ("DELETE", "/api/app/v1/me/totp", None),
    ("POST", "/api/app/v1/me/recovery-codes", None),
    ("PATCH", "/api/app/v1/me", {"email": "alice.new@x.example"}),
    ("POST", "/api/app/v1/me/password", {"current": PASSWORD, "new": "a brand new passphrase"}),
]


@pytest.mark.parametrize(("method", "path", "body"), ROUTES, ids=[f"{m} {p}" for m, p, _ in ROUTES])
def test_each_route_of_decision_8_asks_for_a_recent_proof(world: World, method: str, path: str, body: Any) -> None:
    alice = world.user("alice@x.example")
    world.totp_for(alice)
    session = world.sign_in(alice)
    world.clock.advance(LATER)
    problem(world.call(method, path, body, session=session), 403, "reauth.required")
    assert confirm(world, session, {"password": PASSWORD, "code": world.next_code(alice)}).status_code == 200
    passed = world.call(method, path, body, session=session)
    assert passed.status_code != 403 or passed.json()["code"] != "reauth.required", passed.text


def test_without_a_second_factor_the_password_change_needs_no_confirming(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    world.clock.advance(LATER)
    body = {"current": PASSWORD, "new": "a brand new passphrase"}
    assert world.call("POST", "/api/app/v1/me/password", body, session=session).status_code == 204


def test_a_new_passwords_errors_name_new(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    response = world.call("POST", "/api/app/v1/me/password", {"current": PASSWORD, "new": "short"}, session=session)
    body = problem(response, 422, "validation_failed")
    assert [(error["code"], error["path"]) for error in body["errors"]] == [("password.too_short", ["body", "new"])]


# --- the second factor's routes ---------------------------------------------------------------------------------------


def test_enrolling_confirming_and_switching_off(world: World) -> None:
    alice = world.user("alice@x.example")
    other = world.sign_in(alice)
    session = world.sign_in(alice)
    enrolled = world.call("POST", "/api/app/v1/me/totp", session=session)
    assert enrolled.status_code == 200
    body = enrolled.json()
    world.secrets.secret(body["secret"])
    assert set(body) == {"secret", "uri", "qr_svg"} and body["qr_svg"].startswith("<svg")
    problem(
        world.call("POST", "/api/app/v1/me/totp/confirm", {"code": "12345x"}, session=session),
        400,
        "second_factor.invalid",
    )
    import base64

    secret = base64.b32decode(body["secret"] + "=" * (-len(body["secret"]) % 8))
    code = code_at(secret, step_at(world.clock.now()))
    world.secrets.secret(code)
    confirmed = world.call("POST", "/api/app/v1/me/totp/confirm", {"code": code}, session=session)
    assert confirmed.status_code == 200
    codes = confirmed.json()["recovery_codes"]
    for recovery in codes:
        world.secrets.secret(recovery)
    assert len(codes) == 10
    world.use_cookie(other.session_id)
    problem(world.client.get("/api/app/v1/session"), 401, "auth.required")  # her other session ended
    me = world.call("GET", "/api/app/v1/me", session=session).json()
    assert me["totp"] is True and me["has_password"] is True
    assert world.call("GET", "/api/app/v1/session", session=session).json()["totp"] is True
    problem(world.call("POST", "/api/app/v1/me/totp", session=session), 409, "totp.enabled")
    problem(world.call("POST", "/api/app/v1/me/totp/confirm", {"code": code}, session=session), 409, "totp.enabled")
    replaced = world.call("POST", "/api/app/v1/me/recovery-codes", session=session)
    assert replaced.status_code == 200
    new_codes = replaced.json()["recovery_codes"]
    for recovery in new_codes:
        world.secrets.secret(recovery)
    assert not set(new_codes) & set(codes)
    assert world.call("DELETE", "/api/app/v1/me/totp", session=session).status_code == 204
    assert world.call("GET", "/api/app/v1/me", session=session).json()["totp"] is False
    problem(world.call("POST", "/api/app/v1/me/recovery-codes", session=session), 409, "totp.disabled")
    assert world.login("alice@x.example").json()["status"] == "signed_in"


def test_a_confirm_eleven_minutes_after_enrolling_asks_for_a_proof(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    assert world.call("POST", "/api/app/v1/me/totp", session=session).status_code == 200
    world.clock.advance(LATER)
    problem(
        world.call("POST", "/api/app/v1/me/totp/confirm", {"code": "123456"}, session=session), 403, "reauth.required"
    )


def test_wrong_enrolment_codes_are_counted(world: World) -> None:
    alice = world.user("alice@x.example")
    session = world.sign_in(alice)
    assert world.call("POST", "/api/app/v1/me/totp", session=session).status_code == 200
    answers = [
        world.call("POST", "/api/app/v1/me/totp/confirm", {"code": "000000"}, session=session).status_code
        for _ in range(6)
    ]
    assert answers[-1] == 429
