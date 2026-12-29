"""Accounts, passwords, organizations and their people (M7 spec §4.3, §4.5)."""

import base64
import threading
import time
import uuid
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from argon2 import PasswordHasher
from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.storage import Database, by_name
from open_scheduler_app import passwords
from open_scheduler_app.accounts import (
    change_password,
    check_new_password,
    create_user,
    email_key,
    new_password,
    prepare_change,
    prepare_reset,
    reset_password,
    set_password,
    user_by_email,
    verify_email,
)
from open_scheduler_app.codes import consume, issue
from open_scheduler_app.errors import CODES, AppError
from open_scheduler_app.organizations import add_member, group_ids, member, members, memberships, people
from open_scheduler_app.passwords import hash_password, verify_password
from open_scheduler_app.storage import GroupMemberRow, GroupRow, SessionRow, UserRow, reading, writing
from open_scheduler_app.users import users_page

from .conftest import FakeClock
from .helpers import PASSWORD, make_organization, make_user, raw_session

# --- passwords -------------------------------------------------------------------------------------------------------


def test_a_password_verifies_and_rehashes_when_the_costs_change(monkeypatch: pytest.MonkeyPatch) -> None:
    stored = hash_password(PASSWORD)
    assert verify_password(stored, PASSWORD) == (True, None)
    assert verify_password(stored, PASSWORD + "x") == (False, None)
    monkeypatch.setattr(passwords, "HASHER", PasswordHasher(time_cost=2, memory_cost=2048, parallelism=1))
    ok, rehashed = verify_password(stored, PASSWORD)
    assert ok and rehashed is not None and rehashed != stored
    assert verify_password(rehashed, PASSWORD) == (True, None)


def test_passwords_are_compared_after_nfkc() -> None:
    stored = hash_password("ｆｕｌｌｗｉｄｔｈ ｐａｓｓ")  # fullwidth letters
    assert verify_password(stored, "fullwidth pass")[0]


@pytest.mark.parametrize(
    ("password", "code"),
    [("short", "password.too_short"), ("x" * 257, "password.too_long"), ("ALICE@x.example", "password.is_email")],
)
def test_the_rules_of_a_new_password(password: str, code: str) -> None:
    with pytest.raises(AppError) as raised:
        check_new_password(password, "alice@X.example")
    assert (raised.value.status, raised.value.code) == (422, code)
    assert code in CODES
    check_new_password("x" * 10, "alice@x.example")
    check_new_password("x" * 256, "alice@x.example")


class Spy:
    """A hasher that counts its calls and how many run at once."""

    def __init__(self, delay: float = 0.0) -> None:
        self.inner = PasswordHasher(time_cost=1, memory_cost=1024, parallelism=1)
        self.delay = delay
        self.verifies = 0
        self.running = 0
        self.most = 0
        self.lock = threading.Lock()

    def _enter(self) -> None:
        with self.lock:
            self.running += 1
            self.most = max(self.most, self.running)
        time.sleep(self.delay)

    def _leave(self) -> None:
        with self.lock:
            self.running -= 1

    def hash(self, password: str, **kwargs: Any) -> str:
        self._enter()
        try:
            return self.inner.hash(password)
        finally:
            self._leave()

    def verify(self, stored: str, password: str) -> bool:
        self._enter()
        try:
            with self.lock:
                self.verifies += 1
            return self.inner.verify(stored, password)
        finally:
            self._leave()

    def check_needs_rehash(self, stored: str) -> bool:
        return self.inner.check_needs_rehash(stored)


def test_at_most_four_hashes_run_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    spy = Spy(delay=0.05)
    monkeypatch.setattr(passwords, "HASHER", spy)
    threads = [threading.Thread(target=hash_password, args=(f"password {n}",)) for n in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert spy.most == 4


def test_no_user_and_a_disabled_one_cost_one_verify_like_a_wrong_password(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stored = hash_password(PASSWORD)
    spy = Spy()
    monkeypatch.setattr(passwords, "HASHER", spy)
    for found in (None, stored):
        before = spy.verifies
        assert verify_password(found, "wrong password")[0] is False
        assert spy.verifies == before + 1
    assert verify_password(None, PASSWORD)[0] is False


# --- users -----------------------------------------------------------------------------------------------------------


def test_emails_are_compared_by_their_key(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "Alice@X.example")
    assert email_key("ALICE@x.EXAMPLE") == email_key("alice@x.example") == "alice@x.example"
    assert email_key("STRASSE@x.example") == email_key("straße@x.example")
    with reading(database) as s:
        found = user_by_email(s, "  alice@x.EXAMPLE ")
        assert found is not None and found.id == alice.id and found.email == "Alice@X.example"
    with pytest.raises(AppError) as raised, writing(database) as s:
        create_user(s, email="ALICE@x.example", name="Other", password=None, clock=clock)
    assert raised.value.code == "email.taken"


@pytest.mark.parametrize("name", ["", "   ", "x" * 101, "bad\x00name", "line\nbreak"])
def test_display_names_are_checked(database: Database, clock: FakeClock, name: str) -> None:
    with pytest.raises(AppError) as raised, writing(database) as s:
        create_user(s, email="bob@x.example", name=name, password=None, clock=clock)
    assert raised.value.code == "name.invalid"


@pytest.mark.parametrize(
    "email",
    ["", "no-at-sign", "two@@x.example", "@x.example", "bob@", "b ob@x.example", "ß" * 200 + "@x.example"],
)
def test_emails_are_checked(database: Database, clock: FakeClock, email: str) -> None:
    with pytest.raises(AppError) as raised, writing(database) as s:
        create_user(s, email=email, name="Bob", password=None, clock=clock)
    assert raised.value.code == "email.invalid"


def test_names_are_trimmed(database: Database, clock: FakeClock) -> None:
    user = make_user(database, clock, "carol@x.example", "  Carol  ")
    assert user.display_name == "Carol"


def sessions_of(database: Database, user_id: uuid.UUID) -> set[uuid.UUID]:
    with reading(database) as s:
        return set(s.scalars(select(SessionRow.id).where(SessionRow.user_id == user_id)))


def test_changing_the_password_ends_the_other_sessions_and_reset_codes(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    here, there = raw_session(database, clock, alice), raw_session(database, clock, alice)
    with writing(database) as s:
        code = issue(s, "reset_password", user_id=alice.id, lifetime=passwords_lifetime(), clock=clock)
    with pytest.raises(AppError) as raised:
        prepare_change(database, alice.id, "wrong password", "a new password")
    assert raised.value.code == "password.wrong"
    assert sessions_of(database, alice.id) == {here, there}
    new = prepare_change(database, alice.id, PASSWORD, "a new password")
    with writing(database) as s:
        change_password(s, alice.id, new, keep_session_id=here, clock=clock)
    assert sessions_of(database, alice.id) == {here}
    with writing(database) as s:
        assert consume(s, "reset_password", code, clock=clock) is None
        stored = s.get(UserRow, alice.id)
        assert stored is not None and stored.password_changed_at == clock.now()


def passwords_lifetime() -> timedelta:
    return timedelta(hours=1)


def test_setting_the_password_ends_every_session_and_reset_code(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    raw_session(database, clock, alice)
    with writing(database) as s:
        first = issue(s, "reset_password", user_id=alice.id, lifetime=passwords_lifetime(), clock=clock)
        second = issue(s, "reset_password", user_id=alice.id, lifetime=passwords_lifetime(), clock=clock)
    new = prepare_reset(database, first, "another password", clock=clock)
    with writing(database) as s:
        user = reset_password(s, first, new, clock=clock)
    assert user.id == alice.id
    assert sessions_of(database, alice.id) == set()
    with pytest.raises(AppError) as raised:
        prepare_reset(database, second, "yet another one", clock=clock)
    assert raised.value.code == "code.invalid"
    with reading(database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None and verify_password(stored.password_hash, "another password")[0]


def test_a_disabled_users_reset_code_does_nothing(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    with writing(database) as s:
        code = issue(s, "reset_password", user_id=alice.id, lifetime=passwords_lifetime(), clock=clock)
        stored = s.get(UserRow, alice.id)
        assert stored is not None
        stored.disabled_at = clock.now()
    with pytest.raises(AppError) as raised:
        prepare_reset(database, code, "another password", clock=clock)
    assert raised.value.code == "code.invalid"
    with reading(database) as s:
        stored = s.get(UserRow, alice.id)
        assert stored is not None and verify_password(stored.password_hash, PASSWORD)[0]


def test_a_new_password_is_checked_before_it_is_hashed(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    with pytest.raises(AppError) as raised:
        new_password("short", alice.email)
    assert raised.value.code == "password.too_short"
    with pytest.raises(AppError) as raised:
        prepare_change(database, alice.id, PASSWORD, "short")
    assert raised.value.code == "password.too_short"


def test_a_password_changed_meanwhile_isnt_overwritten(database: Database, clock: FakeClock) -> None:
    """The current password is verified before the write: a change that lands in between wins."""
    alice = make_user(database, clock, "alice@x.example")
    first = prepare_change(database, alice.id, PASSWORD, "the first new one")
    second = prepare_change(database, alice.id, PASSWORD, "the second new one")
    with writing(database) as s:
        change_password(s, alice.id, first, keep_session_id=None, clock=clock)
    with pytest.raises(AppError) as raised, writing(database) as s:
        change_password(s, alice.id, second, keep_session_id=None, clock=clock)
    assert raised.value.code == "password.wrong"
    with writing(database) as s, pytest.raises(AppError):
        set_password(s, alice, new_password("for someone else", "bob@x.example"), clock=clock)


def test_a_verification_code_verifies_only_the_address_it_was_sent_to(database: Database, clock: FakeClock) -> None:
    bob = make_user(database, clock, "bob@x.example", verified=False)
    with writing(database) as s:
        code = issue(s, "verify_email", user_id=bob.id, email=bob.email, lifetime=passwords_lifetime(), clock=clock)
        other = issue(s, "verify_email", user_id=bob.id, email=bob.email, lifetime=passwords_lifetime(), clock=clock)
    with writing(database) as s:
        verified, first = verify_email(s, code, clock=clock)
        assert verified.email_verified_at == clock.now() and first
    with writing(database) as s:
        stored = s.get(UserRow, bob.id)
        assert stored is not None
        stored.email, stored.email_key, stored.email_verified_at = "robert@x.example", "robert@x.example", None
    with pytest.raises(AppError) as raised, writing(database) as s:
        verify_email(s, other, clock=clock)
    assert raised.value.code == "code.invalid"


# --- organizations and their people ----------------------------------------------------------------------------------


def test_memberships_and_groups(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice)
    clock.advance(passwords_lifetime())
    globex = make_organization(database, clock, "Globex", alice)
    with reading(database) as s:
        assert [org.name for org in memberships(s, alice.id)] == ["Acme", "Globex"]
        assert member(s, acme.id, alice.id) is not None
    with writing(database) as s:
        group = GroupRow(organization_id=acme.id, name="Lab", created_at=clock.now())
        elsewhere = GroupRow(organization_id=globex.id, name="Lab", created_at=clock.now())
        s.add_all([group, elsewhere])
        s.flush()
        s.add_all(
            [
                GroupMemberRow(group_id=group.id, user_id=alice.id),
                GroupMemberRow(group_id=elsewhere.id, user_id=alice.id),
            ]
        )
    with reading(database) as s:
        assert group_ids(s, acme.id, alice.id) == (str(group.id),)
        assert group_ids(s, globex.id, alice.id) == (str(elsewhere.id),)


def test_people_are_the_organizations_members_only(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example", "Alice Archer")
    acme = make_organization(database, clock, "Acme", alice)
    names = ["Bob Baker", "Carol Cook", "Dave Diver", "100% Erin", "Fay_Fisher"]
    for name in names:
        user = make_user(database, clock, f"{name.split()[-1].lower()}@x.example", name)
        with writing(database) as s:
            add_member(s, acme.id, user.id, clock=clock)
    outsider = make_user(database, clock, "mallory@y.example", "Mallory Baker")
    make_organization(database, clock, "Initech", outsider)
    with reading(database) as s:
        everyone: list[str] = []
        cursor = None
        while True:
            page, cursor = people(s, acme.id, q=None, cursor=cursor, limit=2)
            assert len(page) <= 2
            everyone += [person.display_name for person in page]
            if cursor is None:
                break
        assert everyone == ["100% Erin", "Alice Archer", "Bob Baker", "Carol Cook", "Dave Diver", "Fay_Fisher"]
        assert [p.display_name for p in people(s, acme.id, q="BAKER", cursor=None, limit=50)[0]] == ["Bob Baker"]
        assert [p.display_name for p in people(s, acme.id, q="%", cursor=None, limit=50)[0]] == ["100% Erin"]
        assert [p.display_name for p in people(s, acme.id, q="_", cursor=None, limit=50)[0]] == ["Fay_Fisher"]
        assert people(s, acme.id, q="\\", cursor=None, limit=50)[0] == []
        person = people(s, acme.id, q="alice", cursor=None, limit=50)[0][0]
        assert not hasattr(person, "email")
    with pytest.raises(AppError) as raised, reading(database) as s:
        people(s, acme.id, q=None, cursor="not-a-cursor", limit=50)
    assert (raised.value.status, raised.value.code) == (422, "cursor.invalid")


Lister = Callable[[Session, uuid.UUID, str | None], tuple[list[str], str | None]]


def _people(s: Session, organization_id: uuid.UUID, cursor: str | None) -> tuple[list[str], str | None]:
    page, following = people(s, organization_id, q=None, cursor=cursor, limit=2)
    return [person.display_name for person in page], following


def _members(s: Session, organization_id: uuid.UUID, cursor: str | None) -> tuple[list[str], str | None]:
    page, following = members(s, organization_id, cursor=cursor, limit=2)
    return [member.display_name for member in page], following


def _users(s: Session, organization_id: uuid.UUID, cursor: str | None) -> tuple[list[str], str | None]:
    page, following = users_page(s, q=None, cursor=cursor, limit=2)
    return [user.display_name for user in page], following


@pytest.mark.parametrize("lister", [_people, _members, _users], ids=["people", "members", "users"])
def test_accounts_are_listed_by_name_in_any_case_then_by_id(
    lister: Lister, database: Database, clock: FakeClock
) -> None:
    """They came by id, so by when each account was made. Two of one name are told apart by the id, on both sides of a
    page's end; a longest name in letters of four bytes fits into a cursor the API takes. An accent moves nobody past
    Z on SQLite either."""
    longest = "𝒵" * 100
    made = [make_user(database, clock, "zoe@x.example", "zoe")]
    acme = make_organization(database, clock, "Acme", made[0])
    for number, name in enumerate(["Bob", "anna", "Bob", "ÄNNE", "bob", "änne", "Carl", longest]):
        user = make_user(database, clock, f"user{number}@x.example", name)
        made.append(user)
        with writing(database) as s:
            add_member(s, acme.id, user.id, clock=clock)
    with reading(database) as s:
        order = by_name(s)(UserRow.display_name)
        wanted = list(s.scalars(select(UserRow.display_name).order_by(order, UserRow.id)))
        found: list[str] = []
        cursor = None
        while True:
            page, cursor = lister(s, acme.id, cursor)
            assert len(page) <= 2 and len(cursor or "") <= 1000
            found += page
            if cursor is None:
                break
    assert found == wanted and len(found) == len(made)
    plain = [name for name in found if name.isascii()]
    assert [name.lower() for name in plain] == ["anna", "bob", "bob", "bob", "carl", "zoe"]
    if database.dialect_name == "sqlite":  # PostgreSQL's collation may stand elsewhere: `C` has Ä after Z
        folded = [name.lower() for name in found]
        assert folded == ["anna", "änne", "änne", "bob", "bob", "bob", "carl", "zoe", longest]


@pytest.mark.parametrize("letter", ["\ufdfa", "\U0001d160"], ids=["18 letters in one", "3 signs of 4 bytes in one"])
def test_a_name_much_longer_taken_apart_still_ends_a_page(letter: str, database: Database, clock: FakeClock) -> None:
    """A name's place takes its letters apart, and a cursor holds that place: one longer than the API takes would leave
    everyone after it out of reach."""
    first = make_user(database, clock, "a@x.example", "a")
    for number in range(3):
        make_user(database, clock, f"user{number}@x.example", letter * 100)
    with reading(database) as s:
        page, cursor = users_page(s, q=None, cursor=None, limit=2)
        assert page[0].id == first.id and cursor is not None and len(cursor) <= 1000
        rest, end = users_page(s, q=None, cursor=cursor, limit=2)
    assert len({user.id for user in [*page, *rest]}) == 4 and end is None


@pytest.mark.parametrize("lister", [_people, _members, _users], ids=["people", "members", "users"])
def test_the_next_page_holds_though_the_last_one_shown_was_renamed_or_went(
    lister: Lister, database: Database, clock: FakeClock
) -> None:
    anna = make_user(database, clock, "anna@x.example", "Anna")
    acme = make_organization(database, clock, "Acme", anna)
    ids = {}
    for name in ("Bob", "Carl", "Dora"):
        ids[name] = make_user(database, clock, f"{name}@x.example", name).id
        with writing(database) as s:
            add_member(s, acme.id, ids[name], clock=clock)
    with reading(database) as s:
        page, cursor = lister(s, acme.id, None)
        assert page == ["Anna", "Bob"]
    with writing(database) as s:
        bob = s.get(UserRow, ids["Bob"])
        assert bob is not None
        bob.display_name = "Zeno"
    with reading(database) as s:
        assert lister(s, acme.id, cursor)[0] == ["Carl", "Dora"]


@pytest.mark.parametrize("lister", [_people, _members, _users], ids=["people", "members", "users"])
def test_a_cursor_of_the_lists_by_id_starts_the_one_by_name_again(
    lister: Lister, database: Database, clock: FakeClock
) -> None:
    """A client that was between two pages at the upgrade: it gets some again, and misses nobody."""
    anna = make_user(database, clock, "anna@x.example", "Anna")
    acme = make_organization(database, clock, "Acme", anna)
    with reading(database) as s:
        assert lister(s, acme.id, str(anna.id)) == (["Anna"], None)


@pytest.mark.parametrize(
    "inside",
    [
        '["Anna"]',
        '["Anna", "no-id"]',
        '["Anna", 5]',
        '[5, "01890a5d-ac96-774b-bcce-b302099a8057"]',
        '["A\\u0000", "01890a5d-ac96-774b-bcce-b302099a8057"]',
        '["\\ud800", "01890a5d-ac96-774b-bcce-b302099a8057"]',
        "{}",
        "7",
        "[" * 700,
    ],
)
def test_a_cursor_nobody_gave_is_refused_whatever_it_holds(inside: str, database: Database, clock: FakeClock) -> None:
    cursor = base64.urlsafe_b64encode(inside.encode()).decode()
    with pytest.raises(AppError) as raised, reading(database) as s:
        users_page(s, q=None, cursor=cursor, limit=50)
    assert (raised.value.status, raised.value.code) == (422, "cursor.invalid")


def test_a_new_account_may_be_given_its_id(database: Database, clock: FakeClock) -> None:
    wanted = uuid.uuid4()
    with writing(database) as s:
        user = create_user(s, email="ida@x.example", name="Ida", password=None, user_id=wanted, clock=clock)
    assert user.id == wanted
