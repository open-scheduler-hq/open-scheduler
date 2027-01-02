"""The plugin `products` (M8 spec §8.2, M10 spec §4, §13): the leave, equipment and planning templates, each a JSON
document in the template format beside this file, and People: the organization's directory of people and its
locations, shared by the products that hold people. Nothing in the library knows a vacation, an instrument, a project
or a person: these documents and this plugin switch general features on (spec decision 1)."""

import json
from pathlib import Path
from typing import Final

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from open_scheduler.hooks import AuthCheck, Write
from open_scheduler.plugins import (
    Action,
    CustomFieldType,
    EncryptedColumn,
    EventHandler,
    EventKind,
    JobKind,
    NoticeKind,
    Permission,
    PluginRoutes,
    Product,
    PurgeContext,
    RuleKind,
    Schedule,
    Template,
    hookimpl,
    queue,
)

from . import access, background
from .equipment import (
    EQUIPMENT_PRODUCT_TEMPLATE,
    EQUIPMENT_SAMPLES_TEMPLATE,
    equipment_product,
)
from .equipment import product_template as equipment_template
from .equipment import reminders as equipment_reminders
from .equipment import samples_template as equipment_samples
from .equipment.categories import lock_qualifications
from .equipment.rules import rule_kinds
from .equipment.visitors import cleaning as visitors_cleaning
from .equipment.visitors import emails as visitors_emails
from .equipment.visitors.codes import SEALED
from .equipment.visitors.routes import visitor_routes
from .gantt import GANTT_PRODUCT_TEMPLATE, gantt_product
from .gantt import history as gantt_history
from .gantt import product_template as gantt_template
from .gantt.live import event_kind
from .gantt.plans import hold_all
from .gantt.samples import GANTT_SAMPLES_TEMPLATE
from .gantt.samples import samples_template as gantt_samples
from .importing import BODY_LIMIT
from .leave import (
    LEAVE_PRODUCT_TEMPLATE,
    LEAVE_SAMPLES_TEMPLATE,
    leave_product,
    product_template,
    reminders,
    samples_template,
)
from .linking import UNLINK_ACCOUNT
from .locations import LOCATION_FIELD
from .models import (
    BookingLinkRow,
    DirectoryRow,
    EquipmentCategoryRow,
    EquipmentItemRow,
    EquipmentReminderRow,
    FormerRow,
    GanttChangeRow,
    GanttLinkRow,
    GanttMemberRow,
    GanttPeriodRow,
    GanttPlanRow,
    GanttTaskRow,
    GanttTemplateRow,
    GanttViewRow,
    LeaveAllowanceRow,
    LeaveDefaultRow,
    LeaveReminderRow,
    LinkCodeRow,
    LinkConflictRow,
    LocationRow,
    PeopleCheckRow,
    PersonCapacityRow,
    PlanningClientRow,
    PlanningPlanRow,
    PlanningProjectRow,
    QualificationRow,
    TeamNodeRow,
    VisitRow,
)
from .planning import (
    PLANNING_PRODUCT_TEMPLATE,
    PLANNING_SAMPLES_TEMPLATE,
    planning_product,
)
from .planning import product_template as planning_template
from .planning import samples_template as planning_samples
from .routes import routes
from .texts import MESSAGES

__all__ = ["NAMES", "ProductsPlugin", "plugin"]

HERE: Final = Path(__file__).parent
NAMES: Final = ("leave", "equipment", "planning")
TABLES: Final = (
    DirectoryRow,
    LocationRow,
    TeamNodeRow,
    FormerRow,
    LinkConflictRow,
    PeopleCheckRow,
    LeaveDefaultRow,
    LeaveAllowanceRow,
    LeaveReminderRow,
    EquipmentCategoryRow,
    EquipmentItemRow,
    QualificationRow,
    EquipmentReminderRow,
    BookingLinkRow,
    VisitRow,
    LinkCodeRow,
    PlanningPlanRow,
    PlanningClientRow,
    PlanningProjectRow,
    PersonCapacityRow,
    GanttPlanRow,
    GanttTaskRow,
    GanttLinkRow,
    GanttMemberRow,
    GanttPeriodRow,
    GanttViewRow,
    GanttTemplateRow,
    GanttChangeRow,
)


def _purge_gantt(session: Session, tenant_id: str, user_id: str) -> int:
    """Gantt plans' part of an account's purge (M12 spec §9): its memberships and personal views go, and the plans and
    changes that name it stay without the name. How many rows went. Plans come first, as every write of a plan takes
    its row before the rows under it."""
    session.execute(
        update(GanttPlanRow)
        .where(GanttPlanRow.tenant_id == tenant_id, GanttPlanRow.owner_id == user_id)
        .values(owner_id=None)
    )
    gone = 0
    for model, names in ((GanttMemberRow, GanttMemberRow.user_id), (GanttViewRow, GanttViewRow.owner_id)):
        result = session.execute(
            delete(model)
            .where(model.tenant_id == tenant_id, names == user_id)
            .execution_options(synchronize_session=False)
        )
        gone += int(getattr(result, "rowcount", 0) or 0)
    session.execute(
        update(GanttChangeRow)
        .where(GanttChangeRow.tenant_id == tenant_id, GanttChangeRow.user_id == user_id)
        .values(user_id=None)
    )
    return gone


class ProductsPlugin:
    OPEN_SCHEDULER_NAME = "products"
    OPEN_SCHEDULER_REQUIRES = ">=0.2.0.dev0,<0.3"  # the core versions it works with

    @hookimpl
    def templates(self) -> list[Template]:
        leave = json.loads((HERE / "leave.json").read_text(encoding="utf-8"))
        equipment = json.loads((HERE / "equipment.json").read_text(encoding="utf-8"))
        planning = json.loads((HERE / "planning.json").read_text(encoding="utf-8"))
        return [
            *(Template(f"products.{name}", HERE / f"{name}.json") for name in NAMES),
            Template(LEAVE_PRODUCT_TEMPLATE, product_template(leave)),
            Template(LEAVE_SAMPLES_TEMPLATE, samples_template(leave)),
            Template(EQUIPMENT_PRODUCT_TEMPLATE, equipment_template(equipment)),
            Template(EQUIPMENT_SAMPLES_TEMPLATE, equipment_samples(equipment)),
            Template(PLANNING_PRODUCT_TEMPLATE, planning_template(planning)),
            Template(PLANNING_SAMPLES_TEMPLATE, planning_samples(planning)),
            Template(GANTT_PRODUCT_TEMPLATE, gantt_template()),
            Template(GANTT_SAMPLES_TEMPLATE, gantt_samples(gantt_template())),
        ]

    @hookimpl
    def products(self) -> list[Product]:
        return [equipment_product(), leave_product(), planning_product(), gantt_product()]  # the order people see

    @hookimpl
    def migrations(self) -> Path:
        return HERE / "migrations"

    @hookimpl
    def permissions(self) -> list[Permission]:
        return list(access.PERMISSIONS)

    @hookimpl
    def actions(self) -> list[Action]:
        return list(access.ACTIONS)

    @hookimpl
    def widen(self, check: AuthCheck, held: frozenset[str], read: Session) -> bool | None:
        return access.widen(check, held, read)

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [
            *background.job_kinds(),
            *reminders.job_kinds(),
            *equipment_reminders.job_kinds(),
            *visitors_emails.job_kinds(),
            *visitors_cleaning.job_kinds(),
            *gantt_history.job_kinds(),
        ]

    @hookimpl
    def schedules(self) -> list[Schedule]:
        return [
            *background.schedules(),
            *reminders.schedules(),
            *equipment_reminders.schedules(),
            *visitors_cleaning.schedules(),
            *gantt_history.schedules(),
        ]

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return rule_kinds()

    @hookimpl
    def notice_kinds(self) -> list[NoticeKind]:
        return [*reminders.notice_kinds(), *equipment_reminders.notice_kinds()]

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [*background.event_handlers(), *visitors_emails.event_handlers()]

    @hookimpl
    def event_kinds(self) -> list[EventKind]:
        return [event_kind()]

    @hookimpl
    def sealed_columns(self) -> list[EncryptedColumn]:
        return list(SEALED)

    @hookimpl
    def field_types(self) -> list[CustomFieldType]:
        return [LOCATION_FIELD]

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        imports = ("/people/import", "/equipment/items/import", "/equipment/import")
        limits = {("POST", path): BODY_LIMIT for path in imports}
        return PluginRoutes(router=routes(), public=visitor_routes(), body_limits=limits)

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {locale: dict(texts) for locale, texts in MESSAGES.items()}

    @hookimpl
    def purge_tenant(self, context: PurgeContext, tenant_id: str) -> int:
        """Every row of the tenant in the plugin's tables (M10 spec §3.14)."""
        gone = 0
        for model in TABLES:
            if model is QualificationRow:
                lock_qualifications(context.session, QualificationRow.tenant_id == tenant_id)
            if model is GanttPlanRow:
                hold_all(context.session, tenant_id)
            result = context.session.execute(
                delete(model).where(model.tenant_id == tenant_id).execution_options(synchronize_session=False)
            )
            gone += int(getattr(result, "rowcount", 0) or 0)
        return gone

    @hookimpl
    def protect(self, action: str, write: Write, read: Session) -> None:
        access.protect(action, write, read)

    @hookimpl
    def purge_user(self, context: PurgeContext, user_id: str) -> int:
        """The link conflicts naming the account (M7 spec §3.6), its qualifications (M10 spec §6.2) and what Gantt
        plans keep of it (M12 spec §9), and, where People is set up, the unlinking of its person, queued in the purge's
        write (§4.2: an account leaving unlinks its person; the person stays)."""
        result = context.session.execute(
            delete(LinkConflictRow)
            .where(LinkConflictRow.tenant_id == context.tenant_id, LinkConflictRow.user_id == user_id)
            .execution_options(synchronize_session=False)
        )
        theirs = QualificationRow.tenant_id == context.tenant_id, QualificationRow.user_id == user_id
        lock_qualifications(context.session, *theirs)
        qualified = context.session.execute(
            delete(QualificationRow).where(*theirs).execution_options(synchronize_session=False)
        )
        held = select(DirectoryRow.tenant_id).where(DirectoryRow.tenant_id == context.tenant_id)
        if context.session.scalars(held).first() is not None:
            queue(context.session, UNLINK_ACCOUNT, {"user_id": user_id})
        planned = _purge_gantt(context.session, context.tenant_id, user_id)
        return planned + sum(int(getattr(gone, "rowcount", 0) or 0) for gone in (result, qualified))


plugin = ProductsPlugin()
