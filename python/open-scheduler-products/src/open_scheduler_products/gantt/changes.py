"""The one way a Gantt plan's tasks, links, periods, dates and settings change (M12 spec §4.3): lock the plan, load it,
check the versions, apply every operation in memory, calculate, compare with what was loaded, save, write the history,
tell of it. All of it is one write, so a refusal leaves nothing."""

import uuid
from collections.abc import Collection, Mapping, Sequence
from typing import Any, Final, Literal

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import Issue
from open_scheduler.engine.network import Circle
from open_scheduler.errors import ValidationFailed
from open_scheduler.service import SchedulerSession

from ..models import GanttChangeRow, GanttPlanRow
from .access import plan_check
from .answers import LinkOut, PeriodOut, TaskOut, links_out, periods_out, tasks_out
from .apply import apply, outdated
from .calculate import beyond, calculate
from .explain import Applied, Said, circle_issue, notes, range_issue
from .live import announce
from .missed import Missed, pack
from .ops import (
    ChangeIn,
    ChangeReused,
    IdTaken,
    Operation,
    PlanArchived,
    TaskChange,
    TaskChanged,
    TaskDelete,
    TaskMove,
    TaskPlace,
    digest,
)
from .plans import PlanStale
from .refit import Refit
from .settings import FieldTypes, PlanSettings, SettingsLossOut, SettingsPatch, resolve
from .state import PlanState, Task
from .steps import Takeable, of_settings, takeable
from .store import Difference, Snapshot, compare, flush_new, load, save, snapshot
from .units import shown, shown_last_day

__all__ = [
    "MAX_LISTED",
    "ChangeNote",
    "ChangeOut",
    "PlanDatesOut",
    "answer",
    "as_now",
    "change_settings",
    "change_tasks",
    "keep",
    "recalculate",
]

MAX_LISTED: Final = 1_000
"""The most tasks and links that the calculation moved whose ids a change keeps. Of one that moved more it's only known
that it did, and who asks gets the whole plan."""


class PlanDatesOut(BaseModel):
    """What a change may make of the plan itself; each as in `PlanOut`."""

    direction: Literal["forward", "backward"]
    anchor: str
    start: str | None
    end: str | None
    last_day: str | None
    progress: int
    totals: dict[str, int | float]


class ChangeNote(BaseModel):
    """What a person should hear of a change that was saved, as a code of the plugin's texts with its `params`:
    `products.gantt_held_by_link` (the task `name` was dropped where its link doesn't let it stand; `by`: the task at
    the link's other end), `products.gantt_held_by_plan` (the same for the plan's start or end) and
    `products.gantt_group_stayed` (`count` tasks of the dragged group `name` are fixed or started, and stayed)."""

    code: Literal["products.gantt_held_by_link", "products.gantt_held_by_plan", "products.gantt_group_stayed"]
    task_id: uuid.UUID
    params: dict[str, Any]


class ChangeOut(BaseModel):
    """What a change did: every task, link and marked period that is different now, those the calculation moved
    included, and the ids of those that are gone. `settings`: the plan's, if they changed, else null. `revision` is the
    plan's after it. Whoever has the plan at the revision before puts this in; at an earlier one, others changed the
    plan meanwhile, so read their changes too.

    `can_undo`, `can_redo`: whether the caller has a change of this plan to take back or to make again; false for
    viewers. It may still be refused then.

    A change sent again is answered with the same tasks and links as they are now, the plan's revision of now and
    without `notes`."""

    revision: int
    tasks: list[TaskOut]
    links: list[LinkOut]
    deleted_tasks: list[uuid.UUID]
    deleted_links: list[uuid.UUID]
    periods: list[PeriodOut]
    deleted_periods: list[uuid.UUID]
    settings: PlanSettings | None
    plan: PlanDatesOut
    notes: list[ChangeNote]
    can_undo: bool
    can_redo: bool


def change_tasks(session: SchedulerSession, plan_id: uuid.UUID, data: ChangeIn) -> ChangeOut:
    """Apply the change as one of the plan's editors, all of it or nothing. A dry run does the same and keeps nothing,
    so it's refused for the same reasons."""
    said = digest(data.operations)
    with session.write(dry_run=data.dry_run) as s:
        access = plan_check(session, plan_id, "editor", lock=True)
        plan = access.plan
        known = s.scalars(
            select(GanttChangeRow).where(GanttChangeRow.id == data.id, GanttChangeRow.plan_id == plan.id)
        ).first()
        if known is not None:
            if known.summary.get("operations") != said:
                raise ChangeReused("this id was another change's: make a new one for each")
            can = takeable(s, plan, session.user.id, access.role)
            return as_now(load(s, plan), plan, [known.summary], can)
        if plan.archived:
            raise PlanArchived("an archived plan can't be changed")
        state = load(s, plan)
        was = snapshot(state)
        stale = outdated(state, data.operations)
        if stale:
            raise _changed(state, stale)
        applied = apply(state, data.operations, FieldTypes(session.field_types, s))
        if data.revision is not None:
            _keep_unseen(session, s, plan, state, was, data.operations, data.revision)
        recalculate(state, applied)
        found = compare(state, was, applied.moved)
        dated = [str(id) for id in applied.dated]
        keep(session, s, plan, state, was, found, id=data.id, kind="edit", operations=said, dated=dated)
        if not data.dry_run:
            announce(session, plan)
        can = takeable(s, plan, session.user.id, access.role)
        return answer(state, plan, found, can, notes(state, applied))


def change_settings(
    session: SchedulerSession, plan_id: uuid.UUID, data: SettingsPatch, *, dry_run: bool = False
) -> ChangeOut | SettingsLossOut:
    """Give the plan other settings, as one of its managers, and its tasks what fits them (`refit.py`): one change, as
    any other. `dry_run`: only what it would take from the tasks. Settings that are so already are no change, whatever
    `revision` says: so what is sent again after a lost answer is saved once."""
    with session.write(dry_run=dry_run) as s:
        access = plan_check(session, plan_id, "manager", lock=True)
        plan = access.plan
        if plan.archived:
            raise PlanArchived("an archived plan can't be changed")
        state = load(s, plan)
        was, types = snapshot(state), FieldTypes(session.field_types, s)
        stale = data.revision is not None and _settings_changed(s, plan, data.revision)
        outdated = PlanStale("somebody changed the plan's settings in the meantime")
        try:
            new = resolve(state.settings, data, types.types)
        except ValidationFailed as refused:
            raise outdated if stale else refused from None  # it may have gone with what was there then
        if stale and new != state.settings:
            raise outdated
        refit = Refit(state, new, types)
        if dry_run:
            return refit.loss
        if new != state.settings:
            refit.put(data.replace_statuses)
            try:
                recalculate(state, Applied())
            except ValidationFailed as refused:  # there are no operations to point at
                raise ValidationFailed(
                    [Issue(i.code, (), i.params) for i in refused.issues], refused.detail
                ) from refused
            found = compare(state, was, set())
            instead = {key: to for key, to in data.replace_statuses.items() if key in refit.loss.statuses}
            new_id = uuid.uuid4()
            keep(session, s, plan, state, was, found, id=new_id, kind="edit", operations="settings", instead=instead)
            announce(session, plan)
            return answer(state, plan, found, takeable(s, plan, session.user.id, access.role))
        said = as_now(state, plan, [], takeable(s, plan, session.user.id, access.role))
        said.settings = state.settings
        return said


def _settings_changed(s: Session, plan: GanttPlanRow, revision: int) -> bool:
    """Whether anybody changed the plan's settings after `revision`, as far as the history can tell: where it doesn't
    reach back, they may have."""
    later = select(func.count(), func.count().filter(of_settings())).where(
        GanttChangeRow.plan_id == plan.id, GanttChangeRow.revision > revision
    )
    there, changed = s.execute(later).one()
    return bool(changed) or there != plan.revision - revision


def _changed(state: PlanState, tasks: list[Task], group: Task | None = None) -> TaskChanged:
    """Somebody changed `tasks`, which are as in `state` now; `group`: they'd have gone with it."""
    shown = [task.model_dump(mode="json") for task in tasks_out(state, tasks)]
    params: dict[str, Any] = {"name": tasks[0].name, "count": len(tasks), "inside": "no", "group": None, "tasks": shown}
    if group is not None:
        params |= {"inside": "yes", "group": group.name}
    return TaskChanged("somebody changed this task in the meantime", params=params)


def _keep_unseen(
    session: SchedulerSession,
    s: Session,
    plan: GanttPlanRow,
    state: PlanState,
    was: Snapshot,
    operations: Sequence[Operation],
    revision: int,
) -> None:
    """Refuse to delete with a group what the person can't have seen there: a task that somebody else added, changed or
    put into it after `revision`. Those that an operation names were checked by their version. What the history doesn't
    reach back to may have been anything, so that is refused too."""
    named = {operation.id for operation in operations if isinstance(operation, TaskChange | TaskPlace | TaskMove)}
    deleted = {operation.id for operation in operations if isinstance(operation, TaskDelete)}
    gone = was.tasks.keys() - state.tasks.keys() - named - deleted
    if not gone:
        return
    later = select(GanttChangeRow.user_id, GanttChangeRow.summary).where(
        GanttChangeRow.plan_id == plan.id, GanttChangeRow.revision > revision
    )
    rows = s.execute(later).all()
    now = load(s, plan)  # `state` has lost them
    if len(rows) != plan.revision - revision:
        groups = [task for task in now.walk() if task.id in deleted and task.group]
        # None, if this change itself put them into what it deletes.
        raise _changed(now, groups or [task for task in now.walk() if task.id in gone])
    others = {id for user_id, summary in rows if user_id != session.user.id for id in summary["tasks"]}
    unseen = [task for task in now.walk() if task.id in gone and str(task.id) in others]
    if unseen:
        group = unseen[0].parent
        while group is not None and group.id not in deleted:
            group = group.parent
        raise _changed(now, unseen, group)


def recalculate(state: PlanState, applied: Applied) -> None:
    """Every date anew; 422 at the operation that closed a circle or sent a task out of the years a plan may have."""
    try:
        calculate(state)
    except Circle as circle:
        issue = circle_issue(state, applied, circle)
        raise ValidationFailed([issue], "the links of these tasks close a circle") from circle
    task = beyond(state)
    if task is not None:
        raise ValidationFailed([range_issue(state, applied, task)], "a plan's dates are 1970 to 2199")


def keep(
    session: SchedulerSession,
    s: Session,
    plan: GanttPlanRow,
    state: PlanState,
    was: Snapshot,
    found: Difference,
    *,
    id: uuid.UUID,
    kind: Literal["edit", "undo", "redo"],
    operations: str,
    dated: Collection[str] = (),
    undoes_id: uuid.UUID | None = None,
    instead: Mapping[str, str] | None = None,
    missed: Missed | None = None,
) -> None:
    """Save the difference as the plan's next revision, with its entry in the history (spec §4.6).

    `before` and `after` hold what people can change, as `state.values_of` says it: under `tasks` and `links` by id,
    None where there was or is none, and, if they changed, under `periods` the marked periods by id, under `plan` its
    direction and anchor, and under `settings` the parts that changed, each whole. `after` also has, under
    `missed`, what changes of the settings would have done to what an undo brought back (`missed.pack`).
    `summary`:
    - `operations`: the hash by which the same change is known again;
    - `tasks`, `links`, `periods`: the ids in `before` and `after`; `plan`, `settings`: whether that is there (the
      changes before there were periods and settings don't say either);
    - `instead`: of a change of the settings, for each status that went the one its tasks got, if it was said;
    - `seated`: the tasks that were given another place in the tree; `direction`: the plan's after the change;
    - `dated`: of a change that turned the plan, the tasks whose own date somebody set (an undo or redo: as in the
      change it takes back), as the others' only name the bar's other edge now;
    - `moved`, `moved_links`: the ids of what the calculation alone changed, a group's totals too, both None for more
      than `MAX_LISTED`."""
    try:
        save(s, plan, state, found)
    except IdTaken as taken:  # of what would come back: it can't, so the person is asked whether to leave it out
        if undoes_id is not None:
            taken.params["change"] = str(undoes_id)
        raise
    plan.revision += 1
    moved = [str(task.id) for task in (*found.changed, *found.totalled) if task.id not in found.touched]
    moved_links = [str(link.id) for link in found.links_changed if link.id not in found.touched_links]
    listed = len(moved) + len(moved_links) <= MAX_LISTED
    turned = "plan" in found.before and found.before["plan"]["direction"] != state.direction
    row = GanttChangeRow(
        id=id,
        created_at=session.now(),
        plan_id=plan.id,
        revision=plan.revision,
        user_id=session.user.id,
        kind=kind,
        undoes_id=undoes_id,
        before=found.before,
        after={**found.after, "missed": pack(missed)} if missed else found.after,
        summary={
            "operations": operations,
            "tasks": list(found.after["tasks"]),
            "links": list(found.after["links"]),
            "periods": list(found.after.get("periods", ())),
            "plan": "plan" in found.after,
            "settings": "settings" in found.after,
            **({"instead": dict(instead)} if instead else {}),
            "seated": [str(id) for id in found.seated],
            "direction": state.direction,
            "dated": sorted(dated) if turned else [],
            "moved": moved if listed else None,
            "moved_links": moved_links if listed else None,
        },
    )
    flush_new(s, [row])


def answer(
    state: PlanState, plan: GanttPlanRow, found: Difference, can: Takeable, said: Collection[Said] = ()
) -> ChangeOut:
    different = {task.id for task in (*found.added, *found.changed, *found.totalled)}
    return ChangeOut.model_construct(
        revision=plan.revision,
        tasks=tasks_out(state, (task for task in state.walk() if task.id in different)),
        links=links_out((*found.links_added, *found.links_changed)),
        deleted_tasks=found.deleted,
        deleted_links=found.links_deleted,
        periods=periods_out(state, (*found.periods_added, *found.periods_changed)),
        deleted_periods=found.periods_deleted,
        settings=state.settings if "settings" in found.after else None,
        plan=_dates(state),
        notes=[ChangeNote.model_validate({"code": n.code, "task_id": n.task.id, "params": n.params}) for n in said],
        **can,
    )


def as_now(state: PlanState, plan: GanttPlanRow, summaries: Collection[dict[str, Any]], can: Takeable) -> ChangeOut:
    """What changes that were saved before changed, by their `summaries`, as it is now."""
    tasks, links = ({uuid.UUID(id) for said in summaries for id in said[name]} for name in ("tasks", "links"))
    if any(said["moved"] is None for said in summaries):
        here, links_here = set(state.tasks), set(state.links)
    else:
        here = tasks | {uuid.UUID(id) for said in summaries for id in said["moved"]}
        links_here = links | {uuid.UUID(id) for said in summaries for id in said["moved_links"]}
    periods = {uuid.UUID(id) for said in summaries for id in said.get("periods", ())}
    return ChangeOut.model_construct(
        revision=plan.revision,
        tasks=tasks_out(state, (task for task in state.walk() if task.id in here)),
        links=links_out(link for link in state.links.values() if link.id in links_here),
        deleted_tasks=sorted((here | tasks) - state.tasks.keys()),
        deleted_links=sorted((links_here | links) - state.links.keys()),
        periods=periods_out(state, (period for period in state.periods.values() if period.id in periods)),
        deleted_periods=sorted(periods - state.periods.keys()),
        settings=state.settings if any(said.get("settings") for said in summaries) else None,
        plan=_dates(state),
        notes=[],
        **can,
    )


def _dates(state: PlanState) -> PlanDatesOut:
    return PlanDatesOut.model_validate(
        {
            "direction": state.direction,
            "anchor": shown(state.unit, state.anchor),
            "start": shown(state.unit, state.start),
            "end": shown(state.unit, state.finish),
            "last_day": shown_last_day(state.unit, state.finish, state.start),
            "progress": state.progress,
            "totals": state.totals,
        }
    )
