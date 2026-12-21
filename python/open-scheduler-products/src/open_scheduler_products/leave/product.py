"""The Leave product's declaration (M10 spec §5) and its template: `leave.json` without its sample data, its leave types
of the kind `leave` and with the product's external ids."""

import copy
import uuid
from collections.abc import Mapping
from decimal import Decimal
from typing import Any, Final, cast

from sqlalchemy import delete

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import ValidationFailed
from open_scheduler.plugins import DefaultRoles, Product, ProductPage, ProductRole, WizardQuestion
from open_scheduler.schemas import (
    BookingTypePatch,
    CarryOverIn,
    Principal,
    QuotaPatch,
    RoleAssignmentIn,
    WorkspaceOut,
)
from open_scheduler.service import SchedulerSession

from ..directory import Basics, ensure_directory, lock_directory
from ..models import LeaveAllowanceRow, LeaveDefaultRow, LeaveReminderRow
from .allowances import seed_defaults, sync_allowances
from .presets import PRESET_REFS, leave_type_names, preset_for
from .types import add_leave_type, leave_types, match_leave_types

__all__ = [
    "LEAVE",
    "LEAVE_PRODUCT_TEMPLATE",
    "LEAVE_SAMPLES_TEMPLATE",
    "leave_product",
    "product_template",
    "samples_template",
]

LEAVE_PRODUCT_TEMPLATE: Final = "products.leave_product"
"""The template the product is made from; `products.leave`, the full one, stays for Advanced and samples."""

SAMPLE_SECTIONS: Final = ("resources", "tree", "bookings", "assignments", "blocked_periods")
"""What a real organization never gets from Leave (spec §8.3): the sample people, their tree and bookings, the
template's own role assignment (the product's roles replace it) and its sample blocked period."""

SAMPLE_OPTIONS: Final = ("team", "job_role", "skills")
"""The Person type's select fields whose options are the samples' (People's options start empty, spec §4.1)."""

TYPE_IDS: Final = {
    "vacation": "products.leave.vacation",
    "sick": "products.leave.sick",
    "unpaid": "products.leave.unpaid",
    "training": "products.leave.training",
}
QUOTA_ID: Final = "products.leave.vacation_days"
NAME: Final = {"en": "Leave", "de": "Urlaub"}


LEAVE_SAMPLES_TEMPLATE: Final = "products.leave_samples"
"""The sample organization's (spec §8.3): the product's template with the sample people, tree, bookings and blocked
period, and the sample options."""


def samples_template(document: dict[str, Any]) -> dict[str, Any]:
    """The product's template with `leave.json`'s sample data back, but not its role assignment (the product's roles
    replace it)."""
    made = product_template(document)
    for section in SAMPLE_SECTIONS:
        if section in document and section != "assignments":
            made[section] = copy.deepcopy(document[section])
    made["resource_types"] = copy.deepcopy(document["resource_types"])
    return made


def product_template(document: dict[str, Any]) -> dict[str, Any]:
    """The product's template from `leave.json` (spec §5.2): no sample data; no sample options on the Person type; its
    own name, which notices show as "Where: Leave" (§9); every leave type of the kind `leave`, bookable for people only,
    with the product's external id, and every one needing approval asking the manager, then HR (§5.2); the quota with
    its external id. The full template has none of these ids, so Advanced can apply it again and again."""
    made = {key: copy.deepcopy(value) for key, value in document.items() if key not in SAMPLE_SECTIONS}
    made["name"] = dict(NAME)
    made["workspace"]["name"] = dict(NAME)
    person_ref = next(t["ref"] for t in made["resource_types"] if t.get("external_id") == "products.person")
    for kind in made["resource_types"]:
        if kind.get("external_id") == "products.person":
            for field in kind.get("field_defs", []):
                if field["key"] in SAMPLE_OPTIONS:
                    field["options"] = []
    stages = next(t["approval_stages"] for t in made["booking_types"] if t["ref"] == "vacation")
    for booking_type in made["booking_types"]:
        booking_type["kind"] = "leave"
        booking_type["resource_types"] = [{"$ref": person_ref}]
        booking_type["external_id"] = TYPE_IDS[booking_type["ref"]]
        if booking_type.get("approval") == "required":
            booking_type["approval_stages"] = copy.deepcopy(stages)
    (quota,) = made["quotas"]
    quota["external_id"] = QUOTA_ID
    return made


LEAVE: Final = "products.leave"
EMPLOYEE_ROLE: Final = f"product:{LEAVE}:employee"
"""The tenant role activation makes for the product's `employee` role (its workspace part)."""

NOTICES: Final = {
    "booking.requested": "products.leave.notice.requested",
    "booking.stage_approved": "products.leave.notice.stage_approved",
    "booking.approved": "products.leave.notice.approved",
    "booking.declined": "products.leave.notice.declined",
    "booking.cancelled": "products.leave.notice.withdrawn",
}


def _defaults(basics: Mapping[str, Any]) -> Mapping[str, Any]:
    """The wizard's defaults for the organization's country and language (spec §2.3, §8.1)."""
    language = basics.get("language")
    return {
        "days": preset_for(basics.get("country")).days,
        "leave_types": list(leave_type_names(language if isinstance(language, str) else None)),
    }


def _page(id: str, icon: str, *permissions: str) -> ProductPage:
    return ProductPage(id, f"products.leave.page.{id}", icon, {"kind": "builtin", "page": f"leave.{id}"}, permissions)


def leave_product() -> Product:
    """Leave management (spec §5)."""
    return Product(
        id=LEAVE,
        name="products.leave.name",
        description="products.leave.description",
        template=LEAVE_PRODUCT_TEMPLATE,
        samples=LEAVE_SAMPLES_TEMPLATE,
        setup=setup,
        teardown=teardown,
        defaults=_defaults,
        wizard=(
            WizardQuestion(
                "year_start_month",
                "month",
                "products.leave.q.year_start_month",
                help="products.leave.q.year_start_month.help",
                default=1,
            ),
            WizardQuestion("days", "number", "products.leave.q.days", help="products.leave.q.days.help", default=30),
            WizardQuestion(
                "leave_types",
                "list",
                "products.leave.q.leave_types",
                help="products.leave.q.leave_types.help",
                default=list(leave_type_names("en")),
            ),
            WizardQuestion(
                "max_away", "number", "products.leave.q.max_away", help="products.leave.q.max_away.help", default=2
            ),
        ),
        roles=(
            ProductRole("employee", "products.leave.role.employee", preset="member"),
            ProductRole(
                "hr",
                "products.leave.role.hr",
                preset="admin",
                permissions=("booking.view_private",),
                organization_permissions=(
                    "products.people_manage",
                    "products.location_manage",
                    "products.people_invite",
                    "products.directory_search",
                ),
            ),
        ),
        default_roles=DefaultRoles(invited="employee", external="employee"),
        uses_people=True,
        pages=(
            _page("home", "home"),
            _page("calendar", "calendar"),
            _page("approvals", "check"),
            _page("reports", "chart", "workspace.admin"),
            _page("settings", "gear", "workspace.admin"),
        ),
        home="home",
        notice_texts=NOTICES,
    )


def _whole(answers: Mapping[str, Any], key: str) -> int:
    value = answers.get(key)
    try:
        number = Decimal(str(value))
    except ArithmeticError:
        number = Decimal(-1)
    if isinstance(value, bool) or number < 0 or number != number.to_integral_value():
        raise ValidationFailed(
            [Issue("value.invalid", ("answers", key), {"expected": "a whole number, 0 or more"})],
            f"{key} must be a whole number, 0 or more",
        )
    return int(number)


def basics_of(session: SchedulerSession, workspace: WorkspaceOut) -> Basics:
    """The organization's basics as setup can know them (it sees only its answers): the workspace's time zone, the
    country and region of the template's working week's holidays, and the language its name was made in."""
    language = next((code for code, name in NAME.items() if name == workspace.name), "en")
    country = region = None
    found = session.calendars.list(external_id="products.working_week", limit=1).items
    if found and found[0].holidays:
        country, region = found[0].holidays[0].country, found[0].holidays[0].subdivision
    return Basics(country=country, region=region, time_zone=workspace.time_zone, language=language)  # type: ignore[arg-type]


def setup(session: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
    """Turn the wizard's answers into Leave's records (spec §5.2), as the activating tenant admin: People set up; the
    leave types kept, renamed, archived or added as the list says; the quota's carry-over for the country and its
    full-time week from the first location's; every member an employee."""
    days, _ = _whole(answers, "days"), _whole(answers, "max_away")
    basics = basics_of(session, workspace)
    ensure_directory(session, basics)
    with session.write() as s:
        row = lock_directory(s)
        assert row is not None  # just set up
        language, first_location = row.language, row.first_location_id
    names = answers.get("leave_types")
    listed = [str(n) for n in cast(list[object], names)] if isinstance(names, list) else None
    plan = match_leave_types(listed if listed is not None else list(leave_type_names(language)))
    by_ref = {t.external_id: t for t in leave_types(session, workspace.id)}
    for ref, name in plan.renamed.items():
        session.booking_types.update(by_ref[f"products.leave.{ref}"].id, BookingTypePatch(name=name))
    for ref in plan.archived:
        session.booking_types.update(by_ref[f"products.leave.{ref}"].id, BookingTypePatch(archived=True))
    for name in plan.added:
        add_leave_type(session, workspace.id, name)
    quota = _quota(session, workspace, basics, first_location)
    seed_defaults(session, quota, Decimal(days))
    sync_allowances(session, quota_ids=[quota])
    (employee,) = session.roles.list(external_id=EMPLOYEE_ROLE, limit=1).items
    session.role_assignments.create(
        RoleAssignmentIn(role_id=employee.id, principal=Principal(kind="everyone"), workspace_id=workspace.id)
    )


def _quota(
    session: SchedulerSession, workspace: WorkspaceOut, basics: Basics, first_location: uuid.UUID | None
) -> uuid.UUID:
    preset = preset_for(basics.country)
    (quota,) = session.quotas.list(workspace.id, external_id=QUOTA_ID).items
    patch: dict[str, Any] = {
        "carry_over": CarryOverIn(
            max=None if preset.carry_over_max is None else Decimal(preset.carry_over_max),
            expires_after=preset.carry_over_expires_after,
        )
    }
    if first_location is not None and quota.pro_rate is not None:
        weeks = session.calendars.get(first_location).weeks
        working = sum(1 for hours in weeks[0].days.values() if hours) if weeks else 5
        patch["pro_rate"] = quota.pro_rate.model_copy(update={"part_time_days": working or None})
    session.quotas.update(quota.id, QuotaPatch(**patch))
    return quota.id


def teardown(session: SchedulerSession, workspace: WorkspaceOut) -> None:
    """The plugin's Leave rows go with the workspace: its quotas' defaults and allowance notes, and its reminders."""
    del workspace
    with session.write() as s:
        for model in (LeaveDefaultRow, LeaveAllowanceRow, LeaveReminderRow):
            s.execute(delete(model))


assert tuple(TYPE_IDS) == PRESET_REFS  # the presets name the template's types in its order
