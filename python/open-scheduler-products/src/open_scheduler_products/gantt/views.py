"""A Gantt plan's saved views (M12 spec §4.2, §5.1): which columns, filter, order, groups and colors its page shows.
A personal one is its maker's alone: to everybody else, the plan's managers and the product's admins too, it isn't
there. A shared one is everybody's who sees the plan, and its editors change it.

A view changes nothing in the plan, so it has no part in its revision, its history and its undo. A change of a shared
one is announced all the same, so that the others' menus are right.

What a view says of a field that has gone stays in its row and is left out of every answer: the field comes back with an
undo, and then the view is whole again."""

import uuid
from collections.abc import Iterable, Mapping
from typing import Annotated, Any, Final, Literal, TypeVar, cast

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    ValidatorFunctionWrapHandler,
    WrapValidator,
    model_serializer,
)
from pydantic_core import PydanticCustomError
from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.errors import Forbidden, NotFound, SchedulerError
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key

from ..models import GanttPlanRow, GanttViewRow
from .access import GanttMissing, NotAPlan, PlanAccess, PlanNotAllowed, plan_check
from .inputs import OneLine, Text
from .live import announce
from .ops import PlanArchived
from .settings import settings_of

__all__ = [
    "MAX_VIEWS",
    "NotAView",
    "PlanViewIn",
    "PlanViewOut",
    "PlanViewPatch",
    "PlanViewsOut",
    "ViewName",
    "ViewNameTaken",
    "ViewSettings",
    "ViewStaysShared",
    "ViewsFull",
    "add_view",
    "change_view",
    "delete_view",
    "filled_up",
    "list_views",
    "settings_shown",
]

MAX_VIEWS: Final = 100
"""The most views of one person in a plan, and the most shared ones."""
MAX_WRITTEN: Final = 20_000
"""The characters of a view's settings: every opening of the plan reads all its views."""
_MOST: Final = 10**15  # as a field's numbers (`settings.py`)
_FIELD: Final = "field:"

_OWN: Final = rf"{_FIELD}[a-z][a-z0-9_]{{0,63}}"
_OURS: Final = "number|name|start|end|duration|progress|status|deadline|slack|critical|late|parked|milestone"
Key = Annotated[str, Field(pattern=rf"^(?:{_OURS}|{_OWN})$")]
"""A column of ours, or `field:` and the key of one of the plan's own fields."""
GroupKey = Annotated[str, Field(pattern=rf"^(?:status|critical|late|{_OWN})$")]
ColorKey = Annotated[str, Field(pattern=rf"^(?:none|status|critical|{_OWN})$")]
ViewName = Annotated[str, Field(min_length=1, max_length=120), Text, OneLine]

_Word = Annotated[str, Field(max_length=255), Text]
_Number = Annotated[float, Field(ge=-_MOST, le=_MOST, allow_inf_nan=False)]
_Whole = Annotated[int, Field(ge=-_MOST, le=_MOST)]
_Yes = Annotated[bool, Field(strict=True)]


def _as_one(value: Any, read: ValidatorFunctionWrapHandler) -> Any:
    """One fault at the value itself, rather than one for each kind of value it could have been."""
    try:
        return read(value)
    except ValidationError as error:
        raise PydanticCustomError("value.invalid", "a condition has no such value", {"reason": "no_value"}) from error


_Keyed = TypeVar("_Keyed", bound="ViewColumn | ViewOrder")


def _absent(schema: dict[str, Any]) -> None:
    """What isn't said is left out of the JSON, so it has no default."""
    del schema["default"]


class _AsSaid(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    @model_serializer
    def _json(self):  # without a type, so that its schema stays the model's
        return {name: value for name, value in self if name in self.model_fields_set}


class ViewColumn(_AsSaid):
    """`width` in pixels; left out: as wide as the page makes it."""

    key: Key
    width: _Whole | _Number = Field(default=0, ge=10, le=5_000, json_schema_extra=_absent)


class ViewOrder(_AsSaid):
    key: Key
    down: _Yes


class ViewCondition(_AsSaid):
    """`is` and `isNot` take one value or several; `empty` and `notEmpty` none. `before` and `after` take a date,
    `less` and `more` a number, and none of them means the value itself."""

    key: Key
    op: Literal["is", "isNot", "contains", "before", "after", "less", "more", "empty", "notEmpty"]
    value: Annotated[
        _Yes | _Whole | _Number | _Word | Annotated[list[_Word], Field(max_length=200)],
        WrapValidator(_as_one),
    ] = Field(default="", json_schema_extra=_absent)


class ViewFilter(BaseModel):
    """What is shown: what has `text` in its name, and meets `all` of the `conditions` or `any` of them."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    text: Annotated[str, Field(max_length=200), Text]
    match: Literal["all", "any"]
    conditions: Annotated[list[ViewCondition], Field(max_length=50)]


def _each_once(value: list[_Keyed]) -> list[_Keyed]:
    if len({each.key for each in value}) < len(value):
        raise PydanticCustomError("value.invalid", "a column is there once", {"reason": "duplicate_key"})
    return value


class ViewSettings(BaseModel):
    """What a view shows, each part always there. `columns` in their order; none: the page's own choice. `sort`: by
    these, the first before the next. `groupBy`: under a heading for each value of this; null: as the plan's own tree.
    `colorBy`: what the bars' color comes from. `critical`: the critical path stands out.

    The keys are columns of ours or `field:<key>`, one of the plan's own fields. What names a field that the plan
    doesn't have (any more) isn't refused, and no answer has it."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    columns: Annotated[list[ViewColumn], Field(max_length=100), AfterValidator(_each_once)]
    filter: ViewFilter
    sort: Annotated[list[ViewOrder], Field(max_length=3), AfterValidator(_each_once)]
    group_by: GroupKey | None = Field(alias="groupBy")
    color_by: ColorKey = Field(alias="colorBy")
    zoom: Literal["hour", "day", "week", "month", "quarter", "year"]
    critical: _Yes

    def stored(self) -> dict[str, Any]:
        """As its row and a template keep it."""
        return self.model_dump(mode="json", by_alias=True)


def _not_too_long(value: ViewSettings) -> ViewSettings:
    if len(value.model_dump_json(by_alias=True)) > MAX_WRITTEN:
        raise PydanticCustomError("value.invalid", "the view is too long", {"reason": "too_long", "max": MAX_WRITTEN})
    return value


NewSettings = Annotated[ViewSettings, AfterValidator(_not_too_long)]
"""As a request sends them: 20,000 characters as JSON at most."""

_EMPTY: Final[Mapping[str, Any]] = {
    "columns": [],
    "filter": {"text": "", "match": "all", "conditions": []},
    "sort": [],
    "groupBy": None,
    "colorBy": "none",
    "zoom": "week",
    "critical": False,
}


class PlanViewIn(BaseModel):
    """A new view. Its `name` is there once among the person's own, or among the `shared` ones, whatever its case. Its
    `settings` have at most 20,000 characters as JSON."""

    model_config = ConfigDict(extra="forbid")

    name: ViewName
    shared: _Yes = False
    settings: NewSettings


class PlanViewPatch(BaseModel):
    """What is sent changes, the rest stays; `settings` are sent whole. `shared: true` makes a personal view everybody's
    who sees the plan, for good."""

    model_config = ConfigDict(extra="forbid")

    name: ViewName | None = None
    shared: _Yes | None = None
    settings: NewSettings | None = None


class PlanViewOut(BaseModel):
    """`mine`: it's the caller's own, which nobody else sees; a shared one is nobody's. `can_change`: whether the caller
    may change and delete it."""

    id: uuid.UUID
    name: str
    shared: bool
    settings: ViewSettings
    mine: bool
    can_change: bool


class PlanViewsOut(BaseModel):
    """The shared ones first, then the caller's own, each by their names."""

    items: list[PlanViewOut]


class NotAView(NotFound):
    """No such view, as far as the caller may know."""

    default_code = "products.not_a_gantt_view"


class ViewNameTaken(SchedulerError):
    status = 409
    default_code = "products.gantt_view_name_taken"


class ViewStaysShared(SchedulerError):
    """Others may use it by now."""

    status = 409
    default_code = "products.gantt_view_stays_shared"


class ViewsFull(SchedulerError):
    status = 409
    default_code = "products.gantt_too_many_views"


def filled_up(said: Any) -> Any:
    """A view's settings as they're kept. A part that isn't there, since they're older than that, is as in an empty
    one."""
    return {**_EMPTY, **cast(Mapping[str, Any], said)} if isinstance(said, Mapping) else said


def settings_shown(stored: Mapping[str, Any], fields: Iterable[str]) -> ViewSettings:
    """A view's settings from its row, without what names a field that isn't among the plan's `fields`."""
    there = set(fields)

    def known(key: str | None) -> bool:
        return key is None or not key.startswith(_FIELD) or key.removeprefix(_FIELD) in there

    found = ViewSettings.model_validate(filled_up(stored))
    conditions = [each for each in found.filter.conditions if known(each.key)]
    return found.model_copy(
        update={
            "columns": [each for each in found.columns if known(each.key)],
            "filter": found.filter.model_copy(update={"conditions": conditions}),
            "sort": [each for each in found.sort if known(each.key)],
            "group_by": found.group_by if known(found.group_by) else None,
            "color_by": found.color_by if known(found.color_by) else "none",
        }
    )


def _out(view: GanttViewRow, access: PlanAccess, fields: Iterable[str]) -> PlanViewOut:
    shared = view.owner_id is None
    return PlanViewOut(
        id=view.id,
        name=view.name,
        shared=shared,
        settings=settings_shown(view.settings, fields),
        mine=not shared,
        can_change=not shared or (access.role != "viewer" and not access.plan.archived),
    )


def _fields(plan: GanttPlanRow) -> list[str]:
    return [each.key for each in settings_of(plan.settings).fields]


def list_views(session: SchedulerSession, plan_id: uuid.UUID) -> PlanViewsOut:
    """The views of a plan that the caller may use."""
    with session.read() as s:
        access = plan_check(session, plan_id, "viewer")
        rows = s.scalars(
            select(GanttViewRow).where(
                GanttViewRow.plan_id == plan_id,
                GanttViewRow.owner_id.is_(None) | (GanttViewRow.owner_id == session.user.id),
            )
        ).all()
        fields = _fields(access.plan)
        rows = sorted(rows, key=lambda row: (row.owner_id is not None, name_key(row.name), row.id))
        return PlanViewsOut(items=[_out(row, access, fields) for row in rows])


def _of(s: Session, plan: GanttPlanRow, owner_id: str | None, name: str, *, but: uuid.UUID | None = None) -> None:
    """Whether `owner_id` (None: everybody) may have one more view of this name; `but`: the view that gets it."""
    owner = GanttViewRow.owner_id.is_(None) if owner_id is None else GanttViewRow.owner_id == owner_id
    there = s.execute(select(GanttViewRow.id, GanttViewRow.name).where(GanttViewRow.plan_id == plan.id, owner)).all()
    others = [row for row in there if row.id != but]
    if any(name_key(row.name) == name_key(name) for row in others):
        raise ViewNameTaken("there's a view of this name", params={"name": name})
    if len(others) == len(there) and len(there) >= MAX_VIEWS:
        raise ViewsFull("there are as many views as a plan can have", params={"max": MAX_VIEWS})


def _not_archived(plan: GanttPlanRow) -> None:
    if plan.archived:
        raise PlanArchived("an archived plan's shared views can't be changed")


def add_view(session: SchedulerSession, plan_id: uuid.UUID, data: PlanViewIn) -> PlanViewOut:
    """A personal view for anybody who sees the plan; a shared one is for its editors."""
    with session.write() as s:
        access = plan_check(session, plan_id, "editor" if data.shared else "viewer", lock=True)
        plan = access.plan
        if data.shared:
            _not_archived(plan)
        owner = None if data.shared else session.user.id
        _of(s, plan, owner, data.name)
        view = GanttViewRow(
            workspace_id=plan.workspace_id,
            plan_id=plan.id,
            owner_id=owner,
            name=data.name,
            settings=data.settings.stored(),
        )
        s.add(view)
        s.flush()
        if data.shared:
            announce(session, plan, views=True)
        return _out(view, access, _fields(plan))


def _held(session: SchedulerSession, s: Session, view_id: uuid.UUID, *, share: bool) -> tuple[GanttViewRow, PlanAccess]:
    """The view to change, with its plan locked. One that the caller can't see is the same 404 as one that isn't there,
    whatever keeps them from it: the product, the plan or its owner. `share`: it will be a shared one."""
    query = select(GanttViewRow).where(GanttViewRow.id == view_id)

    def look() -> tuple[GanttViewRow, PlanAccess]:
        view = s.scalars(query.execution_options(populate_existing=True)).first()
        if view is None or view.plan_id is None or view.owner_id not in (None, session.user.id):
            raise NotAView("there's no such view")
        need = "editor" if share or view.owner_id is None else "viewer"
        try:
            return view, plan_check(session, view.plan_id, need, lock=True)
        except PlanNotAllowed:
            raise
        except (NotAPlan, GanttMissing, Forbidden) as hidden:
            raise NotAView("there's no such view") from hidden

    look()
    return look()  # again with the plan's lock: it may have been shared or deleted meanwhile


def change_view(session: SchedulerSession, view_id: uuid.UUID, data: PlanViewPatch) -> PlanViewOut:
    with session.write() as s:
        view, access = _held(session, s, view_id, share=data.shared is True)
        plan, was_shared = access.plan, view.owner_id is None
        if was_shared and data.shared is False:
            raise ViewStaysShared("a shared view can't be made a personal one again")
        owner = None if data.shared else view.owner_id
        if owner is None:
            _not_archived(plan)
        before = view.name, view.settings
        name = view.name if data.name is None else data.name
        if name != view.name or owner != view.owner_id:
            _of(s, plan, owner, name, but=view.id if owner == view.owner_id else None)
        view.name, view.owner_id = name, owner
        if data.settings is not None:
            view.settings = data.settings.stored()
        s.flush()
        if owner is None and (not was_shared or (view.name, view.settings) != before):
            announce(session, plan, views=True)
        return _out(view, access, _fields(plan))


def delete_view(session: SchedulerSession, view_id: uuid.UUID) -> None:
    with session.write() as s:
        view, access = _held(session, s, view_id, share=False)
        if view.owner_id is None:
            _not_archived(access.plan)
            announce(session, access.plan, views=True)
        s.delete(view)
