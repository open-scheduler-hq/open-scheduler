"""The example's commands (part C plan, decisions 7 and 8), as `uv run flask --app scheduler_app <command>`:
`init-db` makes the tables, `seed` two users and a workspace, `set-password` a user's new password."""

import json
import secrets
from collections.abc import Mapping
from pathlib import Path
from typing import Final, cast

import click
from flask import Flask, current_app
from flask.cli import with_appcontext
from open_scheduler.hooks import User
from open_scheduler.schemas import TemplateApplyIn
from open_scheduler.service import Scheduler
from open_scheduler.storage import migrate
from sqlalchemy import Engine, select
from sqlalchemy.exc import OperationalError

from scheduler_app.hooks import TENANT_ID
from scheduler_app.users import USERS, add_user, create_tables, set_password

__all__ = ["DATABASE_URL", "register_commands"]

DATABASE_URL: Final = "OPEN_SCHEDULER_DATABASE_URL"  # the config key that holds the database's URL
ROOMS: Final = Path(__file__).resolve().parent / "rooms.json"
PEOPLE: Final = (("alice", "Alice Admin", True), ("bob", "Bob Member", False))
INIT_DB: Final = "uv run flask --app scheduler_app init-db"


def register_commands(app: Flask) -> None:
    app.cli.add_command(init_db)
    app.cli.add_command(seed)
    app.cli.add_command(set_password_command)


def _database_url() -> str:
    url = cast(Mapping[str, object], current_app.config)[DATABASE_URL]
    assert isinstance(url, str)
    return url


def _engine() -> Engine:
    engine = current_app.extensions["example_users"]
    assert isinstance(engine, Engine)
    return engine


@click.command("init-db")
@with_appcontext
def init_db() -> None:
    """Make Open Scheduler's tables and the users table, or bring them up to date."""
    engine = _engine()
    migrate(engine)  # Open Scheduler's tables, with their own migration history
    create_tables(engine)  # the example's own `users` table
    click.echo(f"the tables are ready in {_database_url()}")


@click.command("seed")
@with_appcontext
@click.option("--password", help="Both users' password, to try the example out (default: a random one each, printed).")
def seed(password: str | None) -> None:
    """Make Alice (an admin) and Bob, and a workspace of meeting rooms, unless they exist."""
    engine = _engine()
    url = _database_url()
    try:
        for username, full_name, admin in PEOPLE:
            if _exists(engine, username):
                click.echo(f"{username} exists already: unchanged")
                continue
            secret = password or secrets.token_urlsafe(12)
            add_user(engine, username, full_name, secret, admin=admin)
            role = "admin" if admin else "user"
            click.echo(f"made the {role} {username}" + ("" if password else f" with the password {secret}"))
        # No hooks: every operation is allowed, as for a script of the host's own. Alice is who did it.
        scheduler = Scheduler(url)
        try:
            with scheduler.session(tenant_id=TENANT_ID, user=User(id="alice", display_name="Alice Admin")) as s:
                if s.workspaces.list(limit=1).items:
                    click.echo("a workspace exists already: unchanged")
                    return
                made = s.templates.apply(TemplateApplyIn(template=json.loads(ROOMS.read_text("utf-8"))))
                click.echo(f'made the workspace "{made.workspace.name}"')
        finally:
            scheduler.db.engine.dispose()
    except OperationalError as error:
        raise click.ClickException(f"the tables aren't there ({error.orig}): run `{INIT_DB}` first") from error


@click.command("set-password")
@with_appcontext
@click.argument("username")
@click.password_option("--password", prompt="New password", help="The new password (asked twice when not given).")
def set_password_command(username: str, password: str) -> None:
    """Give USERNAME a new password. It signs their sessions out."""
    if not set_password(_engine(), username, password):
        raise click.ClickException(f"there is no user {username}")
    click.echo(f"{username} has a new password")


def _exists(engine: Engine, username: str) -> bool:
    """Whether `username` is in the users table, active or not."""
    with engine.connect() as connection:
        return connection.execute(select(USERS.c.username).where(USERS.c.username == username)).first() is not None
