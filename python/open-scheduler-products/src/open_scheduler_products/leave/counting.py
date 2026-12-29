"""What a leave type counts against (M10 spec §5.2): one of Leave's allowances (the vacation's, or another), a new one
of its own, or none.

A change counts from this leave year on: the leave booked for the type since its first day counts against the new
allowance at once and no longer against the old one, also what has been taken. The years before stay as they were, with
what they carried over. An allowance needs a type, so one that loses its last is deleted, with its defaults, people's
own allowances and adjustments, and only when the caller says so (`delete_unused`); the vacation allowance always keeps
one. `count_against` answers what a change did, so a dry run of the same write says it beforehand."""

import uuid
from collections.abc import Iterable, Mapping
from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Final

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic_core import PydanticCustomError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from open_scheduler.engine import ACTIVE_STATUSES
from open_scheduler.engine.localtime import local_date, zone
from open_scheduler.engine.quotas import QuotaPeriod, period_of
from open_scheduler.errors import SchedulerError
from open_scheduler.schemas import BookingTypeOut, CarryOverIn, Number, ProRateIn, QuotaIn, QuotaOut, QuotaPatch
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Booking, QuotaAllowance, QuotaGrant, QuotaUsage

from ..directory import lock_directory
from ..models import LeaveAllowanceRow
from .allowances import NotALeaveQuota, drop_quota, leave_quotas, lock_quotas, seed_defaults, sync_allowances

__all__ = [
    "QUOTA_ID",
    "AllowanceUnused",
    "Amount",
    "CountsAgainst",
    "CountsAgainstOut",
    "LastCountedType",
    "count_against",
    "follow_type_name",
    "set_leave_year",
]

QUOTA_ID: Final = "products.leave.vacation_days"
"""The vacation allowance's external id: the one Leave comes with."""

PRO_RATE: Final = ProRateIn(start_field="joined", end_field="left", part_time_days=5)
"""How a new allowance is pro-rated when Leave has none to take it from (the template's way)."""

Amount = Annotated[Decimal, Field(ge=0, le=1000, max_digits=12, decimal_places=4)]


class LastCountedType(SchedulerError):
    status = 409
    default_code = "products.leave_last_counted_type"


class AllowanceUnused(SchedulerError):
    """The change leaves an allowance without a leave type, and doesn't say that it may be deleted."""

    status = 409
    default_code = "products.leave_allowance_unused"


# --- what is asked and answered ---------------------------------------------------------------------------------------


class OwnAllowanceIn(BaseModel):
    """A new allowance: `amount` days a year for full-time work, which every location starts with, and what carries
    over (null: nothing). The rest is as for the vacation allowance: the leave year, and how it's pro-rated."""

    model_config = ConfigDict(extra="forbid")

    amount: Amount
    carry_over: CarryOverIn | None = None


class CountsAgainst(BaseModel):
    """What a leave type counts against: the allowance `quota_id`, a new one of its `own`, or (both null) none."""

    model_config = ConfigDict(extra="forbid")

    quota_id: uuid.UUID | None = None
    own: OwnAllowanceIn | None = None

    @model_validator(mode="after")
    def _one(self) -> "CountsAgainst":
        if self.quota_id is not None and self.own is not None:
            raise PydanticCustomError("value.invalid", "either quota_id or own", {"reason": "one_of"})
        return self


class CountedOut(BaseModel):
    """What a change counts, or no longer counts, against an allowance: `amount` (in its `unit`) of the leave booked
    from `since` on, of so many `people`."""

    name: str
    unit: str
    since: date | None
    amount: Number
    people: int


class OverOut(BaseModel):
    """A person who then has `amount` more booked than they have, in the leave year from `since` to `until`."""

    person_id: uuid.UUID
    name: str
    since: date | None
    until: date | None
    amount: Number


class DeletedOut(BaseModel):
    """An allowance that is deleted, as no type counts against it any more: how many people have one of their own set
    by hand (`personal`), and how many adjustments by hand go with it."""

    name: str
    personal: int
    adjustments: int


class CountsAgainstOut(BaseModel):
    """What the change does to leave that is booked, and to the allowances."""

    joins: CountedOut | None
    leaves: list[CountedOut]
    over: list[OverOut]
    deletes: list[DeletedOut]


# --- the change -------------------------------------------------------------------------------------------------------


def count_against(
    session: SchedulerSession,
    workspace_id: uuid.UUID,
    leave_type: BookingTypeOut,
    target: CountsAgainst,
    *,
    delete_unused: bool = False,
    dry_run: bool = False,
) -> CountsAgainstOut:
    """Make the type count against `target` alone. With `dry_run` everything is rolled back, and an allowance that
    would be deleted is only named."""
    with session.write(dry_run=dry_run) as s:
        lock_directory(s)
        quotas = _allowances(session, workspace_id)
        chosen = next((q for q in quotas if q.id == target.quota_id), None)
        if target.quota_id is not None and chosen is None:
            raise NotALeaveQuota("no leave quota has this id")
        today = local_date(session.now(), zone(session.workspaces.get(workspace_id).time_zone))
        found = CountsAgainstOut(joins=None, leaves=[], over=[], deletes=[])
        for quota in quotas:
            if quota is not chosen and leave_type.id in quota.booking_type_ids:
                _take_out(session, s, quota, leave_type, today, found, delete_unused=delete_unused or dry_run)
        if target.own is not None:
            chosen = _own(session, workspace_id, leave_type, target.own, quotas, today, rows=not dry_run)
        elif chosen is None or leave_type.id in chosen.booking_type_ids:
            return found
        else:
            ids = [*chosen.booking_type_ids, leave_type.id]
            since = _since(chosen, today)
            session.quotas.update(chosen.id, QuotaPatch(booking_type_ids=ids), counts_from=since)
        booked = _booked(s, chosen, leave_type.id, _since(chosen, today))
        found.joins = _counted(chosen, today, booked)
        found.over = _over(session, chosen, today, booked)
        return found


def _allowances(session: SchedulerSession, workspace_id: uuid.UUID) -> list[QuotaOut]:
    """Leave's allowances, oldest first; the vacation's also when Advanced made it something a location's default
    doesn't apply to."""
    found = leave_quotas(session)
    vacation = session.quotas.list(workspace_id, external_id=QUOTA_ID, limit=1).items
    return [*(q for q in vacation if q.id not in {f.id for f in found}), *found]


def _take_out(
    session: SchedulerSession,
    s: Session,
    quota: QuotaOut,
    leave_type: BookingTypeOut,
    today: date,
    found: CountsAgainstOut,
    *,
    delete_unused: bool,
) -> None:
    """The type no longer counts against the quota, which is deleted when that was its last one."""
    left = [i for i in quota.booking_type_ids if i != leave_type.id]
    if left:
        since = _since(quota, today)
        counted = _counted(quota, today, _booked(s, quota, leave_type.id, since))
        if counted is not None:
            found.leaves.append(counted)
        session.quotas.update(quota.id, QuotaPatch(booking_type_ids=left), counts_from=since)
        return
    if quota.external_id == QUOTA_ID:
        raise LastCountedType("the vacation allowance needs at least one type that counts against it")
    if not delete_unused:
        raise AllowanceUnused("no type would count against the allowance any more", params={"name": quota.name})
    found.deletes.append(_deleted(s, quota))
    session.quotas.delete(quota.id)
    drop_quota(s, quota.id)


def _own(
    session: SchedulerSession,
    workspace_id: uuid.UUID,
    leave_type: BookingTypeOut,
    own: OwnAllowanceIn,
    quotas: list[QuotaOut],
    today: date,
    *,
    rows: bool,
) -> QuotaOut:
    """A new allowance named after the type, in the leave year and with the pro-rating of the vacation's. Without
    `rows` nobody's own row is written: the quota's allowance gives the same balances, and a dry run needs no more."""
    like = next((q for q in quotas if q.external_id == QUOTA_ID), quotas[0] if quotas else None)
    month = like.year_start_month if like else 1
    made = session.quotas.create(
        QuotaIn(
            workspace_id=workspace_id,
            name=leave_type.name,
            booking_type_ids=[leave_type.id],
            unit="days",
            per="resource",
            period="year",
            year_start_month=month,
            allowance=own.amount,
            on_exceed=like.on_exceed if like else "reject",
            carry_over=own.carry_over,
            pro_rate=like.pro_rate if like else PRO_RATE,
            balances=like.balances if like else "own",
        ),
        counts_from=_year(today, month)[0],
    )
    if rows:
        seed_defaults(session, made.id, own.amount)
        sync_allowances(session, quota_ids=[made.id])
    return made


# --- what a change does -----------------------------------------------------------------------------------------------


def _year(day: date, month: int) -> tuple[date, date]:
    found = period_of(day, QuotaPeriod.YEAR, month)
    assert found is not None  # only `none` has no period
    return found


def _since(quota: QuotaOut, today: date) -> date | None:
    """The first day of the allowance's current period (None: it has one period for all time)."""
    period = period_of(today, QuotaPeriod(quota.period), quota.year_start_month)
    return None if period is None else period[0]


Booked = Mapping[str, Mapping[date, Decimal]]


def _booked(s: Session, quota: QuotaOut, type_id: uuid.UUID, since: date | None) -> Booked:
    """What the type's requested and approved leave uses of the quota from `since` on, per person and date."""
    query = (
        select(QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount)
        .join(Booking, Booking.id == QuotaUsage.booking_id)
        .where(
            QuotaUsage.quota_id == quota.id,
            Booking.booking_type_id == type_id,
            Booking.status.in_([status.value for status in ACTIVE_STATUSES]),
        )
    )
    if since is not None:
        query = query.where(QuotaUsage.date >= since)
    found: dict[str, dict[date, Decimal]] = {}
    for subject, day, amount in s.execute(query):
        days = found.setdefault(subject, {})
        days[day] = days.get(day, Decimal(0)) + amount
    return found


def _counted(quota: QuotaOut, today: date, booked: Booked) -> CountedOut | None:
    amount = sum((amount for days in booked.values() for amount in days.values()), Decimal(0))
    if not amount:
        return None
    return CountedOut(
        name=quota.name, unit=quota.unit, since=_since(quota, today), amount=amount, people=len(booked)
    )  # fmt: skip


def _over(session: SchedulerSession, quota: QuotaOut, today: date, booked: Booked) -> list[OverOut]:
    """Who has more booked than they have, in each leave year their leave of the type falls in."""
    subjects: dict[date, set[str]] = {}  # per period, by its last day, when no carried-over days are left to hide it
    for subject, days in booked.items():
        for day in days:
            period = period_of(day, QuotaPeriod(quota.period), quota.year_start_month)
            subjects.setdefault(today if period is None else period[1], set()).add(subject)
    over = [
        (uuid.UUID(balance.subject), balance)
        for day, chosen in subjects.items()
        for some in _batches(sorted(chosen))
        for balance in session.quotas.balances(quota.id, day=day, subjects=some, limit=BATCH).items
        if balance.remaining < 0
    ]
    people = session.resources.get_many({person for person, _ in over})
    named = [
        OverOut(
            person_id=person,
            name=people[person].name,
            since=balance.period_start,
            until=balance.period_end,
            amount=-balance.remaining,
        )
        for person, balance in over
        if person in people
    ]
    return sorted(named, key=lambda o: (o.name, str(o.person_id), o.since or date.min))


BATCH: Final = 100


def _batches(names: list[str]) -> Iterable[list[str]]:
    return (names[start : start + BATCH] for start in range(0, len(names), BATCH))


def _deleted(s: Session, quota: QuotaOut) -> DeletedOut:
    by_plugin = select(LeaveAllowanceRow.allowance_id).where(
        LeaveAllowanceRow.quota_id == quota.id, LeaveAllowanceRow.source == "location"
    )
    personal = select(func.count(QuotaAllowance.subject.distinct())).where(
        QuotaAllowance.quota_id == quota.id, QuotaAllowance.id.not_in(by_plugin)
    )
    adjustments = select(func.count(QuotaGrant.id)).where(
        QuotaGrant.quota_id == quota.id, QuotaGrant.carried_from.is_(None)
    )
    return DeletedOut(name=quota.name, personal=s.scalar(personal) or 0, adjustments=s.scalar(adjustments) or 0)


# --- one leave year, and a type's name --------------------------------------------------------------------------------


def set_leave_year(
    session: SchedulerSession, workspace_id: uuid.UUID, month: int, part_time_days: int | None
) -> list[QuotaOut]:
    """Every allowance's first month of the leave year and, where given and it's pro-rated, the days a week full-time
    work is; the allowances that changed. All of them or none: days carried over keep a leave year where it is."""
    with session.write() as s:
        lock_directory(s)
        yearly = [q for q in _allowances(session, workspace_id) if q.period == "year"]
        lock_quotas(s, [q.id for q in yearly])
        changed: list[QuotaOut] = []
        for quota in yearly:
            patch: dict[str, Any] = {}
            if quota.year_start_month != month:
                patch["year_start_month"] = month
            if part_time_days and quota.pro_rate and quota.pro_rate.part_time_days != part_time_days:
                patch["pro_rate"] = quota.pro_rate.model_copy(update={"part_time_days": part_time_days})
            if patch:
                changed.append(session.quotas.update(quota.id, QuotaPatch(**patch)))
        return changed


def follow_type_name(session: SchedulerSession, type_id: uuid.UUID, before: object, name: object) -> None:
    """An allowance of the type's own that has its name keeps it when the type is renamed."""
    if not isinstance(name, str):
        return
    for quota in leave_quotas(session):
        if quota.booking_type_ids == [type_id] and quota.name == before and quota.external_id != QUOTA_ID:
            session.quotas.update(quota.id, QuotaPatch(name=name))
