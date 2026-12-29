"""Limits, counts and the log line (M9 spec §2.6–2.8)."""

import logging
import subprocess
import sys
import threading
import time
from datetime import date, timedelta

import pytest

from open_scheduler.errors import TooManyRequests
from open_scheduler.service import jobs
from open_scheduler.storage import Database
from open_scheduler_ai.calls import call as ai_call
from open_scheduler_ai.limits import check_throttle
from open_scheduler_ai.providers import Answer, Completion, Message, ProviderError, Usage
from open_scheduler_ai.settings import InstanceChange, effective, update_instance
from open_scheduler_ai.testing import FakeProvider
from open_scheduler_ai.usage import first_month, tenant_usage, usage_by_tenant

from .helpers import ANTHROPIC_KEY, Env, call, client_for, hold_for, hurry, own_key

SECRET_TEXT = "I'm off for my surgery Dec 23"
REQUEST = Completion(system="sys", messages=[Message("user", SECRET_TEXT)], schema=None)


def ask(env: Env, feature: str = "booking", tenant: str = "acme", user: str = "bob") -> object:
    found = effective(env.scheduler, env.ai, tenant)
    return ai_call(env.scheduler, env.ai, found, tenant_id=tenant, user_id=user, feature=feature, request=REQUEST)


def code_of(env: Env, **kwargs: str) -> str:
    with pytest.raises(Exception) as raised:
        ask(env, **kwargs)
    return getattr(raised.value, "code", repr(raised.value))


def test_without_a_provider_a_call_is_not_configured(db: Database) -> None:
    with client_for(db) as env:
        assert code_of(env) == "ai.not_configured"
        assert env.made.settings == []


def test_twenty_booking_requests_in_ten_minutes_then_throttled(db: Database) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        for _ in range(20):
            ask(env)
        with pytest.raises(TooManyRequests) as raised:
            ask(env)
        assert raised.value.code == "ai.throttled" and int(raised.value.headers["Retry-After"]) <= 600
        ask(env, user="carol")  # per person
        ask(env, feature="setup")  # per feature
        env.clock.move(minutes=10)
        ask(env)  # a new window


def test_five_setups_and_the_instance_admins_own_limits(db: Database) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        update_instance(env.scheduler, env.ai, InstanceChange(throttle_setup=2, throttle_booking=1), by="r")
        ask(env, feature="setup")
        ask(env, feature="setup")
        assert code_of(env, feature="setup") == "ai.throttled"
        ask(env)
        assert code_of(env) == "ai.throttled"


def test_a_failed_call_still_counts_and_throttles(db: Database) -> None:
    fake = FakeProvider(replies=[ProviderError("ai.timeout", "slow", usage=Usage(5, 0))])
    with client_for(db, fake=fake) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        update_instance(env.scheduler, env.ai, InstanceChange(throttle_booking=2), by="r")
        assert code_of(env) == "ai.timeout"
        assert code_of(env) == "ai.timeout"
        assert code_of(env) == "ai.throttled"
        [use] = tenant_usage(env.scheduler, "acme", 1)
        assert (use.requests, use.errors, use.input_tokens) == (2, 2, 10)


def test_the_daily_ceiling(db: Database) -> None:
    fake = FakeProvider(replies=[{"a": 1}], usage=Usage(600, 400))
    with client_for(db, fake=fake) as env:
        call(env.client, "PUT", "/settings", own_key(ceiling=2500), status=200)
        ask(env)
        ask(env)
        ask(env)  # 2,000 used: below 2,500, so this one runs and passes it
        with pytest.raises(TooManyRequests) as raised:
            ask(env, user="carol")
        assert raised.value.code == "ai.ceiling"
        call(env.client, "PUT", "/settings", own_key(), status=200, headers={"X-Tenant": "globex"})
        ask(env, tenant="globex")  # another organization's own day
        env.clock.move(days=1)
        ask(env)


def test_counts_per_day_and_feature_summed_per_month(db: Database) -> None:
    fake = FakeProvider(replies=[{"a": 1}], usage=Usage(100, 10))
    with client_for(db, fake=fake) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        ask(env)
        env.clock.move(days=1)
        ask(env)
        ask(env, feature="setup")
        env.clock.move(days=31)  # into January
        ask(env)
        got = call(env.client, "GET", "/usage?months=2", status=200)["months"]
        assert got == [
            {
                "month": "2026-12",
                "feature": "booking",
                "requests": 2,
                "input_tokens": 200,
                "output_tokens": 20,
                "errors": 0,
            },
            {
                "month": "2026-12",
                "feature": "setup",
                "requests": 1,
                "input_tokens": 100,
                "output_tokens": 10,
                "errors": 0,
            },
            {
                "month": "2027-01",
                "feature": "booking",
                "requests": 1,
                "input_tokens": 100,
                "output_tokens": 10,
                "errors": 0,
            },
        ]
        assert [m["month"] for m in call(env.client, "GET", "/usage?months=1", status=200)["months"]] == ["2027-01"]
        assert usage_by_tenant(env.scheduler, 2) == {}  # its own key's: never the instance's to see


def test_first_month() -> None:
    assert first_month(date(2027, 1, 15), 2) == date(2026, 12, 1)
    assert first_month(date(2027, 3, 1), 1) == date(2027, 3, 1)
    assert first_month(date(2027, 3, 1), 15) == date(2026, 1, 1)


def test_the_log_line_holds_no_text_and_no_key(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    fake = FakeProvider(replies=[{"a": 1}, ProviderError("ai.key_refused", f"bad key {ANTHROPIC_KEY}")])
    with client_for(db, fake=fake) as env, caplog.at_level(logging.DEBUG):
        call(env.client, "PUT", "/settings", own_key(), status=200)
        ask(env)
        assert code_of(env) == "ai.key_refused"
    lines = [record.getMessage() for record in caplog.records if record.name == "open_scheduler_ai"]
    assert len(lines) == 2
    assert "feature=booking" in lines[0] and "input_tokens=10" in lines[0] and "code=ok" in lines[0]
    assert "duration_ms=" in lines[0] and "code=ai.key_refused" in lines[1]
    every = caplog.text
    assert SECRET_TEXT not in every and ANTHROPIC_KEY not in every


def test_a_one_minute_throttle_rolls_over_at_the_minute(db: Database) -> None:
    """MCP's throttle counts per minute, its window starting on the minute."""
    with client_for(db) as env:
        env.clock.at = env.clock.at.replace(second=50)
        for _ in range(3):
            check_throttle(env.scheduler, "acme", "bob", "mcp", 3, timedelta(minutes=1))
        with pytest.raises(TooManyRequests) as raised:
            check_throttle(env.scheduler, "acme", "bob", "mcp", 3, timedelta(minutes=1))
        assert raised.value.code == "ai.throttled" and raised.value.headers["Retry-After"] == "10"
        check_throttle(env.scheduler, "acme", "bob", "booking", 3, timedelta(minutes=1))  # per feature
        env.clock.move(seconds=10)  # the next minute
        check_throttle(env.scheduler, "acme", "bob", "mcp", 3, timedelta(minutes=1))


INSTANCE_KEY_ENV = {
    "OPEN_SCHEDULER_AI_PROVIDER": "anthropic",
    "OPEN_SCHEDULER_AI_API_KEY": "sk-ant-INSTANCE-" + "Z" * 30,
    "OPEN_SCHEDULER_AI_MODEL": "claude-opus-5-5",
    "OPEN_SCHEDULER_AI_SHARE": "all",
}


def test_an_own_key_is_never_held_to_the_instances_ceiling(db: Database) -> None:
    """CLAUDE.md §5: the use of an organization's own key is never metered. The instance's ceiling is for the
    instance's key; on its own key only the organization's own ceiling, if it set one, applies."""
    fake = FakeProvider(replies=[{"a": 1}], usage=Usage(600, 400))
    with client_for(db, INSTANCE_KEY_ENV, fake=fake) as env:
        update_instance(env.scheduler, env.ai, InstanceChange(ceiling=1500), by="root")
        call(env.client, "PUT", "/settings", own_key(), status=200)
        for _ in range(4):
            ask(env)  # 4,000 tokens on its own key, past the instance's 1,500: still runs
        call(env.client, "PUT", "/settings", own_key(ceiling=5000), status=200)
        ask(env)  # 5,000 now: the organization's own ceiling is reached
        assert code_of(env, user="carol") == "ai.ceiling"
        # back on the instance's key, the instance's ceiling counts the instance's key's tokens alone
        call(env.client, "PUT", "/settings", {"mode": "instance"}, status=200)
        ask(env)
        ask(env)  # 2,000 on the instance's key: past 1,500
        assert code_of(env, user="carol") == "ai.ceiling"


def test_own_key_use_is_left_out_of_the_instance_admins_view(db: Database) -> None:
    """The organization sees its own key's counts; the instance's admin sees only what ran on the instance's key."""
    with client_for(db, INSTANCE_KEY_ENV) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        ask(env)
        call(env.client, "POST", "/settings/test", status=200)
        globex = {"X-Tenant": "globex"}  # on the instance's key; tests a key of its own before saving it
        call(env.client, "POST", "/settings/test", status=200, headers=globex)
        tried = {"provider": "openai", "model": "gpt-5.2", "key": "sk-globex-" + "g" * 30}
        call(env.client, "POST", "/settings/test", tried, status=200, headers=globex)
        assert [(u.feature, u.requests) for u in usage_by_tenant(env.scheduler, 1)["globex"]] == [("test", 1)]
        assert "acme" not in usage_by_tenant(env.scheduler, 1)
        mine = call(env.client, "GET", "/usage", status=200)["months"]
        assert [(m["feature"], m["requests"]) for m in mine] == [("booking", 1), ("test", 1)]
        theirs = call(env.client, "GET", "/usage", status=200, headers=globex)["months"]
        assert [(m["feature"], m["requests"]) for m in theirs] == [("test", 2)]


# --- a busy database after the call -----------------------------------------------------------------------------------


@pytest.mark.parametrize("fails", [False, True], ids=["answer", "problem"])
def test_a_busy_database_never_replaces_what_a_call_brought(
    db: Database, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, fails: bool
) -> None:
    """The answer is paid for, and a large import began while the model wrote it: it comes back, and the call is
    counted once the database is free."""
    holders: list[threading.Thread] = []
    free = threading.Event()

    def meanwhile(request: Completion) -> dict[str, bool]:
        holders.append(hold_for(db, 20, free))
        if fails:
            raise ProviderError("ai.provider_error", "overloaded", usage=Usage(input_tokens=10, output_tokens=0))
        return {"ok": True}

    with client_for(db, fake=FakeProvider(replies=[meanwhile])) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        hurry(db, monkeypatch)
        if fails:
            assert code_of(env) == "ai.provider_error"
        else:
            answer = ask(env)
            assert isinstance(answer, Answer) and answer.data == {"ok": True}
        assert holders[0].is_alive()  # and nobody waited for it
        free.set()
        holders[0].join()
        deadline = time.monotonic() + 5
        while not (use := tenant_usage(env.scheduler, "acme", 1)):
            assert time.monotonic() < deadline
            time.sleep(0.02)
        assert [(u.requests, u.input_tokens, u.errors) for u in use] == [(1, 10, int(fails))]
        assert "Traceback" not in caplog.text


def test_a_call_that_cant_be_counted_is_in_the_log(
    db: Database, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    holders: list[threading.Thread] = []
    free = threading.Event()

    def meanwhile(request: Completion) -> dict[str, bool]:
        holders.append(hold_for(db, 20, free))
        return {"ok": True}

    with client_for(db, fake=FakeProvider(replies=[meanwhile])) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        hurry(db, monkeypatch)
        monkeypatch.setattr(jobs, "RECORD_FOR", timedelta(milliseconds=100))
        ask(env)

        def warnings() -> list[logging.LogRecord]:
            return [r for r in caplog.records if r.name == "open_scheduler_ai" and r.levelno >= logging.WARNING]

        deadline = time.monotonic() + 5
        while not warnings():
            assert time.monotonic() < deadline
            time.sleep(0.02)
        free.set()
        holders[0].join()
        [said] = warnings()
        assert "isn't in the use counts" in said.getMessage() and "input_tokens=10" in said.getMessage()
        assert said.exc_info is None and SECRET_TEXT not in caplog.text
        assert tenant_usage(env.scheduler, "acme", 1) == []


SERVER = """
import logging, sys
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler_ai.calls import _count
from open_scheduler_ai.providers import Usage

logging.basicConfig(format="%(levelname)s %(message)s", level=logging.WARNING)
scheduler = Scheduler(Database(sys.argv[1]), load_entry_points=False)
for feature, tokens in (("booking", 10), ("setup", 20)):
    _count(scheduler, "acme", feature, Usage(input_tokens=tokens, output_tokens=5), error=False, own_key=True)
print("stopping")
"""


def test_a_server_that_stops_says_which_calls_it_couldnt_count(db: Database) -> None:
    """It doesn't wait for the import that holds the database: the calls it hasn't counted yet go to its log."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    free = threading.Event()
    holder = hold_for(db, 60, free)
    try:
        command = [sys.executable, "-c", SERVER, db.engine.url.render_as_string(hide_password=False)]
        ended = subprocess.run(command, capture_output=True, text=True, timeout=50, check=False)
        assert holder.is_alive()
    finally:
        free.set()
        holder.join()
    assert (ended.returncode, ended.stdout) == (0, "stopping\n"), ended.stderr
    assert ended.stderr.splitlines() == [
        "WARNING an ai call isn't in the use counts (the server stopped): "
        f"tenant='acme' feature={feature} input_tokens={tokens} output_tokens=5"
        for feature, tokens in (("booking", 10), ("setup", 20))
    ]
