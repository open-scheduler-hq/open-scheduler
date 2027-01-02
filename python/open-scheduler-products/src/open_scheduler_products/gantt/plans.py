"""Gantt plans (M12 spec §3.1, §4.2): making one, reading, listing, changing what it says of itself, and deleting it
with all that is its own. Its tasks, links and dates change in one place only (§4.3), which isn't here."""

import base64
import binascii
import hashlib
import json
import uuid
from collections.abc import Sequence
from datetime import UTC, timedelta
from typing import Annotated, Final, Literal, cast
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, delete, select
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import SchedulerError, ValidationFailed
from open_scheduler.schemas import Color, TimeZoneName, UserId
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Base, name_key
from open_scheduler.storage.models import Workspace

from ..access import GANTT_NEW
from ..models import (
    GanttChangeRow,
    GanttLinkRow,
    GanttMemberRow,
    GanttPeriodRow,
    GanttPlanRow,
    GanttTaskRow,
    GanttViewRow,
)
from .access import (
    GANTT,
    GanttContext,
    GanttMissing,
    Role,
    gantt_context,
    plan_check,
    role_from,
)
from .inputs import Name, Text, When
from .live import announce
from .marks import Marks, marks_of
from .members import check_candidate, names_of, seat
from .settings import PlanSettings, new_settings, settings_of
from .store import load
from .template_rows import Language, fill, find_template, language_of, shared_views
from .templates import BLANK, Template, TemplateView, build, document_of, without_template
from .units import Unit, number_of, shown, shown_last_day, to_day, to_minute

__all__ = [
    "MAX_PAGE",
    "OF_A_PLAN",
    "NextMilestoneOut",
    "PlanCopyIn",
    "PlanIn",
    "PlanListed",
    "PlanOut",
    "PlanPage",
    "PlanPatch",
    "PlanStale",
    "UnitFixed",
    "add_plan",
    "change_plan",
    "copy_plan",
    "delete_plan",
    "hold_all",
    "list_plans",
    "make_plan",
    "plan_out",
    "plan_version",
]

MAX_PAGE: Final = 200
COLOR: Final = "#4f7cac"
"""A new plan's color when none is chosen: a quiet blue."""

OF_A_PLAN: Final[tuple[type[Base], ...]] = (
    GanttTaskRow,
    GanttLinkRow,
    GanttMemberRow,
    GanttPeriodRow,
    GanttViewRow,
    GanttChangeRow,
)
"""The tables whose rows belong to one plan, by their `plan_id`. Nothing cascades, so what deletes a plan deletes them:
a table a later part adds goes here."""


_COPIED: Final = ("workspace_id", "description", "color", "unit", "time_zone", "direction", "access", "settings")
"""What a plan's copy has of the plan's own row."""


class PlanStale(SchedulerError):
    """The plan was changed since the version the client saw."""

    status = 412
    default_code = "products.gantt_plan_stale"


class UnitFixed(SchedulerError):
    """Days or times: chosen when the plan is made (§3.1)."""

    status = 409
    default_code = "products.gantt_unit_fixed"


PlanDescription = Annotated[str, Field(max_length=10_000), Text]
Access = Literal["open", "restricted"]


class PlanIn(BaseModel):
    """A new plan. `unit`, fixed once made: `day` (dates, in the organization's time zone) or `time` (times in steps of
    5 minutes, shown in `time_zone`, the organization's unless given). A `forward` plan runs from its `start`, today or
    the next full hour unless given; a `backward` one runs back from its `end`, which is exclusive, as every `end`: for
    a plan whose last day is 31 May, 1 June. `access`: `open`, for everyone who has Gantt plans, or `restricted`, for
    its members.

    `template`: what the plan starts from, by its `id` in `GET /gantt/plan-templates`; none, or `blank`: with nothing
    in it. Its tasks, links, periods, settings and shared views come along, with every date as far from the plan's
    start as it is from the template's, or from its end in a backward plan. `unit` and `direction` are then the
    template's unless given, but for a `start` or an `end` that says the direction; another `unit` is 422
    `products.gantt_template_unit`. `language`: of the product's own templates and of a new plan's statuses, the
    organization's unless given."""

    model_config = ConfigDict(extra="forbid")

    name: Name
    description: PlanDescription | None = None
    color: Color = COLOR
    unit: Unit = "day"
    time_zone: TimeZoneName | None = None
    direction: Literal["forward", "backward"] = "forward"
    start: When | None = None
    end: When | None = None
    access: Access = "open"
    template: Annotated[str, Field(min_length=1, max_length=64), Text] | None = None
    language: Language | None = None


class PlanCopyIn(BaseModel):
    """A copy's name and, for a forward plan, its `start` or, for a backward one, its `end` (exclusive); the plan's own
    unless given."""

    model_config = ConfigDict(extra="forbid")

    name: Name
    start: When | None = None
    end: When | None = None


class PlanPatch(BaseModel):
    """What a plan says of itself; each left out (or null) stays as it is, and an empty `description` removes it. Its
    dates and direction change with its tasks, not here. `unit` can't change: another one is 409
    `products.gantt_unit_fixed`. `time_zone`: a time plan's; only what is shown changes. `owner_id`: an account of
    somebody in People, who becomes a manager if they aren't one; the owner before stays one."""

    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    description: PlanDescription | None = None
    color: Color | None = None
    unit: Unit | None = None
    time_zone: TimeZoneName | None = None
    access: Access | None = None
    owner_id: Annotated[UserId, Text] | None = None
    archived: bool | None = None


class PlanOut(BaseModel):
    """A plan as the caller sees it. Its dates are days (`2027-03-10`) in a day plan, and times in UTC
    (`2027-03-10T09:00:00Z`) in a time plan. `anchor`: the start a forward plan runs from, or the exclusive end a
    backward one runs back from. `start` and `end` (exclusive) are calculated from its tasks, null while nothing is
    scheduled; `last_day`: a day plan's last day. `owner_id` is for the plan's managers, null for anyone else and once
    the owner's account is gone; `owner_name` is for everyone who sees the plan. `version`: what `If-Match` takes; it
    changes with what `PATCH` can change, not with the tasks. `revision` counts the changes of the tasks."""

    id: uuid.UUID
    name: str
    description: str | None
    color: str
    unit: Literal["day", "time"]
    time_zone: str | None
    direction: Literal["forward", "backward"]
    anchor: str
    start: str | None
    end: str | None
    last_day: str | None
    progress: int
    access: Literal["open", "restricted"]
    archived: bool
    owner_id: str | None
    owner_name: str | None
    own_role: Literal["manager", "editor", "viewer"]
    settings: PlanSettings
    revision: int
    version: int


class NextMilestoneOut(BaseModel):
    """`date`: a day plan's day, or a time plan's time in UTC."""

    id: uuid.UUID
    name: str
    date: str


class PlanListed(PlanOut):
    """A plan in the list. `next_milestone`: the first that isn't reached, also one whose date is past. `late`: how many
    tasks and milestones are over without being finished or end after their deadline, and groups after theirs."""

    next_milestone: NextMilestoneOut | None
    late: int


class PlanPage(BaseModel):
    items: list[PlanListed]
    next_cursor: str | None = None


def _owner_for(plan: GanttPlanRow, role: Role) -> str | None:
    """The owner's account id, for the plan's managers only: an identity provider may make it of an email."""
    return plan.owner_id if role == "manager" else None


def plan_version(plan: GanttPlanRow, role: Role) -> int:
    """A number that changes whenever something `PATCH` can change does: 48 bits of its hash, a whole number in
    JavaScript too. So a dialog open on the plan isn't outdated by those who move its tasks meanwhile. Only a manager's
    has the owner in it: the others could try accounts until the hash fits."""
    owner = _owner_for(plan, role)
    said = [plan.name, plan.description, plan.color, plan.time_zone, plan.access, owner, plan.archived]
    return int.from_bytes(hashlib.sha256(json.dumps(said).encode()).digest()[:6])


def plan_out(plan: GanttPlanRow, role: Role, names: dict[str, str] | None = None) -> PlanOut:
    """The plan as an answer; `names` of accounts, for its owner's."""
    unit = cast(Unit, plan.unit)
    return PlanOut.model_validate(
        {
            "id": plan.id,
            "name": plan.name,
            "description": plan.description,
            "color": plan.color,
            "unit": unit,
            "time_zone": plan.time_zone,
            "direction": plan.direction,
            "anchor": shown(unit, plan.anchor),
            "start": shown(unit, plan.start),
            "end": shown(unit, plan.finish),
            "last_day": shown_last_day(unit, plan.finish, plan.start),
            "progress": plan.progress,
            "access": plan.access,
            "archived": plan.archived,
            "owner_id": _owner_for(plan, role),
            "owner_name": (names or {}).get(plan.owner_id or ""),
            "own_role": role,
            "settings": settings_of(plan.settings),
            "revision": plan.revision,
            "version": plan_version(plan, role),
        }
    )


def _listed(plan: GanttPlanRow, role: Role, marks: Marks) -> PlanListed:
    unit, first = cast(Unit, plan.unit), marks.next
    milestone = first and NextMilestoneOut(
        id=first.id,
        name=first.name,
        date=cast(str, shown_last_day(unit, first.finish, first.start) or shown(unit, first.finish)),
    )
    return PlanListed(**dict(plan_out(plan, role)), next_milestone=milestone, late=marks.late)


def _named(session: SchedulerSession, plans: Sequence[tuple[PlanOut, str | None]]) -> None:
    """Fill in the names of the plans' owners, whose accounts come beside the answers, which don't tell them to
    everyone. Outside the operation that read the plans: the host may be asked."""
    names = names_of(session, [owner for _, owner in plans])
    for plan, owner in plans:
        plan.owner_name = names.get(owner or "")


def _cursor(value: str) -> tuple[str, str]:
    try:
        name, id = json.loads(base64.b64decode(value.encode(), altchars=b"-_", validate=True))
        if isinstance(name, str) and isinstance(id, str):
            return name, id
    except (ValueError, binascii.Error, TypeError, RecursionError):
        pass
    raise ValidationFailed([Issue("value.invalid", ("cursor",), {"reason": "cursor"})])


def list_plans(session: SchedulerSession, *, archived: bool, q: str | None, cursor: str | None, limit: int) -> PlanPage:
    """The plans the caller may see, by name. The page, its cursor and whether there is a next one come from these
    alone, so a restricted plan doesn't show in any of them. One statement reads the plans with the caller's place in
    each: with a second one, a plan restricted and renamed in between would show its new name."""
    after = _cursor(cursor) if cursor is not None else None
    needle = name_key(" ".join(q.split())) if q else ""
    with session.read() as s:
        context = gantt_context(session)
        mine = and_(GanttMemberRow.plan_id == GanttPlanRow.id, GanttMemberRow.user_id == session.user.id)
        rows = s.execute(
            select(GanttPlanRow, GanttMemberRow.role)
            .outerjoin(GanttMemberRow, mine)
            .where(GanttPlanRow.workspace_id == context.workspace_id, GanttPlanRow.archived.is_(archived))
        )
        found: list[tuple[tuple[str, str], GanttPlanRow, Role]] = []
        for plan, listed in rows:
            role = role_from(plan.access, listed, views=True, admin=context.admin)
            key = (name_key(plan.name), str(plan.id))
            if role is not None and needle in key[0] and (after is None or key > after):
                found.append((key, plan, role))
        found.sort(key=lambda f: f[0])
        page = found[:limit]
        marks = marks_of(session, s, context, [plan.id for _, plan, _ in page])
        items = [(_listed(plan, role, marks[plan.id]), plan.owner_id) for _, plan, role in page]
    _named(session, items)
    following = base64.urlsafe_b64encode(json.dumps(page[-1][0]).encode()).decode() if len(found) > limit else None
    return PlanPage(items=[item for item, _ in items], next_cursor=following)


def _said_anchor(data: PlanIn | PlanCopyIn, unit: Unit, direction: str) -> int | None:
    """Where a plan is said to run from: its start, or the exclusive end a backward plan runs back from."""
    backward = direction == "backward"
    given, other = ("end", "start") if backward else ("start", "end")
    if getattr(data, other) is not None:
        raise ValidationFailed(
            [Issue("value.invalid", (other,), {"reason": "direction"})],
            f"a {direction} plan takes no {other}",
        )
    text = cast(str | None, getattr(data, given))
    return None if text is None else number_of(unit, text, path=(given,), end=backward)


def _anchor(session: SchedulerSession, context: GanttContext, data: PlanIn) -> int:
    """Where the plan runs from, if it isn't said: from today, or from the next full hour."""
    said = _said_anchor(data, data.unit, data.direction)
    if said is not None:
        return said
    if data.direction == "backward":
        raise ValidationFailed(
            [Issue("value.invalid", ("end",), {"reason": "required"})], "a backward plan needs its end"
        )
    if data.unit == "day":
        return to_day(context.today, path=("start",))
    now = session.now().astimezone(ZoneInfo(data.time_zone or context.workspace.time_zone))  # where hours are full
    hour = now.replace(minute=0, second=0, microsecond=0).astimezone(UTC)
    return to_minute(hour if hour == now else hour + timedelta(hours=1), path=("start",))


def _time_zone(unit: str, time_zone: str | None) -> None:
    if unit == "day" and time_zone is not None:
        raise ValidationFailed(
            [Issue("value.invalid", ("time_zone",), {"reason": "day_plan"})],
            "a day plan is in the organization's time zone",
        )


def _hold_product(s: Session, context: GanttContext) -> None:
    """Keep the product while a plan is added: who deletes it, or the organization, waits (`hold_all`) and finds the
    plan."""
    held = select(Workspace.id).where(Workspace.id == context.workspace_id).with_for_update(read=True, key_share=True)
    if s.scalars(held).first() is None:
        raise GanttMissing("Gantt plans were removed from this organization")


def hold_all(s: Session, tenant_id: str) -> None:
    """Hold all of an organization's plans, before they are deleted together: first the plans, as every change of one
    does, then the product against new ones (`_hold_product`). Nothing in the database ties a plan to them, so one that
    was being written would be left behind for ever."""
    plans = select(GanttPlanRow.id).where(GanttPlanRow.tenant_id == tenant_id).order_by(GanttPlanRow.id)
    s.execute(plans.with_for_update()).all()
    product = select(Workspace.id).where(Workspace.tenant_id == tenant_id, Workspace.product == GANTT)
    s.execute(product.with_for_update()).all()


def _as_template(data: PlanIn, template: Template) -> PlanIn:
    """The new plan with what it doesn't say itself as its template has it."""
    document = template.document
    if "unit" in data.model_fields_set and data.unit != document.unit:
        raise ValidationFailed(
            [Issue("products.gantt_template_unit", ("unit",), {"unit": document.unit})],
            "the template has the other unit",
        )
    direction = data.direction
    if "direction" not in data.model_fields_set:
        direction = "forward" if data.start else "backward" if data.end else document.direction
    return data.model_copy(update={"unit": document.unit, "direction": direction})


def _edge(direction: str) -> tuple[str]:
    """What says where a plan of this direction runs from."""
    return ("end",) if direction == "backward" else ("start",)


def make_plan(session: SchedulerSession, data: PlanIn) -> PlanOut:
    """A new plan, for the product's planners and admins; its maker is its owner and its manager. It may join a write,
    so the answer doesn't name them (`names_of` asks the host)."""
    with session.write() as s:
        context = gantt_context(session)
        session.authorize(GANTT_NEW, workspace_id=context.workspace_id)
        language = data.language or language_of(s)
        template: Template | None = None
        if data.template is not None and data.template != BLANK:
            template = find_template(session, s, context.workspace_id, data.template, language)
            data = _as_template(data, template)
        _time_zone(data.unit, data.time_zone)
        anchor = _anchor(session, context, data)
        _hold_product(s, context)
        plan = GanttPlanRow(
            workspace_id=context.workspace_id,
            name=data.name,
            description=data.description or None,
            color=data.color,
            unit=data.unit,
            time_zone=(data.time_zone or context.workspace.time_zone) if data.unit == "time" else None,
            direction=data.direction,
            anchor=anchor,
            owner_id=session.user.id,
            access=data.access,
            settings=(template.settings if template is not None else new_settings(language)).stored(),
        )
        s.add(plan)
        s.flush()
        seat(s, plan, session.user.id, "manager")
        if template is not None:
            _fill(s, plan, template, template.document.views)
        return plan_out(plan, "manager")


def _fill(s: Session, plan: GanttPlanRow, template: Template, views: Sequence[TemplateView]) -> None:
    direction = cast(Literal["forward", "backward"], plan.direction)
    fill(s, plan, build(template, direction=direction, anchor=plan.anchor, path=_edge(direction)), views)


def copy_plan(session: SchedulerSession, plan_id: uuid.UUID, data: PlanCopyIn) -> PlanOut:
    """A new plan like this one, for whoever sees this one and makes plans: what a template of it has, its notes, and
    what it says of itself. So nothing is done in it yet, and nobody but its maker is in it."""
    with session.write() as s:
        found = plan_check(session, plan_id, "viewer", lock=True)
        plan = found.plan
        session.authorize(GANTT_NEW, workspace_id=plan.workspace_id)
        anchor = _said_anchor(data, cast(Unit, plan.unit), plan.direction)
        _hold_product(s, found.context)
        state = load(s, plan)
        copy = GanttPlanRow(
            **{key: getattr(plan, key) for key in _COPIED},
            name=data.name,
            anchor=plan.anchor if anchor is None else anchor,
            owner_id=session.user.id,
        )
        s.add(copy)
        s.flush()
        seat(s, copy, session.user.id, "manager")
        document = document_of(state, with_notes=True)
        with without_template():
            _fill(s, copy, Template(document, state.settings), shared_views(s, plan, state))
        made = plan_out(copy, "manager")
    _named(session, [(made, made.owner_id)])
    return made


def add_plan(session: SchedulerSession, data: PlanIn) -> PlanOut:
    """`make_plan` as a write of its own, with its owner's name."""
    made = make_plan(session, data)
    _named(session, [(made, made.owner_id)])  # its manager made it, and gets the id
    return made


def change_plan(
    session: SchedulerSession, plan_id: uuid.UUID, data: PlanPatch, *, expected: int | None = None
) -> PlanOut:
    """Change what the plan says of itself, as one of its managers; 412 when its version isn't `expected`."""
    known = False
    if data.owner_id is not None:
        with session.read():
            plan_check(session, plan_id, "manager")  # before the host is asked: nobody else learns who has an account
        known = session.known_user(data.owner_id)
    with session.write() as s:
        found = plan_check(session, plan_id, "manager", lock=True)
        plan = found.plan
        if expected is not None and expected != plan_version(plan, found.role):
            raise PlanStale("the plan was changed in the meantime")
        if data.unit is not None and data.unit != plan.unit:
            raise UnitFixed("whether a plan has days or times is chosen when it is made")
        _time_zone(plan.unit, data.time_zone)
        before, was_open = plan_version(plan, "manager"), plan.access == "open"
        if data.owner_id is not None and data.owner_id != plan.owner_id:
            check_candidate(session, s, found.context, data.owner_id, known=known, field="owner_id")
            plan.owner_id = data.owner_id
            seat(s, plan, data.owner_id, "manager")
        if data.description is not None:
            plan.description = data.description or None
        for key in ("name", "color", "time_zone", "access", "archived"):
            value = getattr(data, key)
            if value is not None:
                setattr(plan, key, value)
        s.flush()
        if plan_version(plan, "manager") != before:
            announce(session, plan, closed=was_open and plan.access != "open")
        out, owner = plan_out(plan, found.role), plan.owner_id
    _named(session, [(out, owner)])
    return out


def delete_plan(session: SchedulerSession, plan_id: uuid.UUID) -> None:
    """Delete the plan with all that is its own, one statement a table, however many tasks it has."""
    with session.write() as s:
        plan = plan_check(session, plan_id, "manager", lock=True).plan
        was_open = plan.access == "open"
        members = select(GanttMemberRow.user_id).where(GanttMemberRow.plan_id == plan.id)
        announce(session, plan, closed=was_open, lost=() if was_open else s.scalars(members).all())
        for model in OF_A_PLAN:
            s.execute(
                delete(model).where(model.__table__.c.plan_id == plan.id).execution_options(synchronize_session=False)
            )
        s.execute(delete(GanttPlanRow).where(GanttPlanRow.id == plan.id).execution_options(synchronize_session=False))
