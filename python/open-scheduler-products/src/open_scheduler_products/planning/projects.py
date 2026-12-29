"""Planning's projects (M10 spec §7.1): each a booking type of the kind `project`, copied from the plan's prototype
as the caller (spec §3.6), with the plugin's row for its client, dates and status, and its budget an hours quota
copied from the budget prototype. Making or changing one is one write. There's no delete: a project is archived (an
admin deletes it under Advanced, and its row goes with the booking type)."""

import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Final, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import NotFound, SchedulerError, ValidationFailed
from open_scheduler.schemas import (
    BookingTypeCopyIn,
    BookingTypePatch,
    Color,
    NonNegativeAmount,
    Number,
    QuotaCopyIn,
    QuotaPatch,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key
from open_scheduler.storage.models import BookingType, Quota

from ..leave.presets import fold
from ..models import PlanningClientRow, PlanningProjectRow
from .access import BUDGET_ID, PROJECT_KIND, PlanningContext, PlanningMissing, plan_row
from .clients import client_row, make_client

__all__ = [
    "STATUSES",
    "BudgetOut",
    "NotAProject",
    "ProjectIn",
    "ProjectNameTaken",
    "ProjectOut",
    "ProjectPatch",
    "ProjectStatus",
    "adopt_projects",
    "budget_quota",
    "change_project",
    "is_budget",
    "make_project",
    "project_row",
    "project_type",
    "projects",
    "prune_project",
    "set_default_allocation",
]

ProjectStatus = Literal["tentative", "active", "done"]
STATUSES: Final = ("tentative", "active", "done")
ProjectName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class NotAProject(NotFound):
    default_code = "products.not_a_project"


class ProjectNameTaken(SchedulerError):
    """Two projects of one name couldn't be told apart on the schedule or in a report."""

    status = 409
    default_code = "products.project_name_taken"


class ProjectIn(BaseModel):
    """A new project: `color` left out takes its client's, else the prototype's; `budget_hours` left out (or null)
    gives it no budget. `start` and `end` are days of the plan, both included."""

    model_config = ConfigDict(extra="forbid")

    name: ProjectName
    client_id: uuid.UUID | None = None
    color: Color | None = None
    start: date | None = None
    end: date | None = None
    status: ProjectStatus
    budget_hours: NonNegativeAmount | None = None


class ProjectPatch(BaseModel):
    """Each left out stays as it is. Null `client_id`, `start` or `end` clears it; null `budget_hours` removes the
    budget; `name`, `color`, `status` and `archived` can't be null."""

    model_config = ConfigDict(extra="forbid")

    name: ProjectName | None = None
    color: Color | None = None
    client_id: uuid.UUID | None = None
    start: date | None = None
    end: date | None = None
    status: ProjectStatus | None = None
    archived: bool | None = None
    budget_hours: NonNegativeAmount | None = None


class BudgetOut(BaseModel):
    """A project's budget: its quota, whose balance tells what is used, and its allowance in hours (null: an admin left
    it to the quota's grants)."""

    quota_id: uuid.UUID
    hours: Number | None


class ProjectOut(BaseModel):
    """A project: `default_amount` is the hours a day a new allocation of it takes (null: the person's whole day)."""

    booking_type_id: uuid.UUID
    name: str
    color: str
    archived: bool
    client_id: uuid.UUID | None
    start: date | None
    end: date | None
    status: ProjectStatus
    budget: BudgetOut | None
    default_amount: Number | None


def _clean(name: str) -> str:
    return " ".join(name.split())


def _dates(start: date | None, end: date | None) -> None:
    if start is not None and end is not None and end < start:
        raise ValidationFailed(
            [Issue("value.invalid", ("end",), {"reason": "before_start"})], "a project can't end before it starts"
        )


def _name_free(s: Session, workspace_id: uuid.UUID, name: str, own: uuid.UUID | None = None) -> None:
    """409 when another booking type of the plan, not a prototype, has the name, ignoring case and spaces."""
    wanted = fold(name)
    found = s.execute(
        select(BookingType.id, BookingType.name).where(
            BookingType.workspace_id == workspace_id, BookingType.prototype.is_(False)
        )
    )
    if any(fold(other) == wanted and id != own for id, other in found):
        raise ProjectNameTaken("another project has this name", params={"name": name})


def is_budget(quota: Quota, booking_type_id: uuid.UUID) -> bool:
    """Whether `quota` has a budget's shape, the budget prototype's (spec §7.1): the project's hours, all of them,
    counted for the plan as a whole, each allocation its share of the person's day, and nothing else. An admin's other
    quotas of a project ("20 h a week each") are never its budget."""
    return (
        not quota.prototype
        and quota.unit == "working_hours"
        and quota.per == "workspace"
        and quota.period == "none"
        and quota.weight == "share"
        and list(quota.booking_type_ids) == [str(booking_type_id)]
    )


def _quotas(s: Session, workspace_id: uuid.UUID) -> dict[uuid.UUID, Quota]:
    """The plan's quotas but the prototypes, by id."""
    found = s.scalars(select(Quota).where(Quota.workspace_id == workspace_id, Quota.prototype.is_(False)))
    return {quota.id: quota for quota in found}


def _recorded(s: Session, workspace_id: uuid.UUID, row: PlanningProjectRow | None) -> Quota | None:
    if row is None or row.budget_quota_id is None:
        return None
    return s.scalars(
        select(Quota).where(
            Quota.id == row.budget_quota_id, Quota.workspace_id == workspace_id, Quota.prototype.is_(False)
        )
    ).first()


def budget_quota(s: Session, workspace_id: uuid.UUID, booking_type_id: uuid.UUID) -> Quota | None:
    """The project's budget: the quota its row records (made with it, or adopted), while it exists; no other."""
    row = s.scalars(select(PlanningProjectRow).where(PlanningProjectRow.booking_type_id == booking_type_id)).first()
    return _recorded(s, workspace_id, row)


def _out(
    s: Session, kind: BookingType, row: PlanningProjectRow | None, quotas: dict[uuid.UUID, Quota] | None = None
) -> ProjectOut:
    """A project as its booking type and the plugin's row say; one without a row yet (made under Advanced, before the
    handler gave it one) is active, with no client, dates or budget."""
    if quotas is None:
        quota = _recorded(s, kind.workspace_id, row)
    else:
        quota = None if row is None or row.budget_quota_id is None else quotas.get(row.budget_quota_id)
    return ProjectOut(
        booking_type_id=kind.id,
        name=kind.name,
        color=kind.color,
        archived=kind.archived,
        client_id=None if row is None else row.client_id,
        start=None if row is None else row.start,
        end=None if row is None else row.end,
        status="active" if row is None else row.status,  # type: ignore[arg-type]  # pyright: ignore[reportArgumentType]
        budget=None if quota is None else BudgetOut(quota_id=quota.id, hours=quota.allowance),
        default_amount=kind.default_amount,
    )


def _is_project(workspace_id: uuid.UUID) -> list[Any]:
    return [
        BookingType.workspace_id == workspace_id,
        BookingType.kind == PROJECT_KIND,
        BookingType.prototype.is_(False),
    ]


def projects(s: Session, workspace_id: uuid.UUID) -> list[ProjectOut]:
    """The plan's projects, its booking types of the kind `project` but the prototype, each with the plugin's row if
    it has one, by name ignoring case and accents, then as written, then by id."""
    found = s.execute(
        select(BookingType, PlanningProjectRow)
        .outerjoin(PlanningProjectRow, PlanningProjectRow.booking_type_id == BookingType.id)
        .where(*_is_project(workspace_id))
    )
    ordered = sorted(found, key=lambda pair: (name_key(pair[0].name), pair[0].name, str(pair[0].id)))
    quotas = _quotas(s, workspace_id)
    return [_out(s, kind, row, quotas) for kind, row in ordered]


def project_type(s: Session, workspace_id: uuid.UUID, booking_type_id: uuid.UUID) -> BookingType:
    """The plan's project's booking type; 404 `products.not_a_project` for any other id (the prototype too)."""
    kind = s.scalars(select(BookingType).where(BookingType.id == booking_type_id, *_is_project(workspace_id))).first()
    if kind is None:
        raise NotAProject("the plan has no such project")
    return kind


def _shaped(quotas: dict[uuid.UUID, Quota], booking_type_id: uuid.UUID) -> uuid.UUID | None:
    """The oldest quota of a budget's shape for the project, the one adopted as its budget."""
    found = sorted((q for q in quotas.values() if is_budget(q, booking_type_id)), key=lambda q: (q.created_at, q.id))
    return found[0].id if found else None


def project_row(s: Session, workspace_id: uuid.UUID, booking_type_id: uuid.UUID) -> PlanningProjectRow:
    """The plan's project's row, made (active, its budget a quota of a budget's shape if it has one) when the project
    has none yet; 404 `products.not_a_project` for any other id. Inside a write."""
    project_type(s, workspace_id, booking_type_id)
    row = s.scalars(select(PlanningProjectRow).where(PlanningProjectRow.booking_type_id == booking_type_id)).first()
    if row is None:
        budget = _shaped(_quotas(s, workspace_id), booking_type_id)
        row = PlanningProjectRow(
            workspace_id=workspace_id, booking_type_id=booking_type_id, status="active", budget_quota_id=budget
        )
        s.add(row)
        s.flush()
    return row


def _budget_prototype(session: SchedulerSession, workspace_id: uuid.UUID) -> uuid.UUID:
    found = session.quotas.list(workspace_id, external_id=BUDGET_ID, limit=1).items
    if not found or not found[0].prototype:
        raise PlanningMissing("the plan's budget template is gone: add it again under Advanced")
    return found[0].id


def make_project(session: SchedulerSession, context: PlanningContext, data: ProjectIn) -> ProjectOut:
    """A new project in one write, after `planner_check`: the prototype's copy and the budget's, as the caller, and the
    plugin's row."""
    with session.write() as s:
        name = _clean(data.name)
        _dates(data.start, data.end)
        _name_free(s, context.workspace_id, name)
        client = None if data.client_id is None else client_row(s, context.workspace_id, data.client_id)
        color = data.color or (client.color if client is not None else context.prototype.color)
        given = {"name": name, "color": color, **({"category": client.name} if client is not None else {})}
        made = session.booking_types.copy(context.prototype.id, BookingTypeCopyIn.model_validate(given))
        budget = None
        if data.budget_hours is not None:
            prototype = _budget_prototype(session, context.workspace_id)
            budget = session.quotas.copy(prototype, QuotaCopyIn(booking_type_id=made.id, allowance=data.budget_hours))
        row = PlanningProjectRow(
            workspace_id=context.workspace_id,
            booking_type_id=made.id,
            client_id=None if client is None else client.id,
            start=data.start,
            end=data.end,
            status=data.status,
            budget_quota_id=None if budget is None else budget.id,
        )
        s.add(row)
        s.flush()
        kind = s.get(BookingType, made.id)
        assert kind is not None
        return _out(s, kind, row)


def change_project(
    session: SchedulerSession, context: PlanningContext, booking_type_id: uuid.UUID, patch: ProjectPatch
) -> ProjectOut:
    """Change a project in one write, after `planner_check`: its booking type and budget's allowance as the caller;
    its row, the budget's name after a rename, and a budget removed, as the plugin."""
    given = patch.model_fields_set
    with session.write() as s:
        row = project_row(s, context.workspace_id, booking_type_id)
        kind = project_type(s, context.workspace_id, booking_type_id)
        start = patch.start if "start" in given else row.start
        end = patch.end if "end" in given else row.end
        _dates(start, end)
        changes: dict[str, object] = {}
        if patch.name is not None and _clean(patch.name) != kind.name:
            changes["name"] = _clean(patch.name)
            _name_free(s, context.workspace_id, _clean(patch.name), booking_type_id)
        if patch.color is not None:
            changes["color"] = patch.color
        if patch.archived is not None:
            changes["archived"] = patch.archived
        if "client_id" in given:
            client = None if patch.client_id is None else client_row(s, context.workspace_id, patch.client_id)
            row.client_id = None if client is None else client.id
            changes["category"] = None if client is None else client.name
        if changes:
            session.booking_types.update(booking_type_id, BookingTypePatch.model_validate(changes))
        quota = _recorded(s, context.workspace_id, row)  # its budget, never an admin's other quota of it
        removed = "budget_hours" in given and patch.budget_hours is None
        if "budget_hours" in given and patch.budget_hours is not None:
            if quota is None:
                prototype = _budget_prototype(session, context.workspace_id)
                wanted = QuotaCopyIn(booking_type_id=booking_type_id, allowance=patch.budget_hours)
                row.budget_quota_id = session.quotas.copy(prototype, wanted).id
            elif quota.allowance != patch.budget_hours:
                session.quotas.update(quota.id, QuotaPatch(allowance=patch.budget_hours))
        row.start, row.end = start, end
        if patch.status is not None:
            row.status = patch.status
        if removed:
            row.budget_quota_id = None
        s.flush()
        if quota is not None and (removed or "name" in changes):
            with session.as_plugin():
                if removed:
                    session.quotas.delete(quota.id)
                else:
                    session.quotas.update(quota.id, QuotaPatch(name=str(changes["name"])))
        fresh = s.get(BookingType, booking_type_id, populate_existing=True)
        assert fresh is not None
        return _out(s, fresh, row)


def _project_types(s: Session, workspace_id: uuid.UUID) -> list[BookingType]:
    return list(
        s.scalars(
            select(BookingType).where(*_is_project(workspace_id)).order_by(BookingType.created_at, BookingType.id)
        )
    )


def adopt_projects(session: SchedulerSession, workspace_id: uuid.UUID) -> None:
    """Bring the plan's projects in step, in one write, as whoever runs it (setup's admin, the plugin's handler and
    nightly job; never a route's caller):

    - a project without a row (the samples', one made or retyped under Advanced) gets one: active, no dates, the
      client its category names, ignoring case, made with the project's color when the plan has none of that name;
    - a project without a budget (or whose budget an admin deleted) adopts the oldest quota of a budget's shape that
      counts it alone, if there is one (`is_budget`);
    - a project's category is its client's name, which is authoritative: one that differs (another case, or changed
      under Advanced) is written back."""
    with session.write() as s:
        plan_row(s, workspace_id, lock=True)  # a client's name stays unique
        rows = {
            row.booking_type_id: row
            for row in s.scalars(select(PlanningProjectRow).where(PlanningProjectRow.workspace_id == workspace_id))
        }
        clients = {
            c.id: c for c in s.scalars(select(PlanningClientRow).where(PlanningClientRow.workspace_id == workspace_id))
        }
        known = {fold(c.name): c for c in clients.values()}
        quotas = _quotas(s, workspace_id)
        named: list[tuple[uuid.UUID, str]] = []
        for kind in _project_types(s, workspace_id):
            row = rows.get(kind.id)
            if row is None:
                client = None
                if kind.category:
                    client = known.get(fold(kind.category))
                    if client is None:
                        client = make_client(s, workspace_id, kind.category, kind.color)
                        known[fold(client.name)] = clients[client.id] = client
                row = PlanningProjectRow(
                    workspace_id=workspace_id,
                    booking_type_id=kind.id,
                    client_id=None if client is None else client.id,
                    status="active",
                )
                s.add(row)
            if row.budget_quota_id is None or row.budget_quota_id not in quotas:
                row.budget_quota_id = _shaped(quotas, kind.id)
            client = None if row.client_id is None else clients.get(row.client_id)
            if client is not None and kind.category != client.name:
                named.append((kind.id, client.name))
        s.flush()
        for booking_type_id, name in named:
            session.booking_types.update(booking_type_id, BookingTypePatch(category=name))


def set_default_allocation(session: SchedulerSession, context: PlanningContext, amount: Decimal) -> None:
    """The hours a day an allocation of a new project takes: the prototype's, which new projects copy; projects made
    before keep theirs. As the plugin after `planner_check`, in the write that is running."""
    with session.write() as s:
        kind = s.get(BookingType, context.prototype.id)
        if kind is not None and kind.default_amount != amount:
            with session.as_plugin():
                session.booking_types.update(context.prototype.id, BookingTypePatch(default_amount=amount))


def prune_project(session: SchedulerSession, booking_type_id: uuid.UUID) -> None:
    """A project's row goes with its booking type (deleted under Advanced)."""
    with session.write() as s:
        s.execute(delete(PlanningProjectRow).where(PlanningProjectRow.booking_type_id == booking_type_id))
