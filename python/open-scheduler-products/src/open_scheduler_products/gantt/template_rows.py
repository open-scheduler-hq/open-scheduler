"""An organization's own plan templates (M12 spec §4.5), beside the product's (`templates.py`): saving a plan as one,
the list, renaming and deleting; and what a new plan gets from a template or from the plan it's a copy of.

Who makes plans sees and changes them all: the plan a template came from isn't named in it, nor anybody who was in that
plan. A template belongs to one workspace of Gantt plans, which the address or the plan tells."""

import uuid
from collections.abc import Collection, Mapping, Sequence
from typing import Annotated, Any, Final, Literal, cast

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import Forbidden, NotFound, SchedulerError, ValidationFailed
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key
from open_scheduler.storage.models import Workspace

from ..access import GANTT_NEW
from ..models import DirectoryRow, GanttPlanRow, GanttTemplateRow, GanttViewRow
from .access import GANTT, plan_check
from .inputs import Name, Text
from .settings import FieldTypes
from .state import PlanState
from .store import compare, load, save, snapshot
from .templates import (
    BUILT_IN,
    Template,
    TemplateView,
    build,
    built_in,
    count_of,
    days_of,
    document_of,
    read,
    without_template,
)
from .views import settings_shown

__all__ = [
    "Language",
    "NotATemplate",
    "PlanTemplateIn",
    "PlanTemplateOut",
    "PlanTemplatePatch",
    "PlanTemplatesOut",
    "TemplateNameTaken",
    "TemplatesFull",
    "change_template",
    "delete_template",
    "fill",
    "find_template",
    "language_of",
    "list_templates",
    "save_template",
    "shared_views",
]

MAX_TEMPLATES: Final = 200
"""In one workspace."""

Language = Literal["en", "de"]
TemplateDescription = Annotated[str, Field(max_length=2_000), Text]


class NotATemplate(NotFound):
    """No such template, as far as the caller may know."""

    default_code = "products.not_a_gantt_template"


class TemplateNameTaken(SchedulerError):
    status = 409
    default_code = "products.gantt_template_name_taken"


class TemplatesFull(SchedulerError):
    status = 409
    default_code = "products.gantt_too_many_templates"


class PlanTemplateIn(BaseModel):
    """A plan as a template. Its `name` is there once among the organization's own, whatever its case. `with_notes`:
    the tasks' notes go along, which may say more than others should read."""

    model_config = ConfigDict(extra="forbid")

    name: Name
    description: TemplateDescription | None = None
    with_notes: Annotated[bool, Field(strict=True)] = False


class PlanTemplatePatch(BaseModel):
    """What is left out (or null) stays as it is, and an empty `description` removes it."""

    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    description: TemplateDescription | None = None


class PlanTemplateOut(BaseModel):
    """`id`: what a new plan's `template` takes: a word for the product's own (`built_in`), which nobody can change.
    `tasks`: its tasks and milestones, without the groups. `days`: how long it takes, of a time plan each begun 24
    hours. `direction`: which way its plan ran; a new plan may run the other. `broken`: what is stored can't be read, so
    the four say nothing (`day`, `forward`, 0 and 0) and no plan can start from it; it's there to be deleted."""

    id: str
    name: str
    description: str | None
    unit: Literal["day", "time"]
    direction: Literal["forward", "backward"]
    tasks: int
    days: int
    built_in: bool
    broken: bool = False


class PlanTemplatesOut(BaseModel):
    """The product's own first, the blank one before all, then the organization's by their names."""

    items: list[PlanTemplateOut]


def language_of(s: Session) -> Language:
    """The organization's: what is made without a reader's language is in it."""
    return "de" if s.scalars(select(DirectoryRow.language)).first() == "de" else "en"


_ABOUT: Final = ("unit", "direction", "tasks", "days")
"""What the list says of a template's plan. It is stored beside the plan, as reading them all takes long."""


def _shown(id: uuid.UUID, name: str, description: str | None, about: Sequence[object]) -> PlanTemplateOut:
    """`about`: the values of `_ABOUT`, as the database has them, a number maybe as text."""
    unit, direction, tasks, days = ("" if each is None else str(each) for each in about)
    sound = unit in ("day", "time") and direction in ("forward", "backward") and tasks.isdecimal() and days.isdecimal()
    return PlanTemplateOut(
        id=str(id),
        name=name,
        description=description,
        unit="time" if sound and unit == "time" else "day",
        direction="backward" if sound and direction == "backward" else "forward",
        tasks=int(tasks) if sound else 0,
        days=int(days) if sound else 0,
        built_in=False,
        broken=not sound,
    )


def _stored(row: GanttTemplateRow) -> Mapping[str, Any]:
    """A template's document, or nothing where that isn't one."""
    found = cast(object, row.document)
    return cast(Mapping[str, Any], found) if isinstance(found, Mapping) else {}


def _out(row: GanttTemplateRow) -> PlanTemplateOut:
    said = _stored(row)
    return _shown(row.id, row.name, row.description, [said.get(key) for key in _ABOUT])


def list_templates(session: SchedulerSession, workspace_id: uuid.UUID, language: Language | None) -> PlanTemplatesOut:
    """Those a plan in this workspace can start from, for whoever makes plans there."""
    with session.read() as s:
        workspace = session.workspaces.get(workspace_id)
        if workspace.product != GANTT:
            raise NotFound("the workspace has no Gantt plans")
        session.authorize(GANTT_NEW, workspace_id=workspace_id)
        spoken = language or language_of(s)
        items: list[PlanTemplateOut] = []
        for id in BUILT_IN:
            found = built_in(id, spoken)
            items.append(
                PlanTemplateOut(
                    id=id,
                    name=found.name,
                    description=found.description,
                    unit=found.template.document.unit,
                    direction=found.template.document.direction,
                    tasks=found.tasks,
                    days=found.days,
                    built_in=True,
                )
            )
        about = [GanttTemplateRow.document[key].as_string() for key in _ABOUT]  # as text: no database stumbles over one
        mine = select(GanttTemplateRow.id, GanttTemplateRow.name, GanttTemplateRow.description, *about)
        rows = s.execute(mine.where(GanttTemplateRow.workspace_id == workspace_id)).all()
        for id, name, description, *found in sorted(rows, key=lambda row: (name_key(row.name), row.id)):
            items.append(_shown(id, name, description, found))
        return PlanTemplatesOut(items=items)


def find_template(
    session: SchedulerSession, s: Session, workspace_id: uuid.UUID, id: str, language: Language
) -> Template:
    """The template a new plan in this workspace names; 422 at `template` if there's none, or none that can be read."""
    if id in BUILT_IN:
        return built_in(id, language).template
    try:
        own = uuid.UUID(id)
    except ValueError:
        own = None
    row = s.get(GanttTemplateRow, own) if own is not None else None
    if row is None or row.workspace_id != workspace_id:
        raise ValidationFailed([Issue("products.not_a_gantt_template", ("template",), {})], "there's no such template")
    return read(_stored(row).get("plan"), language, FieldTypes(session.field_types))


def shared_views(s: Session, plan: GanttPlanRow, state: PlanState) -> list[TemplateView]:
    """A plan's shared views, as a template or a copy takes them along."""
    fields = [each.key for each in state.settings.fields]
    rows = s.scalars(select(GanttViewRow).where(GanttViewRow.plan_id == plan.id, GanttViewRow.owner_id.is_(None))).all()
    return [
        TemplateView(name=row.name, settings=settings_shown(row.settings, fields))
        for row in sorted(rows, key=lambda row: (name_key(row.name), row.id))
    ]


def fill(s: Session, plan: GanttPlanRow, state: PlanState, views: Collection[TemplateView]) -> None:
    """Write what a template made into the new, empty `plan`: no change of it, so its history has nothing to undo."""
    empty = PlanState(state.unit, state.direction, state.anchor, state.settings)
    save(s, plan, state, compare(state, snapshot(empty), set()))
    fields = [each.key for each in state.settings.fields]
    for view in views:
        said = settings_shown(view.settings.stored(), fields).stored()
        s.add(
            GanttViewRow(workspace_id=plan.workspace_id, plan_id=plan.id, owner_id=None, name=view.name, settings=said)
        )
    s.flush()


def _take_turns(s: Session, workspace_id: uuid.UUID) -> None:
    """One change of the workspace's templates at a time, as their names and their number count together. Nobody who
    makes or changes a plan waits for it."""
    s.execute(select(Workspace.id).where(Workspace.id == workspace_id).with_for_update(key_share=True)).all()


def _check(s: Session, workspace_id: uuid.UUID, name: str, *, but: uuid.UUID | None = None) -> None:
    """Whether there can be one more template of this name; `but`: the one that gets the name."""
    there = s.execute(
        select(GanttTemplateRow.id, GanttTemplateRow.name).where(GanttTemplateRow.workspace_id == workspace_id)
    ).all()
    if any(name_key(row.name) == name_key(name) for row in there if row.id != but):
        raise TemplateNameTaken("there's a template of this name", params={"name": name})
    if but is None and len(there) >= MAX_TEMPLATES:
        raise TemplatesFull("there are as many templates as there can be", params={"max": MAX_TEMPLATES})


def save_template(session: SchedulerSession, plan_id: uuid.UUID, data: PlanTemplateIn) -> PlanTemplateOut:
    """A plan as a new template, by one of its managers who makes plans too. The plan stays as it is, and may be an
    archived one."""
    with session.write() as s:
        plan = plan_check(session, plan_id, "manager", lock=True).plan
        session.authorize(GANTT_NEW, workspace_id=plan.workspace_id)
        _take_turns(s, plan.workspace_id)
        _check(s, plan.workspace_id, data.name)
        state = load(s, plan)
        document = document_of(state, shared_views(s, plan, state), with_notes=data.with_notes).stored()
        with without_template():  # as a new plan will read it
            template = read(document, types=FieldTypes(session.field_types))
            new = build(template, direction=state.direction, anchor=state.anchor, path=())
        about = {"unit": state.unit, "direction": state.direction, "tasks": count_of(new), "days": days_of(new)}
        row = GanttTemplateRow(
            workspace_id=plan.workspace_id,
            name=data.name,
            description=data.description or None,
            document={**about, "plan": document},
        )
        s.add(row)
        s.flush()
        return _out(row)


def _where_plans_are_made(session: SchedulerSession, s: Session) -> set[uuid.UUID]:
    """The workspaces of Gantt plans the caller makes plans in; 403 if there are some, but none of them is."""
    found, refused = set[uuid.UUID](), None
    for workspace_id in s.scalars(select(Workspace.id).where(Workspace.product == GANTT)).all():
        try:
            session.authorize(GANTT_NEW, workspace_id=workspace_id)
            found.add(workspace_id)
        except Forbidden as error:
            refused = error
    if refused is not None and not found:
        raise refused
    return found


def _held(session: SchedulerSession, s: Session, id: uuid.UUID) -> GanttTemplateRow:
    """The template to change. The right comes before the row, so that nobody without it learns which ones there are."""
    mine = _where_plans_are_made(session, s)
    query = select(GanttTemplateRow).where(GanttTemplateRow.id == id, GanttTemplateRow.workspace_id.in_(mine))
    found = s.scalars(query).first()
    if found is None:
        raise NotATemplate("there's no such template")
    _take_turns(s, found.workspace_id)
    found = s.scalars(query.execution_options(populate_existing=True)).first()
    if found is None:  # deleted during the wait
        raise NotATemplate("there's no such template")
    return found


def change_template(session: SchedulerSession, id: uuid.UUID, data: PlanTemplatePatch) -> PlanTemplateOut:
    """Another name or description. What is in it doesn't change: a plan is saved as a new one instead."""
    with session.write() as s:
        row = _held(session, s, id)
        if data.name is not None:
            _check(s, row.workspace_id, data.name, but=row.id)
            row.name = data.name
        if data.description is not None:
            row.description = data.description or None
        s.flush()
        return _out(row)


def delete_template(session: SchedulerSession, id: uuid.UUID) -> None:
    """The plans that were made from it stay as they are."""
    with session.write() as s:
        s.delete(_held(session, s, id))
