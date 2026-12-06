"""The `open-scheduler` command.

    open-scheduler db upgrade --url postgresql+psycopg://user:pass@host/db   # apply all migrations
    open-scheduler db downgrade --plugin demo base                           # drop a plugin's tables, to uninstall it
    open-scheduler roles bootstrap --tenant acme --user alice                # make alice owner of tenant acme
    open-scheduler roles bootstrap --tenant acme --user alice --reset-owner-role   # and reset the owner role
    open-scheduler events prune --retention 30d                               # delete events older than 30 days
    open-scheduler worker --plugin my_host.plugins:plugin                    # run the jobs until stopped
    open-scheduler openapi > openapi.json                                     # print the OpenAPI document

`--url` falls back to the OPEN_SCHEDULER_DATABASE_URL environment variable, or the file OPEN_SCHEDULER_DATABASE_URL_FILE
names (a Docker or Kubernetes secret), then OPEN_SCHEDULER_DATABASE_URL_DEFAULT, so the URL (and its password) need
not appear in the shell history or the process list; `--retention` to OPEN_SCHEDULER_EVENT_RETENTION, then 30d;
`--notice-retention` to OPEN_SCHEDULER_NOTICE_RETENTION, then 90d (M7 spec §2.6). The worker reads its settings from
the environment: OPEN_SCHEDULER_EVENT_RETENTION, OPEN_SCHEDULER_NOTICE_RETENTION, OPEN_SCHEDULER_WEBHOOK_TIMEOUT and
OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS (M3 spec §7.7).

Every command that opens the database runs the plugins the API runs (M4 spec §2.3): the built-in and installed ones,
those `--plugin MODULE:ATTRIBUTE` loads, less those `--disable NAME` switches off (both repeatable). Without the flag,
OPEN_SCHEDULER_PLUGINS and OPEN_SCHEDULER_DISABLED_PLUGINS give them, comma-separated. Every process of a deployment
must run the same plugins.
"""

import argparse
import logging
import os
import signal
import sys
import threading
from collections.abc import Callable, Sequence
from typing import TYPE_CHECKING, NamedTuple, TypeVar

from sqlalchemy import Engine, create_engine

from . import __version__, env
from .env import Retention as _Retention
from .env import Timeout as _Timeout

if TYPE_CHECKING:
    from .plugins import Plugins

__all__ = [
    "ENV_ALLOW_PRIVATE",
    "ENV_DISABLED_PLUGINS",
    "ENV_NOTICE_RETENTION",
    "ENV_PLUGINS",
    "ENV_RETENTION",
    "ENV_URL",
    "ENV_WEBHOOK_TIMEOUT",
    "main",
]

ENV_URL = env.DATABASE_URL
ENV_RETENTION = "OPEN_SCHEDULER_EVENT_RETENTION"
ENV_NOTICE_RETENTION = "OPEN_SCHEDULER_NOTICE_RETENTION"
ENV_WEBHOOK_TIMEOUT = "OPEN_SCHEDULER_WEBHOOK_TIMEOUT"
ENV_ALLOW_PRIVATE = "OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS"
ENV_PLUGINS = "OPEN_SCHEDULER_PLUGINS"
ENV_DISABLED_PLUGINS = "OPEN_SCHEDULER_DISABLED_PLUGINS"
_DEFAULT_RETENTION = "30d"
_DEFAULT_NOTICE_RETENTION = "90d"
_DEFAULT_WEBHOOK_TIMEOUT = "15"
T = TypeVar("T")


def _sized(what: str, most: int) -> Callable[[str], str]:
    def check(value: str) -> str:
        if not 1 <= len(value) <= most:
            raise argparse.ArgumentTypeError(f"{what} must be 1 to {most} characters")
        return value

    return check


def _argument(read: Callable[[str], T]) -> Callable[[str], T]:
    """`read` (a parser of `open_scheduler.env`) as argparse wants a type: its ValueError as ArgumentTypeError."""

    def parse(value: str) -> T:
        try:
            return read(value)
        except ValueError as error:
            raise argparse.ArgumentTypeError(str(error)) from None

    return parse


_retention = _argument(env.retention)
_flag = _argument(env.flag)
_webhook_timeout = _argument(env.webhook_timeout)


def _from_environment(parser: argparse.ArgumentParser, name: str, default: str, read: Callable[[str], T]) -> T:
    """The setting in the environment variable `name`, or `default`; a usage error naming the variable if invalid."""
    try:
        return read(env.value(os.environ, name) or default)
    except env.EnvError as error:
        parser.error(str(error))
    except argparse.ArgumentTypeError as error:
        parser.error(f"{name}: {error}")


# --- plugins (M4 spec §2.3) ---------------------------------------------------------------------------------------


class _Plugins(NamedTuple):
    """What a command runs besides the built-in and installed plugins, and which of all it switches off."""

    given: tuple[object, ...]  # loaded by --plugin or $OPEN_SCHEDULER_PLUGINS
    disabled: tuple[str, ...]  # named by --disable or $OPEN_SCHEDULER_DISABLED_PLUGINS


def _importable_here() -> None:
    """Let `--plugin` name a module of the current directory, as `python -m` does, though the installed script doesn't
    put the directory on the path; after the installed packages, so that no file there takes an installed module's
    place."""
    try:
        here = os.getcwd()
    except OSError:  # the directory is gone
        return
    if here not in sys.path and "" not in sys.path:
        sys.path.append(here)


def _load(parser: argparse.ArgumentParser, source: str, value: str) -> object:
    """The object `MODULE:ATTRIBUTE` names, its ATTRIBUTE dotted or not, as in an entry point; a usage error naming
    `value` and where it came from when it can't be loaded."""
    try:
        return env.load_object(value)
    except ValueError as error:
        parser.error(f"{source}: {error}")


def _plugins(parser: argparse.ArgumentParser, values: Sequence[str], disabled: Sequence[str] | None) -> _Plugins:
    """The plugins `--plugin` (else $OPEN_SCHEDULER_PLUGINS) loads, and the names `--disable` (else
    $OPEN_SCHEDULER_DISABLED_PLUGINS) switches off."""
    source = "--plugin"
    try:
        if not values:
            values, source = env.items(env.value(os.environ, ENV_PLUGINS) or ""), ENV_PLUGINS
        names = disabled or env.items(env.value(os.environ, ENV_DISABLED_PLUGINS) or "")
    except env.EnvError as error:
        parser.error(str(error))
    if values:
        _importable_here()
    return _Plugins(tuple(_load(parser, source, value) for value in values), tuple(names))


def _history(parser: argparse.ArgumentParser, values: Sequence[str]) -> str:
    """The plugin whose history `db downgrade` takes back: its one `--plugin` value without a colon."""
    from .storage.migrate import CORE_HISTORY

    names = [value for value in values if ":" not in value]
    if len(names) != 1:
        parser.error(
            "db downgrade needs exactly one --plugin NAME, without a colon: the plugin whose history to take back"
        )
    if names[0] == CORE_HISTORY:
        parser.error(f"db downgrade takes a plugin's history back, not the core's ({CORE_HISTORY})")
    return names[0]


def _plugin_arguments(command: argparse.ArgumentParser, plugin_help: str | None = None) -> None:
    command.add_argument(
        "--plugin",
        action="append",
        default=[],
        metavar="MODULE:ATTRIBUTE",
        help=plugin_help
        or f"also run the plugin object ATTRIBUTE of MODULE, an installed module or one of the current directory, "
        f"besides the built-in and installed plugins (repeatable; default: ${ENV_PLUGINS}, comma-separated)",
    )
    command.add_argument(
        "--disable",
        action="append",
        default=[],
        metavar="NAME",
        help=f"switch off the plugin NAME, also a built-in or installed one (repeatable; default: "
        f"${ENV_DISABLED_PLUGINS}, comma-separated)",
    )


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="open-scheduler", description="Open Scheduler command-line tools.")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")
    url_help = f"SQLAlchemy database URL (default: ${ENV_URL})"

    db = commands.add_parser("db", help="database commands")
    db_commands = db.add_subparsers(dest="db_command", required=True, metavar="COMMAND")
    upgrade = db_commands.add_parser(
        "upgrade", help="apply all migrations, the core's and then each plugin's (safe to run again)"
    )
    upgrade.add_argument("--url", help=url_help)
    _plugin_arguments(upgrade)
    upgrade.set_defaults(named="db upgrade")
    downgrade = db_commands.add_parser(
        "downgrade",
        help="take a plugin's tables back to a revision of its history; base drops them",
        description="Takes the tables of a plugin, the one the --plugin value without a colon names, back to REVISION "
        "of its history. base drops them all, and the plugin's version table: run it while the plugin is still "
        "installed, before uninstalling it. The core's history can't be taken back here.",
    )
    downgrade.add_argument("--url", help=url_help)
    _plugin_arguments(
        downgrade,
        plugin_help="NAME (exactly one): the plugin whose history to take back; MODULE:ATTRIBUTE: also run that plugin "
        f"object, as the other commands do (repeatable; default: ${ENV_PLUGINS}, comma-separated)",
    )
    downgrade.add_argument("revision", metavar="REVISION", help="a revision of the plugin's history, or base")
    downgrade.set_defaults(named="db downgrade")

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
        help="also give the owner role every permission it lacks, the plugins' included",
    )
    _plugin_arguments(bootstrap)
    bootstrap.set_defaults(named="roles bootstrap")

    events = commands.add_parser("events", help="event log commands")
    event_commands = events.add_subparsers(dest="events_command", required=True, metavar="COMMAND")
    prune = event_commands.add_parser(
        "prune",
        help="delete the events and notices older than their retention, in every tenant",
        description="Deletes the events older than the retention in every tenant, and the notices older than the "
        "notice retention. Readers whose position is gone start again from now. Until something prunes, events stay, "
        "with the data of the records they describe.",
    )
    prune.add_argument("--url", help=url_help)
    prune.add_argument(
        "--retention",
        type=_retention,
        help=f"keep events this long: <n>s, <n>m, <n>h or <n>d, at least 1h "
        f"(default: ${ENV_RETENTION}, then {_DEFAULT_RETENTION})",
    )
    prune.add_argument(
        "--notice-retention",
        type=_retention,
        help=f"keep notices this long, as --retention (default: ${ENV_NOTICE_RETENTION}, then "
        f"{_DEFAULT_NOTICE_RETENTION})",
    )
    _plugin_arguments(prune)
    prune.set_defaults(named="events prune")

    worker = commands.add_parser(
        "worker",
        help="run the jobs of every tenant, such as webhook deliveries, until stopped",
        description="Runs a worker until Ctrl+C or SIGTERM, then waits up to 30 seconds for the jobs it runs. It runs "
        "the due jobs of every tenant on 4 threads, checks for new ones every 5 seconds, and prunes events and jobs "
        "at start, then daily. Hosts that run it pass run_jobs=False to create_app, and give it the same plugins as "
        "the API: a plugin's jobs run only in a worker that runs the plugin. Its settings come from the "
        f"environment: ${ENV_RETENTION} (default {_DEFAULT_RETENTION}), ${ENV_WEBHOOK_TIMEOUT} (seconds, at most 60; "
        f"default {_DEFAULT_WEBHOOK_TIMEOUT}) and ${ENV_ALLOW_PRIVATE} (true or false; default false).",
    )
    worker.add_argument("--url", help=url_help)
    _plugin_arguments(worker)
    worker.set_defaults(named="worker")

    serve = commands.add_parser(
        "serve",
        help="run the engine: the API, with tokens from an identity provider, until stopped",
        description="Runs the engine (service mode) until Ctrl+C or SIGTERM: migrates the database, then serves the "
        "API with users from bearer tokens, /healthz, /readyz and /openapi.json. At a stop, open streams end at once "
        "and running requests get up to 30 seconds. Every setting comes from the environment (OPEN_SCHEDULER_*, see "
        "docs/getting-started.md, section 18); --host and --port override theirs. Needs the server and jwt extras.",
    )
    serve.add_argument("--host", help="the address to listen on (default: $OPEN_SCHEDULER_HOST, else 127.0.0.1)")
    serve.add_argument("--port", type=int, help="the port to listen on (default: $OPEN_SCHEDULER_PORT, else 8080)")
    serve.add_argument(
        "--check",
        action="store_true",
        help="check the settings as the start would, print them with secrets masked, and exit: 0 when it would start",
    )
    _plugin_arguments(serve)
    serve.set_defaults(named="serve")

    commands.add_parser("openapi", help="print the OpenAPI document as JSON")
    return parser


def _serve(args: argparse.Namespace) -> int:
    """`serve`: the settings from the environment, with the options in their place; every problem on stderr."""
    from .server.settings import PREFIX, SettingsError, describe, read_settings

    environ = dict(os.environ)
    options: dict[str, str] = {}  # a variable an option fills in, and the option, to name in problems
    for name, option, given in (
        (PREFIX + "HOST", "--host", args.host),
        (PREFIX + "PORT", "--port", None if args.port is None else str(args.port)),
        (ENV_PLUGINS, "--plugin", ",".join(args.plugin)),
        (ENV_DISABLED_PLUGINS, "--disable", ",".join(args.disable)),
    ):
        if given:
            environ[name] = given
            options[name] = option

    def report(problems: Sequence[str]) -> None:
        for problem in problems:
            name, colon, rest = problem.partition(":")
            print(
                f"error: {options[name]}:{rest}" if colon and name in options else f"error: {problem}", file=sys.stderr
            )

    try:
        read = read_settings(environ)
    except SettingsError as error:
        report(error.problems)
        return 1
    for warning in read.warnings:
        print(f"warning: {warning}", file=sys.stderr)
    if read.settings.plugins:
        _importable_here()
    for value in args.plugin:  # loaded here first, so that one that won't load is named as the option
        try:
            env.load_object(value)
        except ValueError as error:
            report([f"{ENV_PLUGINS}: {error}"])
            return 1
    if args.check:
        from .server.app import check_server

        for name, value in describe(read.settings):
            print(f"{name}: {value}")  # describe gives the whole variable names
        problems = check_server(read.settings)
        report(problems)
        return 1 if problems else 0
    from .server.serve import serve

    return serve(read.settings)


def _up_to_date(engine: Engine, registry: "Plugins") -> bool:
    """Whether every history of the core and of `registry`'s plugins is at its latest revision; if not, says which
    aren't."""
    from .storage.migrate import revisions

    behind = [
        f"{name}: not migrated" if current is None else f"{name}: at {current}, not {head}"
        for name, (current, head) in revisions(engine, registry).items()
        if current != head
    ]
    if not behind:
        return True
    print(
        f"error: the database isn't up to date ({'; '.join(behind)}): run `open-scheduler db upgrade` with the same "
        "plugins first",
        file=sys.stderr,
    )
    return False


def _upgrade(url: str, plugins: _Plugins) -> int:
    from .plugins import Plugins
    from .storage.migrate import migrate_histories, revisions

    registry = Plugins(plugins.given, disabled=plugins.disabled)
    engine = create_engine(url)
    try:
        migrate_histories(engine, registry)
        found = revisions(engine, registry)
    finally:
        engine.dispose()
    histories = ", ".join(f"{name} {current or 'none'}" for name, (current, _) in found.items())
    print(f"database is up to date ({histories})")
    return 0


def _downgrade(parser: argparse.ArgumentParser, url: str, plugins: _Plugins, name: str, revision: str) -> int:
    from alembic.util import CommandError

    from .plugins import Plugins
    from .storage.migrate import downgrade_plugin, revisions

    registry = Plugins(plugins.given, disabled=plugins.disabled)
    if name not in registry.migrations:
        having = ", ".join(sorted(registry.migrations)) or "none"
        parser.error(f"--plugin {name}: no plugin of that name runs with migrations (those that do: {having})")
    engine = create_engine(url)
    try:
        try:
            downgrade_plugin(engine, registry, name, revision)
        except CommandError as error:
            print(f"error: {error}", file=sys.stderr)
            return 1
        now = revisions(engine, registry)[name][0]
    finally:
        engine.dispose()
    print(f"downgraded {name} to base: its tables are dropped" if now is None else f"downgraded {name} to {now}")
    return 0


def _listed(names: Sequence[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def _counted(n: int, thing: str) -> str:
    return f"{n} {thing}" if n == 1 else f"{n} {thing}s"


def _prune(url: str, plugins: _Plugins, retention: _Retention, notice_retention: _Retention) -> int:
    from .service import Scheduler
    from .storage import Database

    database = Database(url)  # SQLite's foreign keys on, as for the API
    try:
        scheduler = Scheduler(
            database,
            plugins=plugins.given,
            disabled_plugins=plugins.disabled,
            event_retention=retention.delta,
            notice_retention=notice_retention.delta,
        )
        if not _up_to_date(database.engine, scheduler.plugins):
            return 1
        done = scheduler.prune_events()
        notices = scheduler.prune_notices()
    finally:
        database.engine.dispose()
    if done.deleted:
        deleted, tenants = _counted(done.deleted, "event"), _counted(done.tenants, "tenant")
        print(f"deleted {deleted} older than {retention.text} in {tenants}")
    else:
        print(f"no events older than {retention.text}")
    if notices:
        print(f"deleted {_counted(notices, 'notice')} older than {notice_retention.text}")
    else:
        print(f"no notices older than {notice_retention.text}")
    return 0


class _WorkerSettings(NamedTuple):
    retention: _Retention
    notice_retention: _Retention
    timeout: _Timeout
    allow_private: bool


def _worker(url: str, plugins: _Plugins, settings: _WorkerSettings) -> int:
    from .service import Scheduler
    from .storage import Database

    database = Database(url)  # SQLite's foreign keys on, as for the API
    try:
        scheduler = Scheduler(
            database,
            plugins=plugins.given,
            disabled_plugins=plugins.disabled,
            event_retention=settings.retention.delta,
            notice_retention=settings.notice_retention.delta,
            webhook_timeout=settings.timeout.delta,
            webhooks_allow_private_networks=settings.allow_private,
        )
        if not _up_to_date(database.engine, scheduler.plugins):
            return 1
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
        notes = [
            f"events kept {settings.retention.text}",
            f"notices kept {settings.notice_retention.text}",
            f"webhook timeout {settings.timeout.text}",
        ]
        if scheduler.plugins.names:
            notes.insert(0, f"plugins {', '.join(scheduler.plugins.names)}")
        if settings.allow_private:
            notes.append("webhooks may reach private networks")
        print(f"worker started ({'; '.join(notes)})", flush=True)
        _until_stopped(scheduler.run_worker)
        print("worker stopped", flush=True)
    finally:
        database.engine.dispose()
    return 0


def _until_stopped(run: Callable[[], object]) -> None:
    """Call `run`, with SIGTERM and SIGINT raising KeyboardInterrupt, so a service manager's stop is graceful. SIGINT
    too, since a process started with it ignored (a shell's background job) would otherwise not stop on it."""
    if threading.current_thread() is not threading.main_thread():
        run()
        return
    stops = (signal.SIGTERM, signal.SIGINT)
    previous = {stop: signal.signal(stop, signal.default_int_handler) for stop in stops}
    try:
        run()
    finally:
        for stop, handler in previous.items():
            signal.signal(stop, handler if handler is not None else signal.SIG_DFL)


def _bootstrap(url: str, plugins: _Plugins, tenant: str, user: str, reset_role: bool) -> int:
    from .errors import SchedulerError
    from .service import Scheduler
    from .storage import Database

    database = Database(url)  # SQLite's foreign keys on, as for the API
    try:
        scheduler = Scheduler(database, plugins=plugins.given, disabled_plugins=plugins.disabled)
        if not _up_to_date(database.engine, scheduler.plugins):
            return 1
        try:
            done = scheduler.bootstrap_owner(tenant, user, reset_role=reset_role)
        except SchedulerError as error:
            taken = error.params.get("name") if error.code == "role.name_taken" else None
            reason = f"another role is already named “{taken}”: rename it first" if taken else str(error)
            print(f"error: {reason}", file=sys.stderr)
            return 1
    finally:
        database.engine.dispose()
    if done.presets_created:
        print(f"created the preset roles {_listed(done.presets_created)} in tenant {tenant}")
    if done.restored:
        print(f"gave the owner role {_listed(done.restored)} in tenant {tenant}")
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
    if args.command == "serve":
        return _serve(args)
    named: str = args.named
    try:
        url: str | None = args.url or env.database_url(os.environ)
    except env.EnvError as error:
        parser.error(str(error))
    if not url:
        parser.error(f"{named} needs --url or the {ENV_URL} environment variable")
    values: list[str] = args.plugin
    history = _history(parser, values) if named == "db downgrade" else None
    if history is not None:
        values = [value for value in values if ":" in value]  # the others load plugins, as elsewhere
    plugins = _plugins(parser, values, args.disable)
    from .plugins import PluginError

    try:
        if named == "db upgrade":
            return _upgrade(url, plugins)
        if history is not None:
            return _downgrade(parser, url, plugins, history, args.revision)
        if named == "roles bootstrap":
            return _bootstrap(url, plugins, args.tenant, args.user, args.reset_owner_role)
        if named == "events prune":
            retention: _Retention | None = args.retention
            if retention is None:
                retention = _from_environment(parser, ENV_RETENTION, _DEFAULT_RETENTION, _retention)
            notice_retention: _Retention | None = args.notice_retention
            if notice_retention is None:
                notice_retention = _from_environment(
                    parser, ENV_NOTICE_RETENTION, _DEFAULT_NOTICE_RETENTION, _retention
                )
            return _prune(url, plugins, retention, notice_retention)
        settings = _WorkerSettings(
            retention=_from_environment(parser, ENV_RETENTION, _DEFAULT_RETENTION, _retention),
            notice_retention=_from_environment(parser, ENV_NOTICE_RETENTION, _DEFAULT_NOTICE_RETENTION, _retention),
            timeout=_from_environment(parser, ENV_WEBHOOK_TIMEOUT, _DEFAULT_WEBHOOK_TIMEOUT, _webhook_timeout),
            allow_private=_from_environment(parser, ENV_ALLOW_PRIVATE, "false", _flag),
        )
        return _worker(url, plugins, settings)
    except PluginError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
