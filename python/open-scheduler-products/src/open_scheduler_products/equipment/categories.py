"""Equipment's categories (M10 spec §6.2): each a resource type and a booking type of its own, made together from a
preset, and the plugin's row of the two. The setup, the sample organization and the catalogue make them alike. Both
types carry an external id `products.category.<preset>…`, by which a later Equipment finds a category an earlier one
left (the resource type stays with its items when the product is removed)."""

import secrets
import uuid
from collections.abc import Mapping, Sequence
from datetime import date
from typing import Annotated, Any, Final, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import ColumnElement, delete, select, text
from sqlalchemy.orm import Session

from open_scheduler.errors import InUse, NotFound, SchedulerError
from open_scheduler.schemas import (
    BookingTypeIn,
    BookingTypePatch,
    CalendarPatch,
    QuotaOut,
    QuotaPatch,
    ResourceOut,
    ResourceTypeIn,
    ResourceTypePatch,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key
from open_scheduler.storage.models import Booking, BookingSeries, BookingType, ResourceType

from ..leave.presets import fold
from ..models import EquipmentCategoryRow, EquipmentItemRow, QualificationRow
from .hours import HOURS_ID, NotReady, delete_own_calendar, own_calendar
from .presets import PRESETS, QUALIFIED, Preset, booking_type, localized, resource_type

__all__ = [
    "EQUIPMENT",
    "MAINTENANCE_ID",
    "PER_GROUP",
    "PER_PERSON",
    "CategoryIn",
    "CategoryInUse",
    "CategoryNameTaken",
    "NotACategory",
    "NotAnItem",
    "add_category",
    "adopt_categories",
    "categories",
    "category_external_id",
    "category_row",
    "category_types",
    "delete_category",
    "delete_item_rows",
    "equipment_workspace_id",
    "item_of",
    "lock_catalogue",
    "lock_imports",
    "lock_qualifications",
    "maintenance_type",
    "mark_item",
    "name_free",
    "name_order",
    "rename_category",
    "restore_rule",
]

EQUIPMENT: Final = "products.equipment"
MAINTENANCE_ID: Final = "products.maintenance"
CATEGORY_ID: Final = "products.category."
"""The start of a category's types' external id: the preset's (`products.category.loan`) for the wizard's presets
named as such, with a suffix of its own (`products.category.loan.<10 hex digits>`) for every other."""
PER_PERSON: Final = {"en": "{category} per person", "de": "{category} pro Person"}
"""The name Settings gives a category's limit per person, in each language (the web app's
`app.equipment.settings.perPersonName`): a limit of that name follows the category's renames."""
PER_GROUP: Final = {"en": "{category} per group", "de": "{category} pro Gruppe"}
"""The same of its limit per group (`app.equipment.settings.perGroupName`)."""
NAME_LENGTH: Final = 200  # the library's, of a quota's name
_TYPES: Final = "products.equipment_categories"  # where a session keeps `category_types`


class CategoryIn(BaseModel):
    """`preset`: what the new category starts as; everything can be changed afterwards. `language`: of its fields'
    names."""

    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    preset: Preset = "loan"
    language: Literal["en", "de"] = "en"


class NotACategory(NotFound):
    default_code = "products.not_a_category"


class NotAnItem(NotFound):
    default_code = "products.not_an_item"


class CategoryInUse(SchedulerError):
    status = 409
    default_code = "products.category_in_use"


class CategoryNameTaken(SchedulerError):
    """Two categories of one name couldn't be told apart in a list (M10 D3)."""

    status = 409
    default_code = "products.category_name_taken"


def category_external_id(preset: Preset) -> str:
    return f"{CATEGORY_ID}{preset}"


def _own_external_id(preset: Preset) -> str:
    return f"{category_external_id(preset)}.{secrets.token_hex(5)}"


def preset_of(external_id: str | None) -> Preset | None:
    """The preset a category's external id names; None for any other id."""
    if external_id is None or not external_id.startswith(CATEGORY_ID):
        return None
    named = external_id[len(CATEGORY_ID) :].split(".", 1)[0]
    return next((preset for preset in PRESETS if preset == named), None)


def name_order(name: str) -> tuple[str, str, str]:
    """A name's place in a list, as a reader of English or German looks for it: by its letters ignoring case and
    accents ("Öfen" between "Ofen" and "Oszilloskope", not after "Z"), then ignoring case, then as written."""
    return name_key(name), name.casefold(), name


def equipment_workspace_id(session: SchedulerSession) -> uuid.UUID:
    """The Equipment workspace's id; 409 without Equipment."""
    found = session.products.workspace_ids().get(EQUIPMENT)
    if found is None:
        raise NotReady("Equipment & rooms isn't added to this organization")
    return found


def categories(s: Session) -> list[EquipmentCategoryRow]:
    """By their names (`name_order`), then by id: the order lists and Find & book show them in."""
    found = s.execute(
        select(EquipmentCategoryRow, ResourceType.name).join(
            ResourceType, ResourceType.id == EquipmentCategoryRow.resource_type_id
        )
    )
    ordered = sorted(found, key=lambda pair: (name_order(pair[1]), str(pair[0].resource_type_id)))
    return [row for row, _ in ordered]


def category_types(s: Session) -> dict[uuid.UUID, uuid.UUID]:
    """The categories' resource types, each with its workspace, read once per operation, and again after a category was
    added: an import adds items to it in the same write."""
    if _TYPES not in s.info:
        found = s.execute(select(EquipmentCategoryRow.resource_type_id, EquipmentCategoryRow.workspace_id))
        s.info[_TYPES] = {kind: workspace for kind, workspace in found}
    types: dict[uuid.UUID, uuid.UUID] = s.info[_TYPES]
    return types


def lock_catalogue(s: Session, workspace_id: uuid.UUID) -> None:
    """Make the writes that add, rename or delete a category, imports among them, take turns until the write ends: two
    at once would each find a name free and take it, and an import that adds items to one category and makes another
    could wait for a deletion that waits for it. Call it before what it guards is read, after `lock_imports` and before
    any row is locked, booking links too: an import takes a minute or two, and whoever waits for it shouldn't hold what
    others need."""
    _take_turns(s, f"open_scheduler.equipment.catalogue:{workspace_id}")


def lock_imports(s: Session, workspace_id: uuid.UUID) -> None:
    """Make the imports of items with their places take turns, their checks too, until the write ends: two at once would
    each find a place missing and make it twice. A check writes the items as well, to undo them, so without its turn it
    could end up waiting for an import that waits for it, and PostgreSQL would end one of the two."""
    _take_turns(s, f"open_scheduler.equipment.imports:{workspace_id}")


def _take_turns(s: Session, key: str) -> None:
    """Hold `key` until the write ends: a PostgreSQL transaction lock of the catalogue's own, so nobody who books or
    changes an item waits for it. SQLite's writes take turns anyway."""
    if s.get_bind().dialect.name == "postgresql":
        s.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": key})
    s.info.pop(_TYPES, None)  # another write may have added a category while this one waited


def name_free(
    s: Session, name: str, workspace_id: uuid.UUID, own: EquipmentCategoryRow | None = None, *, hold: bool = True
) -> None:
    """Hold the catalogue (`lock_catalogue`), so that the name stays free until the write ends (without `hold`, for a
    check that keeps nothing, it's only looked at), and refuse one that is taken: 409 `products.category_name_taken`
    when another resource type of the tenant (another category's, People's person type, one made in Advanced) or another
    booking type of Equipment's workspace (Maintenance) has `name`, ignoring case and spaces: a category's name is both.
    The category `own`'s two names stay its own."""
    if hold:
        lock_catalogue(s, workspace_id)
    kinds = s.execute(select(ResourceType.id, ResourceType.name))
    booked = s.execute(select(BookingType.id, BookingType.name).where(BookingType.workspace_id == workspace_id))
    mine: set[uuid.UUID] = set() if own is None else {own.resource_type_id, own.booking_type_id}
    wanted = fold(name)
    if any(fold(found) == wanted and id not in mine for id, found in [*kinds, *booked]):
        raise CategoryNameTaken("another category has this name", params={"name": name})


def rename_category(session: SchedulerSession, row: EquipmentCategoryRow, name: str) -> None:
    """Rename the category's resource type and booking type, as the caller, in the write that is running; and, as the
    plugin, its own opening hours' calendar and the limits of its booking type named after it (their names are the
    category's)."""
    with session.read() as s:
        name_free(s, name, row.workspace_id, row)
    before = session.resource_types.get(row.resource_type_id).name
    session.resource_types.update(row.resource_type_id, ResourceTypePatch(name=name))
    session.booking_types.update(row.booking_type_id, BookingTypePatch(name=name))
    calendar = own_calendar(session, row.resource_type_id)
    with session.as_plugin():
        if calendar is not None and calendar.name != name:
            session.calendars.update(calendar.id, CalendarPatch(name=name))
        for quota in _quotas_counting(session, row.workspace_id, row.booking_type_id):
            renamed = _limit_renamed(quota.name, before, name)
            if renamed is not None and renamed != quota.name:
                session.quotas.update(quota.id, QuotaPatch(name=renamed))


def _limit_renamed(limit: str, before: str, after: str) -> str | None:
    """A limit's name once its category `before` is called `after`: the category's name itself (as a copy of a
    prototype is named), or Settings' name for its limit per person or per group in either language, ignoring case and
    spaces; None for a name of the admin's own."""
    said = fold(limit)
    if said == fold(before):
        return after
    for pattern in (*PER_PERSON.values(), *PER_GROUP.values()):
        if said == fold(pattern.replace("{category}", before)):
            return pattern.replace("{category}", after)[:NAME_LENGTH].rstrip()
    return None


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
    dry_run: bool = False,
) -> EquipmentCategoryRow:
    """Make a category, in the write that is running. Both its types get `external_id` (the wizard's presets, or a
    category left behind), else one of their own; a resource type or a booking type of the workspace that has it
    already is taken as it is: the sample organization's, or a type an earlier Equipment left with its items.
    Maintenance may block its items too. With `dry_run`, for a check that undoes it all, Maintenance's row stays alone:
    whoever adds another category at the same time changes it too, and would wait for the check."""
    external_id = external_id or _own_external_id(preset)
    hours = session.calendars.list(external_id=HOURS_ID, limit=1).items
    kinds = session.resource_types.list(external_id=external_id, limit=1).items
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
    types = session.booking_types.list(workspace_id, external_id=external_id, limit=1).items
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
    maintenance = None if dry_run else maintenance_type(session, workspace_id)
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
        s.info.pop(_TYPES, None)
    return row


def adopt_categories(session: SchedulerSession, workspace_id: uuid.UUID, *, language: str = "en") -> None:
    """Make each category an earlier Equipment left (a resource type of a category's external id that no row holds,
    with the fields Equipment gives its preset) a category of the workspace again, in the write that is running: under
    its name, of the preset its id names, with a new booking type of that preset, since the old one went with the old
    workspace. A type without those fields is an admin's own, made under Advanced, and stays as it is: the preset's
    booking type couldn't name its Responsible."""
    with session.read() as s:
        held = set(s.scalars(select(EquipmentCategoryRow.resource_type_id)))
        found = s.execute(
            select(ResourceType.id, ResourceType.name, ResourceType.external_id, ResourceType.field_defs)
            .where(ResourceType.external_id.startswith(CATEGORY_ID, autoescape=True))
            .order_by(ResourceType.created_at, ResourceType.id)
        )
        left: list[tuple[str, str, Preset]] = []
        for id, name, external_id, defs in found:
            preset = preset_of(external_id)
            if id in held or external_id is None or preset is None or not _has_preset_fields(defs, preset):
                continue
            left.append((name, external_id, preset))
    for name, external_id, preset in left:
        add_category(session, workspace_id, name, preset, language=language, external_id=external_id)


def _has_preset_fields(defs: Sequence[Mapping[str, Any]] | None, preset: Preset) -> bool:
    """Whether a resource type's fields include each one Equipment gives a category of `preset`, by key and type."""
    have = {(d.get("key"), d.get("type")) for d in defs or []}
    return all((d["key"], d["type"]) in have for d in resource_type(preset)["field_defs"])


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


def lock_qualifications(s: Session, *which: ColumnElement[bool]) -> list[tuple[uuid.UUID, date | None]]:
    """Whoever writes several qualifications in one write holds them first, by their ids, or two of them could each wait
    for one the other has: the daily reminders and a deletion of a category, say. Those it holds, with their last
    day."""
    wanted = select(QualificationRow.id, QualificationRow.valid_until).where(*which)
    return [(id, until) for id, until in s.execute(wanted.order_by(QualificationRow.id).with_for_update())]


def delete_category(session: SchedulerSession, row: EquipmentCategoryRow) -> None:
    """Delete the category's row, then both its types, its own hours, its qualifications and the quotas that count its
    booking type alone, in the write that is running; refused while it has items, or bookings of items since moved to
    another category. A limit it shares counts the others from then on, and one named after it (`_limit_renamed`)
    takes the name of the first remaining category it counts.

    It holds the catalogue, then its booking type before any other row, as a new booking locks that before it looks at
    the quotas: a booking of the category that is being written then ends first, and one that comes later finds no type.
    Bookings and series that are there refuse it at once, before it takes a quota: a series that moves holds the quotas
    first, and its type only with its new row, so each would wait for the other. Items that are being added to it, by
    an import too, end first as well (`ResourceTypes.delete`)."""
    kind, booked, workspace_id = row.resource_type_id, row.booking_type_id, row.workspace_id
    with session.write() as s:
        lock_catalogue(s, workspace_id)
        s.execute(select(BookingType.id).where(BookingType.id == booked).with_for_update()).all()
        for used in (Booking, BookingSeries):
            if s.scalar(select(used.id).where(used.booking_type_id == booked).limit(1)) is not None:
                raise CategoryInUse("the category still has bookings")
    maintenance = maintenance_type(session, workspace_id)
    with session.write() as s:
        s.delete(row)  # first: the plugin's own guard keeps the types of a category
        lock_qualifications(s, QualificationRow.target_id == kind)
        s.execute(delete(QualificationRow).where(QualificationRow.target_id == kind))
        s.flush()
        others = set(s.scalars(select(BookingType.id).where(BookingType.workspace_id == workspace_id))) - {booked}
        before = s.scalar(select(ResourceType.name).where(ResourceType.id == kind)) or ""
        named = s.execute(
            select(EquipmentCategoryRow.booking_type_id, ResourceType.name)
            .join(ResourceType, ResourceType.id == EquipmentCategoryRow.resource_type_id)
            .where(EquipmentCategoryRow.workspace_id == workspace_id)
        )
        remaining = {id: name for id, name in named}  # the other categories' names, by their booking types
    for quota in _quotas_counting(session, workspace_id, booked):
        left = [id for id in quota.booking_type_ids if id in others]  # a type deleted before is dropped too
        if not left:
            session.quotas.delete(quota.id)
            continue
        changes: dict[str, Any] = {"booking_type_ids": left}
        # A limit named after the deleted category is named after the first remaining category it counts.
        after = next((remaining[id] for id in left if id in remaining), None)
        renamed = _limit_renamed(quota.name, before, after) if after is not None else None
        if renamed is not None and renamed != quota.name:
            changes["name"] = renamed
        session.quotas.update(quota.id, QuotaPatch.model_validate(changes))
    if maintenance is not None:
        blocked = session.booking_types.get(maintenance).resource_type_ids
        if kind in blocked:
            left = BookingTypePatch(resource_type_ids=[id for id in blocked if id != kind])
            session.booking_types.update(maintenance, left)
    try:
        session.booking_types.delete(booked)
        session.resource_types.delete(kind)
    except InUse:
        raise CategoryInUse("the category still has items") from None
    delete_own_calendar(session, kind)


def _quotas_counting(session: SchedulerSession, workspace_id: uuid.UUID, booking_type_id: uuid.UUID) -> list[QuotaOut]:
    """The workspace's quotas that count this booking type, alone or with others."""
    found: list[QuotaOut] = []
    cursor: str | None = None
    while True:
        page = session.quotas.list(workspace_id, limit=1000, cursor=cursor)
        found += [q for q in page.items if booking_type_id in q.booking_type_ids]
        cursor = page.next_cursor
        if cursor is None:
            return found


def delete_item_rows(session: SchedulerSession, resource_id: uuid.UUID) -> None:
    """What the plugin keeps of an item that is gone."""
    with session.write() as s:
        s.execute(delete(EquipmentItemRow).where(EquipmentItemRow.resource_id == resource_id))
        lock_qualifications(s, QualificationRow.target_id == resource_id)
        s.execute(delete(QualificationRow).where(QualificationRow.target_id == resource_id))
