"""Helpers for migration tests: tables as an older revision has them, and moving a database to a revision."""

from typing import Any

from alembic import command
from sqlalchemy import Column, MetaData, String, Table, Uuid
from sqlalchemy.engine import Engine

from open_scheduler.storage.migrate import alembic_config, migration_connection
from open_scheduler.storage.types import JSONType, UTCDateTime


def old_table(name: str, *columns: Column[Any], main: bool = True) -> Table:
    """A table as an older revision has it, with the columns a test fills in (every other column is nullable or has a
    server default)."""
    return Table(
        name,
        MetaData(),
        Column("id", Uuid, primary_key=True),
        Column("tenant_id", String(64)),
        *columns,
        *([Column("metadata", JSONType)] if main else []),
        Column("created_at", UTCDateTime),
        Column("updated_at", UTCDateTime),
    )


def to_revision(engine: Engine, revision: str, *, down: bool = False) -> None:
    with migration_connection(engine) as connection:
        (command.downgrade if down else command.upgrade)(alembic_config(connection), revision)
