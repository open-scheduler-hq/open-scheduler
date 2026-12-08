"""One-time codes, invitations and the outbox (M7 spec §6.3; part C plan, decision 11)."""

import logging
import threading
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_app.accounts import create_user
from open_scheduler_app.codes import (
    claim_record,
    consume,
    digest,
    find,
    invalidate,
    issue,
    link,
    record,
    take_attempt,
)
from open_scheduler_app.errors import AppError
from open_scheduler_app.invitations import accept, create, inspect, renew
from open_scheduler_app.organizations import group_ids, member
from open_scheduler_app.outbox import LoggingOutbox, OutgoingEmail, outgoing
from open_scheduler_app.storage import GroupRow, OneTimeCodeRow, UserRow, reading, writing

from .conftest import FakeClock, Secrets
from .helpers import RecordingOutbox, make_organization, make_user

HOUR = timedelta(hours=1)


def test_a_code_works_once(database: Database, clock: FakeClock, secrets: Secrets) -> None:
    alice = make_user(database, clock, "alice@x.example")
    with writing(database) as s:
        code = secrets.secret(issue(s, "reset_password", user_id=alice.id, lifetime=HOUR, clock=clock))
    assert len(code) == 22
    with reading(database) as s:
        stored = s.scalars(select(OneTimeCodeRow)).one()
        assert stored.code_hash == digest(code) != code
    with writing(database) as s:
        assert find(s, "reset_password", code, clock=clock) is not None
        assert find(s, "verify_email", code, clock=clock) is None
        assert find(s, "reset_password", code + "x", clock=clock) is None
    with writing(database) as s:
        used = consume(s, "reset_password", code, clock=clock)
        assert used is not None and used.user_id == alice.id and used.used_at == clock.now()
    with writing(database) as s:
        assert consume(s, "reset_password", code, clock=clock) is None
        assert find(s, "reset_password", code, clock=clock) is None


def test_a_code_ends(database: Database, clock: FakeClock) -> None:
    with writing(database) as s:
        code = issue(s, "verify_email", email="x@x.example", lifetime=HOUR, clock=clock)
    clock.advance(HOUR)
    with writing(database) as s:
        assert find(s, "verify_email", code, clock=clock) is None
        assert consume(s, "verify_email", code, clock=clock) is None


def test_a_wrong_kind_doesnt_use_a_code(database: Database, clock: FakeClock) -> None:
    with writing(database) as s:
        code = issue(s, "verify_email", email="x@x.example", lifetime=HOUR, clock=clock)
    with writing(database) as s:
        assert consume(s, "reset_password", code, clock=clock) is None
    with writing(database) as s:
        assert consume(s, "verify_email", code, clock=clock) is not None


def test_two_at_once_use_a_code_once(database: Database, clock: FakeClock) -> None:
    with writing(database) as s:
        code = issue(s, "verify_email", email="x@x.example", lifetime=HOUR, clock=clock)
    barrier = threading.Barrier(4)
    won: list[bool] = []

    def use() -> None:
        barrier.wait()
        with writing(database) as s:
            won.append(consume(s, "verify_email", code, clock=clock) is not None)

    threads = [threading.Thread(target=use) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(won) == [False, False, False, True]


def test_a_link_carries_the_code_in_its_fragment() -> None:
    assert link("https://scheduler.example.test", "reset-password", "abc") == (
        "https://scheduler.example.test/reset-password#code=abc"
    )


# --- invitations -----------------------------------------------------------------------------------------------------


def test_an_invitation_is_inspected_then_accepted_once(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice)
    bob = make_user(database, clock, "Bob@X.example", verified=False)
    with writing(database) as s:
        invitation, code = create(
            s, organization_id=acme.id, email="bob@x.example", invited_by=alice.id, lifetime=HOUR, clock=clock
        )
    assert invitation.code_hash == digest(code)
    with reading(database) as s:
        stored = s.scalars(select(OneTimeCodeRow)).one()
        assert stored.data == {"invitation": str(invitation.id)} and stored.organization_id == acme.id
    with writing(database) as s:
        inspected = inspect(s, code, clock=clock)
        assert inspected is not None and inspected.id == invitation.id
        assert inspect(s, code + "x", clock=clock) is None
    with writing(database) as s:
        assert inspect(s, code, clock=clock) is not None  # inspecting uses nothing
    with writing(database) as s:
        joined = accept(s, code, bob, clock=clock)
        assert joined.organization_id == acme.id
    with reading(database) as s:
        assert member(s, acme.id, bob.id) is not None
        stored_bob = s.get(UserRow, bob.id)
        assert stored_bob is not None and stored_bob.email_verified_at == clock.now()
    with pytest.raises(AppError) as raised, writing(database) as s:
        accept(s, code, bob, clock=clock)
    assert (raised.value.status, raised.value.code) == (409, "invitation.used")


def test_an_invitation_is_for_its_email_only(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice)
    carol = make_user(database, clock, "carol@x.example")
    with writing(database) as s:
        _, code = create(
            s, organization_id=acme.id, email="bob@x.example", invited_by=alice.id, lifetime=HOUR, clock=clock
        )
    with pytest.raises(AppError) as raised, writing(database) as s:
        accept(s, code, carol, clock=clock)
    assert (raised.value.status, raised.value.code) == (403, "invitation.email_mismatch")
    with reading(database) as s:
        assert member(s, acme.id, carol.id) is None


def test_accepting_adds_the_groups_left_and_a_handed_code_verifies_nothing(
    database: Database, clock: FakeClock
) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice)
    bob = make_user(database, clock, "bob@x.example", verified=False)
    with writing(database) as s:
        team, gone = (
            GroupRow(id=uuid.uuid4(), organization_id=acme.id, name=name, created_at=clock.now()) for name in "TG"
        )
        s.add_all([team, gone])
        s.flush()
        groups = [team.id, gone.id]
        invitation, _ = create(
            s,
            organization_id=acme.id,
            email="bob@x.example",
            invited_by=alice.id,
            groups=groups,
            lifetime=HOUR,
            clock=clock,
        )
        _, code = renew(s, invitation.id, acme.id, inviter=alice.id, lifetime=HOUR, clock=clock)
        s.delete(gone)
    with writing(database) as s:
        accept(s, code, bob, clock=clock)
    with reading(database) as s:
        assert member(s, acme.id, bob.id) is not None
        assert group_ids(s, acme.id, bob.id) == (str(team.id),)
        stored = s.get(UserRow, bob.id)
        assert stored is not None and stored.email_verified_at is None


def test_an_ended_or_wrong_invitation_code_is_invalid(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice)
    bob = make_user(database, clock, "bob@x.example")
    with writing(database) as s:
        _, code = create(
            s, organization_id=acme.id, email="bob@x.example", invited_by=alice.id, lifetime=HOUR, clock=clock
        )
    for wrong in (code + "x", "nonsense"):
        with pytest.raises(AppError) as raised, writing(database) as s:
            accept(s, wrong, bob, clock=clock)
        assert raised.value.code == "invitation.invalid"
    clock.advance(HOUR)
    with pytest.raises(AppError) as raised, writing(database) as s:
        accept(s, code, bob, clock=clock)
    assert raised.value.code == "invitation.invalid"


# --- the outbox ------------------------------------------------------------------------------------------------------


def message(to: str = "alice@x.example") -> OutgoingEmail:
    return OutgoingEmail(
        kind="reset_password", to=to, values={"link": "https://x.example/reset-password#code=SECRET-CODE-123"}
    )


def test_queued_emails_go_after_the_commit_and_never_after_a_rollback(database: Database, clock: FakeClock) -> None:
    outbox = RecordingOutbox()
    with pytest.raises(RuntimeError), outgoing(outbox) as mail, writing(database) as s:
        create_user(s, email="bob@x.example", name="Bob", password=None, clock=clock)
        mail.queue(message())
        raise RuntimeError("stop")
    assert outbox.sent == []
    with reading(database) as s:
        assert s.scalars(select(UserRow)).all() == []
    with outgoing(outbox) as mail, writing(database) as s:
        mail.queue(message())
        s.flush()
        assert outbox.sent == []
    assert [sent.kind for sent in outbox.sent] == ["reset_password"]


def test_the_logging_outbox_logs_no_code_and_no_full_address(
    caplog: pytest.LogCaptureFixture, secrets: Secrets
) -> None:
    secrets.secret("SECRET-CODE-123")
    caplog.set_level(logging.INFO)
    LoggingOutbox().send(message("alice.archer@x.example"))
    logged = "\n".join(record.getMessage() for record in caplog.records)
    assert "reset_password" in logged and "no SMTP" in logged
    assert "alice.archer@x.example" not in logged and "SECRET-CODE-123" not in logged
    assert "SECRET-CODE-123" not in repr(message())
    assert "alice@x.example" not in repr(message())


def test_a_code_has_five_slots(database: Database, clock: FakeClock) -> None:
    """Part D plan, decision 6: a guess takes a slot before it's checked, so at most five are ever checked."""
    with writing(database) as s:
        code = issue(s, "second_factor", email=None, lifetime=timedelta(minutes=5), clock=clock)
    taken = []
    for _ in range(6):
        with writing(database) as s:
            found = take_attempt(s, "second_factor", code, clock=clock)
            taken.append(found.failures if found is not None else None)
    assert taken == [1, 2, 3, 4, 5, None]
    with writing(database) as s:
        assert take_attempt(s, "reset_password", code, clock=clock) is None  # of another kind


def test_ten_threads_at_once_take_five_slots(database: Database, clock: FakeClock) -> None:
    with writing(database) as s:
        code = issue(s, "second_factor", lifetime=timedelta(minutes=5), clock=clock)
    barrier = threading.Barrier(10)
    got: list[bool] = []

    def guess() -> None:
        barrier.wait()
        with writing(database) as s:
            got.append(take_attempt(s, "second_factor", code, clock=clock) is not None)

    threads = [threading.Thread(target=guess) for _ in range(10)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(got) == [False] * 5 + [True] * 5


def test_an_ended_or_used_code_has_no_slot(database: Database, clock: FakeClock) -> None:
    with writing(database) as s:
        ending = issue(s, "second_factor", lifetime=timedelta(minutes=5), clock=clock)
        used = issue(s, "second_factor", lifetime=timedelta(minutes=10), clock=clock)
        assert consume(s, "second_factor", used, clock=clock) is not None
    clock.advance(timedelta(minutes=5))
    with writing(database) as s:
        assert take_attempt(s, "second_factor", ending, clock=clock) is None
        assert take_attempt(s, "second_factor", used, clock=clock) is None


def test_invalidating_several_kinds(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    with writing(database) as s:
        mine = {
            kind: issue(s, kind, user_id=alice.id, lifetime=HOUR, clock=clock)
            for kind in ("second_factor", "change_email", "reset_password")
        }
        theirs = issue(s, "change_email", user_id=bob.id, lifetime=HOUR, clock=clock)
        invalidate(s, alice.id, "second_factor", "change_email", clock=clock)
    with reading(database) as s:
        assert find(s, "second_factor", mine["second_factor"], clock=clock) is None
        assert find(s, "change_email", mine["change_email"], clock=clock) is None
        assert find(s, "reset_password", mine["reset_password"], clock=clock) is not None
        assert find(s, "change_email", theirs, clock=clock) is not None


# --- records: a code whose row id is known first (part E plan, decision 17) ------------------------------------------

TEN_MINUTES = timedelta(minutes=10)


def test_a_record_is_claimed_once_and_only_with_its_code(
    database: Database, clock: FakeClock, secrets: Secrets
) -> None:
    record_id = uuid.uuid4()
    with writing(database) as s:
        made = record(
            s, "oidc_login", record_id=record_id, data={"provider": "corp"}, lifetime=TEN_MINUTES, clock=clock
        )
        code = secrets.secret(made)
    with reading(database) as s:
        stored = s.get(OneTimeCodeRow, record_id)
        assert stored is not None and stored.code_hash == digest(code) and stored.data == {"provider": "corp"}
        assert stored.ends_at == clock.now() + TEN_MINUTES and stored.user_id is None
    with writing(database) as s:
        assert claim_record(s, "oidc_login", record_id, code + "x", clock=clock) is None  # another code
        assert claim_record(s, "oidc_link", record_id, code, clock=clock) is None  # another kind
        assert claim_record(s, "oidc_login", uuid.uuid4(), code, clock=clock) is None  # another record
    with writing(database) as s:
        claimed = claim_record(s, "oidc_login", record_id, code, clock=clock)
        assert claimed is not None and claimed.id == record_id and claimed.used_at == clock.now()
    with writing(database) as s:
        assert claim_record(s, "oidc_login", record_id, code, clock=clock) is None  # once


def test_a_record_ends(database: Database, clock: FakeClock) -> None:
    record_id = uuid.uuid4()
    with writing(database) as s:
        code = record(s, "oidc_login", record_id=record_id, data={}, lifetime=TEN_MINUTES, clock=clock)
    clock.advance(TEN_MINUTES)
    with writing(database) as s:
        assert claim_record(s, "oidc_login", record_id, code, clock=clock) is None


def test_two_claims_at_once_make_one_winner(database: Database, clock: FakeClock) -> None:
    record_id = uuid.uuid4()
    with writing(database) as s:
        code = record(s, "oidc_login", record_id=record_id, data={}, lifetime=TEN_MINUTES, clock=clock)
    results: list[bool] = []
    lock = threading.Lock()

    def claim() -> None:
        with writing(database) as s:
            won = claim_record(s, "oidc_login", record_id, code, clock=clock) is not None
        with lock:
            results.append(won)

    threads = [threading.Thread(target=claim) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(results) == [False, False, False, True]
