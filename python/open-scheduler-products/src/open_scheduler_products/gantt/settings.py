"""What a Gantt plan's managers set up (M12 spec §3.7, §3.8, §4.4): the plan's own fields with their totals, its
statuses and its wording. `changes.change_settings` changes them, `refit.py` fits the plan's tasks to them."""

import json
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Annotated, Any, Final, Literal, cast

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_serializer
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import (
    CustomFieldType,
    FieldDef,
    FieldType,
    Issue,
    kept_values,
    validate_field_defs,
    validate_values,
)
from open_scheduler.errors import SchedulerError, ValidationFailed
from open_scheduler.schemas import Color

from ..locations import LOCATION_FIELD
from .inputs import OneLine, Text, storable_all

__all__ = [
    "MAX_FIELDS",
    "MAX_OPTIONS",
    "MAX_SETTINGS",
    "MAX_STATUSES",
    "Category",
    "FieldTypes",
    "PlanSettings",
    "PlanStatus",
    "SettingsLossOut",
    "SettingsPatch",
    "StatusUsed",
    "Total",
    "Words",
    "new_settings",
    "resolve",
    "settings_of",
]

MAX_FIELDS: Final = 50
MAX_STATUSES: Final = 30
MAX_OPTIONS: Final = 200
"""The options of one field: every answer with the plan has them all."""
MAX_SETTINGS: Final = 100_000
"""The characters of all settings as JSON, for the same reason."""
_MOST: Final = 10**15
"""The largest number a field takes: JavaScript still adds such ones up exactly."""

Total = Literal["sum", "average", "min", "max"]
Category = Literal["todo", "doing", "done"]
Key = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,63}$")]
Word = Annotated[str, Field(min_length=1, max_length=60), Text, OneLine]

# A plan's tasks have what a person types or picks. The core keeps the others to resources, and a location has no editor
# in a task's dialog.
_NOT_HERE: Final = frozenset((FieldType.PRINCIPALS, FieldType.IMAGE, FieldType.RESOURCE, LOCATION_FIELD.name))
_NOT_ON_A_PLAN: Final = ("private", "unique", "required")


class PlanStatus(BaseModel):
    """A status a task can have. `category` says what it means: with one of `done` a task is at 100 %, and only then."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    key: Key
    name: Word
    color: Color
    category: Category


def _absent(schema: dict[str, Any]) -> None:
    """A word that isn't there is left out of the JSON, so it has no default."""
    del schema["default"]


Own = Annotated[Word, Field(json_schema_extra=_absent)]


class Words(BaseModel):
    """What the plan calls its tasks, groups and milestones, one and several. What isn't there has our own word."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    task: Own = ""
    tasks: Own = ""
    group: Own = ""
    groups: Own = ""
    milestone: Own = ""
    milestones: Own = ""

    def said(self) -> dict[str, str]:
        """Those that are there."""
        return {name: word for name, word in self if word}

    @model_serializer
    def _json(self):  # without a type, so that its schema stays the model's
        return self.said()


_STATUSES: Final[tuple[tuple[Category, str, str, str], ...]] = (
    ("todo", "To do", "Offen", "#8a94a6"),
    ("doing", "In progress", "In Arbeit", "#4f7cac"),
    ("done", "Done", "Erledigt", "#5b9a78"),
)


class PlanSettings(BaseModel):
    """A plan's settings. `fields`: its own, in the order they're shown, as the core defines fields; a task's values are
    in its `fields`. `totals`: what a group and the plan show for a number field. `statuses` in their order: a new task
    gets the first of the category `todo`. `words`: the plan's own wording. `own_tasks`: somebody who has a task may
    change its status and progress without being an editor."""

    model_config = ConfigDict(frozen=True)

    fields: list[FieldDef]
    totals: dict[str, Total]
    statuses: list[PlanStatus]
    words: Words
    own_tasks: bool

    def stored(self) -> dict[str, Any]:
        """As the plan's row and the history keep them."""
        return {
            "fields": [each.model_dump(mode="json", exclude_defaults=True) for each in self.fields],
            "totals": dict(self.totals),
            "statuses": [each.model_dump(mode="json") for each in self.statuses],
            "words": self.words.said(),
            "own_tasks": self.own_tasks,
        }

    def size(self) -> int:
        """Its characters as JSON, of which there may be `MAX_SETTINGS`."""
        return len(json.dumps(self.stored(), ensure_ascii=False))

    def numbers(self) -> frozenset[str]:
        """The fields that a group has no value for: it shows its tasks' total, if there is one."""
        return numbers_of(self.fields)


def numbers_of(fields: Collection[FieldDef]) -> frozenset[str]:
    return frozenset(each.key for each in fields if each.type == FieldType.NUMBER)


def new_settings(language: str = "en") -> PlanSettings:
    """A new plan's: its three statuses, named in the organization's language."""
    statuses = [
        PlanStatus(key=key, name=de if language == "de" else en, color=color, category=key)
        for key, en, de, color in _STATUSES
    ]
    return PlanSettings(fields=[], totals={}, statuses=statuses, words=Words(), own_tasks=True)


_NEW: Final = new_settings().stored()


def settings_of(stored: Mapping[str, Any]) -> PlanSettings:
    """A plan's settings from its row. What isn't there, since the plan is older than that, is as in a new plan."""
    return PlanSettings.model_validate({**_NEW, **stored})


class SettingsPatch(BaseModel):
    """New settings. Each part is sent whole, and one left out (or null) stays as it is. `replace_statuses`: for each
    status that goes while tasks have it, the one they get instead. `revision`: the plan's as the client saw it."""

    model_config = ConfigDict(extra="forbid")

    fields: Annotated[list[FieldDef], Field(max_length=MAX_FIELDS)] | None = None
    totals: dict[str, Total] | None = None
    statuses: Annotated[list[PlanStatus], Field(max_length=MAX_STATUSES)] | None = None
    words: Words | None = None
    own_tasks: Annotated[bool, Field(strict=True)] | None = None
    replace_statuses: Annotated[dict[str, str], AfterValidator(storable_all)] = Field(default_factory=dict[str, str])
    revision: Annotated[int, Field(strict=True, ge=0, le=2**31 - 1)] | None = None

    @field_validator("fields")
    @classmethod
    def _storable(cls, value: list[FieldDef] | None) -> list[FieldDef] | None:
        storable_all([each.model_dump() for each in value or ()])
        return value


class SettingsLossOut(BaseModel):
    """What new settings would take from the plan's tasks. `fields`: for each field that goes, how many tasks have a
    value in it, and for each whose new type or options don't take every value, how many lose theirs. `statuses`: for
    each status that goes, how many tasks have it; any but 0 needs its entry in `replace_statuses`."""

    fields: dict[str, int]
    statuses: dict[str, int]


class StatusUsed(SchedulerError):
    """A status that tasks have goes without another in its place. `params`: its `key` and `name`, and the `count` of
    its tasks."""

    status = 409
    default_code = "products.gantt_status_used"


@dataclass(frozen=True, slots=True)
class FieldTypes:
    """What the values of own fields are checked with: the active plugins' types, and the database for those that look
    something up in it."""

    types: Mapping[str, CustomFieldType] = field(default_factory=dict[str, CustomFieldType])
    read: Session | None = None

    def given(
        self, fields: Sequence[FieldDef], stored: Mapping[str, Any], given: Mapping[str, Any]
    ) -> tuple[dict[str, Any], list[Issue]]:
        """A task's values once it's `given` some: the others stay, and nothing, an empty text or an empty list takes a
        value away. The issues' paths are `("fields", <key>)`."""
        sent = {key: None if value in ("", []) else value for key, value in given.items()}
        values, issues = kept_values(fields, self.types, stored, {**stored, **sent})
        asked = [each for each in fields if each.key in sent]
        issues += validate_values(asked, {key: values.get(key) for key in sent}, self.types, read=self.read)
        for each in asked:
            value = values.get(each.key)
            if each.type != FieldType.NUMBER or not isinstance(value, int | float):
                continue
            if not -_MOST <= value <= _MOST:
                bounds = {"reason": "range", "min": -_MOST, "max": _MOST}
                issues.append(Issue("value.invalid", ("fields", each.key), bounds))
            elif value == 0:
                values[each.key] = 0  # not -0, which JSON keeps
        return {key: value for key, value in values.items() if value is not None}, issues

    def left(self, definition: FieldDef, value: Any) -> Any:
        """What is left of a value if its field is defined so: all of it, of a list the options that are still there, or
        None."""
        if not validate_values([definition], {definition.key: value}, self.types, read=self.read):
            return value
        if definition.type == FieldType.SELECT and definition.multiple and isinstance(value, list):
            options = {option.value for option in definition.options or ()}
            return [each for each in cast(list[Any], value) if isinstance(each, str) and each in options] or None
        return None


def resolve(was: PlanSettings, data: SettingsPatch, types: Mapping[str, CustomFieldType]) -> PlanSettings:
    """The settings once `data` is put in; 422 for those a plan can't have. What was there is checked no more, but the
    total of a field that goes, or that has no numbers any more, goes with it."""
    fields = was.fields if data.fields is None else data.fields
    issues = [] if data.fields is None else _field_issues(data.fields, was.fields, types)
    numbers = numbers_of(fields)
    totals: dict[str, Total] = {key: total for key, total in was.totals.items() if key in numbers}
    if data.totals is not None:
        totals = data.totals
    wrong = [key for key in totals if key not in numbers]
    issues += [Issue("value.invalid", ("totals", key), {"reason": "not_a_number"}) for key in wrong]
    statuses = was.statuses if data.statuses is None else data.statuses
    issues += _status_issues(statuses)
    keys = {each.key for each in statuses}
    issues += [
        Issue("products.gantt_status_unknown", ("replace_statuses", old))
        for old, new in data.replace_statuses.items()
        if old not in keys and new not in keys
    ]
    if issues:
        raise ValidationFailed(issues)
    words = was.words if data.words is None else data.words
    own_tasks = was.own_tasks if data.own_tasks is None else data.own_tasks
    new = PlanSettings(fields=fields, totals=totals, statuses=statuses, words=words, own_tasks=own_tasks)
    if new.size() > max(MAX_SETTINGS, was.size()):
        raise ValidationFailed([Issue("products.gantt_settings_full", ("settings",), {"max": MAX_SETTINGS})])
    return new


def _field_issues(
    fields: Sequence[FieldDef], stored: Sequence[FieldDef], types: Mapping[str, CustomFieldType]
) -> list[Issue]:
    """The core's rules for fields, and a plan's: a task can be saved with gaps, everybody who sees the plan sees all of
    it, and nobody looks for a value that is there twice."""
    issues: list[Issue] = []
    for issue in validate_field_defs(fields, types, stored):
        path = ("fields", *issue.path[1:])
        if path[-1] not in _NOT_ON_A_PLAN:
            issues.append(Issue(issue.code, path, issue.params))
    for n, each in enumerate(fields):
        if each.type in _NOT_HERE:
            issues.append(Issue("field.type_not_allowed", ("fields", n, "type"), {"key": each.key}))
        for name in _NOT_ON_A_PLAN:
            if getattr(each, name):
                issues.append(Issue("value.invalid", ("fields", n, name), {"reason": "not_allowed"}))
        if len(each.options or ()) > MAX_OPTIONS:
            most = {"reason": "too_many", "max": MAX_OPTIONS}
            issues.append(Issue("value.invalid", ("fields", n, "options"), most))
    return issues


def _status_issues(statuses: Sequence[PlanStatus]) -> list[Issue]:
    issues: list[Issue] = []
    seen: set[str] = set()
    for n, each in enumerate(statuses):
        if each.key in seen:
            issues.append(Issue("value.invalid", ("statuses", n, "key"), {"reason": "duplicate_key"}))
        seen.add(each.key)
    there = {each.category for each in statuses}
    needed: tuple[Category, ...] = ("todo", "done")
    issues += [
        Issue("products.gantt_status_needed", ("statuses",), {"category": each}) for each in needed if each not in there
    ]
    return issues
