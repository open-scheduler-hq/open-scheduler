"""Storage: SQLAlchemy models, the automatic tenant filter, the write lock and migrations (spec §2, §4.4). A plugin's
models subclass `Base` with `Record` (or `SystemTable`), in tables named `osp_<plugin>_…` (M4 spec §6)."""

from .base import Base, Record, SystemTable, TenantScoped
from .db import Database
from .migrate import migrate, schema_diff
from .tenant import CrossTenantError, OSSession, TenantNotSetError, session_tenant

__all__ = [
    "Base",
    "CrossTenantError",
    "Database",
    "OSSession",
    "Record",
    "SystemTable",
    "TenantNotSetError",
    "TenantScoped",
    "migrate",
    "schema_diff",
    "session_tenant",
]
