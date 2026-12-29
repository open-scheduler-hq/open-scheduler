"""Alembic, configured in code: the core's history (`os_alembic_version`) and each plugin's own
(`osp_<plugin>_alembic_version`, M4 spec §6). Each history sees only its own tables, in the database and in the models;
none sees the host's."""

import hashlib
import logging
import sqlite3
import threading
import time
from collections.abc import Callable, Collection, Generator, MutableMapping, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final, Literal, cast

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError, PendingRollbackError

if TYPE_CHECKING:
    from ..plugins import Plugins

__all__ = [
    "CORE_HISTORY",
    "MIGRATIONS_DIR",
    "MIGRATION_LOCK",
    "PLUGIN_MIGRATIONS_DIR",
    "VERSION_TABLE",
    "alembic_config",
    "downgrade_plugin",
    "include_name",
    "include_object",
    "migrate",
    "migrate_histories",
    "migration_connection",
    "migration_lock",
    "plugin_config",
    "plugin_filters",
    "plugin_version_table",
    "revisions",
    "schema_diff",
]

MIGRATIONS_DIR = Path(__file__).parent / "migrations"
PLUGIN_MIGRATIONS_DIR = Path(__file__).parent / "plugin_migrations"  # the environment every plugin's history runs in
VERSION_TABLE = "os_alembic_version"
CORE_HISTORY: Final = "open-scheduler"  # the core's history, among the plugins' in `revisions`
_PREFIX = "os_"
# pg_advisory_lock's key: 64 bits of a hash of a name of our own, the same in every engine and host.
MIGRATION_LOCK: Final = int.from_bytes(hashlib.sha256(b"open-scheduler:migrate").digest()[:8], "big", signed=True)
_POLL_S: Final = 0.5
SECOND_CONNECTION_S: Final = 10.0
"""How long the migration waits for its second connection, whatever the engine's pool would wait."""
_log = logging.getLogger(__name__)


ParentNames = MutableMapping[Literal["schema_name", "table_name", "schema_qualified_table_name"], str | None]
IncludeName = Callable[[str | None, str, ParentNames], bool]
IncludeObject = Callable[[Any, str | None, str, bool, Any], bool]


def _own(name: str | None, prefix: str, version_table: str) -> bool:
    return name is not None and name.startswith(prefix) and name != version_table


def include_name(name: str | None, type_: str, parent_names: ParentNames) -> bool:
    """The tables in the database that take part in the core's migrations: our `os_` ones (and their columns, indexes
    and constraints), not the host's, nor the plugins' `osp_` ones."""
    if type_ == "schema":
        return True
    if type_ == "table":
        return _own(name, _PREFIX, VERSION_TABLE)
    table = parent_names.get("table_name")
    return table is None or table.startswith(_PREFIX)


def include_object(object_: object, name: str | None, type_: str, reflected: bool, compare_to: object) -> bool:
    """The tables in the models that take part in the core's migrations: the plugins' models are on the same `Base`,
    and only `os_` tables are the core's."""
    return type_ != "table" or _own(name, _PREFIX, VERSION_TABLE)


def plugin_version_table(plugin: str) -> str:
    return f"osp_{plugin}_alembic_version"


def plugin_filters(plugin: str) -> tuple[IncludeName, IncludeObject]:
    """`include_name` and `include_object` for a plugin's history: its `osp_<plugin>_` tables, but not its version
    table, in the database and in the models."""
    prefix, version_table = f"osp_{plugin}_", plugin_version_table(plugin)

    def include_plugin_name(name: str | None, type_: str, parent_names: ParentNames) -> bool:
        if type_ == "schema":
            return True
        if type_ == "table":
            return _own(name, prefix, version_table)
        table = parent_names.get("table_name")
        return table is None or table.startswith(prefix)

    def include_plugin_object(
        object_: object, name: str | None, type_: str, reflected: bool, compare_to: object
    ) -> bool:
        return type_ != "table" or _own(name, prefix, version_table)

    return include_plugin_name, include_plugin_object


def alembic_config(connection: Connection | None = None) -> Config:
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIR))
    config.set_main_option("path_separator", "os")
    config.attributes["connection"] = connection
    return config


def plugin_config(connection: Connection | None, name: str, directory: Path) -> Config:
    """The Alembic config of a plugin's history: the library's environment (`plugin_migrations/`) with the plugin's
    revision files in `directory`."""
    config = Config()
    config.set_main_option("script_location", str(PLUGIN_MIGRATIONS_DIR))
    config.set_main_option("version_locations", str(directory).replace("%", "%%"))  # ConfigParser interpolates %
    config.set_main_option("path_separator", "os")
    config.attributes["connection"] = connection
    config.attributes["plugin"] = name
    return config


@contextmanager
def migration_connection(engine: Engine) -> Generator[Connection]:
    """A connection, in a transaction, to run Alembic commands on.

    SQLite rebuilds a table to change its constraints, and dropping the old table fails while foreign keys are on and
    other rows point at it. So on SQLite they're off while the migration runs (the setting can only change outside a
    transaction); if they were on, every foreign key is checked before the commit, and they're on again afterwards.
    Python's sqlite3 opens transactions only for DML, so each CREATE TABLE would commit at once and a failure or a stop
    halfway would leave tables without their version row; an explicit BEGIN IMMEDIATE holds the DDL too, and takes
    the write lock, so the whole history commits or none of it.

    A stop comes out as itself: SQLAlchemy closes the connection at a KeyboardInterrupt, and Alembic, halfway through
    rebuilding a table, then fails to drop its new one there, with an error that would hide the stop.
    """
    try:
        with _in_a_transaction(engine) as connection:
            yield connection
    except PendingRollbackError as error:
        behind = error.__context__
        while behind is not None and not isinstance(behind, KeyboardInterrupt):
            behind = behind.__context__
        if behind is None:
            raise
        raise behind from None


@contextmanager
def _in_a_transaction(engine: Engine) -> Generator[Connection]:
    with engine.connect() as connection:
        if engine.dialect.name != "sqlite":
            with connection.begin():
                yield connection
            return
        dbapi = cast(sqlite3.Connection, connection.connection.dbapi_connection)
        was_on = _foreign_keys_on(dbapi)
        if was_on:
            dbapi.execute("PRAGMA foreign_keys = OFF")
            if _foreign_keys_on(dbapi):
                raise RuntimeError("can't turn off SQLite foreign keys to migrate: the connection is in a transaction")
        try:
            with connection.begin():
                if not dbapi.in_transaction:
                    dbapi.execute("BEGIN IMMEDIATE")
                yield connection
                if was_on and (broken := connection.exec_driver_sql("PRAGMA foreign_key_check").fetchall()):
                    raise RuntimeError(f"the migration left foreign keys that point nowhere: {broken[:5]}")
        finally:
            # A KeyboardInterrupt makes SQLAlchemy invalidate the connection, closing it (and so rolling back).
            if was_on and not connection.invalidated:
                dbapi.execute("PRAGMA foreign_keys = ON")


@contextmanager
def migration_lock(engine: Engine) -> Generator[None]:
    """Holds PostgreSQL's advisory lock `MIGRATION_LOCK` while the block runs, so processes that migrate at once do it
    one after another and the later ones find nothing to do. It's tried every half
    second rather than waited for in the database, so a signal stops a process that waits; it's held on a connection
    of its own in autocommit, which an idle-in-transaction timeout can't end, so the engine must give two at once:
    `RuntimeError` when it doesn't within `SECOND_CONNECTION_S`. Nothing on SQLite, where one process per database file
    migrates."""
    if engine.dialect.name != "postgresql":
        yield
        return
    with engine.connect() as connection:
        _check_a_second_connection(engine, connection)
        lock = connection.execution_options(isolation_level="AUTOCOMMIT")
        waiting = False
        while not lock.execute(text("SELECT pg_try_advisory_lock(:key)"), {"key": MIGRATION_LOCK}).scalar_one():
            if not waiting:
                _log.info("waiting for another engine's migration of the database")
                waiting = True
            time.sleep(_POLL_S)
        try:
            yield
        finally:
            lock.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": MIGRATION_LOCK})


def _check_a_second_connection(engine: Engine, first: Connection) -> None:
    """Whether `engine` gives a connection besides `first`, on which the migration runs while `first` holds the lock.
    A pool of one would make it wait for the pool's timeout, which may be long, so a thread asks; once `first` is
    given back, a thread still waiting gets that one and gives it back too. A pool that shares one connection
    (`StaticPool`) would run the migration in the lock's autocommit, so a stop halfway would leave half of it. The
    database's own refusal (too many clients, say) is raised as it is."""
    given = threading.Event()
    failed: list[Exception] = []

    def ask() -> None:
        try:
            with engine.connect():
                given.set()
        except Exception as error:  # the pool's, or the database's: told below
            failed.append(error)

    asking = threading.Thread(target=ask, name="open-scheduler-migrate-second-connection", daemon=True)
    asking.start()
    asking.join(SECOND_CONNECTION_S)
    if given.is_set():
        with engine.connect() as second:  # in this thread, where the migration runs: a pool may give one per thread
            if second.connection.dbapi_connection is not first.connection.dbapi_connection:
                return
    if failed and isinstance(failed[0], DBAPIError):
        raise failed[0]
    raise RuntimeError(
        "migrating a PostgreSQL database needs two database connections at once, one to hold the migration lock and "
        "one to migrate on, and the engine gives only one: give its pool room for two (such as pool_size=1, "
        "max_overflow=1), or migrate with an engine of its own"
    ) from (failed[0] if failed else None)


def _foreign_keys_on(dbapi: sqlite3.Connection) -> bool:
    row = dbapi.execute("PRAGMA foreign_keys").fetchone()
    return row is not None and row[0] == 1


def migrate(
    engine: Engine,
    *,
    plugins: Sequence[object] = (),
    disabled_plugins: Collection[str] = (),
    load_entry_points: bool = True,
) -> None:
    """Bring the core's tables, then each active plugin's, to their latest version (M4 spec §6). Safe to run on every
    start, in several processes at once (on PostgreSQL they take turns: `migration_lock`); the host's tables are
    untouched. On PostgreSQL `engine` must give two connections at once, one for the lock and one to migrate on:
    `RuntimeError` when it gives only one. The plugins are those `create_app()` gets with the same arguments: the
    built-in and installed ones (`load_entry_points=False` skips the installed ones), the plugin objects in `plugins`,
    less `disabled_plugins`. Without the host's hooks, no plugin leaves itself out."""
    from ..plugins import Plugins  # the plugin package imports storage: not at module level

    migrate_histories(engine, Plugins(plugins, load_entry_points=load_entry_points, disabled=disabled_plugins))


def migrate_histories(engine: Engine, registry: "Plugins", *, locked: bool = False) -> None:
    """The core's history to its head, then the history of each of `registry`'s plugins with migrations, in name order,
    each in a transaction of its own: a plugin's failing revision leaves the core, and the plugins before it,
    migrated. On PostgreSQL under `migration_lock`, unless the caller holds it already (`locked`); each history reads
    its version once the lock is held."""
    if not locked:
        with migration_lock(engine):
            migrate_histories(engine, registry, locked=True)
        return
    with migration_connection(engine) as connection:
        command.upgrade(alembic_config(connection), "head")
    for name, directory in sorted(registry.migrations.items()):
        with migration_connection(engine) as connection:
            command.upgrade(plugin_config(connection, name, directory), "head")


def revisions(engine: Engine, registry: "Plugins") -> dict[str, tuple[str | None, str | None]]:
    """Each history's revision in the database (None: not migrated yet) and its latest one: the core's under
    `open-scheduler`, then each of `registry`'s plugins with migrations under its name."""
    histories = [(CORE_HISTORY, VERSION_TABLE, alembic_config())]
    histories += [
        (name, plugin_version_table(name), plugin_config(None, name, directory))
        for name, directory in sorted(registry.migrations.items())
    ]
    found: dict[str, tuple[str | None, str | None]] = {}
    with engine.connect() as connection:
        for name, version_table, config in histories:
            current = MigrationContext.configure(connection, opts={"version_table": version_table})
            found[name] = (current.get_current_revision(), ScriptDirectory.from_config(config).get_current_head())
    return found


def downgrade_plugin(engine: Engine, registry: "Plugins", name: str, revision: str) -> None:
    """Take a plugin's tables back to `revision` of its history. `base` drops them all, and its version table, so that
    nothing of the plugin is left (M4 spec §6: run it before uninstalling the plugin). Raises `ValueError` for a plugin
    that `registry` doesn't run, or that has no migrations."""
    directory = registry.migrations.get(name)
    if directory is None:
        raise ValueError(f"no active plugin {name!r} has migrations")
    with migration_connection(engine) as connection:
        command.downgrade(plugin_config(connection, name, directory), revision)
        if revision == "base":
            connection.exec_driver_sql(f'DROP TABLE IF EXISTS "{plugin_version_table(name)}"')


def schema_diff(engine: Engine, plugin: str | None = None) -> list[Any]:
    """Differences between the database and the models; empty when the schema is current. The core's tables, or with
    `plugin` that plugin's `osp_<plugin>_` ones: how a plugin's tests check its models against its revisions."""
    from .base import Base  # the package import has registered every model

    if plugin is None:
        names, objects, version_table = include_name, include_object, VERSION_TABLE
    else:
        (names, objects), version_table = plugin_filters(plugin), plugin_version_table(plugin)
    with engine.connect() as connection:
        context = MigrationContext.configure(
            connection,
            opts={
                "include_name": names,
                "include_object": objects,
                "version_table": version_table,
                "compare_type": True,
            },
        )
        return list(compare_metadata(context, Base.metadata))
