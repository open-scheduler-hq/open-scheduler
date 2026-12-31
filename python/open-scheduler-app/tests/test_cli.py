"""`open-scheduler app …` and `open-scheduler admin …` (M7 spec §4.8), through the library's
command line with the app's entry point installed: every command reads the environment `serve` reads; only `app
serve` and `app migrate` create anything."""

import http.client
import io
import os
import re
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, event, select
from sqlalchemy.engine.default import DefaultDialect
from starlette.testclient import TestClient

from open_scheduler import cli
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingTypeIn,
    NodeIn,
    Principal,
    ResourceIn,
    ResourceTypeIn,
    RoleAssignmentIn,
    WorkspaceIn,
)
from open_scheduler.server import prepare_database, readiness
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler_app import cli as app_cli
from open_scheduler_app import create_app, read_app_settings
from open_scheduler_app.hooks import AppHooks
from open_scheduler_app.second_factor import TOTP_SECRET, begin
from open_scheduler_app.secrets import SecretBox
from open_scheduler_app.setup import setup_required
from open_scheduler_app.start import migrations
from open_scheduler_app.state import app_state
from open_scheduler_app.storage import (
    APP_HISTORY,
    MembershipRow,
    RecoveryCodeRow,
    SessionRow,
    SettingRow,
    UserRow,
    reading,
    writing,
)
from open_scheduler_app.totp import STEP, code_at, step_at

from .conftest import FakeClock
from .helpers import LOCAL, PASSWORD, SECRET_KEY, app_environ, make_organization, make_user, raw_session

OTHER_KEY = "another secret key, at least 32 bytes long"


@pytest.fixture
def environ(monkeypatch: pytest.MonkeyPatch) -> Any:
    """Set the process environment to `values` (and nothing else of the app's or the library's)."""

    def use(values: dict[str, str]) -> None:
        for name in list(os.environ):
            if name.startswith("OPEN_SCHEDULER_"):
                monkeypatch.delenv(name)
        for name, value in values.items():
            monkeypatch.setenv(name, value)

    return use


def run(*argv: str) -> int:
    return cli.main(list(argv))


def fresh(tmp_path: Path, **values: str) -> dict[str, str]:
    """An installation that doesn't exist yet: the default SQLite file in a data directory that isn't there."""
    return {
        "OPEN_SCHEDULER_DATA_DIR": str(tmp_path / "data"),
        "OPEN_SCHEDULER_RUN_JOBS": "false",
        **{f"OPEN_SCHEDULER_{name}": value for name, value in values.items()},
    }


def test_the_help_lists_the_apps_commands(capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NO_COLOR", "1")  # Python 3.14 and newer color the help, in CI too (FORCE_COLOR)
    monkeypatch.delenv("FORCE_COLOR", raising=False)
    with pytest.raises(SystemExit) as done:
        run("--help")
    assert done.value.code == 0
    out = capsys.readouterr().out
    assert re.search(r"^\s+app\b", out, re.M) and re.search(r"^\s+admin\b", out, re.M)
    for group, commands in (
        ("app", ("serve", "migrate", "worker", "rotate-secrets")),
        ("admin", ("create", "list", "reset-password", "disable-2fa")),
    ):
        with pytest.raises(SystemExit):
            run(group, "--help")
        listed = capsys.readouterr().out
        assert all(command in listed for command in commands)


def test_check_prints_the_settings_and_creates_nothing(
    tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    environ(fresh(tmp_path, SECRET_KEY=SECRET_KEY, SETUP_CODE="ABCD-EFGH-JKMN-PQRS"))
    assert run("app", "serve", "--check") == 0
    out = capsys.readouterr().out
    assert f"OPEN_SCHEDULER_DATA_DIR: {tmp_path / 'data'}" in out
    assert "OPEN_SCHEDULER_SECRET_KEY: (set)" in out and "OPEN_SCHEDULER_SETUP_CODE: (set)" in out
    assert SECRET_KEY not in out and "ABCD" not in out
    assert not (tmp_path / "data").exists()
    environ(fresh(tmp_path, SECRET_KEY="short", SESSION_MAX="soon", PUBLIC_URL="https://x.example/path"))
    assert run("app", "serve", "--check") == 1
    err = capsys.readouterr().err
    for name in ("SECRET_KEY", "SESSION_MAX", "PUBLIC_URL"):
        assert f"error: OPEN_SCHEDULER_{name}" in err, err
    assert "short" not in err
    assert not (tmp_path / "data").exists()


def test_a_misspelt_ai_setting_stops_the_check_with_one_sentence(
    tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    """The AI plugin checks its own names (M9 part A): a typo would leave a feature on."""
    environ(fresh(tmp_path, SECRET_KEY=SECRET_KEY, AI_FEATUERS="setup"))
    assert run("app", "serve", "--check") == 1
    err = capsys.readouterr().err
    assert "OPEN_SCHEDULER_AI_FEATUERS isn't a setting of the AI plugin" in err
    assert "Traceback" not in err


def test_migrate_makes_the_database_and_the_key(
    tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    environ(fresh(tmp_path))
    assert run("app", "migrate") == 0
    data = tmp_path / "data"
    assert data.stat().st_mode & 0o777 == 0o700
    assert (data / "secret-key").exists() and (data / "open-scheduler.db").exists()
    settings = read_app_settings(dict(os.environ))[0]
    database = Database(settings.engine.database_url)
    try:
        assert readiness(database, migrations(settings, ()), extra=[APP_HISTORY]) is None
    finally:
        database.engine.dispose()
    assert str(data) in capsys.readouterr().out
    assert run("app", "migrate") == 0  # again: nothing to do


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file modes")
def test_migrate_keeps_the_sqlite_file_to_its_owner_in_a_data_directory_that_existed(
    tmp_path: Path, environ: Any
) -> None:
    """A data directory the operator made (0755) doesn't protect the database, which holds
    emails, password hashes and bookings: the file is 0600, made so, or made so again by the next migrate."""
    data = tmp_path / "data"
    data.mkdir(mode=0o755)
    data.chmod(0o755)
    environ(fresh(tmp_path))
    assert run("app", "migrate") == 0
    database = data / "open-scheduler.db"
    assert database.stat().st_mode & 0o777 == 0o600
    database.chmod(0o644)  # an installation from before
    assert run("app", "migrate") == 0
    assert database.stat().st_mode & 0o777 == 0o600


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file modes")
def test_the_write_ahead_log_beside_the_sqlite_file_is_its_owners_too(tmp_path: Path, environ: Any) -> None:
    """The `-wal` file holds the newest rows: SQLite makes it with the database's mode, and one left loose by an app
    that stopped hard is set right at the next start."""
    data = tmp_path / "data"
    environ(fresh(tmp_path))
    assert run("app", "migrate") == 0
    database = data / "open-scheduler.db"
    settings = read_app_settings(dict(os.environ))[0]
    beside = [data / "open-scheduler.db-wal", data / "open-scheduler.db-shm"]
    held = Database(settings.engine.database_url)  # a connection kept open keeps the files
    try:
        with held.engine.begin() as connection:
            connection.exec_driver_sql("PRAGMA user_version = 7")
        assert [path.stat().st_mode & 0o777 for path in beside] == [0o600, 0o600]
        for path in (database, *beside):
            path.chmod(0o644)
        assert run("app", "migrate") == 0
        assert [path.stat().st_mode & 0o777 for path in (database, *beside)] == [0o600] * 3
    finally:
        held.engine.dispose()


def test_migrate_on_an_empty_database(
    empty_database: Database, tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    environ(app_environ(empty_database, tmp_path / "data"))
    assert run("app", "migrate") == 0
    settings = read_app_settings(dict(os.environ))[0]
    assert readiness(empty_database, migrations(settings, ()), extra=[APP_HISTORY]) is None


def test_serve_without_migrate_behind_on_the_apps_own_tables_names_app_migrate(
    empty_database: Database, tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    """`open-scheduler db upgrade` migrates the library's and the plugins' tables, not the app's,
    so with `MIGRATE` off the refusal names the command that migrates them all."""
    environ(app_environ(empty_database, tmp_path / "data", MIGRATE="false"))
    settings = read_app_settings(dict(os.environ))[0]
    prepare_database(empty_database, migrations(settings, ()), migrate=True)  # as `db upgrade`: no app tables
    assert run("app", "serve") == 1
    err = capsys.readouterr().err
    assert "open-scheduler app migrate" in err
    assert "db upgrade" not in err


@pytest.mark.parametrize(
    "command",
    [
        ("admin", "list"),
        ("admin", "create", "--email", "ada@x.example", "--name", "Ada"),
        ("admin", "reset-password", "--email", "ada@x.example"),
        ("admin", "disable-2fa", "--email", "ada@x.example"),
        ("app", "worker"),
        ("app", "rotate-secrets"),
    ],
)
def test_the_other_commands_refuse_a_missing_installation(
    command: tuple[str, ...], tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    environ(fresh(tmp_path))
    assert run(*command) == 1
    err = capsys.readouterr().err
    assert str(tmp_path / "data" / "open-scheduler.db") in err and "open-scheduler app migrate" in err
    assert not (tmp_path / "data").exists()
    (tmp_path / "data").mkdir()
    environ(fresh(tmp_path))
    assert run("app", "migrate") == 0
    (tmp_path / "data" / "secret-key").unlink()  # the database is there, its key isn't
    capsys.readouterr()
    assert run(*command) == 1
    assert str(tmp_path / "data" / "secret-key") in capsys.readouterr().err
    assert not (tmp_path / "data" / "secret-key").exists()


def test_a_database_set_up_with_another_key_is_refused(
    database: Database, tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    environ(app_environ(database, tmp_path / "data"))
    assert run("app", "migrate") == 0
    environ(app_environ(database, tmp_path / "data", SECRET_KEY=OTHER_KEY))
    assert run("admin", "list") == 1
    assert "another secret key" in capsys.readouterr().err


def test_admin_create_list_and_reset(
    database: Database, tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str], clock: FakeClock
) -> None:
    environ(app_environ(database, tmp_path / "data"))
    assert run("app", "migrate") == 0
    capsys.readouterr()
    assert run("admin", "create", "--email", "Ada@x.example", "--name", "Ada Admin") == 0
    out = capsys.readouterr().out
    found = re.search(rf"{re.escape(LOCAL)}/reset-password#code=(\S+)", out)
    assert found is not None
    with reading(database) as s:
        ada = s.scalar(select(UserRow).where(UserRow.email == "Ada@x.example"))
        assert ada is not None and ada.instance_admin and ada.email_verified_at is not None
    assert run("admin", "create", "--email", "ada@X.example", "--name", "Ada Again") == 1
    assert "ada@X.example" in capsys.readouterr().err
    make_user(database, clock, "plain@x.example", "Plain")
    assert run("admin", "list") == 0
    listed = capsys.readouterr().out
    assert "Ada@x.example" in listed and "Ada Admin" in listed and "plain@x.example" not in listed

    settings = read_app_settings(dict(os.environ))[0]
    with TestClient(create_app(settings, clock=clock), base_url=LOCAL, headers={"Origin": LOCAL}) as client:
        body = {"code": found[1], "password": "a long new passphrase"}
        assert client.post("/api/app/v1/auth/reset-password", json=body).status_code == 200
        client.cookies.clear()
        assert client.post("/api/app/v1/auth/reset-password", json=body).status_code == 400  # once
        assert run("admin", "reset-password", "--email", "nobody@x.example") == 1
        assert "nobody@x.example" in capsys.readouterr().err
        assert run("admin", "reset-password", "--email", "ADA@x.example") == 0
        again = re.search(r"/reset-password#code=(\S+)", capsys.readouterr().out)
        assert again is not None
        client.cookies.clear()
        body = {"code": again[1], "password": "a third long passphrase"}
        assert client.post("/api/app/v1/auth/reset-password", json=body).status_code == 200


def test_admin_create_closes_the_first_run_setup(
    database: Database, tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str], clock: FakeClock
) -> None:
    """`admin list` offers `admin create` instead of the setup screen, so the instance admin
    it makes ends the setup: /setup refuses, and no setup code is kept or logged any more."""
    environ(app_environ(database, tmp_path / "data", SETUP_CODE="ABCD-EFGH-JKMN-PQRS"))
    assert run("app", "migrate") == 0
    settings = read_app_settings(dict(os.environ))[0]
    with TestClient(create_app(settings, clock=clock), base_url=LOCAL, headers={"Origin": LOCAL}) as client:
        assert setup_required(database)  # the start stored the code's hash
        assert run("admin", "create", "--email", "ada@x.example", "--name", "Ada Admin") == 0
        assert not setup_required(database)
        with reading(database) as s:
            assert s.get(SettingRow, "setup_code") is None
        body = {
            "code": "ABCD-EFGH-JKMN-PQRS",
            "name": "Eve",
            "email": "eve@x.example",
            "password": "a long enough passphrase",
            "organization": "Eve's",
        }
        refused = client.post("/api/app/v1/setup", json=body)
        assert refused.status_code == 409 and refused.json()["code"] == "setup.done", refused.text


def test_rotate_secrets_moves_the_database_to_the_new_key(
    database: Database, tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    environ(app_environ(database, tmp_path / "data"))
    assert run("app", "migrate") == 0
    environ(app_environ(database, tmp_path / "data", SECRET_KEY=OTHER_KEY, SECRET_KEY_OLD=SECRET_KEY))
    assert run("app", "rotate-secrets") == 0
    assert "OPEN_SCHEDULER_SECRET_KEY_OLD" in capsys.readouterr().out
    environ(app_environ(database, tmp_path / "data", SECRET_KEY=OTHER_KEY))
    assert run("admin", "list") == 0
    settings = read_app_settings(dict(os.environ))[0]
    with TestClient(create_app(settings)) as client:
        assert client.get("/readyz").status_code == 200


def test_rotate_secrets_reseals_a_disabled_plugins_secrets_too(
    database: Database, tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    """With the AI plugin switched off, its stored keys are still in the database; a rotation
    that left them under the old key would lose them once that key is gone, so it re-seals them too."""
    from open_scheduler_ai.models import INSTANCE_ID, INSTANCE_KEY, AiInstance

    environ(app_environ(database, tmp_path / "data"))
    assert run("app", "migrate") == 0
    with writing(database) as s:
        row = s.get(AiInstance, INSTANCE_ID) or AiInstance(id=INSTANCE_ID)
        row.key_sealed = SecretBox(SECRET_KEY.encode()).seal(b"sk-stored", where=INSTANCE_KEY, row_id=INSTANCE_ID)
        s.add(row)
    environ(
        app_environ(database, tmp_path / "data", SECRET_KEY=OTHER_KEY, SECRET_KEY_OLD=SECRET_KEY, DISABLED_PLUGINS="ai")
    )
    assert run("app", "rotate-secrets") == 0, capsys.readouterr().err
    with reading(database) as s:
        stored = s.get(AiInstance, INSTANCE_ID)
        assert stored is not None and stored.key_sealed is not None
        opened = SecretBox(OTHER_KEY.encode()).open(stored.key_sealed, where=INSTANCE_KEY, row_id=INSTANCE_ID)
    assert opened == b"sk-stored"


def test_rotate_secrets_goes_on_when_a_switched_off_plugin_wont_import(
    database: Database,
    tmp_path: Path,
    environ: Any,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A switched-off plugin that no longer imports (a broken install, a missing dependency) must not stop the rotation
    of everything else: it warns that that plugin's secrets stay under the old key."""
    import open_scheduler.plugins

    environ(app_environ(database, tmp_path / "data"))
    assert run("app", "migrate") == 0
    real = open_scheduler.plugins.Plugins

    def broken(*args: Any, **kwargs: Any) -> Any:
        if "disabled" not in kwargs:  # the rotation's registry, with the switched-off plugins too
            raise ImportError("No module named 'gone'")
        return real(*args, **kwargs)

    monkeypatch.setattr(open_scheduler.plugins, "Plugins", broken)
    environ(
        app_environ(database, tmp_path / "data", SECRET_KEY=OTHER_KEY, SECRET_KEY_OLD=SECRET_KEY, DISABLED_PLUGINS="ai")
    )
    capsys.readouterr()
    assert run("app", "rotate-secrets") == 0
    assert "stay under the old key" in capsys.readouterr().err


def with_totp(database: Database, clock: FakeClock, user: UserRow, key: str) -> bytes:
    """Turn `user`'s second factor on, its secret sealed with `key`, with a recovery code; the plain secret."""
    with writing(database) as s:
        begin(s, user.id, box=SecretBox(key.encode()), issuer="Open Scheduler")
        stored = s.get(UserRow, user.id)
        assert stored is not None and stored.totp_secret is not None
        secret = SecretBox(key.encode()).open(stored.totp_secret, where=TOTP_SECRET, row_id=user.id)
        stored.totp_enabled_at = clock.now()
        s.add(RecoveryCodeRow(user_id=user.id, code_hash="0" * 64))
    return secret


def test_admin_disable_2fa(
    database: Database, tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str], clock: FakeClock
) -> None:
    environ(app_environ(database, tmp_path / "data"))
    assert run("app", "migrate") == 0
    bob = make_user(database, clock, "bob@x.example", "Bob")
    with_totp(database, clock, bob, SECRET_KEY)
    raw_session(database, clock, bob)
    capsys.readouterr()
    assert run("admin", "disable-2fa", "--email", "BOB@x.example") == 0
    assert "switched off" in capsys.readouterr().out.lower()
    with reading(database) as s:
        stored = s.get(UserRow, bob.id)
        assert stored is not None and (stored.totp_secret, stored.totp_enabled_at, stored.totp_last_step) == (
            None,
            None,
            None,
        )
        assert s.scalars(select(RecoveryCodeRow).where(RecoveryCodeRow.user_id == bob.id)).all() == []
        assert s.scalars(select(SessionRow).where(SessionRow.user_id == bob.id)).all() == []
    assert run("admin", "disable-2fa", "--email", "bob@x.example") == 0
    assert "had no second factor" in capsys.readouterr().out
    assert run("admin", "disable-2fa", "--email", "nobody@x.example") == 1
    captured = capsys.readouterr()
    assert "nobody@x.example" in captured.err and "bob@x.example" not in captured.err + captured.out


def test_rotate_secrets_reseals_a_second_factor(
    database: Database, tmp_path: Path, environ: Any, clock: FakeClock
) -> None:
    environ(app_environ(database, tmp_path / "data"))
    assert run("app", "migrate") == 0
    bob = make_user(database, clock, "bob@x.example", "Bob")
    secret = with_totp(database, clock, bob, SECRET_KEY)
    environ(app_environ(database, tmp_path / "data", SECRET_KEY=OTHER_KEY, SECRET_KEY_OLD=SECRET_KEY))
    assert run("app", "rotate-secrets") == 0
    with reading(database) as s:
        stored = s.get(UserRow, bob.id)
        assert stored is not None and stored.totp_secret is not None
        resealed = SecretBox(OTHER_KEY.encode()).open(stored.totp_secret, where=TOTP_SECRET, row_id=bob.id)
        assert resealed == secret
    environ(app_environ(database, tmp_path / "data", SECRET_KEY=OTHER_KEY))
    settings = read_app_settings(dict(os.environ))[0]
    with TestClient(create_app(settings, clock=clock), base_url=LOCAL, headers={"Origin": LOCAL}) as client:
        login = client.post("/api/app/v1/auth/login", json={"email": "bob@x.example", "password": PASSWORD})
        assert login.status_code == 200 and login.json()["status"] == "second_factor", login.text
        clock.advance(timedelta(seconds=STEP))
        code = code_at(secret, step_at(clock.now()))
        passed = client.post("/api/app/v1/auth/login/second-factor", json={"code": code})
        assert passed.status_code == 200, passed.text


def office(database: Database, scheduler: Scheduler, clock: FakeClock) -> tuple[UserRow, str]:
    """Alice owns Acme; Bob, a member, books a room whose bookings need approval: a notice for Alice waits."""
    alice = make_user(database, clock, "alice@x.example", "Alice")
    bob = make_user(database, clock, "bob@x.example", "Bob")
    acme = make_organization(database, clock, "Acme", alice)
    with writing(database) as s:
        s.add(MembershipRow(organization_id=acme.id, user_id=bob.id, joined_at=clock.now()))
    tenant = str(acme.id)
    scheduler.bootstrap_owner(tenant, str(alice.id))
    with scheduler.session(tenant, User(id=str(alice.id))) as s:
        workspace = s.workspaces.create(WorkspaceIn(name="Lab"))
        kind = s.resource_types.create(ResourceTypeIn(name="Room", default_capacity=Decimal(1), field_defs=[]))
        room = s.resources.create(ResourceIn(resource_type_id=kind.id, name="Room 1", capacity=Decimal(1), fields={}))
        s.nodes.create(workspace.id, NodeIn(resource_id=room.id))
        booking_type = s.booking_types.create(
            BookingTypeIn(workspace_id=workspace.id, name="Use", approval="required", field_defs=[])
        )
        member = next(role for role in s.roles.presets() if str(role.preset) == "member")
        bob_principal = Principal(kind="user", id=str(bob.id))
        s.role_assignments.create(
            RoleAssignmentIn(role_id=member.id, principal=bob_principal, workspace_id=workspace.id)
        )
    start = datetime.now(UTC).replace(microsecond=0, second=0, minute=0) + timedelta(days=3)
    with scheduler.session(tenant, User(id=str(bob.id))) as s:
        s.bookings.create(
            BookingIn(
                booking_type_id=booking_type.id,
                start=start,
                end=start + timedelta(hours=1),
                resources=[AllocationIn(resource_id=room.id, amount=Decimal(1))],
            )
        )
    return alice, tenant


def test_the_worker_runs_the_jobs_with_the_apps_hooks_and_the_housekeeping(
    database: Database, tmp_path: Path, environ: Any, monkeypatch: pytest.MonkeyPatch, clock: FakeClock
) -> None:
    environ(app_environ(database, tmp_path / "data"))
    assert run("app", "migrate") == 0
    settings = read_app_settings(dict(os.environ))[0]
    alice, tenant = office(database, app_state(create_app(settings)).scheduler, clock)
    raw_session(database, FakeClock(datetime(2026, 9, 1, tzinfo=UTC)), alice)  # ended long ago
    seen: list[Scheduler] = []

    def run_worker(self: Scheduler, **_: object) -> bool:
        seen.append(self)
        self.run_due_jobs()
        return True

    monkeypatch.setattr(Scheduler, "run_worker", run_worker)
    assert run("app", "worker") == 0
    assert len(seen) == 1 and isinstance(seen[0].hooks, AppHooks)
    assert seen[0].secrets is not None  # the app's key, which opens webhooks' and plugins' sealed secrets
    with reading(database) as s:
        assert s.scalar(select(SessionRow.id).where(SessionRow.user_id == alice.id)) is None  # the housekeeping ran
    with seen[0].session(tenant, User(id=str(alice.id))) as s:
        assert [notice.kind for notice in s.notices.list().items] == ["booking.requested"]


@pytest.mark.parametrize("window", ["as it says it started", "before its loop"])
def test_a_stop_right_after_the_worker_started_is_graceful_too(
    window: str, database: Database, tmp_path: Path, environ: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """As the library's worker: a pod replaced the moment it started stops with 0, though no loop runs yet to catch the
    interrupt."""
    environ(app_environ(database, tmp_path / "data"))
    assert run("app", "migrate") == 0

    class Out(io.StringIO):
        def write(self, text: str, /) -> int:
            written = super().write(text)
            if window == "as it says it started" and "worker started" in text:
                signal.raise_signal(signal.SIGINT)
            return written

    def stopped(self: Scheduler, **_: object) -> bool:
        signal.raise_signal(signal.SIGTERM)
        return True

    out = Out()
    monkeypatch.setattr(sys, "stdout", out)
    if window == "before its loop":
        monkeypatch.setattr(Scheduler, "run_worker", stopped)
    # Were the command not to take SIGTERM, one test fails rather than the whole run ending.
    before = signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        code = run("app", "worker")
    except KeyboardInterrupt:  # it would end pytest itself
        pytest.fail("the interrupt escaped the worker command")
    finally:
        signal.signal(signal.SIGTERM, before)
    assert code == 0
    assert out.getvalue().endswith("worker stopped\n")


@pytest.fixture
def stops_fail_one_test() -> Iterator[None]:
    """A SIGTERM nobody takes ends one test as it would a process, not the run; and a stopped command leaves both
    signals ignored, for its process ends: the run goes on, and takes them again."""

    def end(*args: object) -> None:
        sys.exit(143)

    before = {signal.SIGTERM: signal.signal(signal.SIGTERM, end), signal.SIGINT: signal.getsignal(signal.SIGINT)}
    yield
    for signum, handler in before.items():
        signal.signal(signum, handler)


def migrated() -> int:
    try:
        return run("app", "migrate")
    except KeyboardInterrupt:  # it would end pytest itself
        pytest.fail("the stop escaped the command")


STOPPED_MIGRATING = (
    "error: stopped before the database was ready: no migration is half applied; run `open-scheduler app migrate` "
    "again to finish\n"
)
both = pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])


@pytest.mark.usefixtures("stops_fail_one_test")
@both
def test_a_stop_as_app_migrate_runs_is_a_line_and_exit_code_1(
    stop: signal.Signals,
    tmp_path: Path,
    environ: Any,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """It ended with 143 without a word, or with a traceback and 130, and so did a second stop as it rolled back or
    said so. Nothing is half migrated: the next run goes on."""
    environ(fresh(tmp_path))
    close, error = DefaultDialect.do_close, app_cli._error  # pyright: ignore[reportPrivateUsage]
    stopped = False

    def stop_there(*args: object) -> None:  # (connection, cursor, statement, ...)
        nonlocal stopped
        if str(args[2]).strip().startswith("CREATE TABLE osa_"):
            stopped = True
            signal.raise_signal(stop)

    def stop_again(self: DefaultDialect, connection: Any) -> None:
        if stopped:
            signal.raise_signal(stop)
        close(self, connection)

    def said(message: str) -> None:
        signal.raise_signal(stop)
        error(message)

    monkeypatch.setattr(DefaultDialect, "do_close", stop_again)
    monkeypatch.setattr(app_cli, "_error", said)
    event.listen(Engine, "after_cursor_execute", stop_there)
    try:
        code = migrated()
    finally:
        event.remove(Engine, "after_cursor_execute", stop_there)
    assert code == 1
    printed = capsys.readouterr()
    assert printed.out == ""
    assert printed.err.endswith(STOPPED_MIGRATING) and "Traceback" not in printed.err
    signal.signal(signal.SIGINT, signal.default_int_handler)
    monkeypatch.undo()
    environ(fresh(tmp_path))
    assert run("app", "migrate") == 0


@pytest.mark.usefixtures("stops_fail_one_test")
@both
@pytest.mark.parametrize(("when", "code"), [("before", 1), ("after", 0)])
def test_a_stop_as_the_last_migration_commits_says_what_became_of_it(
    when: str,
    code: int,
    stop: signal.Signals,
    tmp_path: Path,
    environ: Any,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Once the last history had committed, it still said to run it again. The key is made then too."""
    environ(fresh(tmp_path))
    commit = DefaultDialect.do_commit
    last = ScriptDirectory.from_config(APP_HISTORY.config(None)).get_current_head()
    stopped = False

    def do_commit(self: DefaultDialect, connection: Any) -> None:
        nonlocal stopped
        now: list[Any] = []
        if (
            not stopped
            and connection.execute(
                "SELECT 1 FROM sqlite_master WHERE name = ?", (APP_HISTORY.version_table,)
            ).fetchall()
        ):
            now = connection.execute(f"SELECT version_num FROM {APP_HISTORY.version_table}").fetchall()
        stopping = now == [(last,)]
        if stopping and when == "before":
            stopped = True
            signal.raise_signal(stop)
        commit(self, connection)
        if stopping and when == "after":
            stopped = True
            signal.raise_signal(stop)

    monkeypatch.setattr(DefaultDialect, "do_commit", do_commit)
    assert migrated() == code and stopped
    printed = capsys.readouterr()
    assert (tmp_path / "data" / "secret-key").exists() == (code == 0)
    if code == 0:
        assert printed.out.startswith("The database is migrated; ") and "stopped" not in printed.err
    else:
        assert printed.out == "" and printed.err.endswith(STOPPED_MIGRATING)


@pytest.mark.usefixtures("stops_fail_one_test")
@both
def test_a_stop_while_app_migrate_reads_its_settings_is_a_line_too(
    stop: signal.Signals,
    tmp_path: Path,
    environ: Any,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    environ(fresh(tmp_path))
    monkeypatch.setattr(app_cli, "_settings", lambda: signal.raise_signal(stop))
    assert migrated() == 1
    printed = capsys.readouterr()
    assert (printed.out, printed.err) == ("", STOPPED_MIGRATING)


@both
@pytest.mark.parametrize(
    ("at", "says"),
    [
        ("_built", "stopped before the database was ready: no migration is half applied, and the next start goes on"),
        ("_announce", "stopped before serving: the database is ready, and the next start goes on"),
    ],
)
def test_a_stop_before_app_serve_listens_says_how_far_it_came(
    at: str, says: str, stop: signal.Signals, tmp_path: Path
) -> None:
    """Between the database and listening it ended with 1 and no line; while the app was made, with a traceback. The
    second stop comes as it cleans up."""
    script = f"""
import signal, sys
from open_scheduler import cli
from open_scheduler_app import serve
real, clean_up = serve.{at}, serve.clean_up
def stopped(*args):
    real(*args)
    signal.raise_signal(signal.{stop.name})
def again(scheduler):
    signal.raise_signal(signal.{stop.name})
    clean_up(scheduler)
serve.{at}, serve.clean_up = stopped, again
sys.argv = ["open-scheduler", "app", "serve"]
cli.run()
"""
    env = {name: value for name, value in os.environ.items() if not name.startswith("OPEN_SCHEDULER_")}
    env |= {"OPEN_SCHEDULER_DATA_DIR": str(tmp_path / "data"), "OPEN_SCHEDULER_PORT": str(free_port())}
    done = subprocess.run([sys.executable, "-c", script], env=env, capture_output=True, text=True, timeout=60)
    assert done.returncode == 1, done.stderr
    assert done.stderr.splitlines()[-1] == f"error: {says}" and "Traceback" not in done.stderr


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def test_a_taken_port_is_one_line_with_the_setting_to_change(tmp_path: Path) -> None:
    """Said before anything is made: no database, no setup code for an app that doesn't run."""
    env = {name: value for name, value in os.environ.items() if not name.startswith("OPEN_SCHEDULER_")}
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        port = int(other.getsockname()[1])
        env |= {"OPEN_SCHEDULER_DATA_DIR": str(tmp_path / "data"), "OPEN_SCHEDULER_PORT": str(port)}
        command = Path(sys.executable).parent / "open-scheduler"
        done = subprocess.run([str(command), "app", "serve"], env=env, capture_output=True, text=True, timeout=60)
    assert done.returncode == 1
    assert done.stderr.splitlines() == [
        f"error: port {port} on 127.0.0.1 is taken by another program: stop that one, or start this one on another "
        "port, with OPEN_SCHEDULER_PORT"
    ]
    assert not (tmp_path / "data" / "open-scheduler.db").exists()


def test_serve_logs_the_setup_code_keeps_a_proxys_connection_and_stops_on_sigterm(tmp_path: Path) -> None:
    port = free_port()
    command = Path(sys.executable).parent / "open-scheduler"
    env = {name: value for name, value in os.environ.items() if not name.startswith("OPEN_SCHEDULER_")}
    env |= {"OPEN_SCHEDULER_DATA_DIR": str(tmp_path / "data"), "OPEN_SCHEDULER_PORT": str(port)}
    log = tmp_path / "serve.log"
    with log.open("wb") as output:
        process = subprocess.Popen([str(command), "app", "serve"], env=env, stdout=output, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 20
            ready = False
            while time.monotonic() < deadline and process.poll() is None:
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}/readyz", timeout=1) as answer:
                        ready = answer.status == 200
                        break
                except (urllib.error.URLError, ConnectionError, TimeoutError):
                    time.sleep(0.2)
            assert ready, log.read_text()
            kept = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            kept.connect()
            kept.auto_open = 0  # it would open another one quietly
            for pause in (0, 5.5):  # uvicorn's own limit is 5 seconds
                time.sleep(pause)
                kept.request("GET", "/readyz")
                assert kept.getresponse().read()
            process.send_signal(signal.SIGTERM)
            assert process.wait(timeout=10) == 0, log.read_text()  # the kept connection doesn't hold it up
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
    text = log.read_text()
    assert re.search(
        rf"open http://localhost:{port}/setup and enter the setup code [0-9A-Z]{{4}}(-[0-9A-Z]{{4}}){{3}}", text
    )
    assert (tmp_path / "data" / "secret-key").exists()


@pytest.mark.skipif(os.name != "posix" or os.geteuid() == 0, reason="needs a directory this user can't write")
@pytest.mark.parametrize("command", ["serve", "migrate", "worker"])
def test_a_data_directory_the_process_cant_write_is_one_sentence(
    tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str], command: str
) -> None:
    """An image's `/data` owned by another user reads as what to do, not as a traceback."""
    data = tmp_path / "data"
    data.mkdir()
    data.chmod(0o500)
    try:
        environ(fresh(tmp_path, SECRET_KEY=SECRET_KEY))
        assert run("app", command) == 1
    finally:
        data.chmod(0o700)
    err = capsys.readouterr().err
    assert f"{data} isn't writable by this process" in err, err
    assert "chown 10001" in err and "Traceback" not in err
    assert not (data / "open-scheduler.db").exists()


@pytest.mark.parametrize("command", ["serve", "migrate", "worker"])
def test_postgresql_without_its_driver_is_one_sentence(
    tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch, command: str
) -> None:
    """The published image has no psycopg (LGPL-3.0); a PostgreSQL URL says how to get it."""
    monkeypatch.setitem(sys.modules, "psycopg", None)  # the import fails, as in the published image
    environ(fresh(tmp_path, SECRET_KEY=SECRET_KEY, DATABASE_URL="postgresql+psycopg://scheduler:hunter2@db.invalid/x"))
    assert run("app", command) == 1
    err = capsys.readouterr().err
    assert "PostgreSQL needs psycopg" in err and "--build-arg EXTRAS=postgres" in err, err
    assert "hunter2" not in err and "Traceback" not in err


@pytest.mark.skipif(os.name != "posix" or os.geteuid() == 0, reason="needs a directory this user can't write")
@pytest.mark.parametrize("command", ["serve", "migrate"])
def test_a_data_directory_that_cant_hold_the_key_is_one_sentence(
    tmp_path: Path, environ: Any, capsys: pytest.CaptureFixture[str], command: str
) -> None:
    """With the database elsewhere (PostgreSQL, say) and no key given, the key
    is made in the data folder after the whole migration, and that ended in a PermissionError. Now it's refused first,
    in one line."""
    data = tmp_path / "data"
    data.mkdir()
    data.chmod(0o500)
    database = tmp_path / "elsewhere" / "open-scheduler.db"
    database.parent.mkdir()
    try:
        environ(fresh(tmp_path, DATABASE_URL=f"sqlite:///{database}"))
        assert run("app", command) == 1
    finally:
        data.chmod(0o700)
    err = capsys.readouterr().err
    assert f"{data} isn't writable by this process" in err and "chown 10001" in err, err
    assert "OPEN_SCHEDULER_SECRET_KEY" in err and "Traceback" not in err
    assert not database.exists()  # refused before migrating anything
