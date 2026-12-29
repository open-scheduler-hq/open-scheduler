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

Installed packages add commands through the entry-point group `open_scheduler.cli` (M7 spec §3.3): each entry point
is a callable that gets a `CliCommands` and adds its commands, such as `app serve`; each command gets `--url`,
`--plugin` and `--disable` as the library's do, and runs with a `CommandContext`. An extension that can't be loaded,
raises, or names a command that is taken is skipped whole, with a warning; the library's commands keep working.
Extensions are imported at every invocation, so they should import lightly.
"""

import argparse
import contextlib
import logging
import os
import re
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from importlib.metadata import entry_points
from typing import TYPE_CHECKING, NamedTuple, TypeAlias, TypeVar, cast

from . import __version__, env
from .env import Retention as _Retention
from .env import Timeout as _Timeout
from .stopping import ctrl_c_interrupts, stops_begin, stops_end, stops_ignored, stops_raise

if TYPE_CHECKING:
    from sqlalchemy import Connection, Engine
    from sqlalchemy.exc import SQLAlchemyError

    from .file_settings import FileSettings
    from .plugins import Plugins
    from .secrets import Rotator
    from .service import Scheduler

__all__ = [
    "ENTRY_POINT_GROUP",
    "ENV_ALLOW_PRIVATE",
    "ENV_DISABLED_PLUGINS",
    "ENV_LOCALE",
    "ENV_NOTICE_RETENTION",
    "ENV_PLUGINS",
    "ENV_RETENTION",
    "ENV_SCHEDULES",
    "ENV_URL",
    "ENV_WEBHOOK_TIMEOUT",
    "CliCommands",
    "CommandContext",
    "main",
]

ENV_URL = env.DATABASE_URL
ENV_SECRET_KEY = "OPEN_SCHEDULER_SECRET_KEY"
ENV_SECRET_KEY_OLD = "OPEN_SCHEDULER_SECRET_KEY_OLD"
ENV_RETENTION = "OPEN_SCHEDULER_EVENT_RETENTION"
ENV_NOTICE_RETENTION = "OPEN_SCHEDULER_NOTICE_RETENTION"
ENV_WEBHOOK_TIMEOUT = "OPEN_SCHEDULER_WEBHOOK_TIMEOUT"
ENV_ALLOW_PRIVATE = "OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS"
ENV_SCHEDULES = "OPEN_SCHEDULER_SCHEDULES"
ENV_LOCALE = "OPEN_SCHEDULER_LOCALE"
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
_locale = _argument(env.locale)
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


# --- extensions (M7 spec §3.3) ------------------------------------------------------------------------------------

ENTRY_POINT_GROUP = "open_scheduler.cli"
_Subcommands: TypeAlias = "argparse._SubParsersAction[argparse.ArgumentParser]"  # pyright: ignore[reportPrivateUsage] - argparse names it no other way
_CORE_COMMANDS = frozenset({"db", "roles", "events", "worker", "serve", "openapi", "rotate-secrets"})
_WORD = re.compile(r"[a-z][a-z0-9-]*")
# The command line's own bookkeeping on an extension command's namespace: names no option of an extension takes.
_NAMED = "_open_scheduler_extension_named"
_EXTENSION = "_open_scheduler_extension"
_EXTENSION_PARSER = "_open_scheduler_extension_parser"


@dataclass(frozen=True)
class CommandContext:
    """What an extension's command runs with: `url`, from `--url` or the environment as the library's commands read it
    (None for a command added with `database=False`); the plugins `--plugin` loads and the names `--disable` switches
    off, or those of the environment (none with `plugins=False`); and the command's own parser, for usage errors
    (`parser.error`)."""

    url: str | None
    plugins: tuple[object, ...]
    disabled_plugins: tuple[str, ...]
    parser: argparse.ArgumentParser


Run = Callable[[argparse.Namespace, CommandContext], int]


@dataclass(frozen=True)
class _Command:
    path: tuple[str, ...]
    help: str
    run: Run
    description: str | None
    database: bool
    plugins: bool
    arguments: Callable[[argparse.ArgumentParser], None] | None
    load: Callable[[], object] | None


class CliCommands:
    """What an extension adds to the `open-scheduler` command (M7 spec §3.3). Nothing reaches the command line until
    the extension's callable has returned: an extension is added whole or not at all."""

    def __init__(self) -> None:
        self.commands: list[_Command] = []
        self.groups: dict[tuple[str, ...], str] = {}
        self.rotators: list[Callable[[], Sequence[Rotator]]] = []

    def sealed(self, rotators: Callable[[], "Sequence[Rotator]"]) -> None:
        """Values of the host's own that the host's secret key seals, outside plugins' sealed columns (M9 spec
        §2.5): `rotators()`, called when `open-scheduler rotate-secrets` runs, gives what re-seals them, so the
        library's command re-seals the host's values with the plugins'."""
        if not callable(rotators):
            raise ValueError(f"sealed needs a function that gives the rotators, not {rotators!r}")
        self.rotators.append(rotators)

    def add(
        self,
        path: str,
        *,
        help: str,
        run: Run,
        description: str | None = None,
        database: bool = True,
        plugins: bool = True,
        arguments: Callable[[argparse.ArgumentParser], None] | None = None,
        load: Callable[[], object] | None = None,
    ) -> None:
        """Add the command `path`, words separated by one space (`app serve`), creating the groups before its last word.
        `run(args, context)` runs it and answers the exit code. `database`: it takes `--url` and its context has the
        database URL; `plugins`: it takes `--plugin` and `--disable`. `arguments(parser)` adds the command's own
        options; it is tried on a blank parser here, so options it can't add fail now. `load()` imports what `run`
        needs, right before it: until it returns, Ctrl+C ends the process at once, as while the command line loads.
        `ValueError` for a path of another form."""
        words = tuple(path.split(" "))
        if not path or not all(_WORD.fullmatch(word) for word in words):
            raise ValueError(
                f"the command {path!r} must be words of lowercase letters, digits and hyphens, each starting with a "
                "letter, separated by single spaces"
            )
        if not callable(run):
            raise ValueError(f"the command {path!r} needs a function as run, not {run!r}")
        if load is not None and not callable(load):
            raise ValueError(f"the command {path!r} needs a function as load, not {load!r}")
        command = _Command(words, help, run, description, database, plugins, arguments, load)
        _command_parser(argparse.ArgumentParser(prog=path), command)  # what can't be added fails now, -h included
        self.commands.append(command)

    def group(self, name: str, *, help: str) -> None:
        """Give the group `name` (words, as in `add`) its help text, before or after its commands are added."""
        words = tuple(name.split(" "))
        if not name or not all(_WORD.fullmatch(word) for word in words):
            raise ValueError(f"the command group {name!r} must be words as a command's path is")
        self.groups[words] = help


def _command_parser(parser: argparse.ArgumentParser, command: _Command) -> argparse.ArgumentParser:
    """`parser` with the command's options: the library's, then its own."""
    if command.database:
        parser.add_argument("--url", help=f"SQLAlchemy database URL (default: ${ENV_URL})")
    if command.plugins:
        _plugin_arguments(parser)
    if command.arguments is not None:
        command.arguments(parser)
    return parser


def _warn_skipped(name: str, why: str) -> None:
    print(f"warning: the command-line extension {name!r} was skipped: {why}", file=sys.stderr)


def _extensions() -> list[tuple[str, CliCommands]]:
    """Each installed extension's commands, in name order; those that can't be loaded or raise are skipped."""
    found: list[tuple[str, CliCommands]] = []
    for entry_point in sorted(entry_points(group=ENTRY_POINT_GROUP), key=lambda point: point.name):
        name = entry_point.name
        try:
            extend: object = entry_point.load()
        except (Exception, SystemExit) as error:  # an extension never stops the command
            _warn_skipped(name, f"it couldn't be loaded ({type(error).__name__}: {error})")
            continue
        if not callable(extend):
            _warn_skipped(name, f"its entry point must name a function that takes CliCommands, not {extend!r}")
            continue
        commands = CliCommands()
        try:
            extend(commands)
        except (Exception, SystemExit) as error:
            _warn_skipped(name, f"it raised {type(error).__name__}: {error}")
            continue
        found.append((name, commands))
    return found


class _Tree:
    """The command line's commands by path, to add extensions' to: groups with their subcommands' action, and leaves."""

    def __init__(self, commands: _Subcommands) -> None:
        self.groups: dict[tuple[str, ...], _Subcommands] = {(): commands}
        self.leaves: set[tuple[str, ...]] = {(name,) for name in _CORE_COMMANDS}
        self.parsers: list[argparse.ArgumentParser] = []  # the groups' parsers this tree made
        self.leaf_parsers: list[argparse.ArgumentParser] = []  # the commands' parsers it made

    def clash(self, commands: CliCommands) -> str | None:
        """Why the extension's commands can't all be added, or None."""
        leaves = set(self.leaves)
        groups = set(self.groups)
        for command in commands.commands:
            if command.path[0] in _CORE_COMMANDS:
                return f"the command {' '.join(command.path)!r} is taken: {command.path[0]!r} is the library's"
            prefixes = {command.path[:i] for i in range(1, len(command.path))}
            if command.path in leaves or command.path in groups:
                return f"the command {' '.join(command.path)!r} is taken"
            if prefixes & leaves:
                return f"the command {' '.join(command.path)!r} would go under a command, not a group"
            leaves.add(command.path)
            groups |= prefixes
        return None

    def add(self, commands: CliCommands) -> None:
        for command in commands.commands:
            for i in range(1, len(command.path)):
                self._group(command.path[:i], commands.groups.get(command.path[:i]))
            leaf = self.groups[command.path[:-1]].add_parser(
                command.path[-1], help=command.help, description=command.description or command.help
            )
            self.leaf_parsers.append(leaf)
            _command_parser(leaf, command)
            leaf.set_defaults(**{_NAMED: " ".join(command.path), _EXTENSION: command, _EXTENSION_PARSER: leaf})
            self.leaves.add(command.path)
        for path, text in commands.groups.items():
            if path in self.groups and path != ():
                self.groups[path[:-1]].choices[path[-1]].description = text

    def _group(self, path: tuple[str, ...], text: str | None) -> None:
        if path in self.groups:
            return
        parser = self.groups[path[:-1]].add_parser(path[-1], help=text, description=text)
        self.parsers.append(parser)
        self.groups[path] = parser.add_subparsers(
            dest=f"_open_scheduler_extension_group_{'_'.join(path)}", required=True, metavar="COMMAND"
        )


def _trial(commands: CliCommands) -> None:
    """Add the extension's commands to a command line of their own, built as the real one is, and format every help
    text there: an option `-h`, a `%` in a help text, an `arguments` that fails now, all raise here."""
    root = argparse.ArgumentParser(prog="open-scheduler")
    tree = _Tree(root.add_subparsers(dest="command", required=True, metavar="COMMAND"))
    tree.add(commands)
    for parser in (root, *tree.parsers, *tree.leaf_parsers):
        parser.format_help()


def _add_extensions(commands: _Subcommands) -> None:
    tree = _Tree(commands)
    for name, extension in _extensions():
        why = tree.clash(extension)
        if why is not None:
            _warn_skipped(name, why)
            continue
        try:
            _trial(extension)
        except (Exception, SystemExit) as error:
            _warn_skipped(name, f"its commands can't be added ({type(error).__name__}: {error})")
            continue
        try:
            tree.add(extension)
        except (Exception, SystemExit) as error:  # added differently the second time: what was added may stay
            _warn_skipped(name, f"its commands couldn't all be added ({type(error).__name__}: {error})")


def _run_extension(args: argparse.Namespace) -> int:
    command: _Command = getattr(args, _EXTENSION)
    parser: argparse.ArgumentParser = getattr(args, _EXTENSION_PARSER)
    url: str | None = None
    if command.database:
        try:
            url = args.url or env.database_url(os.environ)
        except env.EnvError as error:
            parser.error(str(error))
        if not url:
            parser.error(f"{getattr(args, _NAMED)} needs --url or the {ENV_URL} environment variable")
    plugins = _plugins(parser, args.plugin, args.disable) if command.plugins else _Plugins((), ())
    from .plugins import PluginError

    try:
        if command.load is not None:
            command.load()
        ctrl_c_interrupts()
        return command.run(args, CommandContext(url, plugins.given, plugins.disabled, parser))
    except PluginError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1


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
        "the due jobs of every tenant on 4 threads, checks for new ones every 5 seconds, and prunes events, notices, "
        "jobs and webhook attempts at start, then daily. Hosts that run it pass run_jobs=False to create_app, and "
        "give it the same plugins as the API: a plugin's jobs run only in a worker that runs the plugin. Its settings "
        "come from the "
        f"environment: ${ENV_RETENTION} (default {_DEFAULT_RETENTION}), ${ENV_WEBHOOK_TIMEOUT} (seconds, at most 60; "
        f"default {_DEFAULT_WEBHOOK_TIMEOUT}), ${ENV_ALLOW_PRIVATE} (true or false; default false), "
        f"${ENV_SCHEDULES} (whether it queues the periodic schedules' jobs; true or false, default true), "
        f"${ENV_LOCALE} (the language of the texts jobs write without the host's TenantLocale; default en), "
        "$OPEN_SCHEDULER_FILES with its settings, as the engine reads them (off, local or s3; default off), so that "
        f"it cleans up the pictures the API keeps, and ${ENV_SECRET_KEY} (or ${ENV_SECRET_KEY}_FILE; "
        f"${ENV_SECRET_KEY_OLD} too while rotating), the API's key, which opens the secrets it sealed: webhooks' and "
        "the plugins'. Without it, a database with sealed secrets stops it at its start.",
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
    rotate = commands.add_parser(
        "rotate-secrets",
        help="seal every stored secret with OPEN_SCHEDULER_SECRET_KEY, opening those of OPEN_SCHEDULER_SECRET_KEY_OLD",
        description="Re-seals the stored secrets (M9 spec §2.5): the plugins' sealed columns and the host's own values "
        "(an installed extension's), in one transaction, then records the new key. Give the new key as "
        "OPEN_SCHEDULER_SECRET_KEY and the old one as OPEN_SCHEDULER_SECRET_KEY_OLD (or their _FILE forms); a value "
        "neither opens stops it, changing nothing.",
    )
    rotate.add_argument("--url", help=url_help)
    _plugin_arguments(rotate)
    rotate.set_defaults(named="rotate-secrets")
    _add_extensions(commands)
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
    from .plugins.manager import load_installed
    from .server.serve import serve

    load_installed(read.settings.disabled_plugins)
    return serve(read.settings)


def _up_to_date(engine: "Engine", registry: "Plugins") -> bool:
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


def _migration_engine(url: str) -> "Engine":
    """The engine `db upgrade` and `db downgrade` migrate on: SQLite's file as it is (its foreign keys and journal mode
    as it has them), but kept to its owner and the values of a failed statement hidden, PostgreSQL's words for it too,
    as `Database` does."""
    from sqlalchemy import create_engine

    from .storage.db import engine_url, hide_server_detail, keep_sqlite_file_private

    keep_sqlite_file_private(url)
    engine = create_engine(engine_url(url), hide_parameters=True)
    hide_server_detail(engine)
    return engine


def _upgrade(url: str, plugins: _Plugins) -> int:
    from sqlalchemy import event

    from .plugins import Plugins
    from .storage.migrate import migrate_histories, revisions

    engine: Engine | None = None
    registry: Plugins | None = None
    commits: list[Connection] = []
    stopped = False
    try:
        try:
            with stops_raise(once=True):
                registry = Plugins(plugins.given, disabled=plugins.disabled)
                engine = _migration_engine(url)
                event.listen(engine, "commit", commits.append)
                migrate_histories(engine, registry)
        except KeyboardInterrupt:
            stopped = True
        with stops_ignored():  # the work is done, or a line says why not: another stop comes too late
            found: dict[str, tuple[str | None, str | None]] = {}
            # A stop as the last history commits comes too late as well, though it was raised. Before that the database
            # isn't asked: that it doesn't answer may be why the command was stopped.
            if engine is not None and registry is not None and (not stopped or len(commits) > len(registry.migrations)):
                found = revisions(engine, registry)
            if stopped and (not found or any(current != head for current, head in found.values())):
                print(
                    "error: stopped before the database was up to date: no migration is half applied; run "
                    "`open-scheduler db upgrade` again to finish",
                    file=sys.stderr,
                )
                return 1
            histories = ", ".join(f"{name} {current or 'none'}" for name, (current, _) in found.items())
            print(f"database is up to date ({histories})")
            return 0
    finally:
        with stops_ignored():
            if engine is not None:
                engine.dispose()


def _downgrade(parser: argparse.ArgumentParser, url: str, plugins: _Plugins, name: str, revision: str) -> int:
    from alembic.util import CommandError
    from sqlalchemy import event

    from .plugins import Plugins
    from .storage.migrate import downgrade_plugin, revisions

    engine: Engine | None = None
    registry: Plugins | None = None
    was: str | None = None
    commits: list[Connection] = []
    stopped = False
    try:
        try:
            with stops_raise(once=True):
                registry = Plugins(plugins.given, disabled=plugins.disabled)
                if name not in registry.migrations:
                    having = ", ".join(sorted(registry.migrations)) or "none"
                    parser.error(
                        f"--plugin {name}: no plugin of that name runs with migrations (those that do: {having})"
                    )
                engine = _migration_engine(url)
                was = revisions(engine, registry)[name][0]
                event.listen(engine, "commit", commits.append)
                downgrade_plugin(engine, registry, name, revision)
        except CommandError as error:
            print(f"error: {error}", file=sys.stderr)
            return 1
        except KeyboardInterrupt:
            stopped = True
        with stops_ignored():  # as in `_upgrade`
            now = was
            if engine is not None and registry is not None and (not stopped or commits):
                now = revisions(engine, registry)[name][0]
            if stopped and now == was:
                print(f"error: stopped before {name} was downgraded: its tables are as they were", file=sys.stderr)
                return 1
            print(
                f"downgraded {name} to base: its tables are dropped" if now is None else f"downgraded {name} to {now}"
            )
            return 0
    finally:
        with stops_ignored():
            if engine is not None:
                engine.dispose()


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
    schedules: bool = True
    locale: str = "en"
    files: "FileSettings | None" = None
    secret_key: bytes | None = None
    secret_key_old: bytes | None = None


def _file_settings(parser: argparse.ArgumentParser) -> "FileSettings":
    from .file_settings import read_files

    found, problems = read_files(os.environ)
    if problems:
        parser.error("; ".join(problems))
    return found


def _worker(url: str, plugins: _Plugins, settings: _WorkerSettings) -> int:
    from .service import Scheduler
    from .storage import Database

    try:  # as the engine and the app keep them (M8 spec §6.1), for `files.cleanup`
        store = settings.files.store() if settings.files else None
    except ValueError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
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
            schedules=settings.schedules,
            locale=settings.locale,
            files=store,
        )
        if not _up_to_date(database.engine, scheduler.plugins):
            return 1
        problem = _keyed(scheduler, settings)
        if problem is not None:
            print(f"error: {problem}", file=sys.stderr)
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
        if not settings.schedules:
            notes.append("periodic schedules off")
        if settings.files and settings.files.kind != "off":
            notes.append(f"files {settings.files.kind}")
        if scheduler.secrets is not None:
            notes.append("secret key set")

        # The worker's loop catches a stop and waits for its jobs; one that comes before the loop runs, again during
        # that wait, or while the handlers change, ends here.
        with contextlib.suppress(KeyboardInterrupt), stops_raise():
            print(f"worker started ({'; '.join(notes)})", flush=True)  # from here on a stop is graceful
            scheduler.run_worker()
        print("worker stopped", flush=True)
        return 1 if scheduler.worker_left_jobs else 0  # its log names them
    finally:
        with stops_ignored():
            database.engine.dispose()


def _keyed(scheduler: "Scheduler", settings: _WorkerSettings) -> str | None:
    """Give the scheduler the API's key, checked against the database as `serve` checks it (M9 spec §2.5); without
    one, make sure nothing is sealed. None when the worker may start, else why not."""
    from .secrets import SecretBox, SecretError, check_fingerprint

    if settings.secret_key is None:
        sealed = _sealed(scheduler)
        if sealed is None:
            return None
        return (
            f"{sealed}, and this worker has no key: give it the API's key as {ENV_SECRET_KEY} (or "
            f"{ENV_SECRET_KEY}_FILE)"
        )
    box = SecretBox(settings.secret_key, settings.secret_key_old)
    try:
        warning = check_fingerprint(scheduler.db, box)
    except SecretError as error:
        return str(error)
    if warning is not None:
        print(f"warning: {warning}", file=sys.stderr)
    scheduler.secrets = box
    return None


def _sealed(scheduler: "Scheduler") -> str | None:
    """What says the database's secrets are sealed with a key: its key's fingerprint, a sealed webhook secret, or a
    value in a plugin's sealed column; None when nothing does."""
    from sqlalchemy import Text, column, select, table

    from .service.webhooks import PLAIN_PREFIX
    from .storage.models import SecretKeyRow, Webhook

    with scheduler.db.system_write() as connection:
        if connection.scalar(select(SecretKeyRow.id).where(SecretKeyRow.fingerprint.is_not(None)).limit(1)) is not None:
            return "the database's secrets are sealed with a secret key"
        if (
            connection.scalar(select(Webhook.id).where(Webhook.secret.not_like(f"{PLAIN_PREFIX}%")).limit(1))
            is not None
        ):
            return "the database's webhook secrets are sealed with a secret key"
        for where in scheduler.plugins.sealed_columns:
            value = column(where.column, Text())
            found = select(value).select_from(table(where.table, value)).where(value.is_not(None)).limit(1)
            if connection.execute(found).first() is not None:
                return f"{where.table}.{where.column} holds values sealed with a secret key"
    return None


def _key(parser: argparse.ArgumentParser, name: str) -> bytes | None:
    from .secrets import key_from_text

    try:
        text = env.secret(os.environ, name)
    except env.EnvError as error:
        parser.error(str(error))
    if text is None:
        return None
    try:
        return key_from_text(text)
    except ValueError as error:
        parser.error(f"{name}: {error}")


def _rotate(parser: argparse.ArgumentParser, url: str, plugins: _Plugins) -> int:
    from sqlalchemy import inspect

    from .plugins import Plugins
    from .secrets import SecretBox, SecretError, rotate_secrets
    from .storage import Database

    key = _key(parser, ENV_SECRET_KEY)
    old = _key(parser, ENV_SECRET_KEY_OLD)
    if key is None:
        parser.error(f"rotate-secrets needs the new key as {ENV_SECRET_KEY} (or {ENV_SECRET_KEY}_FILE)")
    groups = [list(given()) for _, extension in _extensions() for given in extension.rotators]
    database = Database(url)
    try:
        registry = Plugins(plugins.given, disabled=plugins.disabled)
        if not _up_to_date(database.engine, registry):
            return 1
        present = set(inspect(database.engine).get_table_names())
        extra = [rotator for group in groups for rotator in _host_here(group, present)]
        try:
            changed = rotate_secrets(database, SecretBox(key, old), plugins=registry, extra=extra)
        except SecretError as error:
            print(f"error: {error}", file=sys.stderr)
            return 1
    finally:
        database.engine.dispose()
    print(f"sealed {_counted(changed, 'value')} with the new key; the database now expects it")
    return 0


def _host_here(rotators: "Sequence[Rotator]", present: set[str]) -> "Sequence[Rotator]":
    """A host's rotators (what one `sealed` callable gives), or none where the database has none of the tables they
    name (`tables`): the host's values aren't in it, as in an engine's database where the app is installed too. Of
    those that run, one whose own tables are missing is left out too (`rotate_secrets`)."""
    named = {table for rotator in rotators for table in cast("Sequence[str]", getattr(rotator, "tables", ()))}
    return rotators if not named or named & present else ()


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
        except ValueError as error:  # a reserved user id, or one a principal can't hold (a NUL character)
            print(f"error: --user {user!r} can't be used: {_first_line(error)}", file=sys.stderr)
            return 1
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


def _first_line(error: Exception) -> str:
    """An error's first line; for Pydantic's, its first error's message (`text can't contain NUL characters`)."""
    from pydantic import ValidationError

    if isinstance(error, ValidationError) and error.errors():
        return error.errors()[0]["msg"]
    text = str(error).strip()
    return text.splitlines()[0] if text else type(error).__name__


def _database_error(error: "SQLAlchemyError") -> str:
    """One line for a database that can't be used: the driver's own words (`unable to open database file`), without
    SQLAlchemy's statement and link."""
    from sqlalchemy.exc import DBAPIError

    cause = error.orig if isinstance(error, DBAPIError) and error.orig is not None else error
    return f"error: the database can't be used: {_first_line(cause)}"


def main(argv: Sequence[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    if getattr(args, _EXTENSION, None) is not None:
        return _run_extension(args)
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
    from sqlalchemy.exc import SQLAlchemyError

    from .plugins import PluginError
    from .plugins.manager import load_installed

    load_installed(plugins.disabled)
    ctrl_c_interrupts()
    try:
        if named == "db upgrade":
            return _upgrade(url, plugins)
        if history is not None:
            return _downgrade(parser, url, plugins, history, args.revision)
        if named == "roles bootstrap":
            return _bootstrap(url, plugins, args.tenant, args.user, args.reset_owner_role)
        if named == "rotate-secrets":
            return _rotate(parser, url, plugins)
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
            schedules=_from_environment(parser, ENV_SCHEDULES, "true", _flag),
            locale=_from_environment(parser, ENV_LOCALE, "en", _locale),
            files=_file_settings(parser),
            secret_key=_key(parser, ENV_SECRET_KEY),
            secret_key_old=_key(parser, ENV_SECRET_KEY_OLD),
        )
        if settings.secret_key_old is not None and settings.secret_key is None:
            parser.error(f"{ENV_SECRET_KEY_OLD}: give {ENV_SECRET_KEY} too: the old key is read only while rotating")
        if settings.secret_key_old is not None and settings.secret_key_old == settings.secret_key:
            parser.error(
                f"{ENV_SECRET_KEY_OLD}: it is {ENV_SECRET_KEY} itself: give the key it replaces, or leave it out"
            )
        return _worker(url, plugins, settings)
    except PluginError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    except SQLAlchemyError as error:
        if named == "worker":
            raise  # a long run's failure keeps its traceback for the log
        print(_database_error(error), file=sys.stderr)
        return 1


def run() -> None:
    """The `open-scheduler` command, once this module has loaded (`__main__`): `main`, whose exit code no late stop
    changes. Ctrl+C where the command itself doesn't take it is a line and the exit code shells know, 130."""
    stops_begin()
    try:
        code = main()
        stops_end(code)
    except KeyboardInterrupt:
        code = 130
        stops_end(code, "error: stopped")
    sys.exit(code)


if __name__ == "__main__":
    run()
