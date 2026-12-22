"""What `products.catalogue_manage` widens in the core, and what the plugin keeps (M10 spec §6.1). A category is a
resource type the plugin has a row for: what a booking type names doesn't make one, so an equipment admin, who may
edit Equipment's booking types, can't reach another product's types or people."""

import uuid
from typing import Final

from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.errors import SchedulerError
from open_scheduler.hooks import AuthCheck, Write
from open_scheduler.schemas import (
    BookingTypeOut,
    ResourceIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypeOut,
    ResourceTypePatch,
)

from ..models import EquipmentCategoryRow

__all__ = ["KEPT_FIELDS", "CategoryKept", "FieldKept", "keep_categories", "widens_catalogue"]

_ROWS: Final = "products.equipment_categories"
KEPT_FIELDS: Final = {"image": "image", "responsible": "principals"}
"""A category's fields the pages read, with their types: its picture, and the Responsible who approves (M10 spec
§6.1)."""


class CategoryKept(SchedulerError):
    """A category's resource type and booking type go together, in the catalogue (M10 spec §6.2)."""

    status = 409
    default_code = "products.category_kept"


class FieldKept(SchedulerError):
    """A category's picture and Responsible fields can't be removed, nor given another type."""

    status = 409
    default_code = "products.field_kept"


def _rows(read: Session) -> dict[uuid.UUID, uuid.UUID]:
    """The categories' resource types, each with its workspace, read once per operation."""
    if _ROWS not in read.info:
        found = read.execute(select(EquipmentCategoryRow.resource_type_id, EquipmentCategoryRow.workspace_id))
        read.info[_ROWS] = {kind: workspace for kind, workspace in found}
    rows: dict[uuid.UUID, uuid.UUID] = read.info[_ROWS]
    return rows


def widens_catalogue(check: AuthCheck, read: Session) -> bool:
    """Whether a holder of `products.catalogue_manage` may do this: write the items of the categories (never a row
    that is, or becomes, an account), change a category's type, arrange the tree, and upload pictures."""
    target = check.target
    if check.action == "file.write":
        return check.workspace_id is None and bool(_rows(read))
    if check.action == "resource.view_private":
        return isinstance(target, ResourceOut) and _is_item(target, _rows(read))
    if not isinstance(target, Write):
        return False
    if check.action == "node.write":
        return target.workspace_id is not None and target.workspace_id in _rows(read).values()
    if check.action == "resource_type.write":
        record = target.record
        if target.op != "update" or not isinstance(record, ResourceTypeOut):
            return False
        return record.id in _rows(read) and "external_id" not in target.changes
    if check.action == "resource.write":
        return _writes_item(target, _rows(read))
    return False


def _is_item(record: ResourceOut, rows: dict[uuid.UUID, uuid.UUID]) -> bool:
    return record.resource_type_id in rows and record.user_id is None


def _writes_item(write: Write, rows: dict[uuid.UUID, uuid.UUID]) -> bool:
    record, body = write.record, write.body
    if write.op == "create":  # its changes are what the body sends, a null account too
        return isinstance(body, ResourceIn) and body.user_id is None and body.resource_type_id in rows
    if "user_id" in write.changes:
        return False
    if write.op not in ("update", "delete") or not isinstance(record, ResourceOut) or not _is_item(record, rows):
        return False  # an item isn't anonymized: it's nobody
    if "resource_type_id" in write.changes:
        return isinstance(body, ResourcePatch) and body.resource_type_id in rows
    return True


def keep_categories(action: str, write: Write, read: Session) -> None:
    """The guard: neither type of a category is deleted alone (the catalogue's own delete removes the row first), and
    a category keeps its picture and Responsible fields with their types."""
    if write.op == "update":
        _keep_fields(action, write, read)
    if write.op != "delete":
        return
    record = write.record
    if action == "resource_type.write" and isinstance(record, ResourceTypeOut):
        held = select(EquipmentCategoryRow.id).where(EquipmentCategoryRow.resource_type_id == record.id)
    elif action == "booking_type.write" and isinstance(record, BookingTypeOut):
        held = select(EquipmentCategoryRow.id).where(EquipmentCategoryRow.booking_type_id == record.id)
    else:
        return
    if read.scalars(held).first() is not None:
        raise CategoryKept("delete the category in Equipment's catalogue instead")


def _keep_fields(action: str, write: Write, read: Session) -> None:
    record, body = write.record, write.body
    if action != "resource_type.write" or not isinstance(record, ResourceTypeOut):
        return
    if not isinstance(body, ResourceTypePatch) or body.field_defs is None or record.id not in _rows(read):
        return
    before = {d.key: d.type for d in record.field_defs}
    after = {d.key: d.type for d in body.field_defs}
    for key, own in KEPT_FIELDS.items():  # one given another type elsewhere may be set back to its own
        if key in before and (key not in after or (before[key] == own and after[key] != own)):
            raise FieldKept(f"the field {key!r} is one the category's pages use", params={"key": key})
