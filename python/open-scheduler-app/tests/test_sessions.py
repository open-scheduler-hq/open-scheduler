"""Sessions (M7 spec §5.1; part C plan, decision 6)."""

import hashlib
import re
import uuid
from datetime import timedelta
from pathlib import Path

from sqlalchemy import select
from starlette.responses import Response

from open_scheduler.storage import Database
from open_scheduler_app.codes import claim_record, consume, issue, record
from open_scheduler_app.sessions import (
    SecondFactorNeeded,
    SessionStarted,
    clear_cookie,
    clear_pending_cookie,
    cookie_name,
    end_session,
    end_sessions,
    find_session,
    pending_cookie_name,
    seen,
    signed_in,
    start_session,
)
from open_scheduler_app.settings import AppSettings, read_app_settings
from open_scheduler_app.storage import SessionRow, UserRow, reading, writing

from .conftest import FakeClock, Secrets
from .helpers import make_user

PACKAGE = Path(__file__).parents[1] / "src" / "open_scheduler_app"


def settings_for(tmp_path: Path, public_url: str | None = None) -> AppSettings:
    environ = {"OPEN_SCHEDULER_DATA_DIR": str(tmp_path)}
    if public_url:
        environ |= {"OPEN_SCHEDULER_PUBLIC_URL": public_url, "OPEN_SCHEDULER_HOST": "0.0.0.0"}
    return read_app_settings(environ)[0]


def start(
    database: Database, clock: FakeClock, settings: AppSettings, user_id: uuid.UUID, previous: str | None = None
) -> SessionStarted:
    with writing(database) as s:
        started = start_session(
            s,
            user_id,
            how="password",
            organization_id=None,
            address="192.0.2.7",
            user_agent="Firefox",
            previous=previous,
            settings=settings,
            clock=clock,
        )
    assert isinstance(started, SessionStarted)
    return started


def test_a_session_is_new_each_time_and_stored_as_a_hash(
    database: Database, clock: FakeClock, tmp_path: Path, secrets: Secrets
) -> None:
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    first = start(database, clock, settings, alice.id)
    second = start(database, clock, settings, alice.id)
    secrets.secret(first.session_id)
    secrets.secret(first.csrf_token)
    assert first.session_id != second.session_id and first.csrf_token != second.csrf_token
    assert len(first.session_id) == 43  # 32 bytes, base64url
    assert first.ends_at == clock.now() + settings.session_max
    with reading(database) as s:
        hashes = set(s.scalars(select(SessionRow.id_hash)))
    assert hashes == {hashlib.sha256(started.session_id.encode()).hexdigest() for started in (first, second)}
    for started in (first, second):
        assert started.session_id not in repr(started) and started.csrf_token not in repr(started)
    assert "pending-code-123" not in repr(SecondFactorNeeded("pending-code-123"))


def test_signing_in_with_a_valid_cookie_ends_the_old_session(
    database: Database, clock: FakeClock, tmp_path: Path
) -> None:
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    old = start(database, clock, settings, alice.id)
    new = start(database, clock, settings, alice.id, previous=old.session_id)
    with reading(database) as s:
        assert find_session(s, old.session_id, settings=settings, clock=clock) is None
        assert find_session(s, new.session_id, settings=settings, clock=clock) is not None


def test_a_session_ends_when_idle_or_old(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    idle = start(database, clock, settings, alice.id)
    clock.advance(settings.session_idle - timedelta(seconds=1))
    with reading(database) as s:
        assert find_session(s, idle.session_id, settings=settings, clock=clock) is not None
    clock.advance(timedelta(seconds=1))
    with reading(database) as s:
        assert find_session(s, idle.session_id, settings=settings, clock=clock) is None
    used = start(database, clock, settings, alice.id)
    for _ in range(4):  # used every week, but not past its absolute end
        clock.advance(timedelta(days=7))
        with reading(database) as s:
            row = find_session(s, used.session_id, settings=settings, clock=clock)
        assert row is not None
        seen(database, row, clock=clock)
    clock.advance(timedelta(days=2, seconds=1))
    with reading(database) as s:
        assert find_session(s, used.session_id, settings=settings, clock=clock) is None


def test_last_seen_is_written_at_most_once_a_minute(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    started = start(database, clock, settings, alice.id)
    writes = 0
    for _ in range(10):
        clock.advance(timedelta(seconds=5))
        with reading(database) as s:
            row = find_session(s, started.session_id, settings=settings, clock=clock)
        assert row is not None
        writes += seen(database, row, clock=clock)
    assert writes == 0
    clock.advance(timedelta(seconds=15))
    with reading(database) as s:
        row = find_session(s, started.session_id, settings=settings, clock=clock)
    assert row is not None and seen(database, row, clock=clock) == 1
    with reading(database) as s:
        found = find_session(s, started.session_id, settings=settings, clock=clock)
        assert found is not None and found.last_seen_at == clock.now()


def test_ending_a_session(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    settings = settings_for(tmp_path)
    alice = make_user(database, clock, "alice@x.example")
    started = start(database, clock, settings, alice.id)
    with reading(database) as s:
        row = find_session(s, started.session_id, settings=settings, clock=clock)
    assert row is not None
    with writing(database) as s:
        end_session(s, row.id)
    with reading(database) as s:
        assert find_session(s, started.session_id, settings=settings, clock=clock) is None


def cookie_of(response: Response) -> str:
    return response.headers["set-cookie"]


def test_the_cookie_over_http_and_https(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    alice = make_user(database, clock, "alice@x.example")
    local = settings_for(tmp_path)
    remote = settings_for(tmp_path, "https://scheduler.example.test")
    assert (cookie_name(local), cookie_name(remote)) == ("os_session", "__Host-os_session")
    for settings in (local, remote):
        started = start(database, clock, settings, alice.id)
        response = Response()
        body = signed_in(response, settings, started, clock=clock)
        assert body == {"status": "signed_in", "csrf_token": started.csrf_token}
        cookie = cookie_of(response)
        assert cookie.startswith(f"{cookie_name(settings)}={started.session_id};")
        assert "HttpOnly" in cookie and "SameSite=lax" in cookie and "Path=/" in cookie
        assert "Domain" not in cookie
        assert ("Secure" in cookie) == settings.https
        found = re.search(r"Max-Age=(\d+)", cookie)
        assert found is not None and found[1] == str(int(settings.session_max.total_seconds()))
        cleared = Response()
        clear_cookie(cleared, settings)
        assert cookie_of(cleared).startswith(f'{cookie_name(settings)}="";') and "Max-Age=0" in cookie_of(cleared)


def test_a_pending_sign_in_sets_only_its_own_cookie(tmp_path: Path, clock: FakeClock) -> None:
    """Part D plan, decision 6: `__Host-os_pending` / `os_pending`, HttpOnly, SameSite=Strict, five minutes."""
    local = settings_for(tmp_path)
    remote = settings_for(tmp_path, "https://scheduler.example.test")
    assert (pending_cookie_name(local), pending_cookie_name(remote)) == ("os_pending", "__Host-os_pending")
    for settings in (local, remote):
        response = Response()
        assert signed_in(response, settings, SecondFactorNeeded("pending-x"), clock=clock) == {
            "status": "second_factor"
        }
        cookies = response.headers.getlist("set-cookie")
        assert len(cookies) == 1
        cookie = cookies[0]
        assert cookie.startswith(f"{pending_cookie_name(settings)}=pending-x;")
        assert "HttpOnly" in cookie and "SameSite=strict" in cookie and "Path=/" in cookie and "Max-Age=300" in cookie
        assert ("Secure" in cookie) == settings.https and "Domain" not in cookie
        cleared = Response()
        clear_pending_cookie(cleared, settings)
        assert cookie_of(cleared).startswith(f'{pending_cookie_name(settings)}="";') and "Max-Age=0" in cookie_of(
            cleared
        )


def test_every_session_notes_the_sign_in(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    alice = make_user(database, clock, "alice@x.example")
    started = start(database, clock, settings_for(tmp_path), alice.id)
    with reading(database) as s:
        row = s.get(SessionRow, started.row_id)
        user = s.get(UserRow, alice.id)
    assert row is not None and row.reauthenticated_at == clock.now()
    assert user is not None and (user.last_sign_in_at, user.last_sign_in_how) == (clock.now(), "password")


def test_only_the_sessions_module_makes_session_rows_and_sets_the_cookie() -> None:
    made = re.compile(r'(?<![\w"])SessionRow\(')
    makers, setters = set[str](), set[str]()
    for path in PACKAGE.rglob("*.py"):
        for line in path.read_text().splitlines():
            if made.search(line) and not line.lstrip().startswith("class "):
                makers.add(path.name)
            if ".set_cookie(" in line:
                setters.add(path.name)
    assert makers == {"sessions.py"}
    assert setters == {"sessions.py"}


def test_ending_every_session_ends_pending_links_and_provider_logins(database: Database, clock: FakeClock) -> None:
    """A link to a provider pending on the account's password, or a provider login started from a session, can't finish
    after the owner took the account back (part E plan, decision 20)."""
    alice = make_user(database, clock, "alice@x.example")
    login_id = uuid.uuid4()
    lifetime = timedelta(minutes=10)
    with writing(database) as s:
        pending = issue(s, "oidc_link", user_id=alice.id, data={"provider": "corp"}, lifetime=lifetime, clock=clock)
        login = record(s, "oidc_login", record_id=login_id, user_id=alice.id, data={}, lifetime=lifetime, clock=clock)
    with writing(database) as s:
        end_sessions(s, alice.id, clock=clock)
    with writing(database) as s:
        assert consume(s, "oidc_link", pending, clock=clock) is None
        assert claim_record(s, "oidc_login", login_id, login, clock=clock) is None
