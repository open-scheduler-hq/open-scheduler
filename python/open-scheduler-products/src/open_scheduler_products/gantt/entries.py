"""A Gantt plan's history for people to read (M12 spec §4.6): who changed what and when, the newest first, as codes and
values, so that each reader's page says it in their language. Dates are as in the rest of the API."""

import uuid
from collections.abc import Callable, Generator, Iterable, Iterator, Mapping, Sequence
from datetime import datetime
from functools import partial
from typing import Any, Final, Literal, cast

from pydantic import BaseModel, ConfigDict
from sqlalchemy import Text, or_, select
from sqlalchemy import cast as sql_cast
from sqlalchemy.orm import Session
from sqlalchemy.sql import ColumnElement

from open_scheduler.engine.fields import FieldDef, FieldType, Issue
from open_scheduler.errors import ValidationFailed
from open_scheduler.service import SchedulerSession
from open_scheduler.service.batches import in_batches

from ..models import GanttChangeRow, GanttTaskRow
from .access import PlanAccess
from .members import names_of
from .settings import PlanSettings, settings_of
from .state import Values
from .steps import changed_something, of_settings
from .units import Unit, shown, shown_last_day
from .whole import one_moment

__all__ = ["MAX_ENTRIES", "GanttHistoryPage", "list_history", "one_by_one"]

MAX_ENTRIES: Final = 100
_LISTED: Final = 50  # tasks, links, and periods, of one entry
_OWN: Final = "field:"  # before the key of an own field
_NOTE: Final = 200  # characters of a note, and of an own field's text

# What a group takes from its tasks: when a task becomes one, only that is said.
_OF_A_TASK: Final = ("milestone", "milestone_at", "duration", "fixed", "unscheduled", "status", "progress", "start")
_OWN_DATES: Final = ("not_before", "not_after")

Did = Literal["added", "changed", "deleted"]


class NamedTask(BaseModel):
    """`name`: null for a task whose name the history doesn't say any more."""

    id: uuid.UUID
    name: str | None


class FieldChange(BaseModel):
    """One value. `field` of a task: as in `TaskOut`, but `parent` (a task's id and name, null: the top) for its group,
    `group` (true once it has tasks below it; what it loses or gets by that isn't listed), `start` only where the task
    is fixed or started, and for its own date `not_before` (a day or time) or, in a backward plan, `not_after`, a day
    plan's last day or a time plan's end. `deadline` is a day plan's last day, as everywhere. A `note` is cut after 200
    characters. Of a link: `type`, `lag`. Of a marked period: `name`, `color`, `start`, `last_day` (a time plan: `end`).
    Of the plan: `direction`, and `start` or, in a backward plan, `last_day` (a time plan: `end`).

    The value of one of the plan's own fields is `field:<key>`, with the field's name in `label`; a long text is cut as
    a note. `before_label` and `after_label`: what a status or the chosen options are called, several of them with
    commas between. All of these as they are called now, or as they were last, if they are gone; null where there is
    none."""

    field: str
    label: str | None = None
    before: Any
    after: Any
    before_label: str | None = None
    after_label: str | None = None


class TaskEntry(BaseModel):
    """`name`: as it was called after the change. `moved`: it was given another place, in another group (then `fields`
    has `parent`) or among its neighbours. `fields` is for changed ones."""

    id: uuid.UUID
    name: str
    change: Did
    moved: bool
    fields: list[FieldChange]


class LinkEntry(BaseModel):
    id: uuid.UUID
    source: NamedTask
    target: NamedTask
    change: Did
    fields: list[FieldChange]


class PeriodEntry(BaseModel):
    """`name`: as it was called after the change. `fields` of an added one: all it has, with `before` null; of a deleted
    one all it had."""

    id: uuid.UUID
    name: str
    change: Did
    fields: list[FieldChange]


class SettingsEntry(BaseModel):
    """What became of a part of the plan's settings. `part`:

    - `field`, `status`: one of the plan's own fields or statuses, with `key` and `name`. `fields` of a changed field:
      `label`, `description`, `type`, `options` (their names), `multiple`, `settings`; of a status: `name`, `color`,
      `category`;
    - `fields`, `statuses`: those that were there before and still are have another order;
    - `totals`: `fields` has each field whose total is another, with `sum`, `average`, `min`, `max` or null;
    - `words`: `fields` has each word that is another, `task` to `milestones`, null for our own;
    - `own_tasks`: `fields` has the one, `own_tasks`."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    part: Literal["field", "fields", "totals", "status", "statuses", "words", "own_tasks"]
    key: str | None = None
    name: str | None = None
    change: Did = "changed"
    fields: list[FieldChange] = []


class TakenBack(BaseModel):
    """`revision`: null once the history doesn't have that change any more."""

    id: uuid.UUID
    revision: int | None


class HistoryEntry(BaseModel):
    """One change. `user_name`: null for a former user. `user_id` is for the plan's managers, null for anyone else;
    `own`: the caller made it. `undoes`: what an `undo` or a `redo` took back. At most 50 tasks, 50 links and 50 marked
    periods are listed; `task_count`, `link_count` and `period_count` say how many the change had, also in the history
    of one task. What only moved with them, by the links, isn't counted."""

    id: uuid.UUID
    revision: int
    created_at: datetime
    kind: Literal["edit", "undo", "redo"]
    undoes: TakenBack | None
    user_id: str | None
    user_name: str | None
    own: bool
    tasks: list[TaskEntry]
    task_count: int
    links: list[LinkEntry]
    link_count: int
    periods: list[PeriodEntry]
    period_count: int
    plan: list[FieldChange]
    settings: list[SettingsEntry]


class GanttHistoryPage(BaseModel):
    items: list[HistoryEntry]
    next_cursor: str | None = None


def list_history(
    session: SchedulerSession, plan_id: uuid.UUID, *, task: uuid.UUID | None, cursor: str | None, limit: int
) -> GanttHistoryPage:
    """A page of the plan's history, for anyone who sees the plan; with `task` only what happened to this one and its
    links."""
    below = _cursor(cursor) if cursor is not None else None

    def read(s: Session, access: PlanAccess) -> tuple[GanttHistoryPage, list[str | None]]:
        return _page(s, access, session.user.id, task, below, limit)

    page, users = one_moment(session, plan_id, read)
    names = names_of(session, users)  # the host may be asked, so not while reading
    for entry, user_id in zip(page.items, users, strict=True):
        entry.user_name = names.get(user_id or "")
    return page


def one_by_one(s: Session, ids: Iterable[uuid.UUID]) -> Iterator[GanttChangeRow]:
    """These changes, each let go before the next is read: one that deleted a large group is large itself."""
    for id in ids:
        row = s.get(GanttChangeRow, id)
        if row is not None:  # else it was dropped from the history just now
            yield row
            s.expunge(row)


def _cursor(value: str) -> int:
    if value.isascii() and value.isdigit() and len(value) < 10:
        return int(value)
    raise ValidationFailed([Issue("value.invalid", ("cursor",), {"reason": "cursor"})])


def _about(task: uuid.UUID) -> ColumnElement[bool]:
    """Of a change's row: the task or a link of it is in it. Searched as text, which both databases write alike: an id
    before a colon is what changed, and anywhere else it's the parent or the neighbour of something."""
    before, after = sql_cast(GanttChangeRow.before, Text), sql_cast(GanttChangeRow.after, Text)
    ends = [f'%"{end}": "{task}"%' for end in ("source_id", "target_id")]
    return or_(after.like(f'%"{task}":%'), *(side.like(end) for side in (after, before) for end in ends))


def _page(
    s: Session, access: PlanAccess, me: str, task: uuid.UUID | None, below: int | None, limit: int
) -> tuple[GanttHistoryPage, list[str | None]]:
    plan = access.plan
    query = select(GanttChangeRow.id, GanttChangeRow.revision, GanttChangeRow.undoes_id)
    query = query.where(GanttChangeRow.plan_id == plan.id, changed_something())
    if below is not None:
        query = query.where(GanttChangeRow.revision < below)
    if task is not None:
        query = query.where(_about(task))
    # One more than the page says whether there is another.
    found = s.execute(query.order_by(GanttChangeRow.revision.desc()).limit(limit + 1)).all()
    rows = found[:limit]
    following = str(rows[-1].revision) if len(found) > limit else None
    names = _Names(s, access.plan.id, settings_of(plan.settings))
    teller = _Teller(cast(Unit, plan.unit), str(task) if task is not None else None, names)
    taken = {row.undoes_id for row in rows if row.undoes_id is not None}
    known = select(GanttChangeRow.id, GanttChangeRow.revision).where(
        GanttChangeRow.plan_id == plan.id, GanttChangeRow.id.in_(taken)
    )
    revisions = {id: revision for id, revision in s.execute(known)}
    items: list[HistoryEntry] = []
    users: list[str | None] = []
    for row in one_by_one(s, (row.id for row in rows)):
        users.append(row.user_id)
        items.append(
            HistoryEntry.model_validate(
                {
                    "id": row.id,
                    "revision": row.revision,
                    "created_at": row.created_at,
                    "kind": row.kind,
                    "undoes": {"id": row.undoes_id, "revision": revisions.get(row.undoes_id)}
                    if row.undoes_id
                    else None,
                    "user_id": row.user_id if access.role == "manager" else None,
                    "user_name": None,
                    "own": row.user_id == me,
                    **teller.tell(row),
                }
            )
        )
    names.close()
    _name(s, plan.id, [row.id for row in rows], items)
    return GanttHistoryPage(items=items, next_cursor=following), users


def _name(s: Session, plan_id: uuid.UUID, changes: Sequence[uuid.UUID], items: Sequence[HistoryEntry]) -> None:
    """Names for the groups and the links' ends that the page shows: as they are now, or else as its changes last knew
    them."""
    wanted: list[NamedTask] = []
    for entry in items:
        wanted += [end for link in entry.links for end in (link.source, link.target)]
        for field in (field for task in entry.tasks for field in task.fields if field.field == "parent"):
            for side in ("before", "after"):
                if getattr(field, side) is not None:
                    named = NamedTask.model_validate(getattr(field, side))
                    setattr(field, side, named)
                    wanted.append(named)
    ids = {str(named.id) for named in wanted}
    found: dict[str, str] = {}
    for some in in_batches([uuid.UUID(id) for id in ids]):
        here = GanttTaskRow.plan_id == plan_id  # a deleted one's id may have been used in another plan since
        now = select(GanttTaskRow.id, GanttTaskRow.name).where(here, GanttTaskRow.id.in_(some))
        found |= {str(id): name for id, name in s.execute(now)}
    gone = ids - found.keys()
    for row in one_by_one(s, changes) if gone else ():  # the newest first
        for side in (row.after, row.before):
            for id in gone & side["tasks"].keys():
                if side["tasks"][id] is not None:
                    found.setdefault(id, side["tasks"][id]["name"])
        gone -= found.keys()
        if not gone:
            break
    for named in wanted:
        named.name = found.get(str(named.id))


class _Names:
    """What the plan's fields, their options and its statuses are called: as now, or else as the history last knew them.
    It's asked only for one that is gone."""

    def __init__(self, s: Session, plan_id: uuid.UUID, now: PlanSettings) -> None:
        self._known: dict[tuple[str, ...], str] = {}
        self._selects: dict[str, bool] = {}  # by the key of a field
        self._take(now)
        self._before = self._older(s, plan_id)

    def close(self) -> None:
        """Nothing more will be asked."""
        self._before.close()

    def _older(self, s: Session, plan_id: uuid.UUID) -> Generator[PlanSettings]:
        """The settings that were changed, as they were before, the newest first: what went, was in them. One statement,
        of which no more is read than is needed."""
        query = select(GanttChangeRow.before["settings"]).where(GanttChangeRow.plan_id == plan_id, of_settings())
        query = query.order_by(GanttChangeRow.revision.desc()).execution_options(yield_per=10)
        found = s.scalars(query)
        try:
            yield from (settings_of(parts) for parts in found)
        finally:
            found.close()

    def _take(self, settings: PlanSettings) -> None:
        for status in settings.statuses:
            self._known.setdefault(("status", status.key), status.name)
        for each in settings.fields:
            self._known.setdefault(("field", each.key), each.label)
            self._selects.setdefault(each.key, each.type == FieldType.SELECT)
            for option in each.options or ():
                self._known.setdefault(("option", each.key, option.value), option.label)

    def option(self, field: str, value: str) -> str | None:
        """None for a field that isn't a select."""
        self.find("field", field)
        return self.find("option", field, value) if self._selects.get(field) else None

    def find(self, *of: str) -> str | None:
        """Of a `status` or a `field` by its key, or an `option` by its field's key and its value; see `option`."""
        while of not in self._known:
            older = next(self._before, None)
            if older is None:
                return None
            self._take(older)
        return self._known[of]


class _Teller:
    def __init__(self, unit: Unit, only: str | None, names: _Names) -> None:
        self.unit: Unit = unit
        self.only = only
        self.names = names

    def tell(self, row: GanttChangeRow) -> dict[str, Any]:
        after = row.summary["direction"]
        before = row.before["plan"]["direction"] if "plan" in row.before else after
        seated = set(row.summary["seated"])
        tasks: list[dict[str, Any]] = []
        task_count = 0
        for id in row.summary["tasks"]:  # as the table showed them
            old, new = row.before["tasks"][id], row.after["tasks"][id]
            fields: list[dict[str, Any]] = []
            # Compared as stored first, since a change may have thousands of tasks, of which few are listed.
            if old and new and any(old[name] != new[name] for name in old if name != "after_id"):
                fields = _different(self._task(old, before), self._task(new, after))
                turned = before != after and id not in row.summary["dated"]
                if (
                    turned and old["bound"] is not None and new["bound"] is not None
                ):  # the same date, now the other edge
                    fields = [each for each in fields if each["field"] not in _OWN_DATES]
            if not (fields or id in seated or not (old and new)):
                continue
            task_count += 1
            if id == self.only if self.only is not None else len(tasks) < _LISTED:
                name = (new or old)["name"]
                told = [self._labelled(each) for each in fields]
                tasks.append({"id": id, "name": name, "change": _did(old, new), "moved": id in seated, "fields": told})
        links: list[dict[str, Any]] = []
        for id in row.summary["links"]:
            old, new = row.before["links"][id], row.after["links"][id]
            ends = {end: _named((new or old)[f"{end}_id"]) for end in ("source", "target")}
            names = ("type", "lag")
            fields = _different({n: old[n] for n in names}, {n: new[n] for n in names}) if old and new else []
            if self.only is None or self.only in (ends["source"]["id"], ends["target"]["id"]):
                links.append({"id": id, **ends, "change": _did(old, new), "fields": fields})
        periods: list[dict[str, Any]] = []
        for id in row.summary.get("periods", ())[:_LISTED]:
            old, new = row.before["periods"][id], row.after["periods"][id]
            was, now = ({} if each is None else self._period(each) for each in (old, new))
            names = was or now
            fields = _different({name: was.get(name) for name in names}, {name: now.get(name) for name in names})
            periods.append({"id": id, "name": (new or old)["name"], "change": _did(old, new), "fields": fields})
        plan = _different(self._plan(row.before["plan"]), self._plan(row.after["plan"])) if "plan" in row.after else []
        changed = self._settings(row.before["settings"], row.after["settings"]) if "settings" in row.after else []
        return {
            "tasks": tasks,
            "task_count": task_count,
            "links": links[:_LISTED],
            "link_count": len(row.summary["links"]),
            "periods": periods,
            "period_count": len(row.summary.get("periods", ())),
            "plan": plan,
            "settings": changed,
        }

    def _labelled(self, change: dict[str, Any]) -> dict[str, Any]:
        """The change of a task's value, with what its field, its status or its options are called."""
        name = change["field"]
        if name != "status" and not name.startswith(_OWN):
            return change
        key = name.removeprefix(_OWN)
        find = partial(self.names.find, "status") if name == "status" else partial(self.names.option, key)
        labels = {f"{side}_label": self._called(find, change[side]) for side in ("before", "after")}
        return {**change, **labels} | ({} if name == "status" else {"label": self.names.find("field", key)})

    def _called(self, find: Callable[[str], str | None], value: Any) -> str | None:
        """What a status, or the options of a field, are called; None for any other value, which speaks for itself."""
        values = cast(list[Any], value) if isinstance(value, list) else [value]
        found = [find(each) for each in values if isinstance(each, str)]
        return ", ".join(each for each in found if each is not None) or None

    def _period(self, values: Values) -> dict[str, Any]:
        return {
            "name": values["name"],
            "color": values["color"],
            "start": shown(self.unit, values["start"]),
            "last_day" if self.unit == "day" else "end": self._last(values["finish"]),
        }

    def _settings(self, before: dict[str, Any], after: dict[str, Any]) -> list[dict[str, Any]]:
        """Each of `before` and `after` has the parts that changed (`changes.keep`)."""
        old, new = settings_of(before), settings_of(after)
        told: list[dict[str, Any]] = []
        if "fields" in after:
            fields = ({each.key: _field(each) for each in settings.fields} for settings in (old, new))
            told += _listed("field", "fields", "label", *fields)
        if "totals" in after:
            totals = [
                {**each, "label": self.names.find("field", each["field"].removeprefix(_OWN))}
                for each in _each_different(old.totals, new.totals, _OWN)
            ]
            told.append({"part": "totals", "fields": totals})
        if "statuses" in after:
            statuses = (
                {each.key: each.model_dump(include={"name", "color", "category"}) for each in settings.statuses}
                for settings in (old, new)
            )
            told += _listed("status", "statuses", "name", *statuses)
        if "words" in after:
            told.append({"part": "words", "fields": _each_different(old.words.said(), new.words.said())})
        if "own_tasks" in after:
            change = {"field": "own_tasks", "before": old.own_tasks, "after": new.own_tasks}
            told.append({"part": "own_tasks", "fields": [change]})
        return told

    def _task(self, values: Values | None, direction: str) -> dict[str, Any]:
        """A task's values as people read them."""
        if values is None:
            return {}
        unit: Unit = self.unit
        group, bound = values["duration"] is None, values["bound"]
        note, deadline = values["note"], values["deadline"]
        said: dict[str, Any] = {
            "name": values["name"],
            "note": _cut(note),
            "parent": _named(values["parent_id"]) if values["parent_id"] is not None else None,
            "group": group,
            "color": values["color"],
            "parked": values["parked"],
            "deadline": shown(unit, deadline - int(unit == "day") if deadline is not None else None),
            "fields": values["fields"],
        }
        if not group:
            said |= {name: values[name] for name in _OF_A_TASK} | {"start": shown(unit, values["start"])}
            said["not_before"] = shown(unit, bound) if direction == "forward" else None
            said["not_after"] = self._last(bound) if direction == "backward" else None
        return said

    def _last(self, end: int | None) -> str | None:
        return shown_last_day(self.unit, end) if self.unit == "day" else shown(self.unit, end)

    def _plan(self, values: Values) -> dict[str, Any]:
        forward = values["direction"] == "forward"
        return {
            "direction": values["direction"],
            "start": shown(self.unit, values["anchor"]) if forward else None,
            "last_day" if self.unit == "day" else "end": None if forward else self._last(values["anchor"]),
        }


def _named(id: str) -> dict[str, Any]:
    """A task by its id; `_name` gives it its name, once it's known that the page shows it."""
    return {"id": id, "name": None}


def _did(old: Values | None, new: Values | None) -> Did:
    return "added" if old is None else "deleted" if new is None else "changed"


def _different(old: Mapping[str, Any], new: Mapping[str, Any]) -> list[dict[str, Any]]:
    """What is different in both: a group's values and a task's have only some in common. Last a task's own fields, by
    their keys; the numbers that a task lost by becoming a group, or got back, aren't told."""
    both: Iterable[str] = (name for name in old if name in new and name != "fields")
    found = [{"field": name, "before": old[name], "after": new[name]} for name in both if old[name] != new[name]]
    own = _each_different(old.get("fields", {}), new.get("fields", {}), _OWN)
    if old.get("group") != new.get("group"):
        own = [each for each in own if not _numbers_only(each["before"], each["after"])]
    return found + own


def _numbers_only(*values: Any) -> bool:
    return all(each is None or (isinstance(each, int | float) and not isinstance(each, bool)) for each in values)


def _each_different(old: Mapping[str, Any], new: Mapping[str, Any], prefix: str = "") -> list[dict[str, Any]]:
    """Of two with any names, None for what one of them doesn't have."""
    pairs = ((name, old.get(name), new.get(name)) for name in sorted({*old, *new}))
    return [{"field": prefix + name, "before": _cut(was), "after": _cut(now)} for name, was, now in pairs if was != now]


def _cut(value: Any) -> Any:
    return f"{value[:_NOTE]}…" if isinstance(value, str) and len(value) > _NOTE else value


def _field(definition: FieldDef) -> dict[str, Any]:
    """One of the plan's own fields as people read it."""
    options = None if definition.options is None else [option.label for option in definition.options]
    names = ("label", "description", "type", "multiple", "settings")
    return {name: getattr(definition, name) for name in names} | {"options": options}


def _listed(
    part: str, parts: str, name: str, old: Mapping[str, dict[str, Any]], new: Mapping[str, dict[str, Any]]
) -> list[dict[str, Any]]:
    """What became of a list whose entries have keys, and whether those that are in both have another order."""
    told: list[dict[str, Any]] = []
    for key in (*new, *(key for key in old if key not in new)):
        was, now = old.get(key), new.get(key)
        if was != now:
            change = _did(was, now)
            fields = _different(was, now) if was and now else []
            told.append(
                {"part": part, "key": key, "name": (now or was or {})[name], "change": change, "fields": fields}
            )
    if [key for key in old if key in new] != [key for key in new if key in old]:
        told.append({"part": parts})
    return told
