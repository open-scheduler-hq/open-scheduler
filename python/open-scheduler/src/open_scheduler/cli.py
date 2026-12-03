"""The `open-scheduler` command.

    open-scheduler db upgrade --url postgresql+psycopg://user:pass@host/db   # apply all migrations
    open-scheduler roles bootstrap --tenant acme --user alice                # make alice owner of tenant acme
    open-scheduler roles bootstrap --tenant acme --user alice --reset-owner-role   # and reset the owner role
    open-scheduler events prune --retention 30d                               # delete events older than 30 days
    open-scheduler worker                                                     # run the jobs until stopped
    open-scheduler openapi > openapi.json                                     # print the OpenAPI document

`--url` falls back to the OPEN_SCHEDULER_DATABASE_URL environment variable, so the URL (and its password) need not
appear in the shell history or the process list; `--retention` to OPEN_SCHEDULER_EVENT_RETENTION, then 30d. The
worker reads its settings from the environment: OPEN_SCHEDULER_EVENT_RETENTION, OPEN_SCHEDULER_WEBHOOK_TIMEOUT and
OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS (M3 spec §7.7).
"""

import argparse
import logging
import math
import os
import re
import signal
import sys
import threading
from collections.abc import Callable, Sequence
from datetime import timedelta
from typing import NamedTuple, TypeVar

from alembic.runtime.migration import MigrationContext
from sqlalchemy import Engine, create_engine

from . import __version__

__all__ = ["ENV_ALLOW_PRIVATE", "ENV_RETENTION", "ENV_URL", "ENV_WEBHOOK_TIMEOUT", "main"]

ENV_URL = "OPEN_SCHEDULER_DATABASE_URL"
ENV_RETENTION = "OPEN_SCHEDULER_EVENT_RETENTION"
ENV_WEBHOOK_TIMEOUT = "OPEN_SCHEDULER_WEBHOOK_TIMEOUT"
ENV_ALLOW_PRIVATE = "OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS"
_DEFAULT_RETENTION = "30d"
_DEFAULT_WEBHOOK_TIMEOUT = "15"
_UNITS = {"s": "seconds", "m": "minutes", "h": "hours", "d": "days"}
_COMMANDS = {"db": "db upgrade", "roles": "roles bootstrap", "events": "events prune", "worker": "worker"}
T = TypeVar("T")
_TRUE = {"1", "true", "yes", "on"}
_FALSE = {"0", "false", "no", "off"}


def _sized(what: str, most: int) -> Callable[[str], str]:
    def check(value: str) -> str:
        if not 1 <= len(value) <= most:
            raise argparse.ArgumentTypeError(f"{what} must be 1 to {most} characters")
        return value

    return check


class _Retention(NamedTuple):
    text: str  # as written, for the report
    delta: timedelta


def _retention(value: str) -> _Retention:
    """`<n>s`, `<n>m`, `<n>h` or `<n>d`, at least an hour (M3 spec §5.4)."""
    found = re.fullmatch(r"([0-9]{1,15})([smhd])", value)
    if found is None:
        raise argparse.ArgumentTypeError(f"invalid retention {value!r}: write <n>s, <n>m, <n>h or <n>d, e.g. 30d")
    try:
        delta = timedelta(**{_UNITS[found[2]]: int(found[1])})
    except OverflowError:
        raise argparse.ArgumentTypeError(f"the retention {value!r} is too long") from None
    if delta < timedelta(hours=1):
        raise argparse.ArgumentTypeError(f"the retention must be at least 1h, not {value!r}")
    return _Retention(value, delta)


def _flag(value: str) -> bool:
    """`true` or `false`, also as 1/0, yes/no, on/off, in any case."""
    if value.lower() in _TRUE:
        return True
    if value.lower() in _FALSE:
        return False
    raise argparse.ArgumentTypeError(f"write true or false, not {value!r}")


class _Timeout(NamedTuple):
    text: str  # in seconds, for the report
    delta: timedelta


def _webhook_timeout(value: str) -> _Timeout:
    """Seconds, as `<n>`, `<n>s` or `<n>m`, more than 0 and at most a minute (M3 spec §7.5)."""
    found = re.fullmatch(r"([0-9]{1,9}(?:\.[0-9]{1,6})?)([sm]?)", value)
    if found is None:
        raise argparse.ArgumentTypeError(f"invalid timeout {value!r}: write seconds, e.g. 15, or <n>s or <n>m")
    seconds = float(found[1]) * (60 if found[2] == "m" else 1)
    if not (math.isfinite(seconds) and 0 < seconds <= 60):
        raise argparse.ArgumentTypeError(f"the timeout must be more than 0 and at most a minute, not {value!r}")
    return _Timeout(f"{seconds:g}s", timedelta(seconds=seconds))


def _from_environment(parser: argparse.ArgumentParser, name: str, default: str, read: Callable[[str], T]) -> T:
    """The setting in the environment variable `name`, or `default`; a usage error naming the variable if invalid."""
    try:
        return read(os.environ.get(name) or default)
    except argparse.ArgumentTypeError as error:
        parser.error(f"{name}: {error}")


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

    events = commands.add_parser("events", help="event log commands")
    event_commands = events.add_subparsers(dest="events_command", required=True, metavar="COMMAND")
    prune = event_commands.add_parser(
        "prune",
        help="delete the events older than the retention, in every tenant",
        description="Deletes the events older than the retention in every tenant. Readers whose position is gone "
        "start again from now. Until something prunes, events stay, with the data of the records they describe.",
    )
    prune.add_argument("--url", help=url_help)
    prune.add_argument(
        "--retention",
        type=_retention,
        help=f"keep events this long: <n>s, <n>m, <n>h or <n>d, at least 1h "
        f"(default: ${ENV_RETENTION}, then {_DEFAULT_RETENTION})",
    )

    worker = commands.add_parser(
        "worker",
        help="run the jobs of every tenant, such as webhook deliveries, until stopped",
        description="Runs a worker until Ctrl+C or SIGTERM, then waits up to 30 seconds for the jobs it runs. It runs "
        "the due jobs of every tenant on 4 threads, checks for new ones every 5 seconds, and prunes events and jobs "
        "at start, then daily. Hosts that run it pass run_jobs=False to create_app. Its settings come from the "
        f"environment: ${ENV_RETENTION} (default {_DEFAULT_RETENTION}), ${ENV_WEBHOOK_TIMEOUT} (seconds, at most 60; "
        f"default {_DEFAULT_WEBHOOK_TIMEOUT}) and ${ENV_ALLOW_PRIVATE} (true or false; default false).",
    )
    worker.add_argument("--url", help=url_help)

    commands.add_parser("openapi", help="print the OpenAPI document as JSON")
    return parser


def _revision(engine: Engine) -> str | None:
    from .storage.migrate import VERSION_TABLE

    with engine.connect() as connection:
        context = MigrationContext.configure(connection, opts={"version_table": VERSION_TABLE})
        return context.get_current_revision()


def _up_to_date(engine: Engine) -> bool:
    from alembic.script import ScriptDirectory

    from .storage.migrate import alembic_config

    if _revision(engine) == ScriptDirectory.from_config(alembic_config()).get_current_head():
        return True
    print("error: the database isn't up to date: run `open-scheduler db upgrade` first", file=sys.stderr)
    return False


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


def _counted(n: int, thing: str) -> str:
    return f"{n} {thing}" if n == 1 else f"{n} {thing}s"


def _prune(url: str, retention: _Retention) -> int:
    from .service import Scheduler

    engine = create_engine(url)
    try:
        if not _up_to_date(engine):
            return 1
        done = Scheduler(engine, load_entry_points=False, event_retention=retention.delta).prune_events()
    finally:
        engine.dispose()
    if done.deleted:
        deleted, tenants = _counted(done.deleted, "event"), _counted(done.tenants, "tenant")
        print(f"deleted {deleted} older than {retention.text} in {tenants}")
    else:
        print(f"no events older than {retention.text}")
    return 0


class _WorkerSettings(NamedTuple):
    retention: _Retention
    timeout: _Timeout
    allow_private: bool


def _worker(url: str, settings: _WorkerSettings) -> int:
    from .service import Scheduler

    engine = create_engine(url)
    try:
        if not _up_to_date(engine):
            return 1
        scheduler = Scheduler(
            engine,
            event_retention=settings.retention.delta,
            webhook_timeout=settings.timeout.delta,
            webhooks_allow_private_networks=settings.allow_private,
        )
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
        notes = [f"events kept {settings.retention.text}", f"webhook timeout {settings.timeout.text}"]
        if settings.allow_private:
            notes.append("webhooks may reach private networks")
        print(f"worker started ({'; '.join(notes)})", flush=True)
        _until_stopped(scheduler.run_worker)
        print("worker stopped", flush=True)
    finally:
        engine.dispose()
    return 0


def _until_stopped(run: Callable[[], object]) -> None:
    """Call `run`, with SIGTERM raising KeyboardInterrupt as Ctrl+C does, so a service manager's stop is graceful."""
    if threading.current_thread() is not threading.main_thread():
        run()
        return
    previous = signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        run()
    finally:
        signal.signal(signal.SIGTERM, previous if previous is not None else signal.SIG_DFL)


def _bootstrap(url: str, tenant: str, user: str, reset_role: bool) -> int:
    from .errors import SchedulerError
    from .service import Scheduler

    engine = create_engine(url)
    try:
        if not _up_to_date(engine):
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
    command = _COMMANDS[args.command]
    url: str | None = args.url or os.environ.get(ENV_URL)
    if not url:
        parser.error(f"{command} needs --url or the {ENV_URL} environment variable")
    if args.command == "roles":
        return _bootstrap(url, args.tenant, args.user, args.reset_owner_role)
    if args.command == "events":
        retention: _Retention | None = args.retention
        if retention is None:
            retention = _from_environment(parser, ENV_RETENTION, _DEFAULT_RETENTION, _retention)
        return _prune(url, retention)
    if args.command == "worker":
        settings = _WorkerSettings(
            retention=_from_environment(parser, ENV_RETENTION, _DEFAULT_RETENTION, _retention),
            timeout=_from_environment(parser, ENV_WEBHOOK_TIMEOUT, _DEFAULT_WEBHOOK_TIMEOUT, _webhook_timeout),
            allow_private=_from_environment(parser, ENV_ALLOW_PRIVATE, "false", _flag),
        )
        return _worker(url, settings)
    print(f"database is up to date (revision {_upgrade(url)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
