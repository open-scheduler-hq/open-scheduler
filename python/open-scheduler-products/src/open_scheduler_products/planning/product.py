"""The Resource planning product's declaration (M10 spec §7) and its templates, both from `planning.json`, which stays
the M8 "Project staffing" template for Advanced. The product's holds the shared Person type, the Role type, the "Open
roles" group, the project prototype and the budget prototype; the sample organization's also holds people, open roles,
projects with budgets and allocations, whose clients and rows the setup adds."""

import copy
import uuid
from collections.abc import Mapping
from decimal import Decimal
from typing import Any, Final, cast
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select

from open_scheduler.engine.fields import FieldOption, FieldType
from open_scheduler.plugins import DefaultRoles, Product, ProductPage, ProductRole, WizardQuestion
from open_scheduler.schemas import Principal, ResourcePatch, ResourceTypePatch, RoleAssignmentIn, WorkspaceOut
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Calendar, Resource
from open_scheduler.storage.tenant import OSSession

from ..directory import Basics, ensure_directory, lock_directory
from ..leave.presets import fold
from ..models import DirectoryRow, FormerRow, PlanningClientRow, PlanningPlanRow, PlanningProjectRow
from ..sync import sync_trees
from .access import (
    BUDGET_ID,
    MANAGE_PROJECTS,
    PLANNING,
    PROJECT_KIND,
    PROTOTYPE_ID,
    ROLE_TYPE_ID,
    plan_context,
    plan_row,
    working_day,
)
from .projects import ProjectIn, adopt_projects, make_project
from .roles import OPEN_ROLES, ensure_group, role_type

__all__ = [
    "NAME",
    "PLANNING_PRODUCT_TEMPLATE",
    "PLANNING_SAMPLES_TEMPLATE",
    "planning_product",
    "product_template",
    "samples_template",
]

PLANNING_PRODUCT_TEMPLATE: Final = "products.planning_product"
PLANNING_SAMPLES_TEMPLATE: Final = "products.planning_samples"
NAME: Final = {"en": "Planning", "de": "Planung"}
"""The workspace's name, which notices show as "Where: Planning" (spec §9)."""
TEAMS: Final = {"en": ["Engineering", "Sales", "Design"], "de": ["Entwicklung", "Vertrieb", "Design"]}
PARAMETERS: Final = ("time_zone", "hours_per_day", "default_allocation")
"""The template's parameters the product keeps: its working week is each person's location's, not its own. Its hours
a day are the first location's working day, which setup sets (the template's 8 until then)."""
SAMPLE_OPTIONS: Final = ("team", "job_role", "skills")
SAMPLE_ROLES: Final = {
    "open_developer": {"en": "Developer", "de": "Entwickler/in"},
    "open_designer": {"en": "Designer", "de": "Designer/in"},
}
"""The samples' open roles: job titles, not teams' names."""

ROLE_TYPE: Final[dict[str, Any]] = {
    "ref": "role",
    "external_id": ROLE_TYPE_ID,
    "name": {"en": "Open role", "de": "Offene Stelle"},
    "capacity_unit": {"en": "h/day", "de": "Std./Tag"},
    "default_capacity": {"$param": "hours_per_day"},
}
PROTOTYPE: Final[dict[str, Any]] = {
    "ref": "project",
    "external_id": PROTOTYPE_ID,
    "kind": PROJECT_KIND,
    "prototype": True,
    "name": {"en": "Project template", "de": "Projektvorlage"},
    "color": "#2563eb",
    "granularity": "day",
    "tentative": True,
    "default_amount": {"$param": "default_allocation"},
    "on_conflict": "warn",
    "resource_types": [{"$ref": "person"}, {"$ref": "role"}],
}
"""What every project is copied from (spec §3.6): days, hours a day, tentative or confirmed, over capacity a warning."""
BUDGET: Final[dict[str, Any]] = {
    "external_id": BUDGET_ID,
    "prototype": True,
    "name": {"en": "Budget template", "de": "Budgetvorlage"},
    "booking_types": [{"$ref": "project"}],
    "unit": "working_hours",
    "per": "workspace",
    "period": "none",
    "weight": "share",
    "on_exceed": "warn",
}
"""What every budget is copied from: the working hours a project's allocations take, each its share of the person's
day, so leave and holidays count nothing (M8 spec §4.4)."""


def _person_type(document: Mapping[str, Any], *, options: bool) -> dict[str, Any]:
    """`planning.json`'s Person type without its own calendar (a person works their location's week, spec §4.3), and
    without sample options unless `options`."""
    (person,) = [copy.deepcopy(t) for t in document["resource_types"] if t.get("external_id") == "products.person"]
    person.pop("calendar", None)
    person["default_capacity"] = {"$param": "hours_per_day"}
    if not options:
        for field in person.get("field_defs", []):
            if field["key"] in SAMPLE_OPTIONS:
                field["options"] = []
    return person


def product_template(document: dict[str, Any]) -> dict[str, Any]:
    """The product's template (spec §7.1): the shared Person type, the Role type, the "Open roles" group, the project
    and budget prototypes; no calendar, people, projects or bookings."""
    made = {key: copy.deepcopy(document[key]) for key in ("format", "description", "workspace")}
    made["name"] = dict(NAME)
    made["workspace"]["name"] = dict(NAME)
    made["parameters"] = [copy.deepcopy(p) for p in document["parameters"] if p["key"] in PARAMETERS]
    made["resource_types"] = [_person_type(document, options=False), copy.deepcopy(ROLE_TYPE)]
    made["tree"] = [{"label": dict(OPEN_ROLES), "children": []}]
    made["booking_types"] = [copy.deepcopy(PROTOTYPE)]
    made["quotas"] = [copy.deepcopy(BUDGET)]
    return made


def samples_template(document: dict[str, Any]) -> dict[str, Any]:
    """The sample organization's (spec §8.3): the product's template with `planning.json`'s people, its two open roles
    as roles, its projects of the kind `project` with their budgets, and their allocations (not its leave: Leave's
    samples bring that)."""
    made = product_template(document)
    made["resource_types"][0] = _person_type(document, options=True)
    roles = {ref for ref in SAMPLE_ROLES}
    resources: list[dict[str, Any]] = []
    for resource in copy.deepcopy(document["resources"]):
        if resource["ref"] in roles:
            name = SAMPLE_ROLES[resource["ref"]]
            resource = {k: v for k, v in resource.items() if k != "fields"}
            resource |= {"type": {"$ref": "role"}, "name": dict(name)}
        resources.append(resource)
    made["resources"] = resources
    tree = copy.deepcopy(document["tree"])
    for group in tree:
        if any(child.get("resource", {}).get("$ref") in roles for child in group.get("children", [])):
            group["label"] = dict(OPEN_ROLES)
    made["tree"] = tree
    projects = [copy.deepcopy(t) for t in document["booking_types"] if t["ref"] != "leave"]
    for project in projects:
        project |= {"kind": PROJECT_KIND, "resource_types": [{"$ref": "person"}, {"$ref": "role"}]}
    made["booking_types"] = [copy.deepcopy(PROTOTYPE), *projects]
    made["quotas"] = [copy.deepcopy(BUDGET), *copy.deepcopy(document["quotas"])]
    made["bookings"] = [copy.deepcopy(b) for b in document["bookings"] if b["type"]["$ref"] != "leave"]
    return made


NOTICES: Final = {
    f"{subject}.{kind}": f"products.planning.notice.{subject}.{kind}"
    for subject in ("booking", "series")
    for kind in ("booked_for_you", "changed", "deleted")
}
"""An allocation in Planning's words: "You're planned on Website relaunch" (spec §9)."""


def _defaults(basics: Mapping[str, Any]) -> Mapping[str, Any]:
    return {"teams": list(TEAMS["de" if basics.get("language") == "de" else "en"])}


def _page(id: str, icon: str, *permissions: str) -> ProductPage:
    delivery = {"kind": "builtin", "page": f"planning.{id}"}
    return ProductPage(id, f"products.planning.page.{id}", icon, delivery, permissions)


def _question(key: str, kind: Any, default: Any, *, required: bool = True) -> WizardQuestion:
    label = f"products.planning.q.{key}"
    return WizardQuestion(key, kind, label, help=f"{label}.help", default=default, required=required)


def planning_product() -> Product:
    """Resource planning (spec §7)."""
    return Product(
        id=PLANNING,
        name="products.planning.name",
        description="products.planning.description",
        template=PLANNING_PRODUCT_TEMPLATE,
        samples=PLANNING_SAMPLES_TEMPLATE,
        setup=setup,
        teardown=teardown,
        defaults=_defaults,
        wizard=(  # no hours a day: a person's are their calendar's week (spec §4.3), the plan's the first location's
            _question("teams", "list", list(TEAMS["en"])),
            _question("first_project", "text", None, required=False),
        ),
        roles=(
            ProductRole("member", "products.planning.role.member", preset="viewer"),
            ProductRole(
                "planner",
                "products.planning.role.planner",
                preset="planner",
                permissions=(MANAGE_PROJECTS,),
                organization_permissions=("products.people_manage_planning",),
            ),
        ),
        default_roles=DefaultRoles(invited="member"),
        uses_people=True,
        pages=(
            _page("home", "calendar"),
            _page("mine", "user"),
            _page("projects", "folder"),
            _page("reports", "chart", MANAGE_PROJECTS, "workspace.admin"),
            _page("settings", "gear", MANAGE_PROJECTS, "workspace.admin"),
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
        if clean and fold(clean) not in {fold(name) for name in found}:
            found.append(clean)
    return found


def basics_of(session: SchedulerSession, workspace: WorkspaceOut) -> Basics:
    """The basics setup can know (it sees only its answers): the workspace's zone, the language its name was made in,
    and the country and region of People's first location, else of Leave's working week. Neither there (People isn't
    set up and Leave isn't added): no public holidays until a location gets some."""
    language = "de" if workspace.name == NAME["de"] else "en"
    with session.read() as s:
        row = s.scalars(select(DirectoryRow)).first()
        found = s.get(Calendar, row.first_location_id) if row is not None and row.first_location_id else None
        if found is None:
            found = s.scalars(select(Calendar).where(Calendar.external_id == "products.working_week")).first()
        holidays = found.holidays if found is not None else []
    country = holidays[0].get("country") if holidays else None
    region = holidays[0].get("subdivision") if holidays else None
    return Basics(country=country, region=region, time_zone=workspace.time_zone, language=language)


def _add_teams(session: SchedulerSession, person_type_id: Any, teams: list[str]) -> None:
    """The answered teams as options of the Person type's Team, after its own: one it has (by value or label, ignoring
    case and spaces) isn't added twice, and none is removed."""
    kind = session.resource_types.get(person_type_id)
    defs = list(kind.field_defs)
    for index, definition in enumerate(defs):
        if definition.key != "team" or definition.type != FieldType.SELECT:
            continue
        options = list(definition.options or [])
        known = {fold(o.value) for o in options} | {fold(o.label) for o in options}
        added = [FieldOption(value=team, label=team) for team in teams if fold(team) not in known]
        if added:
            defs[index] = definition.model_copy(update={"options": [*options, *added]})
            session.resource_types.update(kind.id, ResourceTypePatch(field_defs=defs))
        return


def _capacities(s: OSSession, type_id: uuid.UUID) -> list[tuple[uuid.UUID, Decimal]]:
    """Each resource of the type but former staff (who stay as they were), with its capacity."""
    found = s.execute(
        select(Resource.id, Resource.capacity)
        .where(Resource.resource_type_id == type_id, Resource.id.not_in(select(FormerRow.resource_id)))
        .order_by(Resource.id)
    )
    return [(id, capacity) for id, capacity in found]


def _working_hours(session: SchedulerSession, s: OSSession, person_type_id: uuid.UUID, hours: Decimal) -> None:
    """The plan's day, `hours`, as the Person type's default capacity, which each person at the old default follows (a
    person with hours of their own keeps them), and the Role type's, which every open role takes (a role has no hours
    of its own)."""
    old = session.resource_types.get(person_type_id).default_capacity
    if old != hours:
        session.resource_types.update(person_type_id, ResourceTypePatch(default_capacity=hours))
        for person, capacity in _capacities(s, person_type_id):
            if capacity == old:
                session.resources.update(person, ResourcePatch(capacity=hours))
    role = role_type(session)
    if role.default_capacity != hours:
        session.resource_types.update(role.id, ResourceTypePatch(default_capacity=hours))
    for open_role, capacity in _capacities(s, role.id):
        if capacity != hours:
            session.resources.update(open_role, ResourcePatch(capacity=hours))


def setup(session: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
    """Turn the wizard's answers into Planning's records (spec §7), as the activating tenant admin: People set up and
    placed in the plan by team; the teams added to Team's options; the plan's hours a day, the first location's
    working day, as the Person and Role types' default capacity, which people at the old default follow (others keep
    theirs) and every open role takes (a role has no hours of its own); the first location's week as the Role type's;
    the "Open roles" group recorded; the template's projects given rows (the samples'); the first project, when named;
    everyone a team member. Calendars aren't written: a person's hours are their calendar's week (spec §4.3)."""
    ensure_directory(session, basics_of(session, workspace))
    with session.write() as s:
        row = lock_directory(s)
        assert row is not None  # just set up
        person_type_id, first_location = row.person_type_id, row.first_location_id
        today = session.now().astimezone(ZoneInfo(workspace.time_zone)).date()
        hours = working_day(s, first_location, today)
        _add_teams(session, person_type_id, _names(answers, "teams"))
        _working_hours(session, s, person_type_id, hours)
        role = role_type(session)
        if role.calendar_id is None and first_location is not None:
            session.resource_types.update(role.id, ResourceTypePatch(calendar_id=first_location))
        plan_row(s, workspace.id).hours_per_day = hours
        ensure_group(session, s, workspace.id)
        adopt_projects(session, workspace.id)
        first = answers.get("first_project")
        if isinstance(first, str) and first.strip():
            make_project(session, plan_context(session), ProjectIn(name=first, status="active"))
        sync_trees(session, None)
    (member,) = session.roles.list(external_id=f"product:{PLANNING}:member", limit=1).items
    session.role_assignments.create(
        RoleAssignmentIn(role_id=member.id, principal=Principal(kind="everyone"), workspace_id=workspace.id)
    )


def teardown(session: SchedulerSession, workspace: WorkspaceOut) -> None:
    """The plugin's Planning rows go with the workspace; the Role type and the open roles stay, as people do."""
    del workspace
    with session.write() as s:
        for model in (PlanningPlanRow, PlanningClientRow, PlanningProjectRow):
            s.execute(delete(model))
