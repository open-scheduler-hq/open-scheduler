"""A Gantt plan's history as it's used (M12 spec §4.6): undo and redo, what changed since a revision, and what is
dropped from it after half a year. `changes.keep` writes it; `entries.py` lists it for people.

Each person goes back through their own changes of a plan, one by one. An undo and a redo are changes themselves: they
are saved, kept and told of like any other, and take back exactly what the change before them did (`reverse.py`)."""

import logging
import uuid
from collections.abc import Iterator
from datetime import timedelta
from functools import partial
from time import monotonic
from typing import Annotated, Any, Final, Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import SchedulerError, ValidationFailed
from open_scheduler.plugins import JobKind, Running, Schedule
from open_scheduler.service import SchedulerSession

from ..models import GanttChangeRow, GanttPlanRow
from .access import PlanAccess, Role, plan_check
from .apply import over_limits
from .changes import ChangeOut, answer, as_now, keep, recalculate
from .entries import one_by_one
from .explain import Applied
from .live import announce
from .members import names_of
from .missed import Missed, Unreadable, unpack
from .ops import ChangeReused, PlanArchived
from .reverse import Change, Kind, Later, Overtaken, take_back
from .settings import FieldTypes
from .state import PlanState
from .steps import next_step, takeable
from .store import compare, load, snapshot
from .whole import one_moment

__all__ = [
    "ChangesGone",
    "NothingToRedo",
    "NothingToUndo",
    "ParentGone",
    "Revision",
    "TakeBackIn",
    "TakenBackOut",
    "UndoChanged",
    "UndoPlanChanged",
    "UndoSettingsChanged",
    "UndoneOut",
    "changes_since",
    "job_kinds",
    "prune",
    "schedules",
    "undo",
]

log = logging.getLogger(__name__)

KEPT: Final = timedelta(days=180)
KEPT_AT_LEAST: Final = 200
"""The history of a plan keeps everything of the last 180 days, and its last 200 changes however old."""
MAX_BEHIND: Final = 500
"""Whoever is further behind reads the plan anew, which is less work than adding up so many changes."""

PRUNE: Final = "products.gantt_prune"
_SOME: Final = 500  # rows deleted in one write
_LONGEST: Final = 60.0  # seconds of one pruning run, well below a job's lease


class NothingToUndo(SchedulerError):
    """The caller has no change in this plan that isn't undone, or the history doesn't reach back to it."""

    status = 409
    default_code = "products.gantt_nothing_to_undo"


class NothingToRedo(SchedulerError):
    """The caller undid nothing, or changed something after it."""

    status = 409
    default_code = "products.gantt_nothing_to_redo"


class UndoChanged(SchedulerError):
    """Somebody else has changed since what would go back. `params`: the task's or the period's `name`, or `source →
    target` for a link; `person`, and `who`: `person`, `former` for a former user or `unknown`, both without a
    `person`."""

    status = 409
    default_code = "products.gantt_undo_changed"


class UndoPlanChanged(SchedulerError):
    """The same for the plan's start, end or direction; no `name`."""

    status = 409
    default_code = "products.gantt_undo_plan_changed"


class UndoSettingsChanged(SchedulerError):
    """The same for the plan's settings; no `name`. Also where what would go back needs a field or a status that
    somebody else has changed or deleted."""

    status = 409
    default_code = "products.gantt_undo_settings_changed"


class ParentGone(SchedulerError):
    """The task `name` can't go back into its group, which somebody else has deleted."""

    status = 409
    default_code = "products.gantt_undo_parent_gone"


class ChangesGone(SchedulerError):
    """What changed since that revision can't be told any more: load the plan anew."""

    status = 410
    default_code = "products.gantt_changes_gone"


class TakeBackIn(BaseModel):
    """`id`: the client's own for this undo or redo, a new UUID each time; sent again, after a lost connection say, it
    takes back nothing more.

    `skip`: the `change` that the last 409 or 422 named, to leave it out from now on and take the one before it."""

    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID
    skip: uuid.UUID | None = None


class UndoneOut(BaseModel):
    """The change that was taken back: for an undo an `edit` or a `redo`, for a redo an `undo`. `revision` and `kind`
    are null if the history doesn't have it any more."""

    id: uuid.UUID
    revision: int | None
    kind: Literal["edit", "undo", "redo"] | None


class TakenBackOut(ChangeOut):
    """What an undo or a redo did, as for any change, and which change it took back. `notes` is empty."""

    undone: UndoneOut


Revision = Annotated[int, Field(ge=0, le=2**31 - 1)]


# --- undo and redo ----------------------------------------------------------------------------------------------------


def undo(
    session: SchedulerSession, plan_id: uuid.UUID, id: uuid.UUID, kind: Kind, skip: uuid.UUID | None = None
) -> TakenBackOut:
    """Take back the caller's last change in the plan, or (`kind` "redo") their last undo, as one of its editors. All of
    it or nothing: 409 where somebody else's work would be lost, 422 where the plan couldn't be so any more; both name
    the `change`. `skip` is such a one: it's left out from now on, whatever becomes of the one before it."""
    if skip is not None:
        _leave_out(session, plan_id, id, kind, skip)
    try:
        return _take_back(session, plan_id, id, kind)
    except Overtaken as found:
        overtaken = found
    # Outside the write, since the host may be asked for the name.
    by = overtaken.by
    person = names_of(session, [by]).get(by or "")
    former = overtaken.known and (by is None or session.gone_user(by))
    params: dict[str, str | None] = {"person": person, "who": "person" if person else "former" if former else "unknown"}
    params["change"] = str(overtaken.change)
    if overtaken.settings:
        raise UndoSettingsChanged("somebody changed the plan's settings since", params=params)
    if overtaken.name is None:
        raise UndoPlanChanged("somebody changed the plan's dates since", params=params)
    params["name"] = overtaken.name
    if overtaken.parent:
        raise ParentGone("the group this task was in is gone", params=params)
    raise UndoChanged("somebody changed this since", params=params)


def _leave_out(session: SchedulerSession, plan_id: uuid.UUID, id: uuid.UUID, kind: Kind, skip: uuid.UUID) -> None:
    """Keep the caller's next change for `kind` out of it from now on; 409 if `skip` isn't that one. A write of its
    own, so that it holds when the one before can't be taken back either."""
    with session.write() as s:
        access = plan_check(session, plan_id, "editor", lock=True)
        plan = access.plan
        here = GanttChangeRow.plan_id == plan.id
        if s.scalars(select(GanttChangeRow.id).where(GanttChangeRow.id == id, here)).first() is not None:
            return  # sent again: `_take_back` says what it did
        if plan.archived:
            raise PlanArchived("an archived plan can't be changed")
        row = s.scalars(select(GanttChangeRow).where(GanttChangeRow.id == skip, here)).first()
        if row and row.skipped and row.user_id == session.user.id and (row.kind == "undo") == (kind == "redo"):
            since = select(GanttChangeRow.id).where(
                here, GanttChangeRow.user_id == row.user_id, ~GanttChangeRow.skipped
            )
            if s.scalars(since.where(GanttChangeRow.revision > row.revision).limit(1)).first() is None:
                return  # asked again, as after a lost answer: it is left out already
        step = next_step(s, plan, session.user.id, access.role, kind)
        if row is None or step is None or step.id != skip:
            raise _nothing(kind)
        row.skipped = True


def _nothing(kind: Kind) -> SchedulerError:
    return NothingToUndo("nothing to undo") if kind == "undo" else NothingToRedo("nothing to redo")


def _take_back(session: SchedulerSession, plan_id: uuid.UUID, id: uuid.UUID, kind: Kind) -> TakenBackOut:
    with session.write() as s:
        access = plan_check(session, plan_id, "editor", lock=True)
        plan = access.plan
        here = GanttChangeRow.plan_id == plan.id
        known = s.scalars(select(GanttChangeRow).where(GanttChangeRow.id == id, here)).first()
        if known is not None:
            if known.kind != kind or known.undoes_id is None:
                raise ChangeReused("this id was another change's: make a new one for each")
            before = s.scalars(select(GanttChangeRow).where(GanttChangeRow.id == known.undoes_id, here)).first()
            can = takeable(s, plan, session.user.id, access.role)
            return _taken(as_now(load(s, plan), plan, [known.summary], can), known.undoes_id, before)
        if plan.archived:
            raise PlanArchived("an archived plan can't be changed")
        step = next_step(s, plan, session.user.id, access.role, kind)
        if step is None:
            raise _nothing(kind)
        row = s.scalars(select(GanttChangeRow).where(GanttChangeRow.id == step.id, here)).one()
        state = load(s, plan)
        was = snapshot(state)
        try:
            later = _later(s, plan, state, row, session.user.id, access.role)
            # A task's version is never above the plan's revision, so this one is above all it had.
            types = FieldTypes(session.field_types)  # what a value looks up may be gone: it goes back all the same
            moved = take_back(state, later.change, later, version=plan.revision + 1, types=types)
            recalculate(state, Applied())
            if full := over_limits(state):  # somebody used the room that a deletion had made
                raise ValidationFailed([Issue(code, (), {"max": most}) for _, code, most in full])
        except Overtaken as found:
            found.change = row.id
            raise
        except ValidationFailed as refused:  # there are no operations to point at
            issues = [Issue(i.code, (), {**i.params, "change": str(row.id)}) for i in refused.issues]
            raise ValidationFailed(issues, refused.detail) from refused
        found = compare(state, was, moved)
        dated = row.summary["dated"]
        said: dict[str, Any] = {"operations": kind, "dated": dated, "undoes_id": row.id, "missed": later.missed}
        keep(session, s, plan, state, was, found, id=id, kind=kind, **said)
        announce(session, plan)
        can = takeable(s, plan, session.user.id, access.role)
        return _taken(answer(state, plan, found, can), row.id, row)


def _later(s: Session, plan: GanttPlanRow, state: PlanState, row: GanttChangeRow, me: str, role: Role) -> Later:
    """What happened in the plan after one of its changes."""
    here = GanttChangeRow.plan_id == plan.id
    since = select(GanttChangeRow.id, GanttChangeRow.undoes_id).where(here, GanttChangeRow.revision > row.revision)
    pairs = [(other, undoes) for other, undoes in s.execute(since.order_by(GanttChangeRow.revision))]
    undone = select(GanttChangeRow.after["missed"]).where(here, GanttChangeRow.id == row.undoes_id)
    known = _missed(row.undoes_id, s.scalars(undone).first()) if row.undoes_id is not None else None

    def since_then(id: uuid.UUID) -> Later:
        older = s.scalars(select(GanttChangeRow).where(here, GanttChangeRow.id == id)).one()
        return _later(s, plan, state, older, "", role)  # nobody's own: everybody's changes count

    earlier = partial(_back_to, s, plan, row.revision, role)
    later = Later(state, me, pairs, _change(row, role), earlier, since_then, known)
    for change in _changes_after(s, plan, row.revision, role):
        later.add(change)
    return later


def _back_to(s: Session, plan: GanttPlanRow, before: int, role: Role, id: uuid.UUID | None) -> Iterator[Change]:
    """The changes from before a revision, the newest first: back to the one with this id, none if it was dropped; or
    all."""
    some = select(GanttChangeRow.id).where(GanttChangeRow.plan_id == plan.id, GanttChangeRow.revision < before)
    if id is not None:
        first = select(GanttChangeRow.revision).where(GanttChangeRow.plan_id == plan.id, GanttChangeRow.id == id)
        some = some.where(GanttChangeRow.revision >= first.scalar_subquery())
    for row in one_by_one(s, s.scalars(some.order_by(GanttChangeRow.revision.desc())).all()):
        yield _change(row, role)


def _taken(said: ChangeOut, undone: uuid.UUID, row: GanttChangeRow | None) -> TakenBackOut:
    revision, kind = (row.revision, row.kind) if row is not None else (None, None)
    return TakenBackOut.model_construct(
        **dict(said), undone=UndoneOut.model_validate({"id": undone, "revision": revision, "kind": kind})
    )


def _changes_after(s: Session, plan: GanttPlanRow, revision: int, role: Role) -> Iterator[Change]:
    """The newest first."""
    later = select(GanttChangeRow.id).where(GanttChangeRow.plan_id == plan.id, GanttChangeRow.revision > revision)
    for row in one_by_one(s, s.scalars(later.order_by(GanttChangeRow.revision.desc())).all()):
        yield _change(row, role)


def _change(row: GanttChangeRow, role: Role) -> Change:
    """`role`: the caller's. Somebody who isn't a manager any more can't take back what they changed in the settings, so
    that stays, as if they had left it out (`steps.py`)."""
    skipped = row.skipped or (role != "manager" and "settings" in row.before)
    seated, instead = frozenset(row.summary["seated"]), row.summary.get("instead", {})
    redo = row.kind == "redo"
    return Change(
        row.id,
        row.user_id,
        row.before,
        row.after,
        seated,
        skipped,
        row.undoes_id,
        redo,
        instead,
        _missed(row.id, row.after.get("missed")),
    )


def _missed(id: uuid.UUID, kept: Any) -> Missed:
    """What the plan's settings did meanwhile to what the change `id` brought back. Without it nobody could say what
    else would be lost: no change from before that one is taken back any more."""
    try:
        return unpack(kept)
    except Unreadable:
        log.warning("what the change %s of a Gantt plan says of the plan's settings can't be read", id)
        raise Overtaken(None, (None, False), settings=True) from None


# --- what changed since -----------------------------------------------------------------------------------------------


def changes_since(session: SchedulerSession, plan_id: uuid.UUID, since: int) -> ChangeOut:
    """Everything that changed after the revision `since`, as it is now, for anyone who sees the plan. 410 where the
    history can't tell."""

    def read(s: Session, access: PlanAccess) -> ChangeOut:
        plan = access.plan
        if since > plan.revision:
            bounds = {"reason": "range", "min": 0, "max": plan.revision}
            raise ValidationFailed([Issue("value.invalid", ("since",), bounds)], "the plan has no such revision yet")
        if plan.revision - since > MAX_BEHIND:
            raise ChangesGone("that is too many changes ago")
        after = select(GanttChangeRow.summary).where(
            GanttChangeRow.plan_id == plan.id,
            GanttChangeRow.revision > since,
            GanttChangeRow.revision <= plan.revision,
        )
        summaries = s.scalars(after).all()
        if len(summaries) != plan.revision - since or any(said["moved"] is None for said in summaries):
            raise ChangesGone("the history doesn't say any more what changed since")
        return as_now(load(s, plan), plan, summaries, takeable(s, plan, session.user.id, access.role))

    return one_moment(session, plan_id, read)


# --- what is dropped --------------------------------------------------------------------------------------------------


def prune(session: SchedulerSession) -> None:
    """Drop the old changes of every plan, always the oldest, so that what is left has no gaps. Each write takes one
    plan's lock and a part of its rows: an undo never sees half of them gone, and nobody waits for long. A run that
    takes long ends and leaves the rest for the next one."""
    until = monotonic() + _LONGEST
    with session.read() as s:
        plans = s.scalars(select(GanttPlanRow.id).order_by(GanttPlanRow.id)).all()
    for plan_id in plans:
        with session.read() as s:
            due = bool(_due(session, s, plan_id))
        while due:
            if monotonic() > until:
                return
            with session.write() as s:
                due = _prune_some(session, s, plan_id)


def _due(session: SchedulerSession, s: Session, plan_id: uuid.UUID) -> list[uuid.UUID]:
    """The next changes of a plan to drop, the oldest first."""
    here = GanttChangeRow.plan_id == plan_id
    oldest = select(GanttChangeRow.id, GanttChangeRow.created_at).where(here).order_by(GanttChangeRow.revision)
    revision = select(GanttPlanRow.revision).where(GanttPlanRow.id == plan_id).scalar_subquery()
    last = session.now() - KEPT
    found: list[uuid.UUID] = []
    for id, created_at in s.execute(oldest.where(GanttChangeRow.revision <= revision - KEPT_AT_LEAST).limit(_SOME)):
        if created_at > last:
            break
        found.append(id)
    return found


def _prune_some(session: SchedulerSession, s: Session, plan_id: uuid.UUID) -> bool:
    """Whether there may be more. A row somebody else holds, such as an account's purge that waits for the next one, is
    left for tomorrow with all after it."""
    if s.scalars(select(GanttPlanRow.id).where(GanttPlanRow.id == plan_id).with_for_update()).first() is None:
        return False
    due = _due(session, s, plan_id)
    free = select(GanttChangeRow.id).where(GanttChangeRow.id.in_(due)).with_for_update(skip_locked=True)
    if len(s.scalars(free).all()) != len(due):
        return False
    s.execute(delete(GanttChangeRow).where(GanttChangeRow.id.in_(due)).execution_options(synchronize_session=False))
    return len(due) == _SOME


def _run(running: Running) -> None:
    prune(running.session)


def _tenants(engine: Engine) -> list[str]:
    with engine.connect() as connection:
        return sorted(connection.scalars(select(GanttPlanRow.tenant_id).distinct()))


def job_kinds() -> list[JobKind]:
    return [JobKind(PRUNE, _run)]


def schedules() -> list[Schedule]:
    return [Schedule(PRUNE, PRUNE, "P1D", tenants=_tenants)]
