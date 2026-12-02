"""Alembic, configured in code: our own history (`os_alembic_version`) that ignores the host's tables."""

import sqlite3
from collections.abc import Generator, MutableMapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Literal, cast

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from sqlalchemy import Engine
from sqlalchemy.engine import Connection

__all__ = [
    "MIGRATIONS_DIR",
    "VERSION_TABLE",
    "alembic_config",
    "include_name",
    "migrate",
    "migration_connection",
    "schema_diff",
]

MIGRATIONS_DIR = Path(__file__).parent / "migrations"
VERSION_TABLE = "os_alembic_version"
_PREFIX = "os_"


ParentNames = MutableMapping[Literal["schema_name", "table_name", "schema_qualified_table_name"], str | None]


def include_name(name: str | None, type_: str, parent_names: ParentNames) -> bool:
    """Only our `os_` tables (and their columns, indexes and constraints) take part in migrations."""
    if type_ == "schema":
        return True
    if type_ == "table":
        return name is not None and name.startswith(_PREFIX) and name != VERSION_TABLE
    table = parent_names.get("table_name")
    return table is None or table.startswith(_PREFIX)


def alembic_config(connection: Connection | None = None) -> Config:
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIR))
    config.set_main_option("path_separator", "os")
    config.attributes["connection"] = connection
    return config


@contextmanager
def migration_connection(engine: Engine) -> Generator[Connection]:
    """A connection, in a transaction, to run Alembic commands on.

    SQLite rebuilds a table to change its constraints, and dropping the old table fails while foreign keys are on and
    other rows point at it. So on SQLite they're off while the migration runs (the setting can only change outside a
    transaction); if they were on, every foreign key is checked before the commit, and they're on again afterwards.
    """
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
                yield connection
                if was_on and (broken := connection.exec_driver_sql("PRAGMA foreign_key_check").fetchall()):
                    raise RuntimeError(f"the migration left foreign keys that point nowhere: {broken[:5]}")
        finally:
            if was_on:
                dbapi.execute("PRAGMA foreign_keys = ON")


def _foreign_keys_on(dbapi: sqlite3.Connection) -> bool:
    row = dbapi.execute("PRAGMA foreign_keys").fetchone()
    return row is not None and row[0] == 1


def migrate(engine: Engine) -> None:
    """Bring our tables to the latest version. Safe to run on every start; the host's tables are untouched."""
    with migration_connection(engine) as connection:
        command.upgrade(alembic_config(connection), "head")


def schema_diff(engine: Engine) -> list[Any]:
    """Differences between the database and our models; empty when the schema is current."""
    from .base import Base  # the package import has registered every model

    with engine.connect() as connection:
        context = MigrationContext.configure(
            connection,
            opts={"include_name": include_name, "version_table": VERSION_TABLE, "compare_type": True},
        )
        return list(compare_metadata(context, Base.metadata))
