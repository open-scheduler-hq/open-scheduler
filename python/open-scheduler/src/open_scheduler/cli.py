"""The `open-scheduler` command.

    open-scheduler db upgrade --url postgresql+psycopg://user:pass@host/db   # apply all migrations
    open-scheduler db downgrade --plugin demo base                           # drop a plugin's tables, to uninstall it
    open-scheduler roles bootstrap --tenant acme --user alice                # make alice owner of tenant acme
    open-scheduler roles bootstrap --tenant acme --user alice --reset-owner-role   # and reset the owner role
    open-scheduler events prune --retention 30d                               # delete events older than 30 days
    open-scheduler worker --plugin my_host.plugins:plugin                    # run the jobs until stopped
    open-scheduler openapi > openapi.json                                     # print the OpenAPI document

`--url` falls back to the OPEN_SCHEDULER_DATABASE_URL environment variable, so the URL (and its password) need not
appear in the shell history or the process list; `--retention` to OPEN_SCHEDULER_EVENT_RETENTION, then 30d. The
worker reads its settings from the environment: OPEN_SCHEDULER_EVENT_RETENTION, OPEN_SCHEDULER_WEBHOOK_TIMEOUT and
OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS (M3 spec §7.7).

Every command that opens the database runs the plugins the API runs (M4 spec §2.3): the built-in and installed ones,
those `--plugin MODULE:ATTRIBUTE` loads, less those `--disable NAME` switches off (both repeatable). Without the flag,
OPEN_SCHEDULER_PLUGINS and OPEN_SCHEDULER_DISABLED_PLUGINS give them, comma-separated. Every process of a deployment
must run the same plugins.
"""

import argparse
import importlib
import logging
import math
import os
import re
import signal
import sys
import threading
from collections.abc import Callable, Sequence
from datetime import timedelta
from typing import TYPE_CHECKING, NamedTuple, TypeVar

from sqlalchemy import Engine, create_engine

from . import __version__

if TYPE_CHECKING:
    from .plugins import Plugins

__all__ = [
    "ENV_ALLOW_PRIVATE",
    "ENV_DISABLED_PLUGINS",
    "ENV_PLUGINS",
    "ENV_RETENTION",
    "ENV_URL",
    "ENV_WEBHOOK_TIMEOUT",
    "main",
]

ENV_URL = "OPEN_SCHEDULER_DATABASE_URL"
ENV_RETENTION = "OPEN_SCHEDULER_EVENT_RETENTION"
ENV_WEBHOOK_TIMEOUT = "OPEN_SCHEDULER_WEBHOOK_TIMEOUT"
ENV_ALLOW_PRIVATE = "OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS"
ENV_PLUGINS = "OPEN_SCHEDULER_PLUGINS"
ENV_DISABLED_PLUGINS = "OPEN_SCHEDULER_DISABLED_PLUGINS"
_DEFAULT_RETENTION = "30d"
_DEFAULT_WEBHOOK_TIMEOUT = "15"
_UNITS = {"s": "seconds", "m": "minutes", "h": "hours", "d": "days"}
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


# --- plugins (M4 spec §2.3) ---------------------------------------------------------------------------------------


class _Plugins(NamedTuple):
    """What a command runs besides the built-in and installed plugins, and which of all it switches off."""

    given: tuple[object, ...]  # loaded by --plugin or $OPEN_SCHEDULER_PLUGINS
    disabled: tuple[str, ...]  # named by --disable or $OPEN_SCHEDULER_DISABLED_PLUGINS


def _items(text: str) -> list[str]:
    """The items of a comma-separated list: spaces around them and empty ones don't count."""
    return [item.strip() for item in text.split(",") if item.strip()]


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
    module, colon, attribute = value.partition(":")
    if not (module and colon and attribute):
        parser.error(f"{source}: write MODULE:ATTRIBUTE, such as my_host.plugins:plugin, not {value!r}")
    try:
        found: object = importlib.import_module(module)
        for name in attribute.split("."):
            found = getattr(found, name)
    except Exception as error:  # a missing module or attribute, or the module's own error: it can't be loaded
        parser.error(f"{source}: can't load {value!r}: {error}")
    return found


def _plugins(parser: argparse.ArgumentParser, values: Sequence[str], disabled: Sequence[str] | None) -> _Plugins:
    """The plugins `--plugin` (else $OPEN_SCHEDULER_PLUGINS) loads, and the names `--disable` (else
    $OPEN_SCHEDULER_DISABLED_PLUGINS) switches off."""
    source = "--plugin"
    if not values:
        values, source = _items(os.environ.get(ENV_PLUGINS, "")), ENV_PLUGINS
    names = disabled or _items(os.environ.get(ENV_DISABLED_PLUGINS, ""))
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

    commands.add_parser("openapi", help="print the OpenAPI document as JSON")
    return parser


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


def _prune(url: str, plugins: _Plugins, retention: _Retention) -> int:
    from .service import Scheduler

    engine = create_engine(url)
    try:
        scheduler = Scheduler(
            engine, plugins=plugins.given, disabled_plugins=plugins.disabled, event_retention=retention.delta
        )
        if not _up_to_date(engine, scheduler.plugins):
            return 1
        done = scheduler.prune_events()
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


def _worker(url: str, plugins: _Plugins, settings: _WorkerSettings) -> int:
    from .service import Scheduler

    engine = create_engine(url)
    try:
        scheduler = Scheduler(
            engine,
            plugins=plugins.given,
            disabled_plugins=plugins.disabled,
            event_retention=settings.retention.delta,
            webhook_timeout=settings.timeout.delta,
            webhooks_allow_private_networks=settings.allow_private,
        )
        if not _up_to_date(engine, scheduler.plugins):
            return 1
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
        notes = [f"events kept {settings.retention.text}", f"webhook timeout {settings.timeout.text}"]
        if scheduler.plugins.names:
            notes.insert(0, f"plugins {', '.join(scheduler.plugins.names)}")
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


def _bootstrap(url: str, plugins: _Plugins, tenant: str, user: str, reset_role: bool) -> int:
    from .errors import SchedulerError
    from .service import Scheduler

    engine = create_engine(url)
    try:
        scheduler = Scheduler(engine, plugins=plugins.given, disabled_plugins=plugins.disabled)
        if not _up_to_date(engine, scheduler.plugins):
            return 1
        try:
            done = scheduler.bootstrap_owner(tenant, user, reset_role=reset_role)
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
    named: str = args.named
    url: str | None = args.url or os.environ.get(ENV_URL)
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
            return _prune(url, plugins, retention)
        settings = _WorkerSettings(
            retention=_from_environment(parser, ENV_RETENTION, _DEFAULT_RETENTION, _retention),
            timeout=_from_environment(parser, ENV_WEBHOOK_TIMEOUT, _DEFAULT_WEBHOOK_TIMEOUT, _webhook_timeout),
            allow_private=_from_environment(parser, ENV_ALLOW_PRIVATE, "false", _flag),
        )
        return _worker(url, plugins, settings)
    except PluginError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
