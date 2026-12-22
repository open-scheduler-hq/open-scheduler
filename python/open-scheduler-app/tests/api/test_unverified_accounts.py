"""An account whose email isn't verified may not be its address's owner's (M7 spec §4.5: an unverified email is
trusted for nothing). So it can't set up a second factor, which would keep the address's owner from taking it back
with a reset; and a click on a verification link proves the mailbox, not the account, so it verifies only with that
account's session: the address's owner who didn't make the account takes it with a reset first, and that reset takes
it whole: whatever its maker set up to sign in with (identities at providers, a second factor) goes."""

import base64
import uuid
from typing import Any

from sqlalchemy import select

from open_scheduler_app.second_factor import has_second_factor
from open_scheduler_app.sessions import SessionStarted
from open_scheduler_app.storage import IdentityRow, RecoveryCodeRow, UserRow, reading, writing
from open_scheduler_app.totp import code_at, step_at

from .conftest import World, fragment_code, problem

APP = "/api/app/v1"
VICTIM = "ceo@victim.example"
SQUATTER_PASSWORD = "the squatter's password"
OWNER_PASSWORD = "the owner's own password"


def signed(world: World, answer: Any) -> SessionStarted:
    """The session an answer that signed in set."""
    assert answer.status_code == 200 and answer.json()["status"] == "signed_in", answer.text
    cookie, csrf = answer.cookies["os_session"], answer.json()["csrf_token"]
    world.secrets.secret(cookie)
    world.secrets.secret(csrf)
    return SessionStarted(cookie, csrf, world.clock.now(), uuid.uuid4())


def squat(world: World) -> SessionStarted:
    """An open sign-up with someone else's address: the squatter never sees the mailbox, and signs in all the same."""
    world.settings("instance", {"sign_up": True})
    made = world.call("POST", f"{APP}/auth/sign-up", {"email": VICTIM, "password": SQUATTER_PASSWORD, "name": "CEO"})
    assert made.status_code == 202, made.text
    return signed(world, world.login(VICTIM, SQUATTER_PASSWORD))


def verified(world: World) -> bool:
    with reading(world.database) as s:
        user = s.scalar(select(UserRow).where(UserRow.email_key == VICTIM))
        assert user is not None
        return user.email_verified_at is not None


def owner_resets(world: World) -> Any:
    """The mailbox's owner takes the account with a reset."""
    assert world.call("POST", f"{APP}/auth/forgot-password", {"email": VICTIM}).status_code == 202
    code = fragment_code(world.outbox.last("reset_password").values["link"])
    world.secrets.secret(code)
    return world.call("POST", f"{APP}/auth/reset-password", {"code": code, "password": OWNER_PASSWORD})


def test_an_unverified_account_cant_set_up_a_second_factor(world: World) -> None:
    squatter = squat(world)
    problem(world.call("POST", f"{APP}/me/totp", session=squatter), 409, "email.unverified")
    problem(world.call("POST", f"{APP}/me/totp/confirm", {"code": "123456"}, session=squatter), 409, "email.unverified")
    taken = owner_resets(world)  # no second factor stands in the way
    assert taken.status_code == 200 and taken.json()["status"] == "signed_in", taken.text
    assert world.call("GET", f"{APP}/me", session=squatter).status_code == 401  # the squatter's session ended
    assert world.login(VICTIM, SQUATTER_PASSWORD).status_code == 401


def test_an_unverified_account_gets_no_secret(world: World) -> None:
    alice = world.user("alice@x.example", "Alice", verified=False)
    session = world.sign_in(alice)
    problem(world.call("POST", f"{APP}/me/totp", session=session), 409, "email.unverified")
    with reading(world.database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None and stored.totp_secret is None


def test_a_verified_account_sets_up_its_second_factor(world: World) -> None:
    alice = world.user("alice@x.example", "Alice")
    session = world.sign_in(alice)
    enrolled = world.call("POST", f"{APP}/me/totp", session=session)
    assert enrolled.status_code == 200, enrolled.text
    text = enrolled.json()["secret"]
    secret = base64.b32decode(text + "=" * (-len(text) % 8))
    code = code_at(secret, step_at(world.clock.now()))
    confirmed = world.call("POST", f"{APP}/me/totp/confirm", {"code": code}, session=session)
    assert confirmed.status_code == 200, confirmed.text


def test_an_account_from_a_handed_invitation_cant_set_up_a_second_factor(world: World) -> None:
    """Sign-up closed: an organization's admin makes an account for any address through an invitation link they
    were handed; it stays unverified, so no second factor keeps the address's owner out."""
    alice = world.user("alice@x.example", "Alice")
    acme = world.organization("Acme", alice)
    world.state.scheduler.bootstrap_owner(str(acme), str(alice.id))
    session = world.sign_in(alice, acme)
    invited = world.call(
        "POST", f"{APP}/organization/invitations", {"email": VICTIM}, session=session, organization=acme
    )
    assert invited.status_code == 201, invited.text
    handed = world.call(
        "POST", f"{APP}/organization/invitations/{invited.json()['id']}/link", session=session, organization=acme
    )
    code = fragment_code(handed.json()["link"])
    body = {"email": VICTIM, "password": SQUATTER_PASSWORD, "name": "CEO", "invitation": code}
    squatter = signed(world, world.call("POST", f"{APP}/auth/sign-up", body))
    assert not verified(world)
    problem(world.call("POST", f"{APP}/me/totp", session=squatter), 409, "email.unverified")
    assert owner_resets(world).status_code == 200


def test_a_click_without_the_accounts_session_doesnt_verify_it(world: World) -> None:
    squatter = squat(world)
    code = fragment_code(world.outbox.last("verify_email").values["link"])
    problem(world.call("POST", f"{APP}/auth/verify-email", {"code": code}), 403, "verification.sign_in_required")
    assert not verified(world)
    assert world.call("GET", f"{APP}/me", session=squatter).json()["email_verified"] is False
    # The address's owner takes the account, then verifies it, signed in: the same link still works.
    owner = signed(world, owner_resets(world))
    assert world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=owner).status_code == 200
    assert verified(world)
    assert world.call("GET", f"{APP}/me", session=squatter).status_code == 401


def test_a_click_signed_in_as_the_account_verifies_it(world: World) -> None:
    squatter = squat(world)  # here the one who signed up is the mailbox's owner
    code = fragment_code(world.outbox.last("verify_email").values["link"])
    assert world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=squatter).status_code == 200
    assert verified(world)


def test_a_confirmed_email_change_needs_the_accounts_session_too(world: World) -> None:
    mallory = world.user("mallory@y.example", "Mallory")
    session = world.sign_in(mallory)
    assert world.call("PATCH", f"{APP}/me", {"email": VICTIM}, session=session).status_code == 200
    [sent] = [message for message in world.outbox.sent if message.kind == "change_email"]
    code = fragment_code(sent.values["link"])
    problem(world.call("POST", f"{APP}/auth/verify-email", {"code": code}), 403, "verification.sign_in_required")
    with reading(world.database) as s:
        stored = s.get(UserRow, mallory.id)
        assert stored is not None and stored.email == "mallory@y.example"


def identity_of(world: World, user: UserRow) -> None:
    """An identity at a provider, as one that made or linked the account leaves."""
    now = world.clock.now()
    with writing(world.database) as s:
        s.add(IdentityRow(id=uuid.uuid4(), user_id=user.id, provider="corp", issuer="https://idp.example.test",
                          subject="made-by-someone", email=None, created_at=now, last_used_at=now))  # fmt: skip


def ways_in(world: World, user: UserRow) -> tuple[int, bool, int]:
    """The account's identities, whether it has a second factor, and its recovery codes."""
    with reading(world.database) as s:
        stored = s.get(UserRow, user.id)
        assert stored is not None
        found = len(list(s.scalars(select(IdentityRow.id).where(IdentityRow.user_id == user.id))))
        codes = len(list(s.scalars(select(RecoveryCodeRow.id).where(RecoveryCodeRow.user_id == user.id))))
        return found, has_second_factor(stored), codes


def test_a_reset_of_an_unverified_account_takes_its_identities_and_second_factor(world: World) -> None:
    """Whatever an unverified account holds was set up by someone not proven to own its address: the reset, which
    proves the mailbox, doesn't ask for its second factor, and removes it and every identity (here a second factor
    from before its email was marked unverified)."""
    victim = world.user(VICTIM, "CEO")
    world.totp_for(victim)
    identity_of(world, victim)
    with writing(world.database) as s:
        stored = s.get(UserRow, victim.id)
        assert stored is not None
        stored.email_verified_at = None
    assert ways_in(world, victim) == (1, True, 10)
    taken = owner_resets(world)
    signed(world, taken)
    assert ways_in(world, victim) == (0, False, 0)
    assert not verified(world)  # the reset verifies nothing: the owner verifies with the emailed link


def test_a_reset_of_a_verified_account_keeps_its_identities_and_asks_its_second_factor(world: World) -> None:
    owner = world.user(VICTIM, "CEO")
    world.totp_for(owner)
    identity_of(world, owner)
    problem(owner_resets(world), 403, "second_factor.required")
    code = fragment_code(world.outbox.last("reset_password").values["link"])
    body = {"code": code, "password": OWNER_PASSWORD, "totp_code": world.next_code(owner)}
    signed(world, world.call("POST", f"{APP}/auth/reset-password", body))
    assert ways_in(world, owner) == (1, True, 10)
