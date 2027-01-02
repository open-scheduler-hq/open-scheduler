"""The Gantt plans product's declaration (M12 spec §4.1) and its template: an empty space of its own, which holds the
plans; they are the plugin's rows, not bookings."""

from collections.abc import Mapping
from dataclasses import replace
from typing import Any, Final, Literal

from pydantic import ValidationError
from sqlalchemy import delete

from open_scheduler.errors import ValidationFailed
from open_scheduler.plugins import DefaultRoles, Product, ProductPage, ProductRole, WizardOption, WizardQuestion
from open_scheduler.schemas import Principal, RoleAssignmentIn, WorkspaceOut
from open_scheduler.service import SchedulerSession
from open_scheduler.validation import pydantic_issue

from ..access import GANTT_MAKE
from ..directory import ensure_directory, lock_directory
from ..models import GanttPlanRow, GanttTemplateRow
from ..planning.product import basics_of
from ..sync import sync_trees
from .access import GANTT
from .plans import OF_A_PLAN, PlanIn, hold_all, make_plan
from .samples import GANTT_SAMPLES_TEMPLATE, make_sample_plans, wants_samples
from .templates import BLANK, BUILT_IN, built_in

__all__ = ["GANTT_PRODUCT_TEMPLATE", "NAME", "gantt_product", "product_template"]

GANTT_PRODUCT_TEMPLATE: Final = "products.gantt_product"
NAME: Final = {"en": "Gantt plans", "de": "Gantt-Pläne"}
DESCRIPTION: Final = {
    "en": "Project plans with tasks, links between them, milestones and the critical path.",
    "de": "Projektpläne mit Aufgaben, Verknüpfungen zwischen ihnen, Meilensteinen und dem kritischen Pfad.",
}
TIME_ZONE: Final = {
    "label": {"en": "Time zone", "de": "Zeitzone"},
    "help": {"en": "An IANA time zone, such as Europe/Berlin.", "de": "Eine IANA-Zeitzone, etwa Europe/Berlin."},
}


def product_template() -> dict[str, Any]:
    return {
        "format": 1,
        "name": dict(NAME),
        "description": dict(DESCRIPTION),
        "parameters": [
            {
                "key": "time_zone",
                "label": dict(TIME_ZONE["label"]),
                "description": dict(TIME_ZONE["help"]),
                "type": "text",
                "required": True,
                "default": "Europe/Berlin",
            }
        ],
        "workspace": {
            "name": dict(NAME),
            "description": dict(DESCRIPTION),
            "time_zone": {"$param": "time_zone"},
        },
    }


def gantt_product() -> Product:
    return Product(
        id=GANTT,
        name="products.gantt.name",
        description="products.gantt.description",
        template=GANTT_PRODUCT_TEMPLATE,
        samples=GANTT_SAMPLES_TEMPLATE,
        setup=setup,
        teardown=teardown,
        wizard=(
            WizardQuestion(
                "first_plan",
                "text",
                "products.gantt.q.first_plan",
                help="products.gantt.q.first_plan.help",
                required=False,
            ),
            WizardQuestion(
                "template",
                "choice",
                "products.gantt.q.template",
                help="products.gantt.q.template.help",
                default=BLANK,
                required=False,
                options=tuple(WizardOption(id, f"products.gantt.template.{id}") for id in BUILT_IN),
            ),
        ),
        roles=(
            ProductRole("member", "products.gantt.role.member", preset="viewer"),
            ProductRole("planner", "products.gantt.role.planner", preset="viewer", permissions=(GANTT_MAKE,)),
        ),
        default_roles=DefaultRoles(invited="member"),
        uses_people=True,
        pages=(
            ProductPage("home", "products.gantt.page.home", "chart", {"kind": "builtin", "page": "gantt.home"}, ()),
            ProductPage(
                "templates",
                "products.gantt.page.templates",
                "grid",
                {"kind": "builtin", "page": "gantt.templates"},
                (GANTT_MAKE, "workspace.admin"),
            ),
        ),
        home="home",
    )


def _first_plan(answers: Mapping[str, Any], language: Literal["en", "de"]) -> PlanIn | None:
    """The wizard's plan: none without a name, unless a template was chosen, whose name it then gets. 422 at its
    question for a name no plan can have."""
    name, template = answers.get("first_plan"), answers.get("template") or BLANK
    if not (isinstance(name, str) and name.strip()):
        if template == BLANK:
            return None
        name = built_in(template, language).name
    try:
        return PlanIn(name=name, template=template, language=language)
    except ValidationError as error:
        issues = [pydantic_issue(problem, ("answers", "first_plan")) for problem in error.errors()]
        raise ValidationFailed(issues) from error


def setup(session: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
    """People set up and placed on the product, the first plan when it was asked for (from its template, starting today,
    the activating admin's), the sample plans in a sample organization, and everyone a member (M12 spec §5.2)."""
    language = "de" if workspace.name == NAME["de"] else "en"
    ensure_directory(session, replace(basics_of(session, workspace), language=language))
    with session.write() as s:
        lock_directory(s)
        sync_trees(session, None)
        if (first := _first_plan(answers, language)) is not None:
            make_plan(session, first)
        if wants_samples(workspace.metadata):
            make_sample_plans(session, language)
    (member,) = session.roles.list(external_id=f"product:{GANTT}:member", limit=1).items
    session.role_assignments.create(
        RoleAssignmentIn(role_id=member.id, principal=Principal(kind="everyone"), workspace_id=workspace.id)
    )


def teardown(session: SchedulerSession, workspace: WorkspaceOut) -> None:
    """Every row of the product goes with it."""
    del workspace
    with session.write() as s:
        hold_all(s, session.tenant_id)
        for model in (GanttPlanRow, *OF_A_PLAN, GanttTemplateRow):
            s.execute(delete(model).execution_options(synchronize_session=False))
