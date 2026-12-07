"""An instance admin's work on accounts (M7 spec §6.5; part D plan, decisions 21 and 22): flags, the last instance
admin, the second factor's removal; auto-join's domains."""

import threading
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import func, select

from open_scheduler.storage import Database
from open_scheduler_app.codes import find, issue
from open_scheduler_app.errors import AppError
from open_scheduler_app.organizations import check_domains, email_domain
from open_scheduler_app.storage import RecoveryCodeRow, SessionRow, UserRow, reading, writing
from open_scheduler_app.users import lock_instance_admins, remove_second_factor, set_flags

from .conftest import FakeClock
from .helpers import make_user, raw_session

HOUR = timedelta(hours=1)


def refused(error: pytest.ExceptionInfo[AppError], status: int, code: str) -> None:
    assert (error.value.status, error.value.code) == (status, code)


def flags(database: Database, clock: FakeClock, user_id: uuid.UUID, **given: bool) -> UserRow:
    with writing(database) as s:
        return set_flags(s, user_id, clock=clock, **given)


def test_the_instance_admins_locked_are_the_active_ones(database: Database, clock: FakeClock) -> None:
    ivan = make_user(database, clock, "ivan@x.example", instance_admin=True)
    jane = make_user(database, clock, "jane@x.example", instance_admin=True)
    kim = make_user(database, clock, "kim@x.example", instance_admin=True)
    make_user(database, clock, "bob@x.example")
    flags(database, clock, kim.id, disabled=True)
    with writing(database) as s:
        assert [user.id for user in lock_instance_admins(s)] == sorted([ivan.id, jane.id])


def test_the_last_active_instance_admin_stays_one(database: Database, clock: FakeClock) -> None:
    ivan = make_user(database, clock, "ivan@x.example", instance_admin=True)
    bob = make_user(database, clock, "bob@x.example")
    for given in ({"instance_admin": False}, {"disabled": True}):
        with pytest.raises(AppError) as error:
            flags(database, clock, ivan.id, **given)
        refused(error, 409, "instance.last_admin")
    assert flags(database, clock, bob.id, instance_admin=True).instance_admin
    assert flags(database, clock, ivan.id, disabled=True).disabled_at == clock.now()  # Bob is one too
    with pytest.raises(AppError) as error:
        flags(database, clock, bob.id, instance_admin=False)  # Ivan, disabled, isn't
    refused(error, 409, "instance.last_admin")
    with pytest.raises(AppError) as error:
        flags(database, clock, uuid.uuid4(), disabled=True)
    refused(error, 404, "user.not_found")


def test_two_instance_admins_demoting_each_other_at_once(database: Database, clock: FakeClock) -> None:
    """Review Focus 4: one wins, the other is refused, an instance admin is left."""
    ivan = make_user(database, clock, "ivan@x.example", instance_admin=True)
    jane = make_user(database, clock, "jane@x.example", instance_admin=True)
    outcomes: list[str] = []
    start = threading.Barrier(2)

    def demote(user_id: uuid.UUID) -> None:
        start.wait()
        try:
            flags(database, clock, user_id, instance_admin=False)
            outcomes.append("ok")
        except AppError as error:
            outcomes.append(error.code)

    threads = [threading.Thread(target=demote, args=(user,)) for user in (ivan.id, jane.id)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(outcomes) == ["instance.last_admin", "ok"]
    with reading(database) as s:
        assert s.scalar(select(func.count()).select_from(UserRow).where(UserRow.instance_admin.is_(True))) == 1


def test_disabling_ends_the_sessions_and_the_pending_codes(database: Database, clock: FakeClock) -> None:
    bob = make_user(database, clock, "bob@x.example")
    raw_session(database, clock, bob)
    with writing(database) as s:
        pending = issue(s, "second_factor", user_id=bob.id, lifetime=HOUR, clock=clock)
        changing = issue(s, "change_email", user_id=bob.id, data={"email": "b@x.example"}, lifetime=HOUR, clock=clock)
    assert flags(database, clock, bob.id, disabled=True).disabled_at == clock.now()
    with reading(database) as s:
        assert s.scalars(select(SessionRow).where(SessionRow.user_id == bob.id)).all() == []
        assert find(s, "second_factor", pending, clock=clock) is None
        assert find(s, "change_email", changing, clock=clock) is None
    assert flags(database, clock, bob.id, disabled=False).disabled_at is None


def test_email_verified_is_set_and_cleared(database: Database, clock: FakeClock) -> None:
    bob = make_user(database, clock, "bob@x.example", verified=False)
    assert flags(database, clock, bob.id, email_verified=True).email_verified_at == clock.now()
    verified_at = clock.now()
    clock.advance(HOUR)
    assert flags(database, clock, bob.id, email_verified=True).email_verified_at == verified_at  # stays as it was
    assert flags(database, clock, bob.id, email_verified=False).email_verified_at is None


def test_removing_the_second_factor(database: Database, clock: FakeClock) -> None:
    bob = make_user(database, clock, "bob@x.example")
    with writing(database) as s:
        user = s.get(UserRow, bob.id)
        assert user is not None
        user.totp_secret, user.totp_enabled_at, user.totp_last_step = "sealed", clock.now(), 1
        s.add(RecoveryCodeRow(user_id=bob.id, code_hash="0" * 64))
    raw_session(database, clock, bob)
    with writing(database) as s:
        assert remove_second_factor(s, bob.id, clock=clock) is True
    with reading(database) as s:
        user = s.get(UserRow, bob.id)
        assert user is not None and (user.totp_secret, user.totp_enabled_at, user.totp_last_step) == (None, None, None)
        assert s.scalars(select(RecoveryCodeRow)).all() == []
        assert s.scalars(select(SessionRow).where(SessionRow.user_id == bob.id)).all() == []
    with writing(database) as s:
        assert remove_second_factor(s, bob.id, clock=clock) is False
    with writing(database) as s, pytest.raises(AppError) as error:
        remove_second_factor(s, uuid.uuid4(), clock=clock)
    refused(error, 404, "user.not_found")


def test_auto_join_domains_are_checked() -> None:
    given = ["Acme.Example", "xn--bcher-kva.example", "bücher.example", "acme.example", "a-1.b.example"]
    assert check_domains(given) == ["acme.example", "xn--bcher-kva.example", "a-1.b.example"]
    bad = [
        "bad_domain.example",
        "com",
        "https://acme.example",
        "acme.example/",
        "-acme.example",
        "acme-.example",
        "acme..example",
        "",
        " acme.example",
        "*.acme.example",
        "acme.example.",
        "a" * 64 + ".example",
        "x@acme.example",
    ]
    for value in bad:
        with pytest.raises(AppError) as error:
            check_domains(["fine.example", value])
        assert error.value.status == 422
        assert (error.value.errors[0]["code"], error.value.errors[0]["path"]) == (
            "domain.invalid",
            ["body", "auto_join_domains", 1],
        ), value


def test_an_emails_domain_as_auto_join_matches_it() -> None:
    assert email_domain("dave@Acme.Example") == "acme.example"
    assert email_domain("dave@bücher.example") == "xn--bcher-kva.example"
    assert email_domain("dave@" + "a" * 64 + ".example") is None  # can't be IDNA-encoded: matches nothing
    assert email_domain("no-at-sign") is None
