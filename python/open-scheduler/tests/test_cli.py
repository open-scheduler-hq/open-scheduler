"""The `open-scheduler` command (spec §4.3, §5.7)."""

import io
import json
import os
import queue
import signal
import stat
import subprocess
import sys
import threading
import time
import traceback
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from importlib import import_module
from pathlib import Path
from typing import Any

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, Engine, create_engine, event, inspect, make_url, select, text
from sqlalchemy.engine.default import DefaultDialect
from sqlalchemy.exc import IntegrityError
from standardwebhooks.webhooks import Webhook as StandardWebhook

from open_scheduler import __version__
from open_scheduler.api import openapi_document
from open_scheduler.cli import (
    ENV_ALLOW_PRIVATE,
    ENV_DISABLED_PLUGINS,
    ENV_LOCALE,
    ENV_NOTICE_RETENTION,
    ENV_PLUGINS,
    ENV_RETENTION,
    ENV_SCHEDULES,
    ENV_SECRET_KEY,
    ENV_URL,
    ENV_WEBHOOK_TIMEOUT,
    main,
)
from open_scheduler.file_settings import FILE_NAMES
from open_scheduler.files import LocalFiles
from open_scheduler.hooks import User
from open_scheduler.permissions import PERMISSIONS
from open_scheduler.plugins import queue as queue_job
from open_scheduler.schemas import RoleIn, RolePatch, WebhookIn, WebhookSecretOut, WorkspaceIn
from open_scheduler.secrets import SecretBox, check_fingerprint, key_from_text
from open_scheduler.service import JobsRun, Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.migrate import alembic_config, revisions
from open_scheduler.storage.models import Event, Job

from .conftest import POSTGRES_URL, REAL_ENTRY_POINTS, library_entry_points
from .plugins.notes import NOTES, Note
from .service.build import at, book, booking_type, place, resource, resource_type, workspace
from .service.receivers import Receiver
from .service.test_notice_retention import old_notice
from .storage.migration_helpers import to_revision

CORE_HEAD = ScriptDirectory.from_config(alembic_config()).get_current_head()
NOTES_PLUGIN = "tests.plugins.notes:NOTES"
# The built-in plugins, which every command runs (M4 spec §2.3), and those installed here (the template packs).
INSTALLED = {entry.name for entry in library_entry_points(group="open_scheduler.plugins")}  # conftest's view
BUILT_IN = "plugins " + ", ".join(sorted({"csv", "ics", "notices"} | INSTALLED))
HISTORIES = "ics 0002"  # the histories of those with tables, after the core's
NOTES_TABLES = {"osp_notes_note", "osp_notes_share", "osp_notes_alembic_version"}
NOT_UP_TO_DATE = (
    "error: the database isn't up to date ({}): run `open-scheduler db upgrade` with the same plugins first\n"
)


@pytest.fixture(autouse=True)
def plugins_named_here(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each test names its plugins: none come from the environment the tests run in."""
    for name in (ENV_PLUGINS, ENV_DISABLED_PLUGINS):
        monkeypatch.delenv(name, raising=False)


def test_openapi_prints_the_document(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["openapi"]) == 0
    printed = capsys.readouterr().out
    assert json.loads(printed) == openapi_document()
    assert printed.endswith("}\n")


def test_db_upgrade_creates_the_tables_and_can_run_again(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    assert main(["db", "upgrade", "--url", url]) == 0
    assert capsys.readouterr().out == f"database is up to date (open-scheduler {CORE_HEAD}, {HISTORIES})\n"
    assert main(["db", "upgrade", "--url", url]) == 0
    engine = create_engine(url)
    try:
        tables = set(inspect(engine).get_table_names())
    finally:
        engine.dispose()
    assert {"os_workspace", "os_booking", "os_alembic_version"} <= tables


@pytest.fixture
def stops_fail_one_test() -> Iterator[None]:
    """A SIGTERM the command doesn't take ends it with 143, as it would its process: one test fails, not the run. A
    stopped command leaves both signals ignored, for its process ends: the run goes on, and takes them again."""

    def end(*args: object) -> None:
        sys.exit(143)

    before = {signal.SIGTERM: signal.signal(signal.SIGTERM, end), signal.SIGINT: signal.getsignal(signal.SIGINT)}
    yield
    for signum, handler in before.items():
        signal.signal(signum, handler)


def stopped_at(statement: str, stop: signal.Signals, *argv: str) -> int:
    """The command's exit code when `stop` comes as it runs `statement`, and again while it rolls back, says so and
    cleans up."""
    dispose, close_connection = Engine.dispose, DefaultDialect.do_close
    stopped = False

    def stop_there(*args: object) -> None:  # (connection, cursor, statement, ...)
        nonlocal stopped
        if str(args[2]).strip().startswith(statement):
            stopped = True
            signal.raise_signal(stop)

    def stop_as_it_closes(self: DefaultDialect, connection: Any) -> None:
        if stopped:
            signal.raise_signal(stop)
        close_connection(self, connection)

    class Said(io.StringIO):
        def write(self, text: str) -> int:
            if stopped:
                signal.raise_signal(stop)
            return printed.write(text)

    def stop_again(self: Engine, close: bool = True) -> None:
        signal.raise_signal(stop)
        dispose(self, close)

    event.listen(Engine, "after_cursor_execute", stop_there)
    try:
        with pytest.MonkeyPatch.context() as patched:
            patched.setattr(Engine, "dispose", stop_again)
            patched.setattr(DefaultDialect, "do_close", stop_as_it_closes)
            printed = sys.stderr
            patched.setattr(sys, "stderr", Said())
            return main(argv)
    except KeyboardInterrupt:  # it would end pytest itself
        pytest.fail("the stop escaped the command")
    finally:
        event.remove(Engine, "after_cursor_execute", stop_there)


@pytest.mark.usefixtures("stops_fail_one_test")
@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
@pytest.mark.parametrize("statement", ["CREATE TABLE os_booking_type", "DROP TABLE os_booking_type"])
def test_a_stop_as_db_upgrade_migrates_is_a_line_and_exit_code_1(
    statement: str, stop: signal.Signals, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """It ended with 143 without a word, or with a traceback and 130. Nothing is half migrated, and the next run goes
    on. The second statement is one of a table rebuilt, where Alembic's own cleaning up hid the stop."""
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    assert stopped_at(statement, stop, "db", "upgrade", "--url", url) == 1
    printed = capsys.readouterr()
    assert printed.out == ""
    assert printed.err == (
        "error: stopped before the database was up to date: no migration is half applied; run "
        "`open-scheduler db upgrade` again to finish\n"
    )
    assert tables(url) == set()
    assert main(["db", "upgrade", "--url", url]) == 0


@pytest.fixture
def stop_at_commit(monkeypatch: pytest.MonkeyPatch) -> Callable[[int, str, signal.Signals], list[int]]:
    """Has a stop come right before or after the commit of that number; the list gets each commit's number."""

    def at(number: int, when: str, stop: signal.Signals) -> list[int]:
        commit, seen = DefaultDialect.do_commit, list[int]()

        def do_commit(self: DefaultDialect, connection: Any) -> None:
            seen.append(len(seen) + 1)
            if seen[-1] == number and when == "before":
                signal.raise_signal(stop)
            commit(self, connection)
            if seen[-1] == number and when == "after":
                signal.raise_signal(stop)

        monkeypatch.setattr(DefaultDialect, "do_commit", do_commit)
        return seen

    return at


StopAtCommit = Callable[[int, str, signal.Signals], list[int]]


@pytest.mark.usefixtures("stops_fail_one_test")
@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
@pytest.mark.parametrize(
    ("back", "when", "code"), [(0, "after", 0), (0, "before", 1), (1, "after", 1)], ids=["done", "undone", "earlier"]
)
def test_a_stop_as_db_upgrade_commits_says_what_became_of_it(
    back: int,
    when: str,
    code: int,
    stop: signal.Signals,
    stop_at_commit: StopAtCommit,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Once the last history had committed, it still said to run it again, though there was nothing left to do."""
    commits = stop_at_commit(0, "never", stop)
    assert main(["db", "upgrade", "--url", f"sqlite:///{tmp_path / 'other.db'}"]) == 0
    capsys.readouterr()
    stop_at_commit(len(commits) - back, when, stop)
    assert len(commits) > 1
    assert main(["db", "upgrade", "--url", f"sqlite:///{tmp_path / 'scheduler.db'}"]) == code
    printed = capsys.readouterr()
    if code == 0:
        assert printed.out.startswith("database is up to date (") and printed.err == ""
    else:
        assert printed.out == "" and printed.err.startswith("error: stopped before the database was up to date: ")


@pytest.mark.usefixtures("stops_fail_one_test")
@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
@pytest.mark.parametrize(("when", "code"), [("before", 1), ("after", 0)])
def test_a_stop_as_db_downgrade_commits_says_what_became_of_it(
    when: str,
    code: int,
    stop: signal.Signals,
    stop_at_commit: StopAtCommit,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """It said that the tables were as before, though they were gone."""
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    plugin = ("--url", url, "--plugin", NOTES_PLUGIN)
    assert main(["db", "upgrade", *plugin]) == 0
    capsys.readouterr()
    stop_at_commit(1, when, stop)
    assert main(["db", "downgrade", *plugin, "--plugin", "notes", "base"]) == code
    printed = capsys.readouterr()
    assert (tables(url) >= NOTES_TABLES) == (code == 1)
    if code == 0:
        assert (printed.out, printed.err) == ("downgraded notes to base: its tables are dropped\n", "")
    else:
        assert (printed.out, printed.err) == (
            "",
            "error: stopped before notes was downgraded: its tables are as they were\n",
        )


@pytest.mark.usefixtures("stops_fail_one_test")
@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
@pytest.mark.parametrize("command", [("upgrade",), ("downgrade", "--plugin", "notes", "base")], ids=["up", "down"])
def test_a_stop_while_the_plugins_load_is_a_line_too(
    command: tuple[str, ...],
    stop: signal.Signals,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def stopped(*args: object, **options: object) -> object:
        signal.raise_signal(stop)
        raise AssertionError("the stop was lost")

    monkeypatch.setattr("open_scheduler.plugins.Plugins", stopped)
    path = tmp_path / "scheduler.db"
    try:
        assert main(["db", *command, "--url", f"sqlite:///{path}"]) == 1
    except KeyboardInterrupt:
        pytest.fail("the stop escaped the command")
    printed = capsys.readouterr()
    assert printed.out == "" and printed.err.startswith("error: stopped before ") and printed.err.count("\n") == 1
    assert not path.exists()


@pytest.mark.usefixtures("stops_fail_one_test")
def test_a_stop_after_db_upgrade_is_done_leaves_its_answer(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = upgraded(tmp_path, capsys)

    def stopped(*args: Any) -> object:
        signal.raise_signal(signal.SIGTERM)
        return revisions(*args)

    module = import_module("open_scheduler.storage.migrate")  # the package has a function of that name
    monkeypatch.setattr(module, "revisions", stopped)
    assert stopped_at("nothing runs this", signal.SIGTERM, "db", "upgrade", "--url", url) == 0
    assert capsys.readouterr().out.startswith("database is up to date (")


@pytest.mark.usefixtures("stops_fail_one_test")
@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGINT])
def test_a_stop_as_db_downgrade_runs_leaves_the_plugins_tables(
    stop: signal.Signals, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    plugin = ("--url", url, "--plugin", NOTES_PLUGIN)
    assert main(["db", "upgrade", *plugin]) == 0
    capsys.readouterr()
    assert stopped_at("DROP TABLE", stop, "db", "downgrade", *plugin, "--plugin", "notes", "base") == 1
    printed = capsys.readouterr()
    assert (printed.out, printed.err) == (
        "",
        "error: stopped before notes was downgraded: its tables are as they were\n",
    )
    assert tables(url) >= NOTES_TABLES
    assert main(["db", "downgrade", *plugin, "--plugin", "notes", "base"]) == 0


def test_every_command_hides_a_failed_statements_values(tmp_path: Path) -> None:
    """Security review L1: an engine of the commands' that a failed statement raised in carried its values into the
    error, so into the log: `db upgrade` and `db downgrade` made their own, the others a `Database` that showed them."""
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    seen: list[bool] = []

    def connected(connection: Connection) -> None:
        seen.append(connection.engine.hide_parameters)

    event.listen(Engine, "engine_connect", connected)
    try:
        assert main(["db", "upgrade", "--url", url, "--plugin", NOTES_PLUGIN]) == 0
        assert main(["db", "downgrade", "--url", url, "--plugin", NOTES_PLUGIN, "--plugin", "notes", "base"]) == 0
        assert main(["roles", "bootstrap", "--url", url, "--tenant", "acme", "--user", "alice"]) == 0
        assert main(["events", "prune", "--url", url]) == 0
    finally:
        event.remove(Engine, "engine_connect", connected)
    assert seen and all(seen), seen


@pytest.mark.skipif(not POSTGRES_URL, reason="OS_TEST_POSTGRES_URL is not set")
def test_db_upgrade_keeps_postgresqls_detail_out_of_a_failed_statements_error() -> None:
    """Follow-up of security review L1: `db upgrade`'s own engine hid a failed statement's values, but not PostgreSQL's
    own words for it, whose DETAIL shows them (`Key (v)=(…) already exists`)."""
    assert POSTGRES_URL
    secret = "whsec_" + "MARKER"
    schema = f"os_test_cli_{uuid.uuid4().hex[:12]}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    url = make_url(POSTGRES_URL).update_query_dict({"options": f"-csearch_path={schema}"})
    engines: list[Engine] = []

    def connected(connection: Connection) -> None:
        engines.append(connection.engine)

    event.listen(Engine, "engine_connect", connected)
    try:
        assert main(["db", "upgrade", "--url", url.render_as_string(hide_password=False)]) == 0
        event.remove(Engine, "engine_connect", connected)
        assert engines
        for engine in set(engines):
            with engine.connect() as connection:
                connection.execute(text("CREATE TEMP TABLE os_t (v TEXT CONSTRAINT os_t_v_key UNIQUE)"))
                connection.execute(text("INSERT INTO os_t VALUES (:v)"), {"v": secret})
                with pytest.raises(IntegrityError) as raised:
                    connection.execute(text("INSERT INTO os_t VALUES (:v)"), {"v": secret})
            engine.dispose()
            logged = "".join(traceback.format_exception(raised.value))
            assert secret not in logged
            assert "SQLSTATE 23505, constraint os_t_v_key" in logged
    finally:
        if event.contains(Engine, "engine_connect", connected):
            event.remove(Engine, "engine_connect", connected)
        with admin.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        admin.dispose()


@pytest.mark.skipif(os.name != "posix", reason="file modes are POSIX's")
def test_db_upgrade_makes_a_sqlite_file_its_users_alone(tmp_path: Path) -> None:
    """Security review L2: the file the engine's first command makes holds bookings and secrets."""
    before = os.umask(0o022)
    try:
        assert main(["db", "upgrade", "--url", f"sqlite:///{tmp_path / 'scheduler.db'}"]) == 0
    finally:
        os.umask(before)
    assert {found.name: stat.S_IMODE(found.stat().st_mode) for found in tmp_path.iterdir()} == {"scheduler.db": 0o600}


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
        "gave the owner role workspace.admin and booking.approve in tenant acme\n"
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


@pytest.mark.parametrize("user", ["plugin:notes", "a\x00b"])
def test_roles_bootstrap_refuses_a_user_id_it_cant_use_in_one_line(
    user: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = upgraded(tmp_path, capsys)
    assert main(["roles", "bootstrap", "--url", url, "--tenant", "acme", "--user", user]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.startswith("error: ") and captured.err.count("\n") == 1, captured.err


@pytest.mark.parametrize("command", [["db", "upgrade"], ["roles", "bootstrap", "--tenant", "acme", "--user", "alice"]])
def test_a_database_that_cant_be_opened_is_one_line(
    command: list[str], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = f"sqlite:///{tmp_path / 'missing' / 'dir' / 'x.db'}"
    assert main([*command, "--url", url]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == "error: the database can't be used: unable to open database file\n"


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
    assert capsys.readouterr().out == "deleted 1 event older than 30d in 1 tenant\nno notices older than 90d\n"
    monkeypatch.setenv(ENV_URL, url)
    assert main(["events", "prune"]) == 0
    assert capsys.readouterr().out == "no events older than 30d\nno notices older than 90d\n"


def test_events_prune_takes_the_retention_from_the_flag_or_the_environment(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = upgraded(tmp_path, capsys)
    made_ago(url, timedelta(hours=3), "Team", "Lab")
    monkeypatch.setenv(ENV_RETENTION, "1d")
    assert main(["events", "prune", "--url", url]) == 0
    assert capsys.readouterr().out == "no events older than 1d\nno notices older than 90d\n"
    assert main(["events", "prune", "--url", url, "--retention", "7200s"]) == 0
    assert capsys.readouterr().out == "deleted 2 events older than 7200s in 1 tenant\nno notices older than 90d\n"


def test_events_prune_prunes_notices_too(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(ENV_RETENTION, raising=False)
    monkeypatch.delenv(ENV_NOTICE_RETENTION, raising=False)
    url = upgraded(tmp_path, capsys)
    database, now = Database(url), datetime.now(UTC)
    old_notice(database, "acme", timedelta(days=91), now)
    old_notice(database, "globex", timedelta(days=2), now)
    old_notice(database, "globex", timedelta(hours=3), now)
    database.engine.dispose()
    assert main(["events", "prune", "--url", url]) == 0
    assert capsys.readouterr().out == "no events older than 30d\ndeleted 1 notice older than 90d\n"
    monkeypatch.setenv(ENV_NOTICE_RETENTION, "1d")
    assert main(["events", "prune", "--url", url]) == 0
    assert capsys.readouterr().out == "no events older than 30d\ndeleted 1 notice older than 1d\n"
    assert main(["events", "prune", "--url", url, "--notice-retention", "2h"]) == 0
    assert capsys.readouterr().out == "no events older than 30d\ndeleted 1 notice older than 2h\n"
    with pytest.raises(SystemExit):
        main(["events", "prune", "--url", url, "--notice-retention", "30m"])  # at least an hour
    assert "--notice-retention" in capsys.readouterr().err


def test_events_prune_needs_an_upgraded_database(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    fresh = f"sqlite:///{tmp_path / 'fresh.db'}"
    assert main(["events", "prune", "--url", fresh]) == 1
    captured = capsys.readouterr()
    assert (captured.out, captured.err) == (
        "",
        NOT_UP_TO_DATE.format("open-scheduler: not migrated; ics: not migrated"),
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


WORKER_ENV = (
    ENV_URL,
    ENV_RETENTION,
    ENV_ALLOW_PRIVATE,
    ENV_WEBHOOK_TIMEOUT,
    ENV_SCHEDULES,
    ENV_LOCALE,
    *(f"OPEN_SCHEDULER_{name}" for name in FILE_NAMES),
    *(f"{ENV_SECRET_KEY}{suffix}" for suffix in ("", "_FILE", "_OLD", "_OLD_FILE")),
)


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
    assert (
        capsys.readouterr().out
        == f"worker started ({BUILT_IN}; events kept 30d; notices kept 90d; webhook timeout 15s)\nworker stopped\n"
    )
    worker_env.setenv(ENV_URL, url)
    worker_env.setenv(ENV_RETENTION, "7d")
    worker_env.setenv(ENV_ALLOW_PRIVATE, "TRUE")
    worker_env.setenv(ENV_WEBHOOK_TIMEOUT, "2.5")
    assert main(["worker"]) == 0
    assert capsys.readouterr().out == (
        f"worker started ({BUILT_IN}; events kept 7d; notices kept 90d; webhook timeout 2.5s; "
        "webhooks may reach private networks)\n"
        "worker stopped\n"
    )
    worker_env.setenv(ENV_ALLOW_PRIVATE, "off")
    worker_env.setenv(ENV_WEBHOOK_TIMEOUT, "1m")
    worker_env.setenv(ENV_SCHEDULES, "off")
    worker_env.setenv(ENV_LOCALE, "de")
    assert main(["worker"]) == 0
    assert "periodic schedules off" in capsys.readouterr().out
    settings = [
        (s.event_retention, s.webhooks_allow_private_networks, s.webhook_timeout, s.schedules_on, s.locale)
        for s in started
    ]
    assert settings == [
        (timedelta(days=30), False, timedelta(seconds=15), True, "en"),
        (timedelta(days=7), True, timedelta(seconds=2.5), True, "en"),
        (timedelta(days=7), False, timedelta(minutes=1), False, "de"),
    ]


def test_the_worker_keeps_files_where_the_engine_does(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], worker_env: pytest.MonkeyPatch
) -> None:
    """The same settings give the worker the same store, for `files.cleanup`."""
    url = upgraded(tmp_path, capsys)
    started: list[Scheduler] = []
    worker_env.setattr(Scheduler, "run_worker", lambda self, **options: started.append(self))  # pyright: ignore[reportUnknownLambdaType]
    worker_env.setenv("OPEN_SCHEDULER_FILES", "local")
    worker_env.setenv("OPEN_SCHEDULER_FILES_DIR", str(tmp_path / "files"))
    assert main(["worker", "--url", url]) == 0
    assert "files local" in capsys.readouterr().out
    assert isinstance(started[0].files, LocalFiles)
    assert started[0].files.directory == tmp_path / "files"
    worker_env.setenv("OPEN_SCHEDULER_FILES", "s3")
    with pytest.raises(SystemExit) as exit_:
        main(["worker", "--url", url])
    assert exit_.value.code == 2
    assert "OPEN_SCHEDULER_S3_BUCKET" in capsys.readouterr().err


def test_worker_needs_an_upgraded_database(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], worker_env: pytest.MonkeyPatch
) -> None:
    fresh = f"sqlite:///{tmp_path / 'fresh.db'}"
    assert main(["worker", "--url", fresh]) == 1
    captured = capsys.readouterr()
    assert (captured.out, captured.err) == (
        "",
        NOT_UP_TO_DATE.format("open-scheduler: not migrated; ics: not migrated"),
    )


@pytest.mark.parametrize(
    ("name", "value"),
    [
        (ENV_ALLOW_PRIVATE, "maybe"),
        (ENV_SCHEDULES, "sometimes"),
        (ENV_LOCALE, "english"),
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


KEY = "k" * 32  # the API's key, as text


def sealed_webhook(url: str, receiver: Receiver) -> WebhookSecretOut:
    """A webhook made through an API with the key, so its secret is sealed, and an event queued for it."""
    api = Scheduler(url, load_entry_points=False, webhooks_allow_private_networks=True)
    api.secrets = SecretBox(key_from_text(KEY))
    try:
        check_fingerprint(api.db, api.secrets)  # as `serve` does at its start
        with api.session("acme", User(id="setup")) as s:
            made = s.webhooks.create(WebhookIn(url=f"{receiver.url}/in", events=["workspace.*"]))
            workspace(s, "Lab")
    finally:
        api.db.engine.dispose()
    return made


@pytest.mark.parametrize("from_file", [False, True])
def test_a_worker_with_the_apis_key_delivers_to_a_webhook_whose_secret_is_sealed(
    from_file: bool, tmp_path: Path, capsys: pytest.CaptureFixture[str], worker_env: pytest.MonkeyPatch
) -> None:
    """The worker reads the key as `serve` does (OPEN_SCHEDULER_SECRET_KEY, or the file _FILE names), so a worker of
    its own opens the secrets the API sealed (M9 spec §2.5)."""
    url = upgraded(tmp_path, capsys)
    receiver = Receiver()
    try:
        made = sealed_webhook(url, receiver)
        if from_file:
            (tmp_path / "key").write_text(KEY + "\n")
            worker_env.setenv(f"{ENV_SECRET_KEY}_FILE", str(tmp_path / "key"))
        else:
            worker_env.setenv(ENV_SECRET_KEY, KEY)
        worker_env.setenv(ENV_ALLOW_PRIVATE, "true")
        ran: list[JobsRun] = []
        worker_env.setattr(Scheduler, "run_worker", lambda self, **options: ran.append(self.run_due_jobs()))  # pyright: ignore[reportUnknownLambdaType]
        assert main(["worker", "--url", url]) == 0
        assert ran == [JobsRun(done=1, retried=0, failed=0)]
        [got] = receiver.received
    finally:
        receiver.close()
    assert StandardWebhook(made.secret).verify(got.body, got.headers)["type"] == "workspace.created"
    assert "secret key set" in capsys.readouterr().out


def test_a_worker_without_the_key_of_a_database_with_sealed_secrets_says_so_at_start(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], worker_env: pytest.MonkeyPatch
) -> None:
    """Rather than start and fail every delivery to a sealed secret later, it names the key it lacks, and runs nothing;
    another key than the database's is refused as `serve` refuses it."""
    url = upgraded(tmp_path, capsys)
    receiver = Receiver()
    try:
        sealed_webhook(url, receiver)
        started: list[Scheduler] = []
        worker_env.setattr(Scheduler, "run_worker", lambda self, **options: started.append(self))  # pyright: ignore[reportUnknownLambdaType]
        assert main(["worker", "--url", url]) == 1
        captured = capsys.readouterr()
        assert captured.out == ""
        assert ENV_SECRET_KEY in captured.err and "sealed" in captured.err
        worker_env.setenv(ENV_SECRET_KEY, "z" * 32)
        assert main(["worker", "--url", url]) == 1
        assert "another secret key" in capsys.readouterr().err
        assert started == []
        assert receiver.received == []
    finally:
        receiver.close()


def test_a_worker_without_a_key_starts_where_nothing_is_sealed(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], worker_env: pytest.MonkeyPatch
) -> None:
    url = upgraded(tmp_path, capsys)
    started: list[Scheduler] = []
    worker_env.setattr(Scheduler, "run_worker", lambda self, **options: started.append(self))  # pyright: ignore[reportUnknownLambdaType]
    assert main(["worker", "--url", url]) == 0
    assert started[0].secrets is None


def test_the_old_key_needs_the_new_one(worker_env: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    worker_env.setenv(f"{ENV_SECRET_KEY}_OLD", KEY)
    with pytest.raises(SystemExit) as exit_:
        main(["worker", "--url", "sqlite://"])
    assert exit_.value.code == 2
    assert f"{ENV_SECRET_KEY}_OLD" in capsys.readouterr().err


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
    # Another process: the other distributions' plugins, which conftest hides here, are switched off there instead.
    others = {point.name for point in REAL_ENTRY_POINTS(group="open_scheduler.plugins")} - INSTALLED
    if others:
        environment[ENV_DISABLED_PLUGINS] = ",".join(sorted(others))
    process = subprocess.Popen(
        [sys.executable, "-m", "open_scheduler.cli", "worker"],
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        # Started with SIGINT ignored, as a shell's background job (`&`) is: SIGINT still stops it.
        preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_IGN),  # the child has no threads yet
    )
    try:
        out = lines_of(process.stdout)
        assert (
            out.get(timeout=30)
            == f"worker started ({BUILT_IN}; events kept 30d; notices kept 90d; webhook timeout 15s)\n"
        )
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


class StopsWhenItSays(io.StringIO):
    """Standard output where a stop arrives as `said` is written, before anything after it runs."""

    def __init__(self, said: str) -> None:
        super().__init__()
        self._said = said

    def write(self, text: str, /) -> int:
        written = super().write(text)
        if self._said in text:
            signal.raise_signal(signal.SIGINT)
        return written


@pytest.mark.parametrize("window", ["as it says it started", "before its loop"])
def test_a_stop_right_after_the_worker_started_is_graceful_too(
    window: str, worker_env: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A service manager may stop a worker that has only just started: it stops as it does later, without a traceback
    and with 0, though no loop runs yet to catch the interrupt."""
    url = upgraded(tmp_path, capsys)
    out = StopsWhenItSays("worker started" if window == "as it says it started" else "never said")
    worker_env.setattr(sys, "stdout", out)

    def stopped(self: Scheduler, **options: Any) -> bool:
        signal.raise_signal(signal.SIGTERM)
        return True

    if window == "before its loop":
        worker_env.setattr(Scheduler, "run_worker", stopped)
    # Were the command not to take SIGTERM, one test fails rather than the whole run ending.
    before = signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        code = main(["worker", "--url", url])
    except KeyboardInterrupt:  # it would end pytest itself
        pytest.fail("the interrupt escaped the worker command")
    finally:
        signal.signal(signal.SIGTERM, before)
    assert code == 0
    assert out.getvalue().endswith("worker stopped\n")


@pytest.mark.parametrize(
    ("change", "stop"),
    [(2, signal.SIGTERM), (4, signal.SIGTERM)],  # SIGTERM's handler set second (after SIGALRM's), given back fifth
    ids=["while it takes the signals", "while it gives them back"],
)
def test_a_stop_while_the_signals_handlers_change_is_graceful_too(
    change: int,
    stop: signal.Signals,
    worker_env: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    url = upgraded(tmp_path, capsys)
    worker_env.setattr(Scheduler, "run_worker", lambda self, **options: True)  # pyright: ignore[reportUnknownLambdaType]
    real, changes = signal.signal, 0

    def changed(which: signal.Signals, handler: Any) -> Any:
        nonlocal changes
        before = real(which, handler)
        changes += 1
        if changes == change:
            signal.raise_signal(stop)
        return before

    # Were the command not to take SIGTERM first, this test fails rather than the whole run ending.
    before = real(signal.SIGTERM, signal.default_int_handler)
    worker_env.setattr(signal, "signal", changed)
    try:
        code = main(["worker", "--url", url])
    except KeyboardInterrupt:  # it would end pytest itself
        pytest.fail("the interrupt escaped the worker command")
    finally:
        real(signal.SIGTERM, before)
    assert code == 0 and changes >= change


@pytest.mark.usefixtures("stops_fail_one_test")
@pytest.mark.skipif(sys.platform == "win32", reason="no signal can be sent to one thread there")
def test_a_worker_stopped_twice_says_in_its_exit_code_that_a_job_still_ran(
    worker_env: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level("INFO")
    url = upgraded(tmp_path, capsys)
    db = Database(url)
    with db.session("acme") as s:
        s.add(Job(tenant_id="acme", kind="files.cleanup", payload={}, run_at=datetime(2026, 1, 1, tzinfo=UTC)))
        s.commit()
    db.engine.dispose()
    runs, release, main_thread = threading.Event(), threading.Event(), threading.get_ident()

    def held(*_: object) -> None:
        runs.set()
        release.wait(30)

    def stop_twice() -> None:
        assert runs.wait(20)
        signal.pthread_kill(main_thread, signal.SIGTERM)
        deadline = time.monotonic() + 20
        while "waits for the jobs it runs" not in caplog.text and time.monotonic() < deadline:
            time.sleep(0.01)
        signal.pthread_kill(main_thread, signal.SIGTERM)

    worker_env.setattr("open_scheduler.service.jobs.run", held)
    threading.Thread(target=stop_twice, daemon=True).start()
    try:
        assert main(["worker", "--url", url]) == 1
    except KeyboardInterrupt:  # it would end pytest itself
        pytest.fail("the stop escaped the worker command")
    finally:
        release.set()
    assert capsys.readouterr().out.endswith("worker stopped\n")
    assert "1 of its jobs still ran: files.cleanup" in caplog.text


# --- plugins (M4 spec §2.3, §6) -----------------------------------------------------------------------------------


def tables(url: str) -> set[str]:
    engine = create_engine(url)
    try:
        return set(inspect(engine).get_table_names())
    finally:
        engine.dispose()


def test_db_upgrade_migrates_the_plugins_it_loads_and_reports_each_history(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    assert main(["db", "upgrade", "--url", url, "--plugin", NOTES_PLUGIN]) == 0
    assert capsys.readouterr().out == f"database is up to date (open-scheduler {CORE_HEAD}, {HISTORIES}, notes 0001)\n"
    assert tables(url) >= NOTES_TABLES


def test_db_upgrade_takes_the_plugins_from_the_environment_less_those_switched_off(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    monkeypatch.setenv(ENV_PLUGINS, f" {NOTES_PLUGIN} ,")  # comma-separated: spaces and empty items don't count
    assert main(["db", "upgrade", "--url", url, "--disable", "notes"]) == 0
    assert capsys.readouterr().out == f"database is up to date (open-scheduler {CORE_HEAD}, {HISTORIES})\n"
    monkeypatch.setenv(ENV_DISABLED_PLUGINS, "other, notes")
    assert main(["db", "upgrade", "--url", url]) == 0
    assert capsys.readouterr().out == f"database is up to date (open-scheduler {CORE_HEAD}, {HISTORIES})\n"
    assert not tables(url) & NOTES_TABLES
    assert main(["db", "upgrade", "--url", url, "--disable", "other"]) == 0  # the flag, not the variable
    assert capsys.readouterr().out == f"database is up to date (open-scheduler {CORE_HEAD}, {HISTORIES}, notes 0001)\n"
    assert tables(url) >= NOTES_TABLES


def test_db_downgrade_takes_a_plugins_history_back_and_base_drops_its_tables(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    assert main(["db", "upgrade", "--url", url, "--plugin", NOTES_PLUGIN]) == 0
    capsys.readouterr()
    assert main(["db", "downgrade", "--url", url, "--plugin", NOTES_PLUGIN, "--plugin", "notes", "base"]) == 0
    assert capsys.readouterr().out == "downgraded notes to base: its tables are dropped\n"
    assert not tables(url) & NOTES_TABLES
    assert {"os_workspace", "os_booking", "os_alembic_version"} <= tables(url)  # the core's stay
    monkeypatch.setenv(ENV_PLUGINS, NOTES_PLUGIN)  # loaded through the variable, named by the flag
    assert main(["db", "upgrade", "--url", url]) == 0
    capsys.readouterr()
    assert main(["db", "downgrade", "--url", url, "--plugin", "notes", "0007"]) == 1
    captured = capsys.readouterr()
    assert captured.out == "" and captured.err.startswith("error: ") and "0007" in captured.err
    assert tables(url) >= NOTES_TABLES
    assert main(["db", "downgrade", "--url", url, "--plugin", "notes", "base"]) == 0
    assert not tables(url) & NOTES_TABLES


def test_a_command_names_each_history_that_isnt_up_to_date(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    engine = create_engine(url)
    try:
        to_revision(engine, "0008")
    finally:
        engine.dispose()
    prune = ["events", "prune", "--url", url, "--plugin", NOTES_PLUGIN]
    assert main(prune) == 1
    captured = capsys.readouterr()
    behind = f"open-scheduler: at 0008, not {CORE_HEAD}; ics: not migrated; notes: not migrated"
    assert (captured.out, captured.err) == ("", NOT_UP_TO_DATE.format(behind))
    assert main(["db", "upgrade", "--url", url]) == 0  # without notes
    capsys.readouterr()
    assert main(prune) == 1
    assert capsys.readouterr().err == NOT_UP_TO_DATE.format("notes: not migrated")
    assert main(["events", "prune", "--url", url]) == 0  # the plugins it was upgraded with


def test_roles_bootstrap_gives_the_owner_the_permissions_of_the_plugins_it_loads(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    assert main(["db", "upgrade", "--url", url, "--plugin", NOTES_PLUGIN]) == 0
    bootstrap = ["roles", "bootstrap", "--url", url, "--tenant"]
    assert main([*bootstrap, "acme", "--user", "alice", "--plugin", NOTES_PLUGIN]) == 0
    assert main([*bootstrap, "old", "--user", "olga"]) == 0  # as before notes was installed
    capsys.readouterr()
    old = [*bootstrap, "old", "--user", "olga", "--plugin", NOTES_PLUGIN]
    assert main(old) == 0
    assert capsys.readouterr().out == (
        "olga already was owner of tenant old\n"
        "note: the owner role lacks notes.add in tenant old; "
        "run again with --reset-owner-role to give it every permission\n"
    )
    assert main([*old, "--reset-owner-role"]) == 0
    assert capsys.readouterr().out == (
        "gave the owner role notes.add in tenant old\nolga already was owner of tenant old\n"
    )
    scheduler = Scheduler(url, plugins=[NOTES], load_entry_points=False)
    try:
        for tenant in ("acme", "old"):
            with scheduler.session(tenant, User(id="check")) as s:
                assert s.roles.list(preset="owner").items[0].permissions == [*PERMISSIONS, "notes.add"]
    finally:
        scheduler.db.engine.dispose()


def test_worker_runs_the_jobs_of_the_plugins_it_loads(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], worker_env: pytest.MonkeyPatch
) -> None:
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    assert main(["db", "upgrade", "--url", url, "--plugin", NOTES_PLUGIN]) == 0
    setup = Scheduler(url, plugins=[NOTES], load_entry_points=False)
    try:
        with setup.session("acme", User(id="setup")) as session:
            lab = workspace(session, "Lab")
            microscope = resource(session, "Microscope", type_=resource_type(session, "Device"))
            place(session, lab, microscope)
            booked = book(session, booking_type(session, lab, "Session"), at(9), at(10), microscope)
            with session.write() as s:
                queue_job(s, "notes.remind", {"booking_id": str(booked.id)})
    finally:
        setup.db.engine.dispose()
    capsys.readouterr()
    ran: list[JobsRun] = []
    worker_env.setattr(Scheduler, "run_worker", lambda self, **options: ran.append(self.run_due_jobs()))  # pyright: ignore[reportUnknownLambdaType]
    assert main(["worker", "--url", url]) == 0  # without notes: its job waits for a worker that runs it
    assert main(["worker", "--url", url, "--plugin", NOTES_PLUGIN]) == 0
    assert ran == [JobsRun(done=0, retried=0, failed=0), JobsRun(done=1, retried=0, failed=0)]
    with_notes = ", ".join(sorted({"csv", "ics", "notes", "notices"} | INSTALLED))
    assert capsys.readouterr().out == (
        f"worker started ({BUILT_IN}; events kept 30d; notices kept 90d; webhook timeout 15s)\nworker stopped\n"
        f"worker started (plugins {with_notes}; events kept 30d; notices kept 90d; webhook timeout 15s)\n"
        "worker stopped\n"
    )
    db = Database(url)
    try:
        with db.session("acme") as s:
            [note] = s.scalars(select(Note))
    finally:
        db.engine.dispose()
    assert (note.booking_id, note.author, note.text) == (booked.id, "plugin:notes", "reminder")


def test_a_plugin_module_of_the_current_directory_loads(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """As with `python -m`, though the installed `open-scheduler` script doesn't put the directory on the path."""
    (tmp_path / "local_plugins.py").write_text("from tests.plugins.notes import NOTES as plugin\n")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(sys, "path", [entry for entry in sys.path if entry not in ("", ".", str(tmp_path))])
    url = f"sqlite:///{tmp_path / 'scheduler.db'}"
    try:
        assert main(["db", "upgrade", "--url", url, "--plugin", "local_plugins:plugin"]) == 0
    finally:
        sys.modules.pop("local_plugins", None)
    assert capsys.readouterr().out == f"database is up to date (open-scheduler {CORE_HEAD}, {HISTORIES}, notes 0001)\n"
    assert sys.path[-1] == os.getcwd()  # after the installed packages: a file here can't take an installed one's place


@pytest.mark.parametrize(
    ("args", "variable", "complaint"),
    [
        (["events", "prune", "--plugin", "tests.plugins.notes"], None, "MODULE:ATTRIBUTE"),
        (["events", "prune", "--plugin", ":NOTES"], None, "MODULE:ATTRIBUTE"),
        (
            ["roles", "bootstrap", "--tenant", "a", "--user", "b", "--plugin", "no_such_module:it"],
            None,
            "--plugin: can't load 'no_such_module:it'",
        ),
        (["worker", "--plugin", "tests.plugins.notes:MISSING"], None, "can't load 'tests.plugins.notes:MISSING'"),
        (["db", "upgrade"], "tests.plugins.notes:MISSING", f"{ENV_PLUGINS}: can't load"),
        (["db", "downgrade", "--plugin", NOTES_PLUGIN, "base"], None, "exactly one --plugin NAME"),
        (["db", "downgrade", "--plugin", "notes", "--plugin", "other", "base"], None, "exactly one --plugin NAME"),
        (["db", "downgrade", "--plugin", "open-scheduler", "base"], None, "the core's"),
        (["db", "downgrade", "--plugin", NOTES_PLUGIN, "--plugin", "ghost", "base"], None, "--plugin ghost"),
        (["db", "downgrade", "--plugin", "notes", "base"], None, "--plugin notes"),  # notes isn't loaded
        (["db", "downgrade", "--plugin", "notes"], None, "REVISION"),
    ],
)
def test_plugin_usage_errors(
    args: list[str],
    variable: str | None,
    complaint: str,
    worker_env: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    if variable is not None:
        worker_env.setenv(ENV_PLUGINS, variable)
    with pytest.raises(SystemExit) as exit_:
        main([*args, "--url", "sqlite://"])
    assert exit_.value.code == 2
    assert complaint in capsys.readouterr().err


@pytest.mark.parametrize(
    "command",
    [
        ["db", "upgrade"],
        ["db", "downgrade", "--plugin", "notes", "base"],
        ["roles", "bootstrap", "--tenant", "acme", "--user", "alice"],
        ["events", "prune"],
        ["worker"],
    ],
    ids=lambda command: " ".join(command[:2]),
)
def test_a_plugin_that_cant_run_stops_the_command(
    command: list[str], tmp_path: Path, capsys: pytest.CaptureFixture[str], worker_env: pytest.MonkeyPatch
) -> None:
    url = upgraded(tmp_path, capsys)
    assert main([*command, "--url", url, "--plugin", NOTES_PLUGIN, "--plugin", NOTES_PLUGIN]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.startswith("error: two plugins are named 'notes'")


# --- M6 part B: the database each command opens ---------------------------------------------------------------------


def test_every_command_opens_the_database_with_sqlites_foreign_keys_on(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """A Database made from the URL turns SQLite's foreign keys on, which back the tenant guard; an engine passed in is
    left as it is."""
    url = upgraded(tmp_path, capsys)
    seen: list[int] = []

    class Recording(Scheduler):
        def __init__(self, db: Any, **options: Any) -> None:
            super().__init__(db, **options)
            with self.db.engine.connect() as connection:
                seen.append(connection.exec_driver_sql("PRAGMA foreign_keys").scalar_one())

    monkeypatch.setattr("open_scheduler.service.Scheduler", Recording)
    monkeypatch.setattr(Scheduler, "run_worker", lambda self, **options: None)  # pyright: ignore[reportUnknownLambdaType]
    for name in WORKER_ENV:
        monkeypatch.delenv(name, raising=False)
    assert main(["roles", "bootstrap", "--url", url, "--tenant", "acme", "--user", "alice"]) == 0
    assert main(["events", "prune", "--url", url]) == 0
    assert main(["worker", "--url", url]) == 0
    assert seen == [1, 1, 1]


def test_the_database_url_may_come_from_a_file(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = f"sqlite:///{tmp_path / 'from-file.db'}"
    given = tmp_path / "url"
    given.write_text(url + "\n", encoding="utf-8")
    monkeypatch.delenv(ENV_URL, raising=False)
    monkeypatch.setenv(f"{ENV_URL}_FILE", str(given))
    assert main(["db", "upgrade"]) == 0
    assert "database is up to date" in capsys.readouterr().out
    monkeypatch.setenv(ENV_URL, url)  # both: an error naming the variable
    with pytest.raises(SystemExit):
        main(["db", "upgrade"])
    assert f"{ENV_URL}: give {ENV_URL} or {ENV_URL}_FILE, not both" in capsys.readouterr().err


# --- serve (M6 part B; its runs are in tests/server/test_serve.py) ---------------------------------------


def test_the_help_lists_serve_and_its_options(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit):
        main(["--help"])
    assert "serve" in capsys.readouterr().out
    with pytest.raises(SystemExit) as exit_:
        main(["serve", "--help"])
    assert exit_.value.code == 0
    out = capsys.readouterr().out
    for option in ("--host", "--port", "--check", "--plugin", "--disable", "OPEN_SCHEDULER_"):
        assert option in out, option


def test_serve_names_a_plugin_option_that_wont_load_as_the_option(
    worker_env: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    for name, value in {
        ENV_URL: f"sqlite:///{tmp_path / 'engine.db'}",
        "OPEN_SCHEDULER_JWT_ISSUER": "https://login.example.com",
        "OPEN_SCHEDULER_JWT_AUDIENCE": "open-scheduler",
        "OPEN_SCHEDULER_JWT_SECRET": "s" * 32,
    }.items():
        worker_env.setenv(name, value)
    assert main(["serve", "--check", "--plugin", "nowhere_at_all:plugin"]) == 1
    err = capsys.readouterr().err
    assert "error: --plugin: can't load 'nowhere_at_all:plugin'" in err, err
