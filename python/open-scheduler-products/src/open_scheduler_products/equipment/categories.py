"""Equipment's categories (M10 spec §6.2): each a resource type and a booking type of its own, made together from a
preset, and the plugin's row of the two. The setup, the sample organization and the catalogue make them alike."""

import uuid
from typing import Final

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from open_scheduler.errors import InUse, NotFound, SchedulerError
from open_scheduler.schemas import BookingTypeIn, BookingTypePatch, ResourceOut, ResourceTypeIn
from open_scheduler.service import SchedulerSession

from ..models import EquipmentCategoryRow, EquipmentItemRow, QualificationRow
from .hours import HOURS_ID, NotReady, delete_own_calendar
from .presets import QUALIFIED, Preset, booking_type, localized, resource_type

__all__ = [
    "EQUIPMENT",
    "MAINTENANCE_ID",
    "CategoryInUse",
    "NotACategory",
    "NotAnItem",
    "add_category",
    "categories",
    "category_external_id",
    "category_row",
    "delete_category",
    "delete_item_rows",
    "equipment_workspace_id",
    "item_of",
    "maintenance_type",
    "mark_item",
    "restore_rule",
]

EQUIPMENT: Final = "products.equipment"
MAINTENANCE_ID: Final = "products.maintenance"


class NotACategory(NotFound):
    default_code = "products.not_a_category"


class NotAnItem(NotFound):
    default_code = "products.not_an_item"


class CategoryInUse(SchedulerError):
    status = 409
    default_code = "products.category_in_use"


def category_external_id(preset: Preset) -> str:
    return f"products.category.{preset}"


def equipment_workspace_id(session: SchedulerSession) -> uuid.UUID:
    """The Equipment workspace's id; 409 without Equipment."""
    found = session.products.workspace_ids().get(EQUIPMENT)
    if found is None:
        raise NotReady("Equipment & rooms isn't added to this organization")
    return found


def categories(s: Session) -> list[EquipmentCategoryRow]:
    return list(s.scalars(select(EquipmentCategoryRow).order_by(EquipmentCategoryRow.created_at)))


def maintenance_type(session: SchedulerSession, workspace_id: uuid.UUID) -> uuid.UUID | None:
    found = session.booking_types.list(workspace_id, external_id=MAINTENANCE_ID, limit=1).items
    return found[0].id if found else None


def add_category(
    session: SchedulerSession,
    workspace_id: uuid.UUID,
    name: str,
    preset: Preset,
    *,
    language: str = "en",
    external_id: str | None = None,
) -> EquipmentCategoryRow:
    """Make a category, in the write that is running. With `external_id` (the wizard's presets), a resource type or a
    booking type of the workspace that has it already is taken as it is: the sample organization's, or a type an
    earlier Equipment left with its items. Maintenance may block its items too."""
    hours = session.calendars.list(external_id=HOURS_ID, limit=1).items
    kinds = session.resource_types.list(external_id=external_id, limit=1).items if external_id else []
    kind = (
        kinds[0]
        if kinds
        else session.resource_types.create(
            ResourceTypeIn(
                name=name,
                calendar_id=hours[0].id if hours else None,
                external_id=external_id,
                **localized(resource_type(preset), language),
            )
        )
    )
    types = session.booking_types.list(workspace_id, external_id=external_id, limit=1).items if external_id else []
    booked = (
        types[0]
        if types
        else session.booking_types.create(
            BookingTypeIn(
                workspace_id=workspace_id,
                name=name,
                resource_type_ids=[kind.id],
                external_id=external_id,
                **localized(booking_type(preset), language),
            )
        )
    )
    maintenance = maintenance_type(session, workspace_id)
    if maintenance is not None:
        blocked = session.booking_types.get(maintenance).resource_type_ids
        if kind.id not in blocked:
            session.booking_types.update(maintenance, BookingTypePatch(resource_type_ids=[*blocked, kind.id]))
    row = EquipmentCategoryRow(
        workspace_id=workspace_id, resource_type_id=kind.id, booking_type_id=booked.id, preset=preset
    )
    with session.write() as s:
        s.add(row)
        s.flush()
    return row


def category_row(s: Session, resource_type_id: uuid.UUID) -> EquipmentCategoryRow:
    row = s.scalars(
        select(EquipmentCategoryRow).where(EquipmentCategoryRow.resource_type_id == resource_type_id)
    ).first()
    if row is None:
        raise NotACategory("no category has this id")
    return row


def item_of(session: SchedulerSession, resource_id: uuid.UUID) -> tuple[ResourceOut, EquipmentCategoryRow]:
    """The item with its category; 404 for a resource of any other type, and for a row that is somebody's account."""
    try:
        item = session.resources.get(resource_id)
        if item.user_id is not None:
            raise NotAnItem("this is somebody's row, not an item")
        with session.read() as s:
            return item, category_row(s, item.resource_type_id)
    except NotFound:
        raise NotAnItem("no item has this id") from None


def restore_rule(session: SchedulerSession, row: EquipmentCategoryRow) -> None:
    """Put `products.qualified` back on the category's booking type if an admin removed it: a mark without it would do
    nothing."""
    rules = [r.model_dump(mode="json") for r in session.booking_types.get(row.booking_type_id).rules]
    if any(r["kind"] == "plugin" and r["name"] == QUALIFIED["name"] for r in rules):
        return
    patch = BookingTypePatch.model_validate({"rules": [*rules, QUALIFIED]})
    session.booking_types.update(row.booking_type_id, patch)


def mark_item(session: SchedulerSession, resource_id: uuid.UUID, required: bool) -> None:
    item, category = item_of(session, resource_id)
    with session.write() as s:
        row = s.scalars(select(EquipmentItemRow).where(EquipmentItemRow.resource_id == item.id)).first()
        if required and row is None:
            s.add(EquipmentItemRow(resource_id=item.id))
        elif not required and row is not None:
            s.delete(row)
        s.flush()
    if required:
        restore_rule(session, category)


def delete_category(session: SchedulerSession, row: EquipmentCategoryRow) -> None:
    """Delete the category's row, then both its types, its own hours and its qualifications, in the write that is
    running; refused while it has items, or bookings of items since moved to another category."""
    kind, booked, workspace_id = row.resource_type_id, row.booking_type_id, row.workspace_id
    maintenance = maintenance_type(session, workspace_id)
    with session.write() as s:
        s.delete(row)  # first: the plugin's own guard keeps the types of a category
        s.execute(delete(QualificationRow).where(QualificationRow.target_id == kind))
        s.flush()
    if maintenance is not None:
        blocked = session.booking_types.get(maintenance).resource_type_ids
        if kind in blocked:
            left = BookingTypePatch(resource_type_ids=[id for id in blocked if id != kind])
            session.booking_types.update(maintenance, left)
    try:
        session.booking_types.delete(booked)
        session.resource_types.delete(kind)
    except InUse:
        raise CategoryInUse("the category still has items or bookings") from None
    delete_own_calendar(session, kind)


def delete_item_rows(session: SchedulerSession, resource_id: uuid.UUID) -> None:
    """What the plugin keeps of an item that is gone."""
    with session.write() as s:
        s.execute(delete(EquipmentItemRow).where(EquipmentItemRow.resource_id == resource_id))
        s.execute(delete(QualificationRow).where(QualificationRow.target_id == resource_id))
