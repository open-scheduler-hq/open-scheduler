"""Importing items (M10 spec §6.3, §3.13): the core's resource import of one category's type as the caller, matched by
external id, into Equipment's tree (a row's `path` names its groups); all rows or none."""

import uuid

from pydantic import BaseModel, ConfigDict, Field

from open_scheduler.data_out.csv_import import import_resources
from open_scheduler.schemas import IMPORT_MAX_CHARS, ResourceImportOut
from open_scheduler.service import SchedulerSession

from .categories import category_row, equipment_workspace_id

__all__ = ["ItemsImportIn", "import_items"]


class ItemsImportIn(BaseModel):
    """`csv`: the file, comma or semicolon, its columns those of the core's import (`external_id`, `name`, `path`,
    `capacity`, `description`, `field.<key>`); `columns`: its own headers mapped to those; `dry_run`: check everything,
    keep nothing."""

    model_config = ConfigDict(extra="forbid")

    category_id: uuid.UUID
    csv: str = Field(max_length=IMPORT_MAX_CHARS)
    columns: dict[str, str] | None = Field(default=None, max_length=500)
    dry_run: bool = False


def import_items(session: SchedulerSession, data: ItemsImportIn, *, permission: str) -> ResourceImportOut:
    """Import a category's items in one write, once the caller holds `permission` (the catalogue's); 404
    `products.not_a_category` for a type that isn't a category."""
    with session.write() as s:
        workspace = equipment_workspace_id(session)
        session.authorize(permission)
        row = category_row(s, data.category_id)
        return import_resources(
            session,
            csv=data.csv,
            resource_type_id=row.resource_type_id,
            match="external_id",
            workspace_id=workspace,
            columns=data.columns or None,
            dry_run=data.dry_run,
        )
