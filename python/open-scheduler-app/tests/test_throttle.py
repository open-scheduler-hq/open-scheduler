"""Throttling (M7 spec §5.5): attempts are counted before the expensive check, in short
writes of their own, so parallel guesses can't pass a limit, and the owner's own address keeps working while an
attacker rotates theirs."""

import logging
import threading
import time
import uuid
from contextlib import suppress
from datetime import UTC, datetime, timedelta

import pytest
from hypothesis import assume, given
from hypothesis import strategies as st
from sqlalchemy import func, select

from open_scheduler.storage import Database
from open_scheduler_app.errors import AppError
from open_scheduler_app.settings import Limit, ThrottleLimits
from open_scheduler_app.storage import ThrottleRow, reading, writing
from open_scheduler_app.throttle import (
    RULES,
    Key,
    State,
    Throttle,
    account_keys,
    address_key,
    code_keys,
    on_attempt,
    on_success,
    second_factor_keys,
)

from .conftest import FakeClock

MINUTE = timedelta(minutes=1)


def throttle(database: Database, clock: FakeClock, limits: ThrottleLimits | None = None) -> Throttle:
    return Throttle(database, limits or ThrottleLimits(), clock)


def test_addresses_are_keyed_by_what_one_client_can_change() -> None:
    assert address_key("192.0.2.7") == "192.0.2.7"
    assert address_key("::ffff:192.0.2.7") == "192.0.2.7"
    assert address_key("2001:db8:1:2::1") == address_key("2001:DB8:1:2:ffff::9") == "2001:db8:1:2::/64"
    assert address_key("2001:db8:1:3::1") != address_key("2001:db8:1:2::1")
    assert address_key(None) == "unknown"
    assert address_key("testclient") == "testclient"


def test_the_keys_of_a_sign_in_and_of_a_code() -> None:
    assert [key.kind for key in account_keys("alice@x.example", "192.0.2.7")] == ["aa", "a", "ip"]
    assert [key.kind for key in code_keys("setup", "192.0.2.7")] == ["code", "ip"]
    assert len({key.hashed for key in account_keys("alice@x.example", "192.0.2.7")}) == 3


def test_five_guesses_then_doubling_waits_up_to_an_hour(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock)
    keys = account_keys("alice@x.example", "192.0.2.7")
    for _ in range(5):
        assert gate.attempt(keys) is None
    waits: list[timedelta] = []
    for _ in range(8):
        wait = gate.attempt(keys)
        assert wait is not None
        waits.append(wait)
        before = rows(database)
        assert gate.attempt(keys) == wait  # a refused attempt changes nothing
        assert rows(database) == before
        clock.advance(wait)
        assert gate.attempt(keys) is None  # the next guess, once the block ended
    assert waits == [MINUTE * n for n in (1, 2, 4, 8, 16, 32, 60, 60)]
    gate.succeeded(keys, clock.now())
    for _ in range(5):
        assert gate.attempt(keys) is None


def rows(database: Database) -> list[tuple[str, int, datetime | None]]:
    with reading(database) as s:
        found = s.scalars(select(ThrottleRow).order_by(ThrottleRow.key_hash))
        return [(row.key_hash, row.failures, row.blocked_until) for row in found]


def test_the_gate_holds_under_parallel_guesses(database: Database) -> None:
    gate = Throttle(database, ThrottleLimits(), FakeClock())
    keys = account_keys("alice@x.example", "192.0.2.7")
    barrier = threading.Barrier(20)
    verified: list[int] = []
    lock = threading.Lock()

    def guess() -> None:
        barrier.wait()
        if gate.attempt(keys) is None:
            time.sleep(0.1)  # the password check
            with lock:
                verified.append(1)

    threads = [threading.Thread(target=guess) for _ in range(20)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(verified) == 5


def test_the_owner_signs_in_from_her_address_during_an_attack(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock)
    home = account_keys("alice@x.example", "198.51.100.1")
    assert gate.attempt(home) is None
    gate.succeeded(home, clock.now())
    counted = refused = 0
    for n in range(200):  # one guess every 36 seconds for two hours, each from a new address
        clock.advance(timedelta(seconds=36))
        wait = gate.attempt(account_keys("alice@x.example", f"10.{n // 250}.{n % 250}.1"))
        if wait is None:
            counted += 1
        else:
            refused += 1
            assert wait <= MINUTE
        if n % 10 == 0:
            assert gate.attempt(home) is None  # Alice, with the right password
            gate.succeeded(home, clock.now())
    assert refused > 0 and counted <= 50 + 2 * 60 + 2


def test_an_address_guessing_many_accounts_waits_a_quarter_hour(
    database: Database, clock: FakeClock, caplog: pytest.LogCaptureFixture
) -> None:
    gate = throttle(database, clock)
    caplog.set_level(logging.WARNING)
    for n in range(100):
        assert gate.attempt(account_keys(f"user{n}@x.example", "203.0.113.9")) is None
    assert gate.attempt(account_keys("user100@x.example", "203.0.113.9")) == timedelta(minutes=15)
    assert gate.attempt(account_keys("user101@x.example", "203.0.113.9")) == timedelta(minutes=15)
    assert gate.attempt(account_keys("user100@x.example", "203.0.113.10")) is None  # another address
    warnings = [r.getMessage() for r in caplog.records if "OPEN_SCHEDULER_FORWARDED_ALLOW_IPS" in r.getMessage()]
    assert len(warnings) == 1


def test_one_ipv6_network_is_one_address(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock, ThrottleLimits(address=Limit(2, timedelta(minutes=15))))
    assert gate.attempt(account_keys("a@x.example", "2001:db8:1:2::1")) is None
    assert gate.attempt(account_keys("b@x.example", "2001:db8:1:2::2")) is None
    assert gate.attempt(account_keys("c@x.example", "2001:db8:1:2::3")) is not None
    assert gate.attempt(account_keys("c@x.example", "2001:db8:1:3::3")) is None


def test_three_emails_an_hour_to_an_address(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock)
    assert [gate.allow_email("alice@x.example") for _ in range(4)] == [True, True, True, False]
    assert gate.allow_email("bob@x.example")
    clock.advance(timedelta(hours=1))
    assert gate.allow_email("alice@x.example")


def test_counts_survive_the_callers_rollback(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock)
    keys = code_keys("setup", "192.0.2.7")
    for _ in range(5):
        assert gate.attempt(keys) is None
        with pytest.raises(RuntimeError), writing(database):
            raise RuntimeError("the route's own work failed")
    assert gate.attempt(keys) == MINUTE


def test_prune_keeps_what_still_counts(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock)
    home = account_keys("alice@x.example", "198.51.100.1")
    gate.attempt(home)
    gate.succeeded(home, clock.now())
    for _ in range(6):
        gate.attempt(account_keys("bob@x.example", "192.0.2.7"))
    assert gate.prune() == 0
    clock.advance(timedelta(days=1, minutes=1))  # the longest window: a second factor's day (`sfd`)
    assert gate.prune() > 0
    with reading(database) as s:
        assert s.scalar(select(func.count()).select_from(ThrottleRow)) == 1  # Alice's pair, signed in recently
    clock.advance(timedelta(days=30))
    gate.prune()
    with reading(database) as s:
        assert s.scalar(select(func.count()).select_from(ThrottleRow)) == 0


# --- the rule itself, for any sequence -------------------------------------------------------------------------------

START = datetime(2026, 12, 7, tzinfo=UTC)


@given(
    kind=st.sampled_from(["aa", "a", "ip", "code"]),
    events=st.lists(st.tuples(st.integers(0, 7200), st.booleans()), max_size=80),
)
def test_a_block_never_moves_earlier_and_never_lasts_more_than_an_hour(
    kind: str, events: list[tuple[int, bool]]
) -> None:
    rule = RULES[kind](ThrottleLimits())
    state: State | None = None
    now = START
    for seconds, success in events:
        now += timedelta(seconds=seconds)
        if success and state is not None:
            state = on_success(state, rule, now, attempted_at=now)
            continue
        before = state
        state, wait = on_attempt(state, rule, now)
        if wait is not None:
            assert timedelta(0) < wait <= timedelta(hours=1)
            assert state == before  # refused: nothing changed
        if before is not None and before.blocked_until is not None and state.blocked_until is not None:
            assert state.blocked_until >= before.blocked_until
        if state.blocked_until is not None:
            assert state.blocked_until - now <= timedelta(hours=1)


@given(
    kind=st.sampled_from(["a", "ip"]),
    failures=st.integers(0, 300),
    expired=st.none() | st.integers(0, 7200),
    started=st.integers(0, 7200),
    took=st.integers(0, 120),
    other=st.none() | st.integers(1, 120),
)
def test_a_right_guess_takes_back_the_block_it_set_and_no_other(
    kind: str, failures: int, expired: int | None, started: int, took: int, other: int | None
) -> None:
    """At or past the limit, each guess sets a block in advance; a right one now takes back its own (it
    ends where the guess began), but not a block a wrong guess in between set."""
    rule = RULES[kind](ThrottleLimits())
    now = START + timedelta(hours=3)
    blocked = None if expired is None else now - timedelta(seconds=expired)
    before = State(window_start=now - timedelta(seconds=started), failures=failures, blocked_until=blocked)
    counted, wait = on_attempt(before, rule, now)
    assume(wait is None)
    between = counted
    if other is not None and other <= took:
        between, _ = on_attempt(counted, rule, now + timedelta(seconds=other))  # someone else's wrong guess
    after = on_success(between, rule, now + timedelta(seconds=took), attempted_at=now)
    assert after.failures == max(0, between.failures - 1)
    if after.failures < rule.limit.count:
        # Below the limit once the right guess is taken back: no block, not even one the other guess set (it was
        # counted after the right one, so without it, it wouldn't have reached the limit). Part D found this case.
        assert after.blocked_until is None
    elif between.blocked_until != counted.blocked_until:
        assert after.blocked_until == between.blocked_until  # the other guess's block stays
    else:
        assert after.blocked_until is None or after.blocked_until <= now


def test_a_right_sign_in_on_a_busy_address_doesnt_block_the_next_person(database: Database, clock: FakeClock) -> None:
    """After 100 wrong sign-ins from an office's address and the quarter hour they cost, Bob signs in, and
    Carol, right after him, isn't refused for the quarter hour Bob's guess had set in advance."""
    gate = throttle(database, clock)
    for n in range(100):
        assert gate.attempt(account_keys(f"user{n}@x.example", "203.0.113.9")) is None
    clock.advance(timedelta(minutes=15))
    bob = account_keys("bob@x.example", "203.0.113.9")
    attempted_at = gate.check(bob)
    clock.advance(timedelta(milliseconds=120))  # his password's check
    gate.succeeded(bob, attempted_at)
    clock.advance(timedelta(seconds=5))
    assert gate.attempt(account_keys("carol@x.example", "203.0.113.9")) is None


def test_twenty_sign_ups_an_hour_from_an_address(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock)
    assert all(gate.allow_sign_up("203.0.113.5") for _ in range(20))
    assert not gate.allow_sign_up("203.0.113.5")
    assert not gate.allow_sign_up("203.0.113.5")  # a fixed window: no longer the more one tries
    assert gate.allow_sign_up("203.0.113.6")
    clock.advance(timedelta(hours=1))
    assert gate.allow_sign_up("203.0.113.5")


def test_second_factor_keys_are_the_users_not_the_emails() -> None:
    user = uuid.UUID("01900000-0000-7000-8000-000000000001")
    keys = second_factor_keys(user, "203.0.113.5")
    assert [key.kind for key in keys] == ["aa", "a", "ip", "sfd"]
    assert keys[1].value == f"2fa|{user}" and keys[0].value == f"2fa|{user}|{keys[2].value}"
    assert keys[2] == Key("ip", address_key("203.0.113.5")) and keys[3] == Key("sfd", str(user))
    assert second_factor_keys(user, "203.0.113.5", daily=False) == keys[:3]


def test_oidc_starts_from_an_address_are_limited_in_a_fixed_window(database: Database, clock: FakeClock) -> None:
    """Starting a provider sign-in makes a row and a redirect, so one address may start at most `oidc_start` in its
    window: 300 in 10 minutes by default, for an office behind one address."""
    gate = throttle(database, clock, ThrottleLimits(oidc_start=Limit(3, timedelta(minutes=10))))
    for _ in range(3):
        gate.oidc_start("203.0.113.5")
    with pytest.raises(AppError) as raised:
        gate.oidc_start("203.0.113.5")
    assert (raised.value.status, raised.value.code) == (429, "throttle.wait")
    assert raised.value.params == {"seconds": 600} and raised.value.headers == {"Retry-After": "600"}
    gate.oidc_start("203.0.113.6")  # another address
    clock.advance(timedelta(minutes=10))
    gate.oidc_start("203.0.113.5")


# --- a user's second factor in a day (the reviewer's L1) --------------------------------------------------------------


def _guess_from_rotating_addresses(gate: Throttle, clock: FakeClock, user: uuid.UUID, span: timedelta) -> int:
    """Four second-factor guesses an address (below its pair's five), a new address each time, for `span`, waiting
    out every refusal: how many guesses were let through."""
    allowed, address, start = 0, 0, clock.now()
    while clock.now() - start < span:
        address += 1
        spent = 0
        for _ in range(4):
            try:
                gate.check(second_factor_keys(user, f"203.0.{address // 250 % 250}.{address % 250}"))
                allowed += clock.now() - start < span  # a guess after the span, once a wait is over, isn't its
                spent += 1
            except AppError as refused:
                clock.advance(timedelta(seconds=int(refused.params["seconds"])))
        if spent == 0:
            clock.advance(timedelta(seconds=1))
    return allowed


def test_second_factor_guesses_from_rotating_addresses_stop_at_twenty_a_day(
    database: Database, clock: FakeClock
) -> None:
    """The account's key lets 50 an hour, then one a minute: over a thousand guesses a day at a 6-digit code from
    rotating addresses. A day's key stops them at 20, for a day."""
    gate = throttle(database, clock)
    assert _guess_from_rotating_addresses(gate, clock, uuid.uuid4(), timedelta(days=1)) <= 20


def test_after_the_days_lockout_a_guess_a_day_at_most(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock)
    assert _guess_from_rotating_addresses(gate, clock, uuid.uuid4(), timedelta(days=30)) <= 20 + 30


def test_the_owners_own_place_still_passes_while_the_account_is_locked(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock)
    user = uuid.uuid4()
    home = second_factor_keys(user, "192.0.2.7")
    gate.succeeded(home, gate.check(home))  # the owner signed in from home with her code
    for n in range(5):
        for _ in range(4):
            gate.check(second_factor_keys(user, f"203.0.113.{n}"))
    with pytest.raises(AppError) as raised:
        gate.check(second_factor_keys(user, "203.0.113.99"))
    assert raised.value.code == "throttle.wait" and raised.value.params["seconds"] > 23 * 3600
    gate.succeeded(home, gate.check(home))  # home isn't locked out


def test_the_lockout_is_told_once_and_a_reset_ends_it(database: Database, clock: FakeClock) -> None:
    gate = throttle(database, clock)
    told: list[uuid.UUID] = []
    gate.on_second_factor_lockout(told.append)
    user = uuid.uuid4()
    for n in range(10):
        for _ in range(4):
            with suppress(AppError):
                gate.check(second_factor_keys(user, f"203.0.113.{n}"))
    assert told == [user]
    with pytest.raises(AppError):
        gate.check(second_factor_keys(user, "203.0.113.99"))
    reset = second_factor_keys(user, "203.0.113.98", daily=False)
    assert "sfd" not in {key.kind for key in reset}
    gate.succeeded(reset, gate.check(reset))  # a reset's code: the reset code proved the mailbox
    gate.end_second_factor_lockout(user)
    gate.check(second_factor_keys(user, "203.0.113.97"))
    assert told == [user]
