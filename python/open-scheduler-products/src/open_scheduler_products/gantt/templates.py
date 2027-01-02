"""Gantt plan templates (M12 spec §4.5): the format a plan is kept in to start others from, a new plan from it, and the
templates that come with the product. No database and no HTTP: `template_rows.py` keeps an organization's own.

A template's dates are distances from the start of the plan, in its unit: days, or minutes. A forward plan's start is
the one it runs from. A backward one's is where its first task starts, and `length` says how far before the plan's end
that is, so that a new plan can be put before another end."""

import json
import uuid
from collections.abc import Collection, Generator, Iterable, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, replace
from functools import cache
from pathlib import Path
from typing import Annotated, Any, Final, Literal, cast

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, ValidationError
from pydantic_core import PydanticCustomError

from open_scheduler.engine.fields import Issue
from open_scheduler.engine.network import Circle
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import Color
from open_scheduler.storage import name_key

from .apply import check_whole, over_limits
from .calculate import beyond, calculate
from .explain import Applied, circle_issue
from .inputs import Name, Text, storable_all
from .ops import Lag, Length, LinkKind, Note, Yes
from .refit import first_status
from .settings import FieldTypes, PlanSettings, SettingsPatch, new_settings, resolve
from .standing import Standing
from .state import Link, Period, PlanState, Task
from .units import STEP, Unit, edges
from .views import MAX_VIEWS, ViewName, ViewSettings, filled_up

__all__ = [
    "BLANK",
    "BUILT_IN",
    "HERE",
    "BuiltIn",
    "Template",
    "TemplateDocument",
    "TemplateView",
    "build",
    "built_in",
    "count_of",
    "days_of",
    "document_of",
    "read",
    "without_template",
]

FORMAT: Final = 1
HERE: Final = Path(__file__).parent / "built_in"
BLANK: Final = "blank"
BUILT_IN: Final = (BLANK, "client_project", "construction", "event", "product_launch")
"""The ids of the product's own templates, in the order they're offered."""

Direction = Literal["forward", "backward"]
Where = tuple[str | int, ...]

Distance = Lag
"""From the plan's start, in its unit; less than 0 for what is before it."""
Ref = Annotated[str, Field(min_length=1, max_length=64), Text]


class _Part(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class TemplateTask(_Part):
    """A task, which stands after the group it's in (`parent`, a `ref`) and after the ones above it there. What has
    others in it is a group and says nothing of its own dates. `offset`: where its own date puts the start of its bar,
    a forward plan's "not before" as well as a backward one's "not after". `stands`: where a `fixed` one keeps its
    start; without it, where its links and its own date put it. `deadline`: exclusive, as every end, so the first day
    after it."""

    ref: Ref
    parent: Ref | None = None
    name: Name
    duration: Length | None = None
    offset: Distance | None = None
    fixed: Yes = False
    stands: Distance | None = None
    milestone: Yes = False
    milestone_at: Literal["start", "end"] = "end"
    unscheduled: Yes = False
    parked: Yes = False
    deadline: Distance | None = None
    color: Color | None = None
    fields: Annotated[dict[str, Any], AfterValidator(storable_all)] = Field(default_factory=dict[str, Any])
    note: Note = ""


class TemplateLink(_Part):
    """As a plan's, between two `ref`s."""

    source: Ref
    target: Ref
    type: LinkKind = "fs"
    lag: Lag = 0


class TemplatePeriod(_Part):
    """`end` is exclusive. Without a `color` it has the chart's own."""

    name: Name
    color: Color | None = None
    start: Distance
    end: Distance


class TemplateView(_Part):
    """A shared view. What its `settings` leave out is as in an empty one."""

    name: ViewName
    settings: Annotated[ViewSettings, BeforeValidator(filled_up)]


def _settings_alone(value: SettingsPatch) -> SettingsPatch:
    for name in ("replace_statuses", "revision"):
        if name in value.model_fields_set:
            raise PydanticCustomError("value.invalid", "{name} isn't a setting", {"name": name})
    return value


class TemplateDocument(_Part):
    """A template as it is stored. `settings` has the parts of a plan's settings; one left out is as in a new plan.
    `length`: a backward plan's alone, from its start to the end it runs back from."""

    format: Literal[1]
    unit: Unit
    direction: Direction = "forward"
    length: Distance | None = None
    settings: Annotated[SettingsPatch, AfterValidator(_settings_alone)] = Field(default_factory=SettingsPatch)
    views: Annotated[list[TemplateView], Field(max_length=MAX_VIEWS)] = Field(default_factory=list[TemplateView])
    periods: list[TemplatePeriod] = Field(default_factory=list[TemplatePeriod])
    tasks: list[TemplateTask] = Field(default_factory=list[TemplateTask])
    links: list[TemplateLink] = Field(default_factory=list[TemplateLink])

    def stored(self) -> dict[str, Any]:
        """As JSON keeps it: what is as usual isn't there."""
        said = self.model_dump(mode="json", exclude_defaults=True, by_alias=True)
        return {"format": FORMAT, **said}


@dataclass(frozen=True)
class Template:
    """A template that was read: its document, and the settings a new plan gets from it."""

    document: TemplateDocument
    settings: PlanSettings


@dataclass(frozen=True)
class BuiltIn:
    """One of the product's own in one language, with the number of its tasks and milestones and its length in days."""

    name: str
    description: str
    template: Template
    tasks: int
    days: int


# --- reading ----------------------------------------------------------------------------------------------------------


def _at(where: Where) -> str:
    """`tasks[3].name`."""
    said = "".join(f"[{part}]" if isinstance(part, int) else f".{part}" for part in where)
    return said.removeprefix(".")


def _broken(where: Where, reason: Literal["format", "twice", "unknown", "other"] = "other", what: str = "") -> Issue:
    place = _at(where) + (f": {what}" if what else "")
    return Issue("products.gantt_template_broken", ("template",), {"where": place, "reason": reason})


@contextmanager
def without_template() -> Generator[None]:
    """For a request that names no template, such as a plan's copy: what is refused of it has no place in there."""
    try:
        yield
    except ValidationFailed as error:
        issues = [replace(issue, path=()) if issue.path == ("template",) else issue for issue in error.issues]
        raise ValidationFailed(issues) from error


def _refused(issues: Iterable[Issue], path: Where = ("template",)) -> ValidationFailed:
    """What a plan can't have, said as for a plan, but of the template."""
    return ValidationFailed([Issue(issue.code, path, issue.params) for issue in issues])


def read(said: Any, language: str = "en", types: FieldTypes | None = None) -> Template:
    """A stored template, once all of it is as it has to be: 422 at `template`, which says where it isn't. What only a
    plan shows, such as a circle of links, `build` refuses. `language`: of the statuses, if it has none of its own."""
    types = types or FieldTypes()
    if not isinstance(said, Mapping) or cast(Mapping[str, Any], said).get("format") != FORMAT:
        raise ValidationFailed([_broken(("format",) if isinstance(said, Mapping) else (), "format")])
    try:
        document = TemplateDocument.model_validate(said)
    except ValidationError as error:
        raise ValidationFailed([_broken(_place(error))]) from error
    try:
        settings = resolve(new_settings(language), document.settings, types.types)
    except ValidationFailed as error:
        raise ValidationFailed([_broken(("settings", *error.issues[0].path))]) from error
    for fault in (_head_fault(document), _tasks_fault(document, settings, types), _rest_fault(document)):
        if fault is not None:
            raise ValidationFailed([fault])
    return Template(document, settings)


def _place(error: ValidationError) -> Where:
    """Where the first fault is."""
    first = error.errors()[0]
    found = first["loc"]
    if isinstance(name := first.get("ctx", {}).get("name"), str):  # one that `_settings_alone` names
        found = (*found, name)
    return tuple(part for part in found if not str(part).startswith("function-"))


def _off_step(unit: Unit, *numbers: int | None) -> bool:
    return unit == "time" and any(number is not None and number % STEP for number in numbers)


def _head_fault(document: TemplateDocument) -> Issue | None:
    backward = document.direction == "backward"
    if backward is (document.length is None) or _off_step(document.unit, document.length):
        return _broken(("length",))
    seen: set[str] = set()
    for n, view in enumerate(document.views):
        if name_key(view.name) in seen:
            return _broken(("views", n, "name"), "twice", view.name)
        seen.add(name_key(view.name))
    return None


def _tasks_fault(document: TemplateDocument, settings: PlanSettings, types: FieldTypes) -> Issue | None:
    groups = {task.parent for task in document.tasks}
    numbers, seen = settings.numbers(), set[str]()
    for n, task in enumerate(document.tasks):
        at: Where = ("tasks", n)
        if task.ref in seen:
            return _broken((*at, "ref"), "twice", task.ref)
        if task.parent is not None and task.parent not in seen:
            return _broken((*at, "parent"), "unknown", task.parent)
        seen.add(task.ref)
        if task.ref in groups:
            own = (task.duration, task.offset, task.stands)
            marks = task.fixed or task.milestone or task.unscheduled or bool(numbers & task.fields.keys())
            if marks or any(each is not None for each in own):
                return Issue("products.gantt_of_its_tasks", ("template",), {"name": task.name})
        elif (wrong := _leaf_fault(task, document.unit)) is not None:
            return _broken((*at, wrong))
        if _off_step(document.unit, task.deadline):
            return _broken((*at, "deadline"))
        if task.fields:
            _, issues = types.given(settings.fields, {}, task.fields)
            unknown = task.fields.keys() - {each.key for each in settings.fields}
            if issues or unknown:
                return _broken((*at, *(issues[0].path if issues else ("fields", min(unknown)))))
    return None


def _leaf_fault(task: TemplateTask, unit: Unit) -> str | None:
    """What is wrong with a task or a milestone."""
    if bool(task.duration) is task.milestone:
        return "duration"
    if task.unscheduled and task.offset is not None:
        return "offset"
    if task.stands is not None and (task.unscheduled or not task.fixed):
        return "stands"
    return next((name for name in ("duration", "offset", "stands") if _off_step(unit, getattr(task, name))), None)


def _rest_fault(document: TemplateDocument) -> Issue | None:
    names = {task.ref: task.name for task in document.tasks}
    pairs: set[tuple[str, str]] = set()
    for n, link in enumerate(document.links):
        for end, ref in (("source", link.source), ("target", link.target)):
            if ref not in names:
                return _broken(("links", n, end), "unknown", ref)
        if _off_step(document.unit, link.lag):
            return _broken(("links", n, "lag"))
        if link.source == link.target:
            return Issue("products.gantt_link_itself", ("template",), {"name": names[link.source]})
        if (link.source, link.target) in pairs:
            params = {"source": names[link.source], "target": names[link.target]}
            return Issue("products.gantt_link_exists", ("template",), params)
        pairs.add((link.source, link.target))
    for n, period in enumerate(document.periods):
        if period.end <= period.start or _off_step(document.unit, period.start, period.end):
            return _broken(("periods", n, "end"))
    return None


# --- a new plan -------------------------------------------------------------------------------------------------------


def build(template: Template, *, direction: Direction, anchor: int, path: Where = ("start",)) -> PlanState:
    """A new plan, calculated: a forward one from `anchor`, a backward one that the template's end stands at. Each
    distance is the template's, as far as the links allow: in a plan that runs the other way than the template they
    place a task as late, or as early, as they can. 422 at `template` for what no plan can have, and at `path` for what
    would leave the years a plan may have."""
    document = template.document
    if direction == "forward":
        origin = anchor
    else:
        origin = anchor - (document.length if document.length is not None else _length(template))
    state = _placed(template, direction, anchor, origin)
    first, last = edges(state.unit)
    for name, at in _dates(state):
        if not first <= at <= last:
            raise _out_of_range(name, path)
    _settle(state)
    task = beyond(state)
    if task is not None:
        raise _out_of_range(task.name, path)
    return state


def _out_of_range(name: str, path: Where) -> ValidationFailed:
    return ValidationFailed(
        [Issue("products.gantt_out_of_range", path, {"name": name})], "a plan's dates are 1970 to 2199"
    )


def _settle(state: PlanState) -> None:
    """Every date, once the whole is as a plan may be."""
    if full := over_limits(state):
        raise _refused([Issue(code, (), {"max": most}) for _, code, most in full])
    try:
        check_whole(state)
        calculate(state)
    except ValidationFailed as error:
        raise _refused(error.issues) from error
    except Circle as circle:
        raise _refused([circle_issue(state, Applied(), circle)]) from circle


def _length(template: Template) -> int:
    """How far a forward template reaches: to the end of its last task."""
    state = _placed(template, "forward", 0, 0)
    _settle(state)
    return state.finish or 0


def _placed(template: Template, direction: Direction, anchor: int, origin: int) -> PlanState:
    """The template's plan with its start at `origin`, before anything is calculated."""
    document, settings = template.document, template.settings
    state = PlanState(document.unit, direction, anchor, settings)
    first = first_status(settings.statuses, "todo")
    made: dict[str, Task] = {}
    for said in document.tasks:
        task = Task(
            id=uuid.uuid4(),
            name=said.name,
            parent=made[said.parent] if said.parent is not None else None,
            note=said.note,
            milestone=said.milestone,
            milestone_at=said.milestone_at,
            duration=said.duration or 0,
            fixed=said.fixed,
            unscheduled=said.unscheduled,
            parked=said.parked,
            deadline=None if said.deadline is None else origin + said.deadline,
            color=said.color,
            fields=dict(said.fields),
            status=first,
        )
        if said.offset is not None:
            start = origin + said.offset
            task.bound = start if direction == "forward" else start + state.extent(task)
        if said.stands is not None:
            state.stand(task, origin + said.stands)
        made[said.ref] = state.tasks[task.id] = task
        state.siblings(task.parent).append(task)
        if task.parent is not None:
            task.parent.status = None
    for link in document.links:
        state.add_link(Link(uuid.uuid4(), made[link.source], made[link.target], link.type, link.lag))
    for said in document.periods:
        period = Period(uuid.uuid4(), said.name, said.color, origin + said.start, origin + said.end)
        state.periods[period.id] = period
    return state


def _dates(state: PlanState) -> Iterable[tuple[str, int]]:
    """Every date that was set, and whose it is."""
    for task in state.tasks.values():
        for at in (task.bound, task.start, task.deadline):
            if at is not None:
                yield task.name, at
    for period in state.periods.values():
        yield period.name, period.start
        yield period.name, period.finish


# --- a template from a plan -------------------------------------------------------------------------------------------


def document_of(
    state: PlanState, views: Collection[TemplateView] = (), *, with_notes: bool = False
) -> TemplateDocument:
    """A calculated plan as a template: its structure, settings, periods and links, and where its bars stand. Nothing of
    what was done in it: no progress, no status, and only `with_notes` its notes."""
    forward = state.direction == "forward"
    origin = state.anchor if forward or state.start is None else state.start
    refs = {task.id: f"t{n}" for n, task in enumerate(state.walk(), 1)}
    standing = Standing(state, state.tasks)

    def away(number: int | None) -> int | None:
        return None if number is None else number - origin

    def said(task: Task) -> TemplateTask:
        more: dict[str, Any] = {}
        if not task.group:
            bound = standing.own_date(task) if not task.unscheduled else None
            more = {
                "duration": None if task.milestone else task.duration,
                "offset": away(bound if forward or bound is None else bound - state.extent(task)),
                "fixed": task.fixed,
                "stands": away(task.start) if task.fixed and not task.unscheduled else None,
                "milestone": task.milestone,
                "unscheduled": task.unscheduled,
            }
        return TemplateTask(
            ref=refs[task.id],
            parent=refs[task.parent.id] if task.parent is not None else None,
            name=task.name,
            milestone_at=task.milestone_at,
            parked=task.parked,
            deadline=away(task.deadline),
            color=task.color,
            fields=task.fields,
            note=task.note if with_notes else "",
            **more,
        )

    periods = sorted(state.periods.values(), key=lambda period: (period.start, period.finish, period.name))
    return TemplateDocument(
        format=FORMAT,
        unit=state.unit,
        direction=state.direction,
        length=None if forward else state.anchor - origin,
        settings=SettingsPatch.model_validate(state.settings.stored()),
        views=list(views),
        periods=[
            TemplatePeriod(name=each.name, color=each.color, start=each.start - origin, end=each.finish - origin)
            for each in periods
        ],
        tasks=[said(task) for task in state.walk()],
        links=[
            TemplateLink(source=refs[link.source.id], target=refs[link.target.id], type=link.type, lag=link.lag)
            for link in state.links.values()
        ],
    )


def count_of(state: PlanState) -> int:
    """Its tasks and milestones, without the groups."""
    return sum(not task.group for task in state.tasks.values())


def days_of(state: PlanState) -> int:
    """How many days a plan takes from its first task to its last; of a time plan each begun 24 hours count."""
    if state.start is None or state.finish is None:
        return 0
    length = state.finish - state.start
    return length if state.unit == "day" else -(-length // (24 * 60))


# --- those that come with the product ---------------------------------------------------------------------------------


def _in(language: str, said: Any) -> Any:
    """A built-in template with each text, `{"en": …, "de": …}`, in one language."""
    if isinstance(said, list):
        return [_in(language, each) for each in cast(list[Any], said)]
    if isinstance(said, dict):
        parts = cast(dict[str, Any], said)
        if parts.keys() == {"en", "de"}:
            return parts[language]
        return {key: _in(language, each) for key, each in parts.items()}
    return said


def built_in(id: str, language: str) -> BuiltIn:
    """One of `BUILT_IN` in the reader's language, "de" or else English."""
    return _built_in(id, "de" if language == "de" else "en")


@cache
def _built_in(id: str, language: str) -> BuiltIn:
    said = _in(language, json.loads((HERE / f"{id}.json").read_text(encoding="utf-8")))
    name, description = said.pop("name"), said.pop("description")
    template = read(said, language)
    state = _placed(template, "forward", 0, 0)
    _settle(state)
    return BuiltIn(name, description, template, count_of(state), days_of(state))
