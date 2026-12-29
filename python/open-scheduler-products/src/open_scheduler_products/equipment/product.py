"""The Equipment & rooms product's declaration (M10 spec §6) and its templates, both from `equipment.json`: the real
one holds the opening hours and Maintenance, and the setup makes the categories and sites the wizard lists; the sample
organization's also holds items, bookings and a weekly limit."""

import copy
from collections.abc import Mapping
from typing import Any, Final, cast

from sqlalchemy import delete, select

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import ValidationFailed
from open_scheduler.plugins import DefaultRoles, Product, ProductPage, ProductRole, WizardQuestion
from open_scheduler.schemas import (
    CalendarPatch,
    HoursIn,
    NodeIn,
    Principal,
    RoleAssignmentIn,
    WeekPatternIn,
    WorkspaceOut,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import ResourceType

from ..leave.presets import fold
from ..models import (
    BookingLinkRow,
    EquipmentCategoryRow,
    EquipmentItemRow,
    EquipmentReminderRow,
    LinkCodeRow,
    QualificationRow,
    VisitRow,
)
from .categories import EQUIPMENT, MAINTENANCE_ID, add_category, adopt_categories, category_external_id
from .hours import HOURS_ID
from .presets import PRESET_NAMES, Preset, booking_type, category_names, match_categories, resource_type

__all__ = [
    "EQUIPMENT_PRODUCT_TEMPLATE",
    "EQUIPMENT_SAMPLES_TEMPLATE",
    "equipment_product",
    "product_template",
    "samples_template",
]

EQUIPMENT_PRODUCT_TEMPLATE: Final = "products.equipment_product"
EQUIPMENT_SAMPLES_TEMPLATE: Final = "products.equipment_samples"
NAME: Final = {"en": "Equipment & rooms", "de": "Geräte & Räume"}
SITE: Final = {"en": "Main site", "de": "Hauptstandort"}
KEPT: Final = ("format", "description", "parameters", "workspace", "calendars")
"""What the product's template takes from `equipment.json` as it is; the rest are its categories and samples."""
REFS: Final[dict[str, Preset]] = {"instrument": "instrument", "consumable": "loan"}
"""`equipment.json`'s resource types, and the category each is in the product."""
BOOKED_AS: Final = {"booking": "instrument", "loan": "loan", "maintenance": "maintenance"}

HOLIDAY_PARAMETERS: Final[list[dict[str, Any]]] = [
    {
        "key": "country",
        "type": "text",
        "label": {"en": "Country of the public holidays", "de": "Land der Feiertage"},
        "default": "DE",
    },
    {"key": "region", "type": "text", "label": {"en": "Region of the public holidays", "de": "Region der Feiertage"}},
]
"""The organization's basics the opening hours take their public holidays from, as Leave's working week does."""

ROOMS: Final = (
    ("room_small", {"en": "Room Ada", "de": "Raum Ada"}, 6),
    ("room_large", {"en": "Room Turing", "de": "Raum Turing"}, 14),
)


def product_template(document: dict[str, Any]) -> dict[str, Any]:
    """The opening hours, under an id of the product's own, and Maintenance, which only the desk books."""
    made = {key: copy.deepcopy(document[key]) for key in KEPT}
    made["name"] = dict(NAME)
    made["workspace"]["name"] = dict(NAME)
    made["parameters"] += copy.deepcopy(HOLIDAY_PARAMETERS)
    made["calendars"][0] |= {
        "external_id": HOURS_ID,
        "holidays": [{"country": {"$param": "country"}, "subdivision": {"$param": "region"}}],
    }
    (maintenance,) = [copy.deepcopy(t) for t in document["booking_types"] if t["ref"] == "maintenance"]
    maintenance |= {
        "external_id": MAINTENANCE_ID,
        "kind": "maintenance",
        "minute_step": 1,
        "on_conflict": "warn",
        "rules": [{"kind": "plugin", "name": "products.desk_only"}],
    }
    made["booking_types"] = [maintenance]
    return made


def samples_template(document: dict[str, Any]) -> dict[str, Any]:
    """The product's template with sample data: `equipment.json`'s items, bookings and weekly limit in the product's own
    categories, which the setup then takes by their external ids, and two meeting rooms with a booking. Without public
    holidays, which would drop the bookings that fall on one."""
    made = product_template(document)
    del made["calendars"][0]["holidays"]
    hours = {"$ref": made["calendars"][0]["ref"]}
    presets: list[Preset] = ["instrument", "loan", "room"]
    made["resource_types"] = [
        {
            "ref": f"category_{preset}",
            "external_id": category_external_id(preset),
            "name": dict(PRESET_NAMES[preset]),
            "calendar": hours,
            **resource_type(preset),
        }
        for preset in presets
    ]
    made["booking_types"] += [
        {
            "ref": preset,
            "external_id": category_external_id(preset),
            "name": dict(PRESET_NAMES[preset]),
            "resource_types": [{"$ref": f"category_{preset}"}],
            **booking_type(preset),
        }
        for preset in presets
    ]
    items = copy.deepcopy(document["resources"])
    for item in items:
        item["type"] = {"$ref": f"category_{REFS[item['type']['$ref']]}"}
    for ref, name, seats in ROOMS:
        room = {"type": {"$ref": "category_room"}, "name": dict(name), "fields": {"seats": seats}}
        items.append({"ref": ref, "external_id": f"products.equipment.{ref}", **room})
    made["resources"] = items
    made["tree"] = copy.deepcopy(document["tree"])
    rooms = [{"resource": {"$ref": ref}} for ref, _, _ in ROOMS]
    made["tree"][0]["children"].append({"label": dict(PRESET_NAMES["room"]), "children": rooms})
    made["quotas"] = copy.deepcopy(document["quotas"])
    made["quotas"][0]["booking_types"] = [{"$ref": "instrument"}]
    bookings = copy.deepcopy(document["bookings"])
    for booking in bookings:
        booking["type"] = {"$ref": BOOKED_AS[booking["type"]["$ref"]]}
        if booking["type"]["$ref"] == "maintenance":
            booking["override_rules"] = True  # the desk's, which the applier isn't
    meeting = {
        "type": {"$ref": "room"},
        "resources": [{"$ref": "room_large"}],
        "start": {"$relative": {"anchor": "week", "days": 10, "time": "14:00"}},
        "end": {"$relative": {"anchor": "week", "days": 10, "time": "15:30"}},
        "status": "confirmed",
    }
    made["bookings"] = [*bookings, meeting]
    return made


NOTICES: Final = {
    f"booking.{kind}": f"products.equipment.notice.{kind}"
    for kind in ("requested", "booked_for_you", "approved", "declined", "overdue")
}


def _defaults(basics: Mapping[str, Any]) -> Mapping[str, Any]:
    language = basics.get("language")
    return {
        "sites": [SITE["de" if language == "de" else "en"]],
        "categories": category_names(language if isinstance(language, str) else None),
    }


def _page(id: str, icon: str, *permissions: str) -> ProductPage:
    delivery = {"kind": "builtin", "page": f"equipment.{id}"}
    return ProductPage(id, f"products.equipment.page.{id}", icon, delivery, permissions)


def _question(key: str, kind: Any, default: Any) -> WizardQuestion:
    label = f"products.equipment.q.{key}"
    return WizardQuestion(key, kind, label, help=f"{label}.help", default=default)


def equipment_product() -> Product:
    """Equipment & rooms (spec §6)."""
    return Product(
        id=EQUIPMENT,
        name="products.equipment.name",
        description="products.equipment.description",
        template=EQUIPMENT_PRODUCT_TEMPLATE,
        samples=EQUIPMENT_SAMPLES_TEMPLATE,
        setup=setup,
        teardown=teardown,
        defaults=_defaults,
        wizard=(
            _question("sites", "list", [SITE["en"]]),
            _question("opening", "time", "08:00"),
            _question("closing", "time", "18:00"),
            _question("categories", "list", category_names("en")),
        ),
        roles=(
            ProductRole("borrower", "products.equipment.role.borrower", preset="member"),
            ProductRole(
                "desk",
                "products.equipment.role.desk",
                preset="member",
                permissions=("booking.book_any", "booking.handover", "products.equipment_out_of_service"),
                organization_permissions=("products.directory_search",),
            ),
            ProductRole(
                "admin",
                "products.equipment.role.admin",
                preset="admin",
                organization_permissions=("products.catalogue_manage", "products.directory_search"),
            ),
        ),
        default_roles=DefaultRoles(invited="borrower", external="borrower"),
        pages=(
            _page("home", "search"),
            _page("calendar", "door"),
            _page("bookings", "calendar"),
            _page("desk", "check", "booking.handover"),
            _page("all", "timeline", "booking.handover"),
            _page("catalogue", "box", "workspace.admin"),
            _page("qualifications", "badge", "workspace.admin"),
            _page("reports", "chart", "workspace.admin"),
            _page("settings", "gear", "workspace.admin"),
        ),
        home="home",
        notice_texts=NOTICES,
    )


def _names(answers: Mapping[str, Any], key: str) -> list[str]:
    """The list answer's entries, trimmed, without blank and repeated ones."""
    listed = answers.get(key)
    found: list[str] = []
    for entry in cast(list[object], listed) if isinstance(listed, list) else []:
        clean = " ".join(str(entry).split())
        if clean and clean.casefold() not in {name.casefold() for name in found}:
            found.append(clean)
    return found


def setup(session: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
    """Turn the wizard's answers into Equipment's records, as the activating tenant admin: the opening hours (also when
    an earlier Equipment left the calendar), the categories, a group per site, and everyone a borrower. The categories
    an earlier Equipment left are taken first; a category the wizard names that one of them is (by its name, or for a
    preset's name by its preset's id) isn't made again."""
    opening, closing = str(answers["opening"]), str(answers["closing"])
    if closing <= opening:
        raise ValidationFailed(
            [Issue("value.invalid", ("answers", "closing"), {"reason": "not_after_start"})],
            "closing must be after opening",
        )
    (hours,) = session.calendars.list(external_id=HOURS_ID, limit=1).items
    day = [HoursIn(start=opening, end=closing)]
    week = WeekPatternIn(days={"mon": day, "tue": day, "wed": day, "thu": day, "fri": day})
    session.calendars.update(hours.id, CalendarPatch(weeks=[week]))
    language = "de" if workspace.name == NAME["de"] else "en"
    adopt_categories(session, workspace.id, language=language)
    with session.read() as s:
        held = s.execute(
            select(ResourceType.name, ResourceType.external_id).join(
                EquipmentCategoryRow, EquipmentCategoryRow.resource_type_id == ResourceType.id
            )
        )
        names, ids = set[str](), set[str | None]()
        for held_name, held_id in held:
            names.add(fold(held_name))
            ids.add(held_id)
    for name, preset in match_categories(_names(answers, "categories")):
        known = name.casefold() in {n.casefold() for n in PRESET_NAMES[preset].values()}
        external_id = category_external_id(preset) if known else None
        if fold(name) in names or (external_id is not None and external_id in ids):
            continue
        add_category(session, workspace.id, name, preset, language=language, external_id=external_id)
    groups = {n.label for n in session.nodes.list(workspace.id) if n.parent_id is None}
    for site in _names(answers, "sites"):
        if site not in groups:
            session.nodes.create(workspace.id, NodeIn(label=site))
    (borrower,) = session.roles.list(external_id=f"product:{EQUIPMENT}:borrower", limit=1).items
    session.role_assignments.create(
        RoleAssignmentIn(role_id=borrower.id, principal=Principal(kind="everyone"), workspace_id=workspace.id)
    )


def teardown(session: SchedulerSession, workspace: WorkspaceOut) -> None:
    """The plugin's Equipment rows go with the workspace, qualifications, booking links and what is kept of visitors
    included; the items and their types stay."""
    del workspace
    with session.write() as s:
        for model in (
            EquipmentCategoryRow,
            EquipmentItemRow,
            EquipmentReminderRow,
            QualificationRow,
            BookingLinkRow,
            VisitRow,
        ):
            s.execute(delete(model))
        s.execute(delete(LinkCodeRow).where(LinkCodeRow.tenant_id == session.tenant_id))  # outside the tenant filter
