"""Equipment's routes under `/v1/plugins/products/equipment` (M10 spec §6.2): the categories, the marks "qualification
required" and the opening hours, and an item added with its place in the tree. Changing them is
`products.equipment_catalogue` (`products.catalogue_manage`); changing items, the tree and the booking types' other
settings use the core API."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Final

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import select

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.plugins import Session
from open_scheduler.schemas import (
    BookingOut,
    BookingTypeOut,
    ResourceImportOut,
    ResourceOut,
)
from open_scheduler.service import SchedulerSession

from ..models import EquipmentCategoryRow, EquipmentItemRow
from .catalogue_import import CatalogueImportIn, CatalogueImportOut, ItemsImportIn, import_catalogue, import_items
from .categories import (
    CategoryIn,
    add_category,
    categories,
    category_row,
    delete_category,
    equipment_workspace_id,
    item_of,
    lock_catalogue,
    maintenance_type,
    mark_item,
    name_free,
    rename_category,
    restore_rule,
)
from .find import MAX_FIND_PAGE, FoundPage, find_items
from .groups import delete_group
from .hours import (
    HoursIn,
    HoursOut,
    OwnHoursOut,
    ProductHoursIn,
    ProductHoursOut,
    clear_own_hours,
    followed_hours,
    hours_calendar,
    product_hours,
    set_own_hours,
    set_product_hours,
)
from .item import ItemOut, item_page
from .items import IdsGiven, ItemIn, add_item, give_ids
from .limits import RulesIn, put_category_rules, put_item_rules
from .out_of_service import MAX_ASKED, OutOfServiceIds, out_of_service
from .outages import MAX_OUTAGES, OutageIn, OutagePage, list_outages, reopen, take_out
from .presets import Preset
from .qualifications import (
    MAX_PAGE,
    QualificationChanged,
    QualificationIn,
    QualificationOut,
    QualificationPage,
    QualificationPatch,
    QualificationsLeft,
    change_qualification,
    give_qualification,
    list_qualifications,
    my_qualifications,
    remove_qualification,
)
from .visitors.links import drop_links_of

__all__ = ["add_equipment_routes"]

CATALOGUE: Final = "products.equipment_catalogue"
HANDOVER: Final = "products.equipment_handover"
OUTAGE: Final = "products.equipment_outage"
QUALIFICATIONS: Final = "products.equipment_qualifications"
BOOK_OTHERS: Final = "workspace.book_others"
"""The core's: booking for someone else, which handing items over doesn't include."""


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RequiredIn(_In):
    qualification_required: bool


class CategoryPatch(_In):
    """`name`: the category's, given to its resource type and its booking type together; another category's name is
    409 `products.category_name_taken`. Each left out (or null) stays as it is."""

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)] | None = None
    qualification_required: bool | None = None


class CategoryOut(BaseModel):
    resource_type_id: uuid.UUID
    booking_type_id: uuid.UUID
    name: str  # its resource type's
    preset: Preset
    qualification_required: bool
    own_hours: bool


class RequiredOut(BaseModel):
    qualification_required: bool


class EquipmentOut(BaseModel):
    """Equipment's workspace and categories, the items marked "qualification required" themselves, and what the caller
    may do there, a hint for what a UI shows: which of the plugin's actions, and the core's `workspace.book_others`."""

    workspace_id: uuid.UUID
    maintenance_type_id: uuid.UUID | None
    categories: list[CategoryOut]
    required_items: list[uuid.UUID]
    can: list[str]


def _catalogue(session: SchedulerSession) -> uuid.UUID:
    """Equipment's workspace, once the caller may change the catalogue; 409 without Equipment."""
    workspace = equipment_workspace_id(session)
    session.authorize(CATALOGUE)
    return workspace


def _qualifications(session: SchedulerSession) -> uuid.UUID:
    """Equipment's workspace, once the caller may read and change everyone's qualifications."""
    workspace = equipment_workspace_id(session)
    session.authorize(QUALIFICATIONS, workspace_id=workspace)
    return workspace


def _desk(session: SchedulerSession) -> uuid.UUID:
    """Equipment's workspace, once the caller may take items out of service."""
    workspace = equipment_workspace_id(session)
    session.authorize(OUTAGE, workspace_id=workspace)
    return workspace


def _category(session: SchedulerSession, row: EquipmentCategoryRow, hours: uuid.UUID) -> CategoryOut:
    kind = session.resource_types.get(row.resource_type_id)
    return CategoryOut(
        resource_type_id=row.resource_type_id,
        booking_type_id=row.booking_type_id,
        name=kind.name,
        preset=row.preset,  # type: ignore[arg-type]  # pyright: ignore[reportArgumentType]
        qualification_required=row.qualification_required,
        own_hours=kind.calendar_id != hours,
    )


def _allowed(session: SchedulerSession, action: str, workspace_id: uuid.UUID | None = None) -> bool:
    try:
        session.authorize(action, workspace_id=workspace_id)
    except Forbidden:
        return False
    return True


def add_equipment_routes(found: APIRouter) -> None:
    @found.get("/equipment")
    def get_equipment(session: Session) -> EquipmentOut:
        """Equipment & rooms as its members see it."""
        with session.read() as s:
            workspace = session.workspaces.get(equipment_workspace_id(session))
            hours = hours_calendar(session).id
            return EquipmentOut(
                workspace_id=workspace.id,
                maintenance_type_id=maintenance_type(session, workspace.id),
                categories=[_category(session, row, hours) for row in categories(s)],
                required_items=list(s.scalars(select(EquipmentItemRow.resource_id).order_by(EquipmentItemRow.id))),
                can=[
                    *([CATALOGUE] if _allowed(session, CATALOGUE) else []),
                    *([HANDOVER] if _allowed(session, HANDOVER, workspace.id) else []),
                    *([OUTAGE] if _allowed(session, OUTAGE, workspace.id) else []),
                    *([QUALIFICATIONS] if _allowed(session, QUALIFICATIONS, workspace.id) else []),
                    *([BOOK_OTHERS] if _allowed(session, BOOK_OTHERS, workspace.id) else []),
                ],
            )

    @found.get("/equipment/find")
    def get_find(
        session: Session,
        start: datetime,
        end: datetime,
        category: uuid.UUID | None = None,
        site: uuid.UUID | None = None,
        free: bool = False,
        amount: Annotated[Decimal | None, Query(gt=0, max_digits=12, decimal_places=4)] = None,
        q: Annotated[str | None, Query(max_length=200)] = None,
        cursor: Annotated[str | None, Query(max_length=20)] = None,
        limit: Annotated[int, Query(ge=1, le=MAX_FIND_PAGE)] = MAX_FIND_PAGE,
    ) -> FoundPage:
        """Find & book (M10 spec §6.3): the items, by category and name, with what is left of each in `[start, end)`
        and what a booking of it then would draw; `site`: a node of the tree, everything under it; `free`: only those
        that can be booked; `amount`: how many of each (default: the category's); `q`: a part of the item's name or
        of its place, ignoring case. Asked as the caller; a start that is over is 422 `value.invalid` (`past`)."""
        return find_items(
            session,
            start=start,
            end=end,
            category=category,
            site=site,
            free=free,
            amount=amount,
            q=q,
            cursor=cursor,
            limit=limit,
        )

    @found.post("/equipment/categories", status_code=201)
    def post_category(session: Session, body: CategoryIn) -> CategoryOut:
        """Add a category: a resource type and its booking type, with the preset's fields and rules; 409
        `products.category_name_taken` when another category has the name (ignoring case and spaces)."""
        with session.write() as s:
            workspace = _catalogue(session)
            name_free(s, body.name, workspace)
            with session.as_plugin():
                row = add_category(session, workspace, body.name, body.preset, language=body.language)
                return _category(session, row, hours_calendar(session).id)

    @found.patch("/equipment/categories/{resource_type_id}")
    def patch_category(session: Session, resource_type_id: uuid.UUID, body: CategoryPatch) -> CategoryOut:
        """Rename the category (its resource type, its booking type and its own hours' calendar, in one write, as the
        caller), and whether every item of it needs a qualification to be booked."""
        with session.write() as s:
            _catalogue(session)
            row = category_row(s, resource_type_id)
            if body.name is not None:
                rename_category(session, row, body.name)
            if body.qualification_required is not None:
                row.qualification_required = body.qualification_required
                if body.qualification_required:
                    with session.as_plugin():
                        restore_rule(session, row)
            return _category(session, row, hours_calendar(session).id)

    @found.post("/equipment/items", status_code=201)
    def post_item(session: Session, body: ItemIn) -> ResourceOut:
        """Add an item to a category and place it in Equipment's tree under `parent_id`, in one write, as the caller;
        with `qualification_required`, marked. 404 `products.not_a_category`; 422 `reference.not_found` at `parent_id`
        for a node that isn't in Equipment's tree."""
        with session.write():
            workspace = _catalogue(session)
            made = add_item(session, workspace, body)
            return session.resources.get(made)  # as the caller sees it

    @found.delete("/equipment/categories/{resource_type_id}", status_code=204)
    def remove_category(session: Session, resource_type_id: uuid.UUID) -> Response:
        """Delete a category with its booking type, own hours and qualifications; 409 `products.category_in_use`
        while it has items or bookings."""
        with session.write() as s:
            lock_catalogue(s, _catalogue(session))
            row = category_row(s, resource_type_id)
            with session.as_plugin():
                drop_links_of(session, resource_type_id)  # before the engine's rows, as every writer of links
                delete_category(session, row)
        return Response(status_code=204)

    # --- import and groups (M10 D3) ---

    @found.post("/equipment/items/import")
    def post_items_import(session: Session, body: ItemsImportIn) -> ResourceImportOut:
        """Add and update a category's items from a CSV file, matched by external id, placed in the tree by their
        `path`. All rows are kept, or none when any has an error or on a dry run."""
        return import_items(session, body, permission=CATALOGUE)

    @found.post("/equipment/import")
    def post_catalogue_import(session: Session, body: CatalogueImportIn) -> CatalogueImportOut:
        """Add and update items of several categories in one write, each part as `POST /equipment/items/import` takes
        one category's file, and make the categories that aren't there. At most 5,000 rows in all. Every part is kept,
        or none when any row has an error or on a dry run; 409 `products.category_name_taken`."""
        return import_catalogue(session, body, permission=CATALOGUE)

    @found.post("/equipment/categories/{resource_type_id}/ids")
    def post_category_ids(session: Session, resource_type_id: uuid.UUID) -> IdsGiven:
        """Give every item of the category without an ID (`external_id`) one, `eq-` and ten random hex digits, in one
        write, as the caller, so that a download of the category can be imported back; answers how many got one."""
        with session.write():
            _catalogue(session)
            return give_ids(session, resource_type_id)

    @found.delete("/equipment/groups/{node_id}", status_code=204)
    def remove_group(session: Session, node_id: uuid.UUID) -> Response:
        """Remove a group of the tree that has nothing under it; 409 `products.group_not_empty` with how many
        `entries` are in it."""
        with session.write():
            delete_group(session, _catalogue(session), node_id)
        return Response(status_code=204)

    @found.get("/equipment/items/{resource_id}")
    def get_item(session: Session, resource_id: uuid.UUID) -> ItemOut:
        """An item for its page: its category, whether it needs a qualification and the caller holds one, and what of
        it is out of service now or later; 404 for anything that isn't an item."""
        return item_page(session, resource_id)

    @found.patch("/equipment/items/{resource_id}")
    def patch_item(session: Session, resource_id: uuid.UUID, body: RequiredIn) -> RequiredOut:
        """Whether this item needs a qualification of its own accord; its category's mark stands beside it."""
        with session.write():
            _catalogue(session)
            with session.as_plugin():
                mark_item(session, resource_id, body.qualification_required)
        return RequiredOut(qualification_required=body.qualification_required)

    @found.get("/equipment/hours")
    def get_hours(session: Session) -> ProductHoursOut:
        """The opening hours, which a category or an item without its own follows, with the public holidays and the
        closed days, which every category's and item's own hours keep."""
        with session.read():
            session.workspaces.get(equipment_workspace_id(session))
            return product_hours(hours_calendar(session))

    @found.put("/equipment/hours")
    def put_hours(session: Session, body: ProductHoursIn) -> ProductHoursOut:
        """Change the opening hours; `holidays` and `exceptions` (closed days) left out or null stay as they are."""
        with session.write():
            _catalogue(session)
            with session.as_plugin():
                return set_product_hours(session, body)

    @found.get("/equipment/categories/{resource_type_id}/hours")
    def get_category_hours(session: Session, resource_type_id: uuid.UUID) -> OwnHoursOut:
        """The category's own opening hours, or the product's, which it follows without."""
        with session.read() as s:
            _catalogue(session)
            row = category_row(s, resource_type_id)
            return followed_hours(session, session.resource_types.get(row.resource_type_id))

    @found.get("/equipment/items/{resource_id}/hours")
    def get_item_hours(session: Session, resource_id: uuid.UUID) -> OwnHoursOut:
        """The item's own opening hours, or those it follows without: its category's own, else the product's."""
        with session.read():
            _catalogue(session)
            return followed_hours(session, item_of(session, resource_id)[0])

    @found.put("/equipment/categories/{resource_type_id}/hours")
    def put_category_hours(session: Session, resource_type_id: uuid.UUID, body: HoursIn) -> HoursOut:
        """A category's own opening hours; the product's public holidays and closed days still apply."""
        with session.write() as s:
            _catalogue(session)
            row = category_row(s, resource_type_id)
            with session.as_plugin():
                made = set_own_hours(session, session.resource_types.get(row.resource_type_id), body.weeks)
                return HoursOut(calendar_id=made.id, weeks=made.weeks)

    @found.delete("/equipment/categories/{resource_type_id}/hours", status_code=204)
    def delete_category_hours(session: Session, resource_type_id: uuid.UUID) -> Response:
        """The category follows the product's opening hours again."""
        with session.write() as s:
            _catalogue(session)
            row = category_row(s, resource_type_id)
            with session.as_plugin():
                clear_own_hours(session, session.resource_types.get(row.resource_type_id))
        return Response(status_code=204)

    @found.put("/equipment/items/{resource_id}/hours")
    def put_item_hours(session: Session, resource_id: uuid.UUID, body: HoursIn) -> HoursOut:
        """An item's own opening hours."""
        with session.write():
            _catalogue(session)
            with session.as_plugin():
                made = set_own_hours(session, item_of(session, resource_id)[0], body.weeks)
                return HoursOut(calendar_id=made.id, weeks=made.weeks)

    @found.delete("/equipment/items/{resource_id}/hours", status_code=204)
    def delete_item_hours(session: Session, resource_id: uuid.UUID) -> Response:
        """The item follows its category's opening hours again."""
        with session.write():
            _catalogue(session)
            with session.as_plugin():
                clear_own_hours(session, item_of(session, resource_id)[0])
        return Response(status_code=204)

    # --- rules (M10 D3) ---

    @found.put("/equipment/categories/{resource_type_id}/rules")
    def put_category_limits(session: Session, resource_type_id: uuid.UUID, body: RulesIn) -> BookingTypeOut:
        """The category's own notice and length rules (null: none of that kind), on its booking type: of each kind,
        the first without `resource_ids` that rejects is replaced (or added last), every other rule is kept as it is
        (a warning, or a second rule of a kind), and the qualification check is put back if it was removed. 409
        `products.rules_full` when the type would hold more than 20 rules."""
        with session.write():
            _catalogue(session)
            return put_category_rules(session, resource_type_id, body)

    @found.put("/equipment/items/{resource_id}/rules")
    def put_item_limits(session: Session, resource_id: uuid.UUID, body: RulesIn) -> BookingTypeOut:
        """An item's own notice and length rules (null: its category's), as rules of its category's booking type
        limited to it, which items with the same bounds share; answers that booking type. 409 `products.rules_full`
        when the type would hold more than 20 rules; 409 `products.rule_in_advanced` (`kind`) when a rule of that kind
        that only warns was limited to the item in Advanced: such a rule stays as it is."""
        with session.write():
            _catalogue(session)
            return put_item_rules(session, resource_id, body)

    @found.get("/equipment/qualifications")
    def get_qualifications(
        session: Session,
        user_id: Annotated[str | None, Query(max_length=255)] = None,
        target_id: uuid.UUID | None = None,
        expiring_days: Annotated[int | None, Query(ge=0, le=3650)] = None,
        current: bool = False,
        limit: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 100,
        cursor: Annotated[str | None, Query(max_length=1000)] = None,
    ) -> QualificationPage:
        """Everyone's qualifications (Equipment's admins), soonest to end first; `expiring_days`: only those ending
        from today to that many days ahead; `current`: without those whose last day is over (Equipment's zone)."""
        with session.read():
            workspace = _qualifications(session)
            return list_qualifications(
                session,
                workspace,
                user_id=user_id,
                target_id=target_id,
                expiring_days=expiring_days,
                current=current,
                limit=limit,
                cursor=cursor,
            )

    @found.get("/equipment/qualifications/mine")
    def get_my_qualifications(session: Session) -> QualificationPage:
        """The caller's own qualifications."""
        with session.read():
            session.workspaces.get(equipment_workspace_id(session))
            return my_qualifications(session)

    @found.post("/equipment/qualifications", status_code=201)
    def post_qualification(session: Session, body: QualificationIn) -> QualificationOut:
        """Qualify an account for an item or a whole category; 409 `products.qualification_exists` when it is."""
        with session.read():
            _qualifications(session)
        if not session.known_user(body.user_id):  # the host is asked outside the write
            raise ValidationFailed([Issue("reference.not_found", ("user_id",), {"id": body.user_id})])
        with session.write():
            _qualifications(session)
            return give_qualification(session, body)

    @found.patch("/equipment/qualifications/{qualification_id}")
    def patch_qualification(
        session: Session, qualification_id: uuid.UUID, body: QualificationPatch
    ) -> QualificationChanged:
        """Change its last day, and tell how many of the person's bookings ahead aren't covered now."""
        with session.write():
            workspace = _qualifications(session)
            return change_qualification(session, workspace, qualification_id, body.valid_until)

    @found.delete("/equipment/qualifications/{qualification_id}")
    def delete_qualification(session: Session, qualification_id: uuid.UUID) -> QualificationsLeft:
        """Take it away, and tell how many of the person's bookings ahead aren't covered now."""
        with session.write():
            workspace = _qualifications(session)
            return remove_qualification(session, workspace, qualification_id)

    @found.post("/equipment/items/{resource_id}/out-of-service", status_code=201)
    def post_out_of_service(session: Session, resource_id: uuid.UUID, body: OutageIn) -> BookingOut:
        """Take an item, or some of its pieces, out of service (desk staff), over the bookings it has, which stay; 409
        `products.already_out_of_service` with what is `left`."""
        with session.write():
            workspace = _desk(session)
            with session.as_plugin():
                made = take_out(session, workspace, resource_id, body)
            return session.bookings.get(made)  # as the caller sees it

    @found.get("/equipment/outages")
    def get_outages(
        session: Session,
        limit: Annotated[int, Query(ge=1, le=MAX_OUTAGES)] = MAX_OUTAGES,
        cursor: Annotated[str | None, Query(max_length=200)] = None,
    ) -> OutagePage:
        """What is out of service, or will be, by start, with the bookings in the way; `next_cursor`: the next page."""
        with session.read():
            return list_outages(session, _desk(session), limit=limit, cursor=cursor)

    @found.post("/equipment/outages/{booking_id}/reopen", status_code=204)
    def post_reopen(session: Session, booking_id: uuid.UUID) -> Response:
        """Put it back into service now, or call off what hasn't begun; 409 `products.outage_over` when it is back."""
        with session.write():
            workspace = _desk(session)
            with session.as_plugin():
                reopen(session, workspace, booking_id)
        return Response(status_code=204)

    @found.get("/equipment/out-of-service")
    def get_out_of_service(
        session: Session,
        booking_id: Annotated[
            list[uuid.UUID], Query(min_length=1, max_length=MAX_ASKED, description="The bookings asked about, 1–50.")
        ],
    ) -> OutOfServiceIds:
        """Of the bookings asked about (an approver's requests), those with an item out of service in their time, some
        pieces or all (M10 spec §6.2): shown at approval, not enforced. A booking the caller may not view, or that
        doesn't exist, is left out of the answer."""
        return out_of_service(session, booking_id)
