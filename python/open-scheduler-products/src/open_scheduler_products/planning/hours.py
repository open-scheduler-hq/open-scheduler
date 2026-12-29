"""Planned hours (M10 spec §7.2): per project and week or month of the plan, the hours its allocations take, for the
Projects list, a project's page and the reports.

They're counted as a project's budget counts them (an hour quota weighed by share, M8 spec §4.4): the working hours of
each resource's calendar, where public holidays count nothing, times the allocation's amount over the resource's
capacity. Time on leave isn't taken off, as the budget doesn't take it off. A project with a budget in hours reads its
budget's stored usage, so a project's figures add up to the budget's `used`; one without is counted the same way by
the core's own function (`engine.usage.booking_usage`), as is the split per person or open role."""

import uuid
from bisect import bisect_right
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Final, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import selectinload

from open_scheduler.engine import ACTIVE_STATUSES, Allocation, Blocks, BookingSpec, BookingStatus, OnConflict
from open_scheduler.engine.fields import Issue
from open_scheduler.engine.localtime import at, local_date
from open_scheduler.engine.quotas import QuotaPer, QuotaPeriod, QuotaSpec, QuotaUnit
from open_scheduler.engine.usage import booking_usage
from open_scheduler.engine.utilization import UtilizationStep, utilization_buckets
from open_scheduler.errors import ValidationFailed
from open_scheduler.plugins import Session
from open_scheduler.schemas import Number
from open_scheduler.service import SchedulerSession
from open_scheduler.service.quota_usage import resource_calendars
from open_scheduler.storage import name_key
from open_scheduler.storage.models import Booking, BookingType, QuotaUsage, Resource
from open_scheduler.storage.tenant import OSSession

from .access import PROJECT_KIND, plan_context
from .projects import NotAProject, budget_quota

__all__ = [
    "MAX_DAYS",
    "HoursBucketOut",
    "HoursOut",
    "ProjectHoursOut",
    "ResourceHoursOut",
    "Step",
    "hours_routes",
    "planned_hours",
]

MAX_DAYS: Final = 400  # as the core's windows (M2 spec §8)
_ACTIVE: Final = [status.value for status in ACTIVE_STATUSES]
_HOURS: Final = (QuotaUnit.WORKING_HOURS.value, QuotaUnit.HOURS.value)

Step = Literal["week", "month"]


class HoursBucketOut(BaseModel):
    """A week or a month of the plan's zone, clipped to the window: from `start` up to `end`, which isn't in it."""

    start: date
    end: date


class ProjectHoursOut(BaseModel):
    """A project's planned hours per bucket. `hours` counts every allocation, tentative or confirmed; `tentative` is
    the part of it that tentative allocations take."""

    project_id: uuid.UUID
    hours: list[Number]
    tentative: list[Number]


class ResourceHoursOut(BaseModel):
    """A person's or open role's planned hours on the project per bucket, counted as `ProjectHoursOut`'s."""

    resource_id: uuid.UUID
    hours: list[Number]
    tentative: list[Number]


class HoursOut(BaseModel):
    """`projects`: every project of the plan, archived ones too, by name (with `project`, that one alone).
    `people`: with `project`, each person and open role with an allocation to it in the window, by name; else
    empty."""

    step: Step
    time_zone: str
    week_start: int = Field(description="The weeks' first day, 1 Monday … 7 Sunday.")
    buckets: list[HoursBucketOut]
    projects: list[ProjectHoursOut]
    people: list[ResourceHoursOut]


def hours_routes(found: APIRouter) -> None:
    @found.get("/planning/hours")
    def get_planned_hours(
        session: Session,
        first: Annotated[date, Query(alias="from", description="The window's first day, in the plan's zone.")],
        last: Annotated[date, Query(alias="to", description="The day after the window's last, in the plan's zone.")],
        step: Step = "week",
        project: uuid.UUID | None = None,
    ) -> HoursOut:
        """Planned hours per project and week or month of the plan's zone, from `from` up to `to` (at most 400 days),
        counted as a budget counts them (leave isn't taken off), for anyone who may view the plan; with `project` (a
        project's booking type id), that project alone, and per person or open role. 404 `products.not_a_project`
        for anything but a project of the plan."""
        return planned_hours(session, first, last, step, project)


def planned_hours(
    session: SchedulerSession, first: date, last: date, step: Step = "week", project: uuid.UUID | None = None
) -> HoursOut:
    """The planned hours of `[first, last)`, days of the plan's zone, in buckets of `step`; with `project`, its own
    and per resource. 422 `value.invalid` (`not_after_from`) or `time.window_too_large` for a window the core's
    reads would refuse."""
    if last <= first:
        raise ValidationFailed([Issue("value.invalid", ("to",), {"reason": "not_after_from"})])
    if (last - first).days > MAX_DAYS:
        raise ValidationFailed([Issue("time.window_too_large", ("to",), {"max_days": MAX_DAYS})])
    with session.read() as s:
        context = plan_context(session)  # `workspace.view`
        tz = context.zone
        start, end = at(first, 0, tz), at(last, 0, tz)
        buckets = utilization_buckets(start, end, UtilizationStep(step), tz, context.week_start)
        days = [(local_date(a, tz), local_date(b, tz)) for a, b in buckets]
        workspace_id = context.workspace_id
        projects = _projects(s, workspace_id, project)
        budgets = {id: quota for id in projects if (quota := budget_quota(s, workspace_id, id)) is not None}
        stored = {id: quota.id for id, quota in budgets.items() if quota.unit in _HOURS}
        totals = _stored(s, stored, first, last)
        counted = [id for id in projects if id not in stored]
        bookings = _bookings(s, workspace_id, start, end, counted if project is None else [project])
        counter = _Counter(s, bookings, start, end, tz)
        for id in counted:
            totals[id] = counter.project(id)
        people: dict[uuid.UUID, dict[tuple[date, bool], Decimal]] = {}
        if project is not None:
            people = counter.people(project)
        names = {r.id: r.name for r in s.scalars(select(Resource).where(Resource.id.in_(list(people))))}
        order = sorted(people, key=lambda id: (name_key(names.get(id, "")), names.get(id, ""), str(id)))
        return HoursOut(
            step=step,
            time_zone=context.workspace.time_zone,
            week_start=context.week_start,
            buckets=[HoursBucketOut(start=a, end=b) for a, b in days],
            projects=[ProjectHoursOut(project_id=id, **_per_bucket(totals.get(id, {}), days)) for id in projects],
            people=[ResourceHoursOut(resource_id=id, **_per_bucket(people[id], days)) for id in order],
        )


# By day and whether tentative: the hours.
Daily = dict[tuple[date, bool], Decimal]


def _projects(s: OSSession, workspace_id: uuid.UUID, project: uuid.UUID | None) -> list[uuid.UUID]:
    """The plan's projects by name: booking types of the kind `project` that aren't the prototype; 404
    `products.not_a_project` for a `project` that isn't one of them."""
    statement = select(BookingType.id, BookingType.name).where(
        BookingType.workspace_id == workspace_id,
        BookingType.kind == PROJECT_KIND,
        BookingType.prototype.is_(False),
    )
    if project is not None:
        statement = statement.where(BookingType.id == project)
    found = sorted(s.execute(statement), key=lambda row: (name_key(row[1]), row[1], str(row[0])))
    if project is not None and not found:
        raise NotAProject("the plan has no such project")
    return [id for id, _ in found]


def _stored(s: OSSession, budgets: Mapping[uuid.UUID, uuid.UUID], first: date, last: date) -> dict[uuid.UUID, Daily]:
    """What each budget (project → its quota) stores as used on each day of `[first, last)`, by whether the booking is
    tentative. Equal amounts of a day are counted by the database and multiplied here, as the core sums usage, so the
    figures stay exact on SQLite."""
    found: dict[uuid.UUID, Daily] = {project: defaultdict(Decimal) for project in budgets}
    if not budgets:
        return found
    projects = {quota: project for project, quota in budgets.items()}
    rows = s.execute(
        select(QuotaUsage.quota_id, QuotaUsage.date, Booking.tentative, QuotaUsage.amount, func.count())
        .join(Booking, Booking.id == QuotaUsage.booking_id)
        .where(
            QuotaUsage.quota_id.in_(list(projects)),
            QuotaUsage.date >= first,
            QuotaUsage.date < last,
            Booking.status.in_(_ACTIVE),
        )
        .group_by(QuotaUsage.quota_id, QuotaUsage.date, Booking.tentative, QuotaUsage.amount)
    )
    for quota, day, tentative, amount, times in rows:
        found[projects[quota]][(day, tentative)] += amount * times
    return found


def _bookings(
    s: OSSession, workspace_id: uuid.UUID, start: datetime, end: datetime, types: Sequence[uuid.UUID]
) -> list[Booking]:
    """The active allocations to these projects that meet `[start, end)`."""
    if not types:
        return []
    return list(
        s.scalars(
            select(Booking)
            .where(
                Booking.workspace_id == workspace_id,
                Booking.booking_type_id.in_(list(types)),
                Booking.status.in_(_ACTIVE),
                Booking.start_at < end,
                Booking.end_at > start,
            )
            .options(selectinload(Booking.allocations))
        )
    )


class _Counter:
    """Counts allocations as a budget would: per project (`per: workspace`) or per resource (`per: resource`), each
    clipped to the window, whose ends are midnights of the plan's zone, so every day inside counts in full."""

    def __init__(self, s: OSSession, bookings: Sequence[Booking], start: datetime, end: datetime, tz: ZoneInfo) -> None:
        self._bookings = bookings
        self._start, self._end, self._tz = start, end, tz
        held = {a.resource_id for b in bookings for a in b.allocations}
        self._calendars = resource_calendars(s, held) if held else {}
        rows = s.execute(select(Resource.id, Resource.capacity).where(Resource.id.in_(list(held))))
        self._capacities = {str(id): capacity for id, capacity in rows}

    def project(self, project: uuid.UUID) -> Daily:
        found: Daily = defaultdict(Decimal)
        for booking, usage in self._used(project, QuotaPer.WORKSPACE):
            for day, amount in usage.get("", {}).items():
                found[(day, booking.tentative)] += amount
        return found

    def people(self, project: uuid.UUID) -> dict[uuid.UUID, Daily]:
        found: dict[uuid.UUID, Daily] = {}
        for booking, usage in self._used(project, QuotaPer.RESOURCE):
            for allocation in booking.allocations:
                mine = found.setdefault(allocation.resource_id, defaultdict(Decimal))
                for day, amount in usage.get(str(allocation.resource_id), {}).items():
                    mine[(day, booking.tentative)] += amount
        return found

    def _used(self, project: uuid.UUID, per: QuotaPer) -> Iterable[tuple[Booking, dict[str, dict[date, Decimal]]]]:
        spec = QuotaSpec(
            id="",
            name="",
            booking_type_ids=frozenset({str(project)}),
            unit=QuotaUnit.WORKING_HOURS,
            per=per,
            period=QuotaPeriod.NONE,
            weight="share",
        )
        for booking in self._bookings:
            if booking.booking_type_id != project:
                continue
            clipped = BookingSpec(
                id=str(booking.id),
                workspace_id=str(booking.workspace_id),
                blocks=Blocks.SHARED,
                on_conflict=OnConflict.WARN,
                start=max(booking.start_at, self._start),
                end=min(booking.end_at, self._end),
                allocations=tuple(Allocation(str(a.resource_id), a.amount) for a in booking.allocations),
                booking_type_id=str(project),
                booked_for=booking.booked_for,
                status=BookingStatus(booking.status),
            )
            yield booking, booking_usage(spec, clipped, self._calendars, self._tz, capacities=self._capacities)


def _per_bucket(
    found: Mapping[tuple[date, bool], Decimal], days: Sequence[tuple[date, date]]
) -> dict[str, list[Decimal]]:
    """`hours` (all) and `tentative` (their tentative part) per bucket."""
    hours = [Decimal(0)] * len(days)
    tentative = [Decimal(0)] * len(days)
    starts = [first for first, _ in days]
    for (day, maybe), amount in found.items():
        index = _bucket(starts, day)
        if index is None or day >= days[index][1]:
            continue
        hours[index] += amount
        if maybe:
            tentative[index] += amount
    return {"hours": hours, "tentative": tentative}


def _bucket(starts: Sequence[date], day: date) -> int | None:
    index = bisect_right(starts, day) - 1
    return index if index >= 0 else None
