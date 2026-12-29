"""What a leave type counts against (M10 spec §5.2): one of Leave's allowances (the vacation's, or another), a new one
of its own, or none.

A change counts from this leave year on: the leave booked for the type since its first day counts against the new
allowance at once and no longer against the old one, also what has been taken. The years before stay as they were, with
what they carried over: the allowances keep the day (`Quota.counted_days`), so leave of then that is entered, changed or
counted again later counts by it too.

An allowance needs a type, so one that loses its last is deleted, with its defaults, people's own allowances and
adjustments, and only when the caller says so (`delete_unused`); the vacation allowance always keeps one.
`count_against` answers what a change did, so a dry run of the same write says it beforehand, and a caller who sends
that answer's `expect` with the change gets it only while it still does the same."""

import hashlib
import json
import uuid
from collections.abc import Iterable, Mapping
from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Final, cast

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic_core import PydanticCustomError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from open_scheduler.engine import ACTIVE_STATUSES
from open_scheduler.engine.localtime import local_date, zone
from open_scheduler.engine.quotas import QuotaPeriod, period_of
from open_scheduler.errors import SchedulerError
from open_scheduler.hooks import Write
from open_scheduler.plugins import queue
from open_scheduler.schemas import (
    BookingTypeOut,
    BookingTypePatch,
    CarryOverIn,
    Number,
    ProRateIn,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key
from open_scheduler.storage.models import Booking, Quota, QuotaAllowance, QuotaGrant, QuotaUsage, Workspace

from ..directory import lock_directory
from ..models import LeaveAllowanceRow
from .allowances import (
    LEAVE,
    NEW_ALLOWANCE,
    NotALeaveQuota,
    drop_quota,
    leave_quotas,
    lock_quotas,
    seed_defaults,
)
from .presets import fold

__all__ = [
    "QUOTA_ID",
    "AllowanceNameTaken",
    "AllowanceUnused",
    "Amount",
    "ChangedMeanwhile",
    "CountsAgainst",
    "CountsAgainstOut",
    "LastCountedType",
    "LeaveYearCarried",
    "count_against",
    "follow_type_name",
    "keep_allowance_names",
    "set_leave_year",
    "tells_private",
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


class AllowanceNameTaken(SchedulerError):
    """Two allowances with one name couldn't be told apart anywhere."""

    status = 409
    default_code = "products.leave_allowance_name_taken"


class ChangedMeanwhile(SchedulerError):
    """The change does something else by now than the caller was told and confirmed."""

    status = 409
    default_code = "products.leave_counts_changed"


class LeaveYearCarried(SchedulerError):
    """Days were carried over into the leave year as it is, so its first month can't change."""

    status = 409
    default_code = "products.leave_year_carried"


# --- what is asked and answered ---------------------------------------------------------------------------------------


class OwnAllowanceIn(BaseModel):
    """A new allowance: `amount` days a year for full-time work, which every location starts with, and what carries
    over (null: nothing). The rest is as for the vacation allowance: the leave year, and how it's pro-rated. `name`:
    null for the leave type's, which it then follows."""

    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, Field(min_length=1, max_length=200)] | None = None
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
    by hand (`personal`), how many adjustments by hand go with it, and how much (in its `unit`) people carried over
    into the current leave year."""

    name: str
    unit: str
    personal: int
    adjustments: int
    carried: Number


class CountsAgainstOut(BaseModel):
    """What the change does to leave that is booked, and to the allowances. `expect` stands for all of it: sent with the
    same change, that is only made while it still does the same."""

    joins: CountedOut | None
    leaves: list[CountedOut]
    over: list[OverOut]
    deletes: list[DeletedOut]
    expect: str


def _expected(found: CountsAgainstOut, left: Iterable[uuid.UUID]) -> str:
    """What `expect` compares: the allowances that the type `left`, the numbers, the dates and the people. Not the
    names, since one may change between the question and the answer, the type's own in the same save."""
    told = {**found.model_dump(mode="json", exclude={"expect"}), "left": [str(id) for id in left]}
    return hashlib.sha256(json.dumps(_nameless(told), sort_keys=True).encode()).hexdigest()


def _nameless(value: Any) -> Any:
    """Without the names, and each list in an order that says nothing."""
    if isinstance(value, dict):
        return {key: _nameless(item) for key, item in cast(dict[str, Any], value).items() if key != "name"}
    if isinstance(value, list):
        return sorted((_nameless(item) for item in cast(list[Any], value)), key=lambda item: json.dumps(item))
    return value


# --- the change -------------------------------------------------------------------------------------------------------


def count_against(
    session: SchedulerSession,
    workspace_id: uuid.UUID,
    leave_type: BookingTypeOut,
    target: CountsAgainst,
    *,
    delete_unused: bool = False,
    expect: str | None = None,
    dry_run: bool = False,
) -> CountsAgainstOut:
    """Make the type count against `target` alone. With `dry_run` everything is rolled back, and an allowance that
    would be deleted is only named. `expect`: a dry run's, whose answer was confirmed, deletions included; a change
    that does anything else by now is refused."""
    confirmed = delete_unused or dry_run or expect is not None
    with session.write(dry_run=dry_run) as s:
        found = _count_against(session, s, workspace_id, leave_type, target, delete_unused=confirmed, dry_run=dry_run)
        if expect is not None and not dry_run and found.expect != expect:
            raise ChangedMeanwhile("the change does something else by now than expected")
        return found


def _count_against(
    session: SchedulerSession,
    s: Session,
    workspace_id: uuid.UUID,
    leave_type: BookingTypeOut,
    target: CountsAgainst,
    *,
    delete_unused: bool,
    dry_run: bool,
) -> CountsAgainstOut:
    _hold(session, s, workspace_id)
    quotas = _allowances(session, workspace_id)
    chosen = next((q for q in quotas if q.id == target.quota_id), None)
    if target.quota_id is not None and chosen is None:
        raise NotALeaveQuota("no leave quota has this id")
    today = local_date(session.now(), zone(session.workspaces.get(workspace_id).time_zone))
    found = CountsAgainstOut(joins=None, leaves=[], over=[], deletes=[], expect="")
    left = [quota for quota in quotas if quota is not chosen and leave_type.id in quota.booking_type_ids]
    for quota in left:
        _take_out(session, s, quota, leave_type, today, found, delete_unused=delete_unused)
    joins = chosen is not None and leave_type.id not in chosen.booking_type_ids
    if target.own is not None:
        chosen = _own(session, s, workspace_id, leave_type, target.own, quotas, today, keep=not dry_run)
    elif chosen is not None and joins:
        ids = [*chosen.booking_type_ids, leave_type.id]
        since = _since(chosen, today)
        session.quotas.update(chosen.id, QuotaPatch(booking_type_ids=ids), counts_from=since)
    if chosen is not None and (joins or target.own is not None):
        booked = _booked(s, chosen, leave_type.id, _since(chosen, today))
        found.joins = _counted(chosen, today, booked)
        found.over = _over(session, chosen, today, booked)
    found.expect = _expected(found, (quota.id for quota in left))
    return found


def tells_private(
    session: SchedulerSession, workspace_id: uuid.UUID, leave_type: BookingTypeOut, target: CountsAgainst
) -> bool:
    """Whether what a change does says something about private leave: the type is private, or an allowance it joins or
    leaves has numbers that do, in this leave year or a later one. Holds what the allowances count, as the change does,
    so the answer stays true until the write ends."""
    if leave_type.privacy == "private":
        return True
    with session.write() as s:
        _hold(session, s, workspace_id)
        quotas = _allowances(session, workspace_id)
        concerned = [q.id for q in quotas if q.id == target.quota_id or leave_type.id in q.booking_type_ids]
        return any(session.quotas.tells_private(id, later=True) for id in concerned)


def _hold(session: SchedulerSession, s: Session, workspace_id: uuid.UUID) -> None:
    """What is read of the allowances from here on stays true until the write ends."""
    lock_directory(s)
    session.quotas.hold_counting(workspace_id)


def _allowances(session: SchedulerSession, workspace_id: uuid.UUID) -> list[QuotaOut]:
    """Leave's allowances, oldest first; the vacation's also when Advanced made it something a location's default
    doesn't apply to. Not a quota in its place that isn't per person: one per group asks the host for people's groups
    whenever it counts, which a change here may not wait for while it holds what the allowances count."""
    found = leave_quotas(session)
    vacation = session.quotas.list(workspace_id, external_id=QUOTA_ID, limit=1).items
    return [*(q for q in vacation if q.per == "resource" and q.id not in {f.id for f in found}), *found]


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
    found.deletes.append(_deleted(s, quota, _since(quota, today)))
    session.quotas.delete(quota.id)
    drop_quota(s, quota.id)


def _own(
    session: SchedulerSession,
    s: Session,
    workspace_id: uuid.UUID,
    leave_type: BookingTypeOut,
    own: OwnAllowanceIn,
    quotas: list[QuotaOut],
    today: date,
    *,
    keep: bool,
) -> QuotaOut:
    """A new allowance named after the type, in the leave year and with the pro-rating of the vacation's. Everybody's
    own row follows in a job, when it's to `keep`: until then the quota's allowance gives the same balances, and nobody
    who asks for leave waits for a large organization's rows."""
    name = own.name or leave_type.name
    if _taken(s, workspace_id, name):
        raise AllowanceNameTaken("another allowance has this name", params={"name": name})
    like = next((q for q in quotas if q.external_id == QUOTA_ID), quotas[0] if quotas else None)
    month = like.year_start_month if like else 1
    made = session.quotas.create(
        QuotaIn(
            workspace_id=workspace_id,
            name=name,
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
    if keep:
        seed_defaults(session, made.id, own.amount)
        queue(s, NEW_ALLOWANCE, {"quota_id": str(made.id)})
    return made


def _taken(s: Session, workspace_id: uuid.UUID, name: str, own: uuid.UUID | None = None) -> bool:
    """Whether an allowance other than `own` has the name, ignoring case and spaces."""
    names = s.execute(select(Quota.id, Quota.name).where(Quota.workspace_id == workspace_id))
    return any(fold(other) == fold(name) and id != own for id, other in names)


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
    return sorted(named, key=lambda o: (name_key(o.name), str(o.person_id), o.since or date.min))


BATCH: Final = 100


def _batches(names: list[str]) -> Iterable[list[str]]:
    return (names[start : start + BATCH] for start in range(0, len(names), BATCH))


def _deleted(s: Session, quota: QuotaOut, since: date | None) -> DeletedOut:
    by_plugin = select(LeaveAllowanceRow.allowance_id).where(
        LeaveAllowanceRow.quota_id == quota.id, LeaveAllowanceRow.source == "location"
    )
    personal = select(func.count(QuotaAllowance.subject.distinct())).where(
        QuotaAllowance.quota_id == quota.id, QuotaAllowance.id.not_in(by_plugin)
    )
    adjustments = select(func.count(QuotaGrant.id)).where(
        QuotaGrant.quota_id == quota.id, QuotaGrant.carried_from.is_(None)
    )
    carried = select(QuotaGrant.amount).where(QuotaGrant.quota_id == quota.id, QuotaGrant.carried_from.is_not(None))
    if since is not None:
        carried = carried.where(QuotaGrant.valid_from >= since)
    return DeletedOut(
        name=quota.name,
        unit=quota.unit,
        personal=s.scalar(personal) or 0,
        adjustments=s.scalar(adjustments) or 0,
        carried=sum(s.scalars(carried), Decimal(0)),
    )


# --- one leave year, and a type's name --------------------------------------------------------------------------------


def set_leave_year(
    session: SchedulerSession, workspace_id: uuid.UUID, month: int, part_time_days: int | None
) -> list[QuotaOut]:
    """Every allowance's first month of the leave year and, where given and it's pro-rated, the days a week full-time
    work is; the allowances that changed. All of them or none: days carried over keep a leave year where it is, which is
    looked at before anything is written."""
    with session.write() as s:
        lock_directory(s)
        yearly = [q for q in _allowances(session, workspace_id) if q.period == "year"]
        lock_quotas(s, [q.id for q in yearly])
        moved = {q.id: q for q in yearly if q.year_start_month != month}
        carried = select(QuotaGrant.quota_id).where(
            QuotaGrant.quota_id.in_(moved), QuotaGrant.carried_from.is_not(None)
        )
        kept = set(s.scalars(carried.distinct()))
        if kept:
            name = next(q.name for id, q in moved.items() if id in kept)
            raise LeaveYearCarried("days were carried over into the leave year as it is", params={"name": name})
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
    """An allowance of the type's own that has its name keeps it when the type is renamed; not when another allowance
    was given that name since (`keep_allowance_names` refuses the rename else)."""
    if not isinstance(name, str):
        return
    for quota in leave_quotas(session):
        if quota.booking_type_ids == [type_id] and quota.name == before and quota.external_id != QUOTA_ID:
            with session.write() as s:
                if not _taken(s, quota.workspace_id, name, quota.id):
                    session.quotas.update(quota.id, QuotaPatch(name=name))


def keep_allowance_names(action: str, write: Write, read: Session) -> None:
    """The guard: a leave type isn't given a name that its own allowance, which is renamed with it, couldn't have,
    because another allowance has it."""
    record, body = write.record, write.body
    if action != "booking_type.write" or write.op != "update" or not isinstance(record, BookingTypeOut):
        return
    if not isinstance(body, BookingTypePatch) or body.name is None or body.name == record.name:
        return
    if record.kind != "leave" or not _is_leave(read, record.workspace_id):
        return
    named = select(Quota).where(Quota.workspace_id == record.workspace_id, Quota.name == record.name)
    for quota in list(read.scalars(named.where(Quota.per == "resource"))):
        its_own = quota.booking_type_ids == [str(record.id)] and quota.external_id != QUOTA_ID
        if its_own and _taken(read, record.workspace_id, body.name, quota.id):
            raise AllowanceNameTaken("another allowance has this name", params={"name": body.name})


def _is_leave(read: Session, workspace_id: uuid.UUID) -> bool:
    return read.scalars(select(Workspace.product).where(Workspace.id == workspace_id)).first() == LEAVE
