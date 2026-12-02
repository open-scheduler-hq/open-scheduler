"""The `open-scheduler` command.

    open-scheduler db upgrade --url postgresql+psycopg://user:pass@host/db   # apply all migrations
    open-scheduler openapi > openapi.json                                     # print the OpenAPI document

`--url` falls back to the OPEN_SCHEDULER_DATABASE_URL environment variable, so the URL (and its password) need not
appear in the shell history or the process list.
"""

import argparse
import os
import sys
from collections.abc import Sequence

from alembic.runtime.migration import MigrationContext
from sqlalchemy import create_engine

from . import __version__

__all__ = ["ENV_URL", "main"]

ENV_URL = "OPEN_SCHEDULER_DATABASE_URL"


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="open-scheduler", description="Open Scheduler command-line tools.")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")

    db = commands.add_parser("db", help="database commands")
    db_commands = db.add_subparsers(dest="db_command", required=True, metavar="COMMAND")
    upgrade = db_commands.add_parser("upgrade", help="apply all migrations (safe to run again)")
    upgrade.add_argument("--url", help=f"SQLAlchemy database URL (default: ${ENV_URL})")

    commands.add_parser("openapi", help="print the OpenAPI document as JSON")
    return parser


def _upgrade(url: str) -> str:
    from .storage import migrate
    from .storage.migrate import VERSION_TABLE

    engine = create_engine(url)
    try:
        migrate(engine)
        with engine.connect() as connection:
            context = MigrationContext.configure(connection, opts={"version_table": VERSION_TABLE})
            return context.get_current_revision() or "none"
    finally:
        engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    if args.command == "openapi":
        from .api import render_openapi

        sys.stdout.write(render_openapi())
        return 0
    url: str | None = args.url or os.environ.get(ENV_URL)
    if not url:
        parser.error(f"db upgrade needs --url or the {ENV_URL} environment variable")
    print(f"database is up to date (revision {_upgrade(url)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
