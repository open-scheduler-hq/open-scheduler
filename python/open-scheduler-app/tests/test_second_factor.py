"""The second factor (M7 spec §5.3; part D plan, decisions 3–6 and 10): enrolling, checking a proof with no
transaction open, claiming it once in a write, recovery codes, switching it off, and the pending sign-in."""

import base64
import threading
import uuid
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy import select, update

from open_scheduler.storage import Database
from open_scheduler_app import second_factor as module
from open_scheduler_app.codes import issue
from open_scheduler_app.errors import AppError
from open_scheduler_app.second_factor import (
    TOTP_SECRET,
    Checked,
    Enrollment,
    Proof,
    begin,
    check,
    claim,
    disable,
    finish,
    has_second_factor,
    regenerate,
)
from open_scheduler_app.secrets import SecretBox, SecretError
from open_scheduler_app.sessions import SecondFactorNeeded, SessionStarted, start_session
from open_scheduler_app.settings import AppSettings, read_app_settings
from open_scheduler_app.storage import OneTimeCodeRow, RecoveryCodeRow, SessionRow, UserRow, reading, writing
from open_scheduler_app.totp import code_at, step_at

from .conftest import FakeClock, Secrets
from .helpers import make_user, raw_session

BOX = SecretBox(b"k" * 32)
ISSUER = "Acme Scheduler"


def settings_for(tmp_path: Path) -> AppSettings:
    return read_app_settings({"OPEN_SCHEDULER_DATA_DIR": str(tmp_path)})[0]


def secret_of(database: Database, user_id: uuid.UUID) -> bytes:
    with reading(database) as s:
        user = s.get(UserRow, user_id)
        assert user is not None and user.totp_secret is not None
        return BOX.open(user.totp_secret, where=TOTP_SECRET, row_id=user_id)


def enroll(database: Database, clock: FakeClock, user: UserRow) -> tuple[bytes, list[str]]:
    """A second factor set up for `user`: its secret and recovery codes."""
    with writing(database) as s:
        begin(s, user.id, box=BOX, issuer=ISSUER)
    secret = secret_of(database, user.id)
    codes = finish(database, user.id, code_at(secret, step_at(clock.now())), box=BOX, keep_session_id=None, clock=clock)
    clock.advance(timedelta(seconds=30))  # the next code is a new step
    return secret, codes


def now_code(secret: bytes, clock: FakeClock) -> str:
    return code_at(secret, step_at(clock.now()))


# --- enrolling --------------------------------------------------------------------------------------------------------


def test_begin_seals_a_secret_only_its_row_opens(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    with writing(database) as s:
        enrollment = begin(s, alice.id, box=BOX, issuer=ISSUER)
    assert isinstance(enrollment, Enrollment)
    with reading(database) as s:
        stored = s.get(UserRow, alice.id)
    assert stored is not None and stored.totp_secret is not None and stored.totp_enabled_at is None
    assert enrollment.secret not in stored.totp_secret
    assert BOX.open(stored.totp_secret, where=TOTP_SECRET, row_id=alice.id)
    with pytest.raises(SecretError):
        BOX.open(stored.totp_secret, where=TOTP_SECRET, row_id=bob.id)
    assert enrollment.uri.startswith("otpauth://totp/Acme%20Scheduler:alice%40x.example?")
    assert f"secret={enrollment.secret}" in enrollment.uri
    assert enrollment.qr_svg.startswith("<svg")
    assert not has_second_factor(stored)


def test_a_second_begin_replaces_the_pending_secret(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    with writing(database) as s:
        first = begin(s, alice.id, box=BOX, issuer=ISSUER)
    with writing(database) as s:
        second = begin(s, alice.id, box=BOX, issuer=ISSUER)
    assert first.secret != second.secret
    old_code = code_at(base64.b32decode(first.secret + "=" * (-len(first.secret) % 8)), step_at(clock.now()))
    if old_code != now_code(secret_of(database, alice.id), clock):  # one in a million: the two agree
        with pytest.raises(AppError) as raised:
            finish(database, alice.id, old_code, box=BOX, keep_session_id=None, clock=clock)
        assert raised.value.code == "second_factor.invalid"


def test_finish_enables_ends_other_sessions_and_answers_the_codes(
    database: Database, clock: FakeClock, tmp_path: Path, secrets: Secrets
) -> None:
    alice = make_user(database, clock, "alice@x.example")
    kept, other = raw_session(database, clock, alice), raw_session(database, clock, alice)
    with writing(database) as s:
        pending = issue(s, "second_factor", user_id=alice.id, lifetime=timedelta(minutes=5), clock=clock)
        change = issue(s, "change_email", user_id=alice.id, lifetime=timedelta(days=1), clock=clock)
        begin(s, alice.id, box=BOX, issuer=ISSUER)
    secret = secret_of(database, alice.id)
    step = step_at(clock.now())
    codes = finish(database, alice.id, code_at(secret, step), box=BOX, keep_session_id=kept, clock=clock)
    for code in codes:
        secrets.secret(code)
    assert len(codes) == 10 and len(set(codes)) == 10
    with reading(database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None and has_second_factor(stored) and stored.totp_last_step == step
        hashes = s.scalars(select(RecoveryCodeRow.code_hash).where(RecoveryCodeRow.user_id == alice.id)).all()
        assert len(hashes) == 10 and not any(code.replace("-", "") in h for code in codes for h in hashes)
        assert {row.id for row in s.scalars(select(SessionRow))} == {kept}
        assert other not in {row.id for row in s.scalars(select(SessionRow))}
        used = {row.kind: row.used_at for row in s.scalars(select(OneTimeCodeRow))}
        assert used["second_factor"] is not None and used["change_email"] is not None
    assert pending and change
    with pytest.raises(AppError) as raised, writing(database) as s:
        begin(s, alice.id, box=BOX, issuer=ISSUER)
    assert (raised.value.status, raised.value.code) == (409, "totp.enabled")


def test_a_wrong_code_enables_nothing(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    with writing(database) as s:
        begin(s, alice.id, box=BOX, issuer=ISSUER)
    secret = secret_of(database, alice.id)
    wrong = "000000" if now_code(secret, clock) != "000000" else "111111"
    for code in (wrong, "12 34", "", "abcdef"):
        with pytest.raises(AppError) as raised:
            finish(database, alice.id, code, box=BOX, keep_session_id=None, clock=clock)
        assert (raised.value.status, raised.value.code) == (400, "second_factor.invalid")
    with reading(database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None and not has_second_factor(stored)
        assert s.scalars(select(RecoveryCodeRow)).all() == []


def test_finish_without_a_pending_secret_is_invalid(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    with pytest.raises(AppError) as raised:
        finish(database, alice.id, "123456", box=BOX, keep_session_id=None, clock=clock)
    assert raised.value.code == "second_factor.invalid"


# --- checking and claiming --------------------------------------------------------------------------------------------


def test_a_claimed_step_and_the_one_before_fail_afterwards(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    secret, _ = enroll(database, clock, alice)
    step = step_at(clock.now())
    checked = check(database, alice.id, Proof(code=code_at(secret, step)), box=BOX, clock=clock)
    assert checked.step == step and checked.user_id == alice.id
    with writing(database) as s:
        claim(s, checked, clock=clock)
    for again in (step, step - 1):
        with pytest.raises(AppError) as raised:
            check(database, alice.id, Proof(code=code_at(secret, again)), box=BOX, clock=clock)
        assert (raised.value.status, raised.value.code) == (403, "second_factor.invalid")
    with pytest.raises(AppError) as raised, writing(database) as s:
        claim(s, checked, clock=clock)  # the same proof twice
    assert (raised.value.status, raised.value.code) == (403, "second_factor.invalid")


def test_no_proof_and_a_wrong_one(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    secret, _ = enroll(database, clock, alice)
    with pytest.raises(AppError) as raised:
        check(database, alice.id, Proof(), box=BOX, clock=clock)
    assert (raised.value.status, raised.value.code) == (403, "second_factor.required")
    wrong = "000000" if now_code(secret, clock) != "000000" else "111111"
    for proof in (
        Proof(code=wrong),
        Proof(code="١٢٣٤٥٦"),
        Proof(recovery_code="AAAA-AAAA-AAAA-AAAA"),
        Proof(recovery_code="x"),
    ):
        with pytest.raises(AppError) as raised:
            check(database, alice.id, proof, box=BOX, clock=clock)
        assert (raised.value.status, raised.value.code) == (403, "second_factor.invalid")


def test_two_threads_claiming_one_checked_code_pass_once(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    secret, _ = enroll(database, clock, alice)
    checked = check(database, alice.id, Proof(code=now_code(secret, clock)), box=BOX, clock=clock)
    barrier = threading.Barrier(2)
    outcomes: list[str] = []

    def use() -> None:
        barrier.wait()
        try:
            with writing(database) as s:
                claim(s, checked, clock=clock)
            outcomes.append("passed")
        except AppError as error:
            outcomes.append(error.code)

    threads = [threading.Thread(target=use) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(outcomes) == ["passed", "second_factor.invalid"]


def test_a_recovery_code_works_once_in_any_case_or_spacing(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    _, codes = enroll(database, clock, alice)
    typed = codes[0].lower().replace("-", " ")
    checked = check(database, alice.id, Proof(recovery_code=typed), box=BOX, clock=clock)
    assert checked.step is None and checked.recovery_hash is not None
    with writing(database) as s:
        claim(s, checked, clock=clock)
    with pytest.raises(AppError) as raised:
        check(database, alice.id, Proof(recovery_code=codes[0]), box=BOX, clock=clock)
    assert raised.value.code == "second_factor.invalid"
    with pytest.raises(AppError) as raised, writing(database) as s:
        claim(s, checked, clock=clock)
    assert raised.value.code == "second_factor.invalid"
    for code in codes[1:]:
        found = check(database, alice.id, Proof(recovery_code=code), box=BOX, clock=clock)
        with writing(database) as s:
            claim(s, found, clock=clock)


def test_regenerating_replaces_all_ten(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    _, old = enroll(database, clock, alice)
    with writing(database) as s:
        new = regenerate(s, alice.id)
    assert len(new) == 10 and not set(new) & set(old)
    with pytest.raises(AppError):
        check(database, alice.id, Proof(recovery_code=old[0]), box=BOX, clock=clock)
    check(database, alice.id, Proof(recovery_code=new[0]), box=BOX, clock=clock)
    bob = make_user(database, clock, "bob@x.example")
    with pytest.raises(AppError) as raised, writing(database) as s:
        regenerate(s, bob.id)
    assert (raised.value.status, raised.value.code) == (409, "totp.disabled")


def test_disabling_removes_the_secret_the_step_and_the_codes(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    secret, _ = enroll(database, clock, alice)
    checked = check(database, alice.id, Proof(code=now_code(secret, clock)), box=BOX, clock=clock)
    with writing(database) as s:
        assert disable(s, alice.id) is True
    with writing(database) as s:
        assert disable(s, alice.id) is False
    with reading(database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None and stored.totp_secret is None and stored.totp_enabled_at is None
        assert stored.totp_last_step is None and s.scalars(select(RecoveryCodeRow)).all() == []
    with pytest.raises(AppError) as raised, writing(database) as s:
        claim(s, checked, clock=clock)  # checked before it was switched off
    assert (raised.value.status, raised.value.code) == (401, "second_factor.expired")


def test_a_claim_for_a_disabled_user_has_expired(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    secret, codes = enroll(database, clock, alice)
    by_code = check(database, alice.id, Proof(code=now_code(secret, clock)), box=BOX, clock=clock)
    by_recovery = check(database, alice.id, Proof(recovery_code=codes[0]), box=BOX, clock=clock)
    with writing(database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None
        stored.disabled_at = clock.now()
    for checked in (by_code, by_recovery):
        with pytest.raises(AppError) as raised, writing(database) as s:
            claim(s, checked, clock=clock)
        assert (raised.value.status, raised.value.code) == (401, "second_factor.expired")


def test_check_opens_the_secret_with_no_transaction_open(
    database: Database, clock: FakeClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    from .conftest import WriterWatch

    alice = make_user(database, clock, "alice@x.example")
    secret, _ = enroll(database, clock, alice)
    watch = WriterWatch()
    watch.watch(database.engine)
    opened: list[bool] = []
    real_open = SecretBox.open

    def watched_open(self: SecretBox, sealed: str, **where: object) -> bytes:
        opened.append(watch.holding())
        return real_open(self, sealed, **where)  # type: ignore[arg-type]

    monkeypatch.setattr(SecretBox, "open", watched_open)
    check(database, alice.id, Proof(code=now_code(secret, clock)), box=BOX, clock=clock)
    if database.engine.dialect.name == "sqlite":
        assert opened == [False]


# --- the sign-in ------------------------------------------------------------------------------------------------------


def sign_in(
    database: Database,
    clock: FakeClock,
    settings: AppSettings,
    user: UserRow,
    *,
    proof: Checked | None = None,
    previous: str | None = None,
    organization_id: uuid.UUID | None = None,
) -> SessionStarted | SecondFactorNeeded:
    with writing(database) as s:
        return start_session(
            s,
            user.id,
            how="password",
            organization_id=organization_id,
            address="192.0.2.7",
            user_agent="Firefox",
            previous=previous,
            settings=settings,
            clock=clock,
            proof=proof,
        )


def test_without_a_proof_a_user_with_totp_gets_a_pending_sign_in(
    database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    enroll(database, clock, alice)
    previous = sign_in(database, clock, settings, make_user(database, clock, "carol@x.example"))
    assert isinstance(previous, SessionStarted)  # the browser's cookie before
    result = sign_in(database, clock, settings, alice, previous=previous.session_id)
    assert isinstance(result, SecondFactorNeeded)
    with reading(database) as s:
        assert s.scalar(select(SessionRow).where(SessionRow.user_id == alice.id)) is None
        assert s.get(SessionRow, previous.row_id) is not None  # the previous session waits for the second factor
        pending = s.scalar(select(OneTimeCodeRow).where(OneTimeCodeRow.kind == "second_factor"))
        assert pending is not None and pending.user_id == alice.id and pending.data == {"how": "password"}
        assert pending.ends_at == clock.now() + timedelta(minutes=5)


def test_with_a_proof_the_session_starts_and_the_proof_is_used(
    database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    secret, _ = enroll(database, clock, alice)
    checked = check(database, alice.id, Proof(code=now_code(secret, clock)), box=BOX, clock=clock)
    started = sign_in(database, clock, settings, alice, proof=checked)
    assert isinstance(started, SessionStarted)
    with reading(database) as s:
        row = s.get(SessionRow, started.row_id)
        user = s.get(UserRow, alice.id)
    assert row is not None and row.reauthenticated_at == clock.now()
    assert user is not None and (user.last_sign_in_at, user.last_sign_in_how) == (clock.now(), "password")
    assert user.totp_last_step == checked.step
    with pytest.raises(AppError):
        sign_in(database, clock, settings, alice, proof=checked)


def test_a_sign_in_racing_the_enrolment_keeps_no_session_without_a_proof(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Review of M7 part D, M2: a password sign-in that read the user just before their enrolment finished must not
    keep a session without a second factor. The sign-in locks the user's row, so the enrolment waits for it and then
    ends its session (on SQLite, the sign-in's write holds the database anyway)."""
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    with writing(database) as s:
        begin(s, alice.id, box=BOX, issuer=ISSUER)
    code = now_code(secret_of(database, alice.id), clock)
    read, go = threading.Event(), threading.Event()
    real = module.has_second_factor

    def paused(user: UserRow) -> bool:
        found = real(user)
        if threading.current_thread().name == "sign-in":
            read.set()
            go.wait(5)
        return found

    monkeypatch.setattr(module, "has_second_factor", paused)
    signed_in: list[SessionStarted | SecondFactorNeeded] = []
    sign_in_thread = threading.Thread(
        target=lambda: signed_in.append(sign_in(database, clock, settings, alice)), name="sign-in"
    )
    sign_in_thread.start()
    assert read.wait(5)
    enrolled = threading.Thread(
        target=lambda: finish(database, alice.id, code, box=BOX, keep_session_id=None, clock=clock)
    )
    enrolled.start()
    enrolled.join(1)  # unlocked, the enrolment finishes now, before the sign-in writes its session
    go.set()
    sign_in_thread.join(10)
    enrolled.join(10)
    with reading(database) as s:
        stored = s.get(UserRow, alice.id)
        sessions = s.scalars(select(SessionRow).where(SessionRow.user_id == alice.id)).all()
    assert stored is not None and has_second_factor(stored)
    assert sessions == [] or isinstance(signed_in[0], SecondFactorNeeded)


def test_another_users_proof_is_a_programming_error(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    secret, _ = enroll(database, clock, alice)
    enroll(database, clock, bob)
    checked = check(database, alice.id, Proof(code=now_code(secret, clock)), box=BOX, clock=clock)
    with pytest.raises(ValueError):
        sign_in(database, clock, settings, bob, proof=checked)


def test_a_proof_for_a_user_without_totp_has_expired(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    secret, _ = enroll(database, clock, alice)
    checked = check(database, alice.id, Proof(code=now_code(secret, clock)), box=BOX, clock=clock)
    with writing(database) as s:
        disable(s, alice.id)
    with pytest.raises(AppError) as raised:
        sign_in(database, clock, settings, alice, proof=checked)
    assert (raised.value.status, raised.value.code) == (401, "second_factor.expired")
    plain = sign_in(database, clock, settings, alice)  # as part C
    assert isinstance(plain, SessionStarted)


def test_nothing_secret_in_a_repr(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    with writing(database) as s:
        enrollment = begin(s, alice.id, box=BOX, issuer=ISSUER)
    proof = Proof(code="123456", recovery_code="ABCD-EFGH-IJKL-MNOP")
    checked = Checked(user_id=alice.id, step=7, recovery_hash="f" * 64)
    shown = " ".join(repr(value) for value in (enrollment, proof, checked, SecondFactorNeeded("pending-code-x")))
    for secret in (enrollment.secret, enrollment.uri, "123456", "ABCD-EFGH-IJKL-MNOP", "f" * 64, "pending-code-x"):
        assert secret not in shown
    assert module.TOTP_SECRET.table == "osa_user"


def test_a_sign_in_that_read_the_user_earlier_in_its_write_still_sees_a_second_factor(
    database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    """The OIDC, rehash and reset sign-ins read the user before `start_session` in the same write: the locked read
    must load the row again, not hand back the one read before an enrolment committed (the fixes' review, IMP-2)."""
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    enroll(database, clock, bob)
    with reading(database) as s:
        enrolled = s.get(UserRow, bob.id)
        assert enrolled is not None
        secret, enabled = enrolled.totp_secret, enrolled.totp_enabled_at
    with writing(database) as s:
        before = s.get(UserRow, alice.id)
        assert before is not None and before.totp_enabled_at is None  # read before the enrolment, as those paths do
        s.execute(  # the enrolment, committed by another request meanwhile: the row changes, the object read doesn't
            update(UserRow).where(UserRow.id == alice.id).values(totp_secret=secret, totp_enabled_at=enabled),
            execution_options={"synchronize_session": False},
        )
        started = start_session(
            s,
            alice.id,
            how="oidc",
            organization_id=None,
            address=None,
            user_agent=None,
            settings=settings,
            clock=clock,
        )
    assert isinstance(started, SecondFactorNeeded)
