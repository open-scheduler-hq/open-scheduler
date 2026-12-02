"""Alembic, configured in code: our own history (`os_alembic_version`) that ignores the host's tables."""

from collections.abc import MutableMapping
from pathlib import Path
from typing import Any, Literal

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from sqlalchemy import Engine
from sqlalchemy.engine import Connection

__all__ = ["MIGRATIONS_DIR", "VERSION_TABLE", "alembic_config", "include_name", "migrate", "schema_diff"]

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


def migrate(engine: Engine) -> None:
    """Bring our tables to the latest version. Safe to run on every start; the host's tables are untouched."""
    with engine.begin() as connection:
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
