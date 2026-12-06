"""The example's commands (part C plan, decisions 7 and 8): `init-db`, `seed` and `set-password`, through Flask's CLI
runner as `uv run flask --app scheduler_app ...` runs them."""

from pathlib import Path

import pytest
from click.testing import Result
from flask import Flask
from flask.testing import FlaskClient
from open_scheduler.hooks import User
from open_scheduler.service import Scheduler
from sqlalchemy import Engine, create_engine, inspect, select

from scheduler_app import create_app
from scheduler_app.hooks import TENANT_ID
from scheduler_app.users import USERS, check_password
from tests.conftest import SECRET_KEY
from tests.support import sign_in


@pytest.fixture
def fresh(tmp_path: Path, elements_dir: Path) -> Flask:
    """The app on an empty SQLite file: no tables yet."""
    return create_app(
        f"sqlite:///{tmp_path / 'fresh.db'}", secret_key=SECRET_KEY, elements_dir=elements_dir, run_jobs=False
    )


def run(app: Flask, *args: str, input: str | None = None) -> Result:
    return app.test_cli_runner().invoke(args=list(args), input=input)


def tables(app: Flask) -> set[str]:
    engine = create_engine(app.config["OPEN_SCHEDULER_DATABASE_URL"])
    try:
        return set(inspect(engine).get_table_names())
    finally:
        engine.dispose()


def admins(engine: Engine) -> dict[str, bool]:
    with engine.connect() as connection:
        return {row.username: row.is_admin for row in connection.execute(select(USERS.c.username, USERS.c.is_admin))}


def workspaces(app: Flask) -> list[str]:
    scheduler = Scheduler(app.config["OPEN_SCHEDULER_DATABASE_URL"])
    try:
        with scheduler.session(tenant_id=TENANT_ID, user=User(id="alice")) as s:
            return [workspace.name for workspace in s.workspaces.list().items]
    finally:
        scheduler.db.engine.dispose()


def test_init_db_makes_the_tables_and_twice_is_fine(fresh: Flask) -> None:
    first = run(fresh, "init-db")
    assert first.exit_code == 0, first.output
    assert {"users", "os_workspace", "os_alembic_version"} <= tables(fresh)
    again = run(fresh, "init-db")
    assert again.exit_code == 0, again.output


def test_seed_makes_two_users_and_a_workspace_and_prints_the_passwords(fresh: Flask) -> None:
    run(fresh, "init-db")
    said = run(fresh, "seed")
    assert said.exit_code == 0, said.output
    engine = fresh.extensions["example_users"]
    for username in ("alice", "bob"):
        line = next(line for line in said.output.splitlines() if f" {username} with the password " in line)
        assert check_password(engine, username, line.rsplit(" ", 1)[1]) is not None
    assert "made the admin alice" in said.output
    assert "made the user bob" in said.output
    assert admins(engine) == {"alice": True, "bob": False}  # Alice is the tenant's owner, Bob a member
    assert 'made the workspace "Meeting rooms"' in said.output
    assert workspaces(fresh) == ["Meeting rooms"]


def test_seed_with_a_password_gives_both_users_that_one_and_prints_none(fresh: Flask) -> None:
    run(fresh, "init-db")
    said = run(fresh, "seed", "--password", "try-it-out-123")
    assert said.exit_code == 0, said.output
    assert "try-it-out-123" not in said.output
    engine = fresh.extensions["example_users"]
    assert check_password(engine, "alice", "try-it-out-123") is not None
    assert check_password(engine, "bob", "try-it-out-123") is not None


def test_seed_twice_changes_nothing_and_says_so(fresh: Flask) -> None:
    run(fresh, "init-db")
    run(fresh, "seed", "--password", "try-it-out-123")
    again = run(fresh, "seed", "--password", "another-one-456")
    assert again.exit_code == 0, again.output
    assert "alice exists already: unchanged" in again.output
    assert "bob exists already: unchanged" in again.output
    assert "a workspace exists already: unchanged" in again.output
    assert check_password(fresh.extensions["example_users"], "bob", "try-it-out-123") is not None
    assert workspaces(fresh) == ["Meeting rooms"]


def test_seed_before_init_db_says_what_to_run(fresh: Flask) -> None:
    said = run(fresh, "seed")
    assert said.exit_code != 0
    assert "flask --app scheduler_app init-db" in said.output


def test_set_password_changes_it_and_signs_the_user_s_sessions_out(app: Flask, client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    said = run(app, "set-password", "bob", input="a-new-password\na-new-password\n")
    assert said.exit_code == 0, said.output
    engine = app.extensions["example_users"]
    assert check_password(engine, "bob", "a-new-password") is not None
    assert check_password(engine, "bob", "bob-password") is None
    assert client.get("/scheduler/v1/me").status_code == 401


def test_set_password_asks_twice_and_refuses_a_mismatch(app: Flask) -> None:
    said = run(app, "set-password", "bob", input="one-password\nanother-one\none-password\none-password\n")
    assert said.exit_code == 0, said.output
    assert check_password(app.extensions["example_users"], "bob", "one-password") is not None


def test_set_password_of_nobody_fails(app: Flask) -> None:
    said = run(app, "set-password", "nobody", input="a-password\na-password\n")
    assert said.exit_code != 0
    assert "no user nobody" in said.output
