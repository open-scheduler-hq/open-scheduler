"""The database at the engine's start (M6 spec §3.5): migrated, or checked that it's up to date, and refused when a
newer engine migrated it; and `/readyz`'s answer. No uvicorn needed.

On PostgreSQL the migration holds an advisory lock, so engines that start at once migrate one after another and the
later ones find nothing to do. It's tried every half second rather than waited for in the database, so a signal stops
an engine that waits; it's held on a connection of its own in autocommit, which an idle-in-transaction timeout can't
end. On SQLite, one engine per database file migrates (the docs say so)."""

import hashlib
import logging
import os
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Final

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.util import CommandError
from sqlalchemy import Connection, Engine, String, column, inspect, select, table, text
from sqlalchemy.exc import SQLAlchemyError

from .. import env
from ..storage import Database
from ..storage.migrate import (
    CORE_HISTORY,
    VERSION_TABLE,
    alembic_config,
    migrate_histories,
    migration_connection,
    plugin_config,
    plugin_version_table,
)

if TYPE_CHECKING:
    from ..plugins import Plugins

__all__ = ["MIGRATION_LOCK", "DatabaseNotReady", "Histories", "MigrationHistory", "prepare_database", "readiness"]

_log = logging.getLogger(__name__)

# pg_advisory_lock's key: 64 bits of a hash of a name of our own, the same in every engine.
MIGRATION_LOCK: Final = int.from_bytes(hashlib.sha256(b"open-scheduler:migrate").digest()[:8], "big", signed=True)
_POLL_S: Final = 0.5


class DatabaseNotReady(RuntimeError):
    """The engine can't start on this database: `reason` says why and what to do."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class MigrationHistory:
    """A migration history of the host's own, besides the library's and its plugins' (M7 spec §4.1): an app's tables.
    `name` names it in messages; `version_table` is the Alembic version table it keeps, its own; `config(connection)`
    gives its Alembic config, with `connection` (None to read its scripts) in `config.attributes["connection"]` for
    its `env.py` to run on. `prepare_database` upgrades it to its head after the library's and the plugins', under the
    same lock; `readiness` and `ReadinessProbe` check it."""

    name: str
    version_table: str
    config: Callable[[Connection | None], Config]


@dataclass(frozen=True)
class _History:
    name: str
    version_table: str
    scripts: ScriptDirectory

    @property
    def head(self) -> str | None:
        return self.scripts.get_current_head()

    def knows(self, revision: str) -> bool:
        try:
            self.scripts.get_revision(revision)
        except CommandError:  # alembic's way of saying it has no such revision
            return False
        return True


class Histories:
    """The migration histories of the core, of `plugins`' plugins with tables, and the `extra` ones, read from disk
    once."""

    def __init__(self, plugins: "Plugins", extra: Sequence[MigrationHistory] = ()) -> None:
        self.plugins = plugins
        self.extra = tuple(extra)
        names = [history.name for history in self.extra]
        tables = [history.version_table for history in self.extra]
        if len(set(names)) != len(names) or len(set(tables)) != len(tables):
            raise ValueError("each extra migration history needs a name and a version table of its own")
        found = [_History(CORE_HISTORY, VERSION_TABLE, ScriptDirectory.from_config(alembic_config()))]
        for name, directory in sorted(plugins.migrations.items()):
            config = plugin_config(None, name, directory)
            found.append(_History(name, plugin_version_table(name), ScriptDirectory.from_config(config)))
        taken = {history.version_table for history in found}
        for history in self.extra:
            if history.version_table in taken:
                raise ValueError(f"the migration history {history.name!r} uses the version table of another one")
            found.append(
                _History(history.name, history.version_table, ScriptDirectory.from_config(history.config(None)))
            )
        self.histories: tuple[_History, ...] = tuple(found)

    def state(self, connection: Connection) -> tuple[list[str], list[str]]:
        """The histories newer than this engine (`name at revision`) and those behind it (`name: not migrated`,
        `name: at revision, not head`). It reads the version tables itself: alembic's context logs at INFO each time,
        and readiness probes call this every few seconds."""
        newer: list[str] = []
        behind: list[str] = []
        for history in self.histories:
            current, head = _revisions(connection, history.version_table), history.head
            if not current:
                behind.append(f"{history.name}: not migrated")
            elif len(current) > 1:  # the histories are linear: something else wrote there
                behind.append(f"{history.name}: at {', '.join(current)}, not {head}")
            elif not history.knows(current[0]):
                newer.append(f"{history.name} at {current[0]}")
            elif current[0] != head:
                behind.append(f"{history.name}: at {current[0]}, not {head}")
        return newer, behind


def _revisions(connection: Connection, version_table: str) -> list[str]:
    """The revisions in `version_table`, as alembic keeps them; none when it doesn't exist."""
    if not inspect(connection).has_table(version_table):
        return []
    found = connection.execute(select(column("version_num", String)).select_from(table(version_table)))
    return sorted(found.scalars())


def _newer(newer: list[str]) -> str:
    return (
        f"the database is newer than this engine ({'; '.join(newer)}, which this engine doesn't know): a newer engine "
        "migrated it, so run that version, or restore a backup taken before"
    )


UPGRADE_HINT: Final = "open-scheduler db upgrade"
"""The command that brings a database behind the engine up to date; a host with histories of its own names its own."""


def _check(database: Database, histories: Histories, *, migrate: bool, upgrade_hint: str = UPGRADE_HINT) -> None:
    with database.engine.connect() as connection:
        newer, behind = histories.state(connection)
    if newer:
        raise DatabaseNotReady(_newer(newer))
    if behind and not migrate:
        raise DatabaseNotReady(
            f"the database isn't up to date ({'; '.join(behind)}): run `{upgrade_hint}` with the same plugins first"
        )
    if behind:
        migrate_histories(database.engine, histories.plugins)
        _migrate_extra(database.engine, histories.extra)


def _migrate_extra(engine: Engine, extra: Sequence[MigrationHistory]) -> None:
    """Each extra history to its head, in the order given, each in a transaction of its own."""
    for history in extra:
        with migration_connection(engine) as connection:
            command.upgrade(history.config(connection), "head")


def prepare_database(
    database: Database,
    plugins: "Plugins",
    *,
    migrate: bool,
    extra: Sequence[MigrationHistory] = (),
    upgrade_hint: str = UPGRADE_HINT,
) -> None:
    """Bring the database to this engine's version (`migrate`), or check that it is; `DatabaseNotReady` when it can't
    be: a database newer than the engine, or one behind it without `migrate`. `plugins` is a registry without hooks
    (`Plugins(given, disabled=...)`, as `db upgrade` builds it), so a plugin the API leaves out for want of a hook
    still gets its tables, as `worker` expects. `extra`: the host's own histories, upgraded after those, under the
    same PostgreSQL advisory lock. `upgrade_hint`: the command the refusal of a database behind names (`open-scheduler
    db upgrade`, which doesn't know `extra`: a host with histories of its own names the command that migrates them)."""
    histories = Histories(plugins, extra)
    if not migrate or database.dialect_name != "postgresql":
        _check(database, histories, migrate=migrate, upgrade_hint=upgrade_hint)
        return
    with database.engine.connect() as connection:
        lock = connection.execution_options(isolation_level="AUTOCOMMIT")
        waiting = False
        while not lock.execute(text("SELECT pg_try_advisory_lock(:key)"), {"key": MIGRATION_LOCK}).scalar_one():
            if not waiting:
                _log.info("waiting for another engine's migration of the database")
                waiting = True
            time.sleep(_POLL_S)
        try:
            _check(database, histories, migrate=True)
        finally:
            lock.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": MIGRATION_LOCK})


def readiness(
    database: Database,
    plugins: "Plugins",
    histories: Histories | None = None,
    extra: Sequence[MigrationHistory] = (),
) -> str | None:
    """Why the database isn't ready for this engine, or None when it is (spec §3.3): it answers, and no history is
    behind. A newer one counts as ready: a newer engine migrated it during a rolling upgrade, and migrations within a
    minor version only add. `histories`: read once by the caller, so each probe reads only the database; else they
    are read from `plugins` and `extra`, the host's own."""
    found = histories or Histories(plugins, extra)
    try:
        with database.engine.connect() as connection:
            _, behind = found.state(connection)
    except (SQLAlchemyError, OSError) as error:
        return f"the database doesn't answer ({type(error).__name__})"
    if behind:
        return f"the database isn't up to date ({'; '.join(behind)})"
    return None


IMAGE_UID: Final = 10001  # the user the images run as (deploy/engine/Dockerfile)


# --- what's wrong with a database URL before connecting (the engine's `--check`) ---------------------------------


def database_problems(url: str) -> list[str]:
    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import ArgumentError, NoSuchModuleError

    name = env.DATABASE_URL
    try:
        parsed = make_url(url)
    except (ArgumentError, ValueError):
        return [f"{name}: this isn't a database URL (dialect+driver://user:password@host/db)"]
    backend = parsed.get_backend_name()
    if backend == "postgres":
        return [f"{name}: write postgresql+psycopg://…, not postgres://…, which SQLAlchemy doesn't know"]
    if backend not in ("postgresql", "sqlite"):
        return [
            f"{name}: {backend} isn't supported: use PostgreSQL (postgresql+psycopg://user:password@host/db) or "
            "SQLite (sqlite:////data/engine.db)"
        ]
    try:
        parsed.get_dialect().import_dbapi()
    except NoSuchModuleError:
        return [f"{name}: SQLAlchemy has no driver {parsed.drivername!r}: write postgresql+psycopg://… or sqlite:///…"]
    except ImportError:
        if parsed.get_driver_name() == "psycopg":  # postgresql://… too: SQLAlchemy 2.1's default driver
            return [
                f"{name}: PostgreSQL needs psycopg: pip install 'open-scheduler[postgres]', or build the image with "
                "it: --build-arg EXTRAS=jwt,server,postgres for the engine's, --build-arg EXTRAS=postgres for the app's"
            ]
        return [f"{name}: the driver {parsed.get_driver_name()!r} isn't installed"]
    if backend == "sqlite":
        return _sqlite_problems(name, parsed.database)
    return []


def _sqlite_problems(name: str, database: str | None) -> list[str]:
    if not database or database == ":memory:" or database.startswith("file:"):
        return []
    path = Path(database)
    directory = path.parent if str(path.parent) else Path(".")
    if not directory.is_dir():
        return [f"{name}: the directory {directory} doesn't exist: create it, or mount a volume there"]
    if not os.access(directory, os.W_OK | os.X_OK) or (path.exists() and not os.access(path, os.R_OK | os.W_OK)):
        uid = getattr(os, "getuid", lambda: "?")()
        return [
            f"{name}: {directory} isn't writable by this process (uid {uid}): SQLite writes its file and journal "
            f"there. The images run as uid {IMAGE_UID}: give that user the volume (chown {IMAGE_UID})"
        ]
    return []
