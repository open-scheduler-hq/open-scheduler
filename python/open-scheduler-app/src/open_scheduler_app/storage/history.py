"""The app's Alembic history (M7 spec §4.4): its own scripts and version table, upgraded by the library's
`prepare_database(..., extra=[APP_HISTORY])` after the library's and its plugins', under the same lock."""

from pathlib import Path
from typing import Any, Final

from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from sqlalchemy import Connection, Engine

from open_scheduler.server import MigrationHistory

from .models import Base

__all__ = ["APP_HISTORY", "VERSION_TABLE", "include_name", "include_object", "schema_diff"]

VERSION_TABLE: Final = "osa_alembic_version"
_PREFIX: Final = "osa_"
_SCRIPTS: Final = Path(__file__).parent / "migrations"


def _own(name: str | None) -> bool:
    return name is not None and name.startswith(_PREFIX) and name != VERSION_TABLE


def include_name(name: str | None, type_: str, parent_names: Any) -> bool:
    """The database's tables that take part in the app's migrations: its `osa_` ones only."""
    if type_ == "schema":
        return True
    if type_ == "table":
        return _own(name)
    table = parent_names.get("table_name")
    return table is None or table.startswith(_PREFIX)


def include_object(object_: object, name: str | None, type_: str, reflected: bool, compare_to: object) -> bool:
    return type_ != "table" or _own(name)


def _config(connection: Connection | None) -> Config:
    config = Config()
    config.set_main_option("script_location", str(_SCRIPTS))
    config.set_main_option("path_separator", "os")
    config.attributes["connection"] = connection
    return config


APP_HISTORY: Final = MigrationHistory("app", VERSION_TABLE, _config)


def schema_diff(engine: Engine) -> list[Any]:
    """Differences between the database's `osa_` tables and the app's models; empty when the schema is current."""
    with engine.connect() as connection:
        context = MigrationContext.configure(
            connection,
            opts={
                "include_name": include_name,
                "include_object": include_object,
                "version_table": VERSION_TABLE,
                "compare_type": True,
            },
        )
        return list(compare_metadata(context, Base.metadata))
