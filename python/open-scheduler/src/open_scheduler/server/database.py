"""The database at the engine's start (M6 spec §3.5): migrated, or checked that it's up to date, and refused when a
newer engine migrated it; and `/readyz`'s answer. No uvicorn needed.

On PostgreSQL the migration holds an advisory lock, so engines that start at once migrate one after another and the
later ones find nothing to do. It's tried every half second rather than waited for in the database, so a signal stops
an engine that waits; it's held on a connection of its own in autocommit, which an idle-in-transaction timeout can't
end. On SQLite, one engine per database file migrates (the docs say so)."""

import hashlib
import logging
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from alembic.script import ScriptDirectory
from alembic.util import CommandError
from sqlalchemy import Connection, String, column, inspect, select, table, text
from sqlalchemy.exc import SQLAlchemyError

from ..storage import Database
from ..storage.migrate import (
    CORE_HISTORY,
    VERSION_TABLE,
    alembic_config,
    migrate_histories,
    plugin_config,
    plugin_version_table,
)

if TYPE_CHECKING:
    from ..plugins import Plugins

__all__ = ["MIGRATION_LOCK", "DatabaseNotReady", "Histories", "prepare_database", "readiness"]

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
    """The migration histories of the core and of `plugins`' plugins with tables, read from disk once."""

    def __init__(self, plugins: "Plugins") -> None:
        self.plugins = plugins
        found = [_History(CORE_HISTORY, VERSION_TABLE, ScriptDirectory.from_config(alembic_config()))]
        for name, directory in sorted(plugins.migrations.items()):
            config = plugin_config(None, name, directory)
            found.append(_History(name, plugin_version_table(name), ScriptDirectory.from_config(config)))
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


def _check(database: Database, histories: Histories, *, migrate: bool) -> None:
    with database.engine.connect() as connection:
        newer, behind = histories.state(connection)
    if newer:
        raise DatabaseNotReady(_newer(newer))
    if behind and not migrate:
        raise DatabaseNotReady(
            f"the database isn't up to date ({'; '.join(behind)}): run `open-scheduler db upgrade` with the same "
            "plugins first"
        )
    if behind:
        migrate_histories(database.engine, histories.plugins)


def prepare_database(database: Database, plugins: "Plugins", *, migrate: bool) -> None:
    """Bring the database to this engine's version (`migrate`), or check that it is; `DatabaseNotReady` when it can't
    be: a database newer than the engine, or one behind it without `migrate`. `plugins` is a registry without hooks
    (`Plugins(given, disabled=...)`, as `db upgrade` builds it), so a plugin the API leaves out for want of a hook
    still gets its tables, as `worker` expects."""
    histories = Histories(plugins)
    if not migrate or database.dialect_name != "postgresql":
        _check(database, histories, migrate=migrate)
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


def readiness(database: Database, plugins: "Plugins", histories: Histories | None = None) -> str | None:
    """Why the database isn't ready for this engine, or None when it is (spec §3.3): it answers, and no history is
    behind. A newer one counts as ready: a newer engine migrated it during a rolling upgrade, and migrations within a
    minor version only add. `histories`: read once by the caller, so each probe reads only the database."""
    found = histories or Histories(plugins)
    try:
        with database.engine.connect() as connection:
            _, behind = found.state(connection)
    except (SQLAlchemyError, OSError) as error:
        return f"the database doesn't answer ({type(error).__name__})"
    if behind:
        return f"the database isn't up to date ({'; '.join(behind)})"
    return None
