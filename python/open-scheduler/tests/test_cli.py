"""The `open-scheduler` command (spec §4.3, §5.7)."""

import json
import os
import queue
import signal
import subprocess
import sys
import threading
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, inspect, select

from open_scheduler import __version__
from open_scheduler.api import openapi_document
from open_scheduler.cli import ENV_ALLOW_PRIVATE, ENV_RETENTION, ENV_URL, ENV_WEBHOOK_TIMEOUT, main
from open_scheduler.hooks import User
from open_scheduler.permissions import PERMISSIONS
from open_scheduler.schemas import RoleIn, RolePatch, WorkspaceIn
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.migrate import alembic_config
from open_scheduler.storage.models import Event


def test_openapi_prints_the_document(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["openapi"]) == 0
    printed = capsys.readouterr().out
    assert json.loads(printed) == openapi_document()
    assert printed.endswith("}\n")


def test_db_upgrade_creates_the_tables_and_can_run_again(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    assert main(["db", "upgrade", "--url", url]) == 0
    assert f"revision {ScriptDirectory.from_config(alembic_config()).get_current_head()}" in capsys.readouterr().out
    assert main(["db", "upgrade", "--url", url]) == 0
    engine = create_engine(url)
    try:
        tables = set(inspect(engine).get_table_names())
    finally:
        engine.dispose()
    assert {"os_workspace", "os_booking", "os_alembic_version"} <= tables


def test_db_upgrade_reads_the_url_from_the_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_URL, f"sqlite:///{tmp_path / 'env.db'}")
    assert main(["db", "upgrade"]) == 0
    assert (tmp_path / "env.db").exists()


def test_db_upgrade_without_a_url_is_a_usage_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv(ENV_URL, raising=False)
    with pytest.raises(SystemExit) as exit_:
        main(["db", "upgrade"])
    assert exit_.value.code == 2
    assert ENV_URL in capsys.readouterr().err


def test_version(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exit_:
        main(["--version"])
    assert exit_.value.code == 0
    assert __version__ in capsys.readouterr().out


def upgraded(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> str:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    assert main(["db", "upgrade", "--url", url]) == 0
    capsys.readouterr()
    return url


def test_roles_bootstrap_makes_the_first_owner_says_so_and_can_run_again(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = upgraded(tmp_path, capsys)
    assert main(["roles", "bootstrap", "--url", url, "--tenant", "acme", "--user", "alice"]) == 0
    assert capsys.readouterr().out == (
        "created the preset roles viewer, member, planner, approver, admin and owner in tenant acme\n"
        "alice is now owner of tenant acme\n"
    )
    monkeypatch.setenv(ENV_URL, url)
    assert main(["roles", "bootstrap", "--tenant", "acme", "--user", "alice"]) == 0
    assert capsys.readouterr().out == "alice already was owner of tenant acme\n"
    scheduler = Scheduler(url, load_entry_points=False)
    try:
        with scheduler.session("acme", User(id="check")) as s:
            listed = s.role_assignments.list().items
    finally:
        scheduler.db.engine.dispose()
    assert [(a.principal.id, a.role.preset, a.workspace_id) for a in listed] == [("alice", "owner", None)]


def test_roles_bootstrap_says_what_the_owner_role_lacks_and_can_give_it_back(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = upgraded(tmp_path, capsys)
    command = ["roles", "bootstrap", "--url", url, "--tenant", "acme", "--user", "alice"]
    assert main(command) == 0
    capsys.readouterr()
    scheduler = Scheduler(url, load_entry_points=False)
    try:
        with scheduler.session("acme", User(id="setup")) as s:
            owner = s.roles.list(preset="owner").items[0]
            kept = [p for p in PERMISSIONS if p not in ("workspace.admin", "booking.approve")]
            s.roles.update(owner.id, RolePatch(permissions=kept))
    finally:
        scheduler.db.engine.dispose()
    assert main(command) == 0
    assert capsys.readouterr().out == (
        "alice already was owner of tenant acme\n"
        "note: the owner role lacks workspace.admin and booking.approve in tenant acme; "
        "run again with --reset-owner-role to give it every permission\n"
    )
    assert main([*command, "--reset-owner-role"]) == 0
    assert capsys.readouterr().out == (
        "gave the owner role back workspace.admin and booking.approve in tenant acme\n"
        "alice already was owner of tenant acme\n"
    )


def test_roles_bootstrap_says_what_stops_it(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    fresh = f"sqlite:///{tmp_path / 'fresh.db'}"
    assert main(["roles", "bootstrap", "--url", fresh, "--tenant", "acme", "--user", "alice"]) == 1
    assert "open-scheduler db upgrade" in capsys.readouterr().err
    url = upgraded(tmp_path, capsys)
    scheduler = Scheduler(url, load_entry_points=False)
    try:
        with scheduler.session("acme", User(id="setup")) as s:
            s.roles.create(RoleIn(name="Owner"))
    finally:
        scheduler.db.engine.dispose()
    assert main(["roles", "bootstrap", "--url", url, "--tenant", "acme", "--user", "alice"]) == 1
    captured = capsys.readouterr()
    assert (captured.out, captured.err) == ("", "error: another role is already named “Owner”: rename it first\n")


@pytest.mark.parametrize(
    ("args", "complaint"),
    [
        (["--user", "alice"], "--tenant"),
        (["--tenant", "acme"], "--user"),
        (["--tenant", "", "--user", "alice"], "--tenant"),
        (["--tenant", "x" * 65, "--user", "alice"], "--tenant"),
        (["--tenant", "acme", "--user", ""], "--user"),
        (["--tenant", "acme", "--user", "x" * 256], "--user"),
        (["--tenant", "acme", "--user", "alice", "--no-url"], ENV_URL),
    ],
)
def test_roles_bootstrap_usage_errors(
    args: list[str], complaint: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv(ENV_URL, raising=False)
    url = [] if "--no-url" in args else ["--url", "sqlite://"]
    with pytest.raises(SystemExit) as exit_:
        main(["roles", "bootstrap", *url, *[a for a in args if a != "--no-url"]])
    assert exit_.value.code == 2
    assert complaint in capsys.readouterr().err


def made_ago(url: str, ago: timedelta, *names: str) -> None:
    """Workspaces made `ago` before now, each with its event."""
    scheduler = Scheduler(url, load_entry_points=False, clock=lambda: datetime.now(UTC) - ago)
    try:
        with scheduler.session("acme", User(id="setup")) as s:
            for name in names:
                s.workspaces.create(WorkspaceIn(name=name))
    finally:
        scheduler.db.engine.dispose()


def test_events_prune_deletes_old_events_and_says_how_many(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(ENV_RETENTION, raising=False)
    url = upgraded(tmp_path, capsys)
    made_ago(url, timedelta(days=40), "Team")
    made_ago(url, timedelta(days=2), "Lab")
    assert main(["events", "prune", "--url", url]) == 0
    assert capsys.readouterr().out == "deleted 1 event older than 30d in 1 tenant\n"
    monkeypatch.setenv(ENV_URL, url)
    assert main(["events", "prune"]) == 0
    assert capsys.readouterr().out == "no events older than 30d\n"


def test_events_prune_takes_the_retention_from_the_flag_or_the_environment(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = upgraded(tmp_path, capsys)
    made_ago(url, timedelta(hours=3), "Team", "Lab")
    monkeypatch.setenv(ENV_RETENTION, "1d")
    assert main(["events", "prune", "--url", url]) == 0
    assert capsys.readouterr().out == "no events older than 1d\n"
    assert main(["events", "prune", "--url", url, "--retention", "7200s"]) == 0
    assert capsys.readouterr().out == "deleted 2 events older than 7200s in 1 tenant\n"


def test_events_prune_needs_an_upgraded_database(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    fresh = f"sqlite:///{tmp_path / 'fresh.db'}"
    assert main(["events", "prune", "--url", fresh]) == 1
    captured = capsys.readouterr()
    assert (captured.out, captured.err) == (
        "",
        "error: the database isn't up to date: run `open-scheduler db upgrade` first\n",
    )


@pytest.mark.parametrize(
    ("args", "environment", "complaint"),
    [
        (["--retention", "30"], None, "--retention"),
        (["--retention", "3w"], None, "--retention"),
        (["--retention", "-1d"], None, "--retention"),
        (["--retention", "1.5d"], None, "--retention"),
        (["--retention", "59m"], None, "at least 1h"),
        (["--retention", "0d"], None, "at least 1h"),
        (["--retention", "9999999999d"], None, "too long"),
        ([], "thirty days", ENV_RETENTION),
        ([], "30m", ENV_RETENTION),
        (["--no-url"], None, ENV_URL),
    ],
)
def test_events_prune_usage_errors(
    args: list[str],
    environment: str | None,
    complaint: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.delenv(ENV_URL, raising=False)
    if environment is None:
        monkeypatch.delenv(ENV_RETENTION, raising=False)
    else:
        monkeypatch.setenv(ENV_RETENTION, environment)
    url = [] if "--no-url" in args else ["--url", "sqlite://"]
    with pytest.raises(SystemExit) as exit_:
        main(["events", "prune", *url, *[a for a in args if a != "--no-url"]])
    assert exit_.value.code == 2
    assert complaint in capsys.readouterr().err


WORKER_ENV = (ENV_URL, ENV_RETENTION, ENV_ALLOW_PRIVATE, ENV_WEBHOOK_TIMEOUT)


@pytest.fixture
def worker_env(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    for name in WORKER_ENV:
        monkeypatch.delenv(name, raising=False)
    return monkeypatch


def test_worker_runs_a_worker_with_the_settings_of_the_environment(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], worker_env: pytest.MonkeyPatch
) -> None:
    url = upgraded(tmp_path, capsys)
    started: list[Scheduler] = []
    worker_env.setattr(Scheduler, "run_worker", lambda self, **options: started.append(self))  # pyright: ignore[reportUnknownLambdaType]
    assert main(["worker", "--url", url]) == 0
    assert capsys.readouterr().out == "worker started (events kept 30d; webhook timeout 15s)\nworker stopped\n"
    worker_env.setenv(ENV_URL, url)
    worker_env.setenv(ENV_RETENTION, "7d")
    worker_env.setenv(ENV_ALLOW_PRIVATE, "TRUE")
    worker_env.setenv(ENV_WEBHOOK_TIMEOUT, "2.5")
    assert main(["worker"]) == 0
    assert capsys.readouterr().out == (
        "worker started (events kept 7d; webhook timeout 2.5s; webhooks may reach private networks)\nworker stopped\n"
    )
    worker_env.setenv(ENV_ALLOW_PRIVATE, "off")
    worker_env.setenv(ENV_WEBHOOK_TIMEOUT, "1m")
    assert main(["worker"]) == 0
    settings = [(s.event_retention, s.webhooks_allow_private_networks, s.webhook_timeout) for s in started]
    assert settings == [
        (timedelta(days=30), False, timedelta(seconds=15)),
        (timedelta(days=7), True, timedelta(seconds=2.5)),
        (timedelta(days=7), False, timedelta(minutes=1)),
    ]


def test_worker_needs_an_upgraded_database(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], worker_env: pytest.MonkeyPatch
) -> None:
    fresh = f"sqlite:///{tmp_path / 'fresh.db'}"
    assert main(["worker", "--url", fresh]) == 1
    captured = capsys.readouterr()
    assert (captured.out, captured.err) == (
        "",
        "error: the database isn't up to date: run `open-scheduler db upgrade` first\n",
    )


@pytest.mark.parametrize(
    ("name", "value"),
    [
        (ENV_ALLOW_PRIVATE, "maybe"),
        (ENV_WEBHOOK_TIMEOUT, "0"),
        (ENV_WEBHOOK_TIMEOUT, "-5"),
        (ENV_WEBHOOK_TIMEOUT, "fast"),
        (ENV_WEBHOOK_TIMEOUT, "61"),
        (ENV_WEBHOOK_TIMEOUT, "2m"),
        (ENV_WEBHOOK_TIMEOUT, "nan"),
        (ENV_WEBHOOK_TIMEOUT, "inf"),
        (ENV_RETENTION, "30m"),
        (ENV_URL, None),
    ],
)
def test_worker_usage_errors(
    name: str, value: str | None, worker_env: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    if value is not None:
        worker_env.setenv(name, value)
    url = [] if name == ENV_URL else ["--url", "sqlite://"]
    with pytest.raises(SystemExit) as exit_:
        main(["worker", *url])
    assert exit_.value.code == 2
    assert name in capsys.readouterr().err


def lines_of(stream: Any) -> "queue.Queue[str]":
    """The lines a child process writes, read in a thread so a test can wait for one with a timeout."""
    lines: queue.Queue[str] = queue.Queue()

    def read() -> None:
        for line in stream:
            lines.put(line)
        lines.put("")  # the end

    threading.Thread(target=read, daemon=True).start()
    return lines


@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
def test_the_worker_command_prunes_when_it_starts_and_stops_on_a_signal(
    stop: signal.Signals, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = upgraded(tmp_path, capsys)
    made_ago(url, timedelta(days=40), "Old")
    environment = {key: value for key, value in os.environ.items() if key not in WORKER_ENV} | {ENV_URL: url}
    process = subprocess.Popen(
        [sys.executable, "-m", "open_scheduler.cli", "worker"],
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        out = lines_of(process.stdout)
        assert out.get(timeout=30) == "worker started (events kept 30d; webhook timeout 15s)\n"
        db = Database(url)
        try:
            deadline = time.monotonic() + 10
            while True:  # it prunes at start
                with db.session("acme") as s:
                    if s.scalars(select(Event)).first() is None:
                        break
                assert time.monotonic() < deadline, "the worker didn't prune"
                time.sleep(0.05)
        finally:
            db.engine.dispose()
        process.send_signal(stop)
        assert out.get(timeout=30) == "worker stopped\n"
        assert out.get(timeout=30) == ""
        assert process.wait(timeout=30) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    assert process.stderr is not None
    assert "Traceback" not in process.stderr.read()
