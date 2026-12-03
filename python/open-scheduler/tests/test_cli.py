"""The `open-scheduler` command (spec §4.3, §5.7)."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, inspect

from open_scheduler import __version__
from open_scheduler.api import openapi_document
from open_scheduler.cli import ENV_RETENTION, ENV_URL, main
from open_scheduler.hooks import User
from open_scheduler.permissions import PERMISSIONS
from open_scheduler.schemas import RoleIn, RolePatch, WorkspaceIn
from open_scheduler.service import Scheduler
from open_scheduler.storage.migrate import alembic_config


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
