"""Storage: SQLAlchemy models, the automatic tenant filter, the write lock and migrations (spec §2, §4.4). A plugin's
models subclass `Base` with `Record` (or `SystemTable`), in tables named `osp_<plugin>_…` (M4 spec §6), with the
library's column types where they need them: `UTCDateTime` (aware UTC times on every database) and `JSONType` (JSONB on
PostgreSQL)."""

from .base import Base, Record, SystemTable, TenantScoped
from .db import NOTE_WAIT, Database, database_busy, lowercase, write_conflict
from .migrate import migrate, schema_diff
from .ordering import by_name, name_key
from .tenant import CrossTenantError, OSSession, TenantNotSetError, session_tenant
from .types import JSONType, UTCDateTime

__all__ = [
    "NOTE_WAIT",
    "Base",
    "CrossTenantError",
    "Database",
    "JSONType",
    "OSSession",
    "Record",
    "SystemTable",
    "TenantNotSetError",
    "TenantScoped",
    "UTCDateTime",
    "by_name",
    "database_busy",
    "lowercase",
    "migrate",
    "name_key",
    "schema_diff",
    "session_tenant",
    "write_conflict",
]
