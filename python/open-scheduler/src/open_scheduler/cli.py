"""The `open-scheduler` command.

    open-scheduler db upgrade --url postgresql+psycopg://user:pass@host/db   # apply all migrations
    open-scheduler roles bootstrap --tenant acme --user alice                # make alice owner of tenant acme
    open-scheduler roles bootstrap --tenant acme --user alice --reset-owner-role   # and reset the owner role
    open-scheduler openapi > openapi.json                                     # print the OpenAPI document

`--url` falls back to the OPEN_SCHEDULER_DATABASE_URL environment variable, so the URL (and its password) need not
appear in the shell history or the process list.
"""

import argparse
import os
import sys
from collections.abc import Callable, Sequence

from alembic.runtime.migration import MigrationContext
from sqlalchemy import Engine, create_engine

from . import __version__

__all__ = ["ENV_URL", "main"]

ENV_URL = "OPEN_SCHEDULER_DATABASE_URL"


def _sized(what: str, most: int) -> Callable[[str], str]:
    def check(value: str) -> str:
        if not 1 <= len(value) <= most:
            raise argparse.ArgumentTypeError(f"{what} must be 1 to {most} characters")
        return value

    return check


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="open-scheduler", description="Open Scheduler command-line tools.")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")
    url_help = f"SQLAlchemy database URL (default: ${ENV_URL})"

    db = commands.add_parser("db", help="database commands")
    db_commands = db.add_subparsers(dest="db_command", required=True, metavar="COMMAND")
    upgrade = db_commands.add_parser("upgrade", help="apply all migrations (safe to run again)")
    upgrade.add_argument("--url", help=url_help)

    roles = commands.add_parser("roles", help="role commands")
    role_commands = roles.add_subparsers(dest="roles_command", required=True, metavar="COMMAND")
    bootstrap = role_commands.add_parser(
        "bootstrap",
        help="make a user owner of a tenant, creating the preset roles it lacks (safe to run again)",
        description="Makes a user owner of a tenant, tenant-wide, without asking the host: how the first owner comes "
        "in, and the way back in when none is left. Creates the preset roles the tenant lacks, and gives the owner "
        "role back tenant.admin if it lost it.",
    )
    bootstrap.add_argument("--url", help=url_help)
    bootstrap.add_argument("--tenant", required=True, type=_sized("a tenant id", 64), help="the tenant's id")
    bootstrap.add_argument(
        "--user", required=True, type=_sized("a user id", 255), help="the user's id, as the host's hook gives it"
    )
    bootstrap.add_argument(
        "--reset-owner-role",
        action="store_true",
        help="also give the owner role back every permission someone took off it",
    )

    commands.add_parser("openapi", help="print the OpenAPI document as JSON")
    return parser


def _revision(engine: Engine) -> str | None:
    from .storage.migrate import VERSION_TABLE

    with engine.connect() as connection:
        context = MigrationContext.configure(connection, opts={"version_table": VERSION_TABLE})
        return context.get_current_revision()


def _upgrade(url: str) -> str:
    from .storage import migrate

    engine = create_engine(url)
    try:
        migrate(engine)
        return _revision(engine) or "none"
    finally:
        engine.dispose()


def _listed(names: Sequence[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def _bootstrap(url: str, tenant: str, user: str, reset_role: bool) -> int:
    from alembic.script import ScriptDirectory

    from .errors import SchedulerError
    from .service import Scheduler
    from .storage.migrate import alembic_config

    engine = create_engine(url)
    try:
        if _revision(engine) != ScriptDirectory.from_config(alembic_config()).get_current_head():
            print("error: the database isn't up to date: run `open-scheduler db upgrade` first", file=sys.stderr)
            return 1
        try:
            done = Scheduler(engine, load_entry_points=False).bootstrap_owner(tenant, user, reset_role=reset_role)
        except SchedulerError as error:
            taken = error.params.get("name") if error.code == "role.name_taken" else None
            reason = f"another role is already named “{taken}”: rename it first" if taken else str(error)
            print(f"error: {reason}", file=sys.stderr)
            return 1
    finally:
        engine.dispose()
    if done.presets_created:
        print(f"created the preset roles {_listed(done.presets_created)} in tenant {tenant}")
    if done.restored:
        print(f"gave the owner role back {_listed(done.restored)} in tenant {tenant}")
    print(
        f"{user} is now owner of tenant {tenant}" if done.assigned else f"{user} already was owner of tenant {tenant}"
    )
    if done.missing:
        print(
            f"note: the owner role lacks {_listed(done.missing)} in tenant {tenant}; "
            "run again with --reset-owner-role to give it every permission"
        )
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    if args.command == "openapi":
        from .api import render_openapi

        sys.stdout.write(render_openapi())
        return 0
    command = "db upgrade" if args.command == "db" else "roles bootstrap"
    url: str | None = args.url or os.environ.get(ENV_URL)
    if not url:
        parser.error(f"{command} needs --url or the {ENV_URL} environment variable")
    if args.command == "roles":
        return _bootstrap(url, args.tenant, args.user, args.reset_owner_role)
    print(f"database is up to date (revision {_upgrade(url)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
