"""Leave's allowances (M10 spec §5.2, decision 13): a default per location and leave quota, which the plugin writes into
each person's own allowance (`QuotaAllowance` rows, subject the person's id). A person's first row starts in this leave
year; a changed default or a move to another location applies from the next one, so a balance never changes under
someone mid-year (HR grants the difference by hand when they want it now). A personal allowance always wins.

The decision is `plan_rows`, without a session; the rest reads and writes as the plugin, after a route's own check or
in the plugin's handler and jobs, and locks the directory row first, so two runs take turns.

Writing an allowance locks its quota, and booking writes lock quotas before resources: `sync_allowances` takes every
quota it may write first, in id order, and a write that changes a person's row before it brings their allowances in
step calls `hold_allowances` first, before that row, or it would deadlock with a leave request on the person."""

import uuid
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Final, Literal

from pydantic import BaseModel
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from open_scheduler.errors import SchedulerError
from open_scheduler.schemas import (
    Number,
    QuotaAllowanceIn,
    QuotaAllowancePatch,
    QuotaOut,
    ResourceOut,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Quota, QuotaAllowance

from ..directory import lock_directory
from ..models import FormerRow, LeaveAllowanceRow, LeaveDefaultRow, LocationRow
from ..sync import as_uuid, people, today_at

__all__ = [
    "NEW_ALLOWANCE",
    "AllowanceRow",
    "Create",
    "Delete",
    "LeaveNotActive",
    "PersonAllowanceOut",
    "Update",
    "clear_personal",
    "copy_defaults",
    "drop_location",
    "drop_quota",
    "hold_allowances",
    "leave_quotas",
    "leave_workspace_id",
    "lock_quotas",
    "next_period_start",
    "period_start",
    "person_allowances",
    "plan_rows",
    "seed_defaults",
    "set_default",
    "set_personal",
    "sync_allowances",
]

LEAVE: Final = "products.leave"
NEW_ALLOWANCE: Final = "products.leave_new_allowance"
"""The job that gives everybody their row of a new allowance (`background.py`)."""
Source = Literal["location", "personal"]


class LeaveNotActive(SchedulerError):
    """The organization has no Leave product."""

    status = 409
    default_code = "products.leave_not_active"


# --- the leave year ---------------------------------------------------------------------------------------------------


def period_start(day: date, year_start_month: int) -> date:
    """The first day of the leave year that contains `day`."""
    year = day.year if day.month >= year_start_month else day.year - 1
    return date(year, year_start_month, 1)


def next_period_start(day: date, year_start_month: int) -> date:
    """The first day of the leave year after the one that contains `day`."""
    start = period_start(day, year_start_month)
    return date(start.year + 1, year_start_month, 1)


# --- the decision -----------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class AllowanceRow:
    """A person's allowance row: `location` when the plugin wrote it from a default, else `personal` (by hand, through
    Leave or the core API)."""

    id: uuid.UUID
    valid_from: date
    amount: Decimal
    source: Source


@dataclass(frozen=True)
class Create:
    valid_from: date
    amount: Decimal


@dataclass(frozen=True)
class Update:
    id: uuid.UUID
    amount: Decimal


@dataclass(frozen=True)
class Delete:
    id: uuid.UUID


def plan_rows(
    rows: Sequence[AllowanceRow], target: Decimal, this: date, following: date
) -> list[Create | Update | Delete]:
    """What brings a person's rows to `target`, their location's default: a first row at `this` (their first leave
    year); else, when the latest row is the plugin's and differs, the row at `following` (the next leave year),
    changed, made, or removed when the row before it is the plugin's and already says `target`. A personal latest row
    is left alone."""
    if not rows:
        return [Create(this, target)]
    ordered = sorted(rows, key=lambda r: r.valid_from)
    latest = ordered[-1]
    if latest.source == "personal" or latest.amount == target:
        return []
    if latest.valid_from < following:
        return [Create(following, target)]
    before = ordered[-2] if len(ordered) > 1 else None
    if before is not None and before.source == "location" and before.amount == target:
        return [Delete(latest.id)]
    return [Update(latest.id, target)]


# --- reading ----------------------------------------------------------------------------------------------------------


def leave_workspace_id(session: SchedulerSession) -> uuid.UUID:
    found = session.products.workspace_ids().get(LEAVE)
    if found is None:
        raise LeaveNotActive("the organization has no Leave product")
    return found


def leave_quotas(session: SchedulerSession) -> list[QuotaOut]:
    """The Leave workspace's quotas per person, counting only leave types: those a location's default applies to."""
    found = session.products.workspace_ids().get(LEAVE)
    if found is None:
        return []
    kinds = {t.id for t in session.booking_types.list(found, limit=100).items if t.kind == "leave"}
    return [
        q
        for q in session.quotas.list(workspace_id=found, limit=100).items
        if q.per == "resource" and not q.prototype and q.booking_type_ids and set(q.booking_type_ids) <= kinds
    ]


def _defaults(s: Session) -> dict[tuple[uuid.UUID, uuid.UUID], Decimal]:
    return {(r.quota_id, r.location_id): r.amount for r in s.scalars(select(LeaveDefaultRow))}


Rows = dict[tuple[uuid.UUID, str], list[AllowanceRow]]


def _all_rows(s: Session, quota_ids: Collection[uuid.UUID], person_ids: Collection[uuid.UUID] | None) -> Rows:
    """The allowance rows of the quotas, by quota and subject (None: every subject), oldest first, in two queries:
    the plugin's `location` rows as such, any other (by hand, through Leave or the core API) `personal`."""
    query = select(QuotaAllowance).where(QuotaAllowance.quota_id.in_(list(quota_ids)))
    if person_ids is not None:
        query = query.where(QuotaAllowance.subject.in_([str(p) for p in person_ids]))
    found = list(s.scalars(query.order_by(QuotaAllowance.valid_from)))
    marked = select(LeaveAllowanceRow.allowance_id).where(
        LeaveAllowanceRow.allowance_id.in_([r.id for r in found]), LeaveAllowanceRow.source == "location"
    )
    located = set(s.scalars(marked)) if found else set[uuid.UUID]()
    rows: Rows = {}
    for r in found:
        source: Source = "location" if r.id in located else "personal"
        rows.setdefault((r.quota_id, r.subject), []).append(AllowanceRow(r.id, r.valid_from, r.amount, source))
    return rows


def _rows(s: Session, quota_id: uuid.UUID, person_id: uuid.UUID) -> list[AllowanceRow]:
    return _all_rows(s, [quota_id], [person_id]).get((quota_id, str(person_id)), [])


def _joined(person: ResourceOut) -> date | None:
    value = person.fields.get("joined")
    try:
        return date.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


# --- writing ----------------------------------------------------------------------------------------------------------


def _create(
    session: SchedulerSession, s: Session, quota_id: uuid.UUID, rows: Sequence[tuple[uuid.UUID, Create]], source: Source
) -> None:
    """The rows, each a person's, and the plugin's notes of them."""
    made = session.quota_allowances.create_many(
        quota_id,
        [QuotaAllowanceIn(subject=str(person), amount=row.amount, valid_from=row.valid_from) for person, row in rows],
    )
    s.add_all(
        LeaveAllowanceRow(quota_id=quota_id, resource_id=person, allowance_id=allowance.id, source=source)
        for (person, _), allowance in zip(rows, made, strict=True)
    )


def _mark(s: Session, quota_id: uuid.UUID, person_id: uuid.UUID, allowance_id: uuid.UUID, source: Source) -> None:
    row = s.scalars(select(LeaveAllowanceRow).where(LeaveAllowanceRow.allowance_id == allowance_id)).first()
    if row is None:
        s.add(LeaveAllowanceRow(quota_id=quota_id, resource_id=person_id, allowance_id=allowance_id, source=source))
    else:
        row.source = source


def _delete(session: SchedulerSession, s: Session, allowance_id: uuid.UUID) -> None:
    session.quota_allowances.delete(allowance_id)
    s.execute(delete(LeaveAllowanceRow).where(LeaveAllowanceRow.allowance_id == allowance_id))


def sync_allowances(
    session: SchedulerSession,
    person_ids: Iterable[uuid.UUID] | None = None,
    quota_ids: Iterable[uuid.UUID] | None = None,
) -> int:
    """Bring the people's allowances (None: everyone's) in step with their locations' defaults, for the leave quotas
    (None: all); the rows written. A location without a default leaves its people to the quota's own allowance."""
    with session.write() as s:
        directory = lock_directory(s)
        if directory is None:
            return 0
        quotas = leave_quotas(session)
        if quota_ids is not None:
            wanted = set(quota_ids)
            quotas = [q for q in quotas if q.id in wanted]
        if not quotas:
            return 0
        defaults = _defaults(s)
        # booking writes lock quotas, then resources: every quota this may write, now, before any of them
        lock_quotas(s, {q.id for q in quotas} & {quota for quota, _ in defaults})
        if person_ids is None:
            found = people(session, directory.person_type_id)
        else:
            found = list(session.resources.get_many(set(person_ids)).values())
        formers = set(s.scalars(select(FormerRow.resource_id)))
        chosen = [p for p in found if p.resource_type_id == directory.person_type_id and p.id not in formers]
        rows_of = _all_rows(s, [q.id for q in quotas], None if person_ids is None else [p.id for p in chosen])
        todays: dict[uuid.UUID | None, date] = {}
        made: dict[uuid.UUID, list[tuple[uuid.UUID, Create]]] = {}  # by quota: written together
        written = 0
        for person in chosen:
            location = as_uuid(person.fields.get("location"))
            if location not in todays:
                todays[location] = today_at(session, location)
            today = todays[location]
            for quota in quotas:
                target = defaults.get((quota.id, location)) if location is not None else None
                if target is None:
                    continue
                month = quota.year_start_month
                first = period_start(max(today, _joined(person) or today), month)
                rows = rows_of.get((quota.id, str(person.id)), [])
                for change in plan_rows(rows, target, first, next_period_start(today, month)):
                    if isinstance(change, Create):
                        made.setdefault(quota.id, []).append((person.id, change))
                    elif isinstance(change, Update):
                        session.quota_allowances.update(change.id, QuotaAllowancePatch(amount=change.amount))
                    else:
                        _delete(session, s, change.id)
                    written += 1
        for quota_id, some in made.items():
            _create(session, s, quota_id, some, "location")
        return written


def hold_allowances(session: SchedulerSession) -> None:
    """Lock now, in id order, every quota `sync_allowances` may write an allowance of later in this write: Leave's
    quotas with a location's default. A write that changes a person's row and then brings their allowances in step
    (People's edit, the import, the plugin's handler) calls it before that row, so it takes the quotas before the
    resources, as booking writes do (the directory row first, then the trees, the plan's row, the quotas, the
    resources). Without Leave or People it does nothing."""
    leave = session.products.workspace_ids().get(LEAVE)
    if leave is None:
        return
    with session.write() as s:
        if lock_directory(s) is None:
            return
        defaulted = select(LeaveDefaultRow.quota_id)
        lock_quotas(s, set(s.scalars(select(Quota.id).where(Quota.workspace_id == leave, Quota.id.in_(defaulted)))))


def lock_quotas(s: Session, quotas: Collection[uuid.UUID]) -> None:
    """Hold the quotas (PostgreSQL: `FOR UPDATE`, in id order; SQLite's write lock holds them already), as the core's
    allowance writes and booking writes lock them."""
    if quotas:
        s.execute(select(Quota.id).where(Quota.id.in_(sorted(quotas))).order_by(Quota.id).with_for_update()).all()


def _location_ids(s: Session) -> list[uuid.UUID]:
    return list(s.scalars(select(LocationRow.calendar_id).order_by(LocationRow.position)))


def seed_defaults(session: SchedulerSession, quota_id: uuid.UUID, amount: Decimal) -> None:
    """A default of `amount` for every location that has none for the quota."""
    with session.write() as s:
        lock_directory(s)
        have = {r.location_id for r in s.scalars(select(LeaveDefaultRow).where(LeaveDefaultRow.quota_id == quota_id))}
        for location in _location_ids(s):
            if location not in have:
                s.add(LeaveDefaultRow(quota_id=quota_id, location_id=location, amount=amount))


def copy_defaults(s: Session, location_id: uuid.UUID) -> None:
    """A new location's defaults: the first location's (in the directory's write)."""
    first = next(iter(_location_ids(s)), None)
    if first is None or first == location_id:
        return
    for row in list(s.scalars(select(LeaveDefaultRow).where(LeaveDefaultRow.location_id == first))):
        s.add(LeaveDefaultRow(quota_id=row.quota_id, location_id=location_id, amount=row.amount))


def drop_location(s: Session, location_id: uuid.UUID) -> None:
    s.execute(delete(LeaveDefaultRow).where(LeaveDefaultRow.location_id == location_id))


def drop_quota(s: Session, quota_id: uuid.UUID) -> None:
    """A deleted quota's defaults and the plugin's notes of its rows (the core deleted the rows with it)."""
    s.execute(delete(LeaveDefaultRow).where(LeaveDefaultRow.quota_id == quota_id))
    s.execute(delete(LeaveAllowanceRow).where(LeaveAllowanceRow.quota_id == quota_id))


def _quota(session: SchedulerSession, quota_id: uuid.UUID) -> QuotaOut:
    for quota in leave_quotas(session):
        if quota.id == quota_id:
            return quota
    raise NotALeaveQuota("no leave quota has this id")


class NotALeaveQuota(SchedulerError):
    status = 404
    default_code = "products.not_a_leave_quota"


class NotALocation(SchedulerError):
    status = 404
    default_code = "products.not_a_location"


def set_default(session: SchedulerSession, quota_id: uuid.UUID, location_id: uuid.UUID, amount: Decimal) -> None:
    """The location's default for the quota, applied to its people from the next leave year (their first, for those who
    join later). A new allowance's rows are written by a job, which may not have run: they are first, with the default
    they had so far, or this year's days would depend on it."""
    with session.write() as s:
        lock_directory(s)
        _quota(session, quota_id)
        if location_id not in _location_ids(s):
            raise NotALocation("no location has this id")
        sync_allowances(session, quota_ids=[quota_id])
        row = s.scalars(
            select(LeaveDefaultRow).where(
                LeaveDefaultRow.quota_id == quota_id, LeaveDefaultRow.location_id == location_id
            )
        ).first()
        if row is None:
            s.add(LeaveDefaultRow(quota_id=quota_id, location_id=location_id, amount=amount))
        else:
            row.amount = amount
        s.flush()
        sync_allowances(session, quota_ids=[quota_id])


def _today(session: SchedulerSession, person: ResourceOut) -> date:
    return today_at(session, person.fields.get("location"))


def set_personal(
    session: SchedulerSession, person: ResourceOut, quota_id: uuid.UUID, amount: Decimal, valid_from: date | None
) -> None:
    """A personal allowance from the leave year containing `valid_from` (else this one) on: the row the core applies in
    that year becomes it, and the plugin's later rows go, so the location's default doesn't return next year."""
    with session.write() as s:
        lock_directory(s)
        quota = _quota(session, quota_id)
        month = quota.year_start_month
        at = period_start(valid_from or _today(session, person), month)
        after = next_period_start(at, month)
        rows = _rows(s, quota_id, person.id)
        in_year = [r for r in rows if at <= r.valid_from < after]  # the core applies the latest in a leave year
        if not in_year:
            _create(session, s, quota_id, [(person.id, Create(at, amount))], "personal")
        else:
            session.quota_allowances.update(in_year[-1].id, QuotaAllowancePatch(amount=amount))
            _mark(s, quota_id, person.id, in_year[-1].id, "personal")
        for row in rows:
            if row.valid_from >= after and row.source == "location":
                _delete(session, s, row.id)


def clear_personal(session: SchedulerSession, person: ResourceOut, quota_id: uuid.UUID) -> None:
    """Back to the location's default from the next leave year: personal rows from then go (any written by hand,
    through Leave or the core API); this year's stays the person's own."""
    with session.write() as s:
        lock_directory(s)
        quota = _quota(session, quota_id)
        following = next_period_start(_today(session, person), quota.year_start_month)
        kept: list[AllowanceRow] = []
        for row in _rows(s, quota_id, person.id):
            if row.valid_from >= following and row.source == "personal":
                _delete(session, s, row.id)
            else:
                kept.append(row)
        location = as_uuid(person.fields.get("location"))
        target = _defaults(s).get((quota_id, location)) if location is not None else None
        if target is not None and kept and kept[-1].source == "personal":  # this year's stays the person's own
            _create(session, s, quota_id, [(person.id, Create(following, target))], "location")
        s.flush()
        sync_allowances(session, person_ids=[person.id], quota_ids=[quota_id])


# --- a person's view --------------------------------------------------------------------------------------------------


class PersonAllowanceOut(BaseModel):
    """A person's allowance in one leave quota: this leave year's and its source, the next one's when either differs,
    the location's default now, and `difference` (default − current, when the location's default is the source and the
    next year's isn't the person's own): what HR might grant to apply a change now (spec §5.2)."""

    quota_id: uuid.UUID
    quota_name: str
    current: Number | None
    source: Source | None
    next: Number | None
    next_from: date | None
    next_source: Source | None
    default: Number | None
    difference: Number | None


def person_allowances(session: SchedulerSession, person: ResourceOut) -> list[PersonAllowanceOut]:
    """Someone without any row of an allowance yet gets their first in a job, moments after it is made or they are
    added; until then it's shown as that job will write it."""
    with session.read() as s:
        defaults = _defaults(s)
        location = as_uuid(person.fields.get("location"))
        today = _today(session, person)
        former = s.scalar(select(FormerRow.resource_id).where(FormerRow.resource_id == person.id)) is not None
        found: list[PersonAllowanceOut] = []
        for quota in leave_quotas(session):
            month = quota.year_start_month
            following = next_period_start(today, month)
            default = defaults.get((quota.id, location)) if location is not None else None
            rows = _rows(s, quota.id, person.id)
            if not rows and default is not None and not former:
                first = period_start(max(today, _joined(person) or today), month)
                rows = [AllowanceRow(quota.id, first, default, "location")]
            now = [r for r in rows if r.valid_from < following]  # the core applies the latest up to a year's end
            current = now[-1] if now else None
            then = [r for r in rows if r.valid_from < next_period_start(following, month)]
            upcoming = then[-1] if then and then[-1].valid_from >= following else None
            if upcoming and current and (upcoming.amount, upcoming.source) == (current.amount, current.source):
                upcoming = None
            difference = (
                default - current.amount
                if default is not None
                and current is not None
                and current.source == "location"
                and (upcoming is None or upcoming.source != "personal")
                else None
            )
            found.append(
                PersonAllowanceOut(
                    quota_id=quota.id,
                    quota_name=quota.name,
                    current=current.amount if current else None,
                    source=current.source if current else None,
                    next=upcoming.amount if upcoming else None,
                    next_from=upcoming.valid_from if upcoming else None,
                    next_source=upcoming.source if upcoming else None,
                    default=default,
                    difference=difference,
                )
            )
        return found
