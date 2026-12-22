"""A person's hours a day where Planning is active (M10 spec §7.2): their capacity is their own working day, so an
amount stays hours a day for a part-timer too.

A person follows when their capacity is what the plugin last gave them (`osp_products_person_capacity`), or, never
given one, the Person type's default capacity: their capacity becomes their working day and the plugin keeps it. Anyone
else has hours an admin set under Advanced, which stay. People's routes call it when a week, a location or a person
changes, Planning's setup when it's added, and the daily check for everyone, which also catches a calendar edited
under Advanced and a week whose first day arrived. Without Planning it does nothing.

The plan's own hours a day are the first location's working day (§7.1), which the Person and Role types take as their
default capacity and every open role as its capacity (a role has no hours of its own): `follow_plan_day` follows that
location's week when it changes, when another location becomes the first, and in the daily check.

It counts the plan's quotas again, so it locks them, and booking writes lock quotas before resources: a write that
changes a person's row before it follows calls `hold_quotas` first, before that row, or it would deadlock with a
booking on the person."""

import uuid
from collections.abc import Collection
from decimal import Decimal

from sqlalchemy import delete, select
from sqlalchemy.orm import selectinload

from open_scheduler.engine import ACTIVE_STATUSES
from open_scheduler.engine.localtime import local_date, zone
from open_scheduler.schemas import QuotaRecomputeIn, ResourcePatch, ResourceTypePatch
from open_scheduler.service import SchedulerSession
from open_scheduler.service.calendars import resolved_calendars, resource_calendar_id
from open_scheduler.service.quota_usage import quotas_of
from open_scheduler.storage.models import Booking, BookingResource, Quota, Resource, ResourceType, Workspace
from open_scheduler.storage.tenant import OSSession

from ..directory import lock_directory
from ..models import DirectoryRow, FormerRow, PersonCapacityRow
from .access import PLANNING, ROLE_TYPE_ID, day_length, plan_row, working_day

__all__ = ["follow_plan_day", "follow_working_day", "give_plan_day", "hold_quotas", "recount_budgets"]

_ACTIVE = [status.value for status in ACTIVE_STATUSES]


def follow_working_day(
    session: SchedulerSession, person_ids: Collection[uuid.UUID] | None = None, *, weeks_changed: bool = False
) -> set[uuid.UUID]:
    """Bring the hours a day of `person_ids` (None: everyone but former staff) to their working day where they follow
    (the module's rule), as the session's user: the plugin, or a tenant admin in setup. The quotas of the plan that
    count their allocations, a project's budget among them, are then counted again by the core's recompute, so the
    budget's `used` stays the project's planned hours from today on (the days already counted keep their hours);
    with `weeks_changed` (their calendar's week changed), every
    one of them's, whether their capacity changed or not. Returns those whose capacity changed."""
    plan = session.products.workspace_ids().get(PLANNING)
    if plan is None:
        return set()
    with session.write() as s:
        row = lock_directory(s)
        kind = s.get(ResourceType, row.person_type_id) if row is not None else None
        if kind is None:
            return set()
        people = _people(s, kind.id, person_ids)
        rows = select(PersonCapacityRow)
        if person_ids is not None:
            rows = rows.where(PersonCapacityRow.person_id.in_(sorted(people)))
        kept = {r.person_id: r for r in s.scalars(rows) if r.person_id in people}
        calendars = resolved_calendars(s, {id for p in people.values() if (id := resource_calendar_id(p)) is not None})
        now = session.now()
        new: dict[uuid.UUID, Decimal] = {}
        for person in people.values():
            record = kept.get(person.id)
            if person.capacity != (record.hours if record is not None else kind.default_capacity):
                continue  # an admin's hours
            calendar_id = resource_calendar_id(person)
            calendar = calendars.get(calendar_id) if calendar_id is not None else None
            new[person.id] = day_length(calendar, local_date(now, zone(calendar.time_zone)) if calendar else now.date())
        changed = {id for id, hours in new.items() if people[id].capacity != hours}
        quotas = _quotas(s, plan, set(people) if weeks_changed else changed)
        # Booking writes lock quotas, then resources: the capacities below come after the quotas, and a caller that
        # wrote a person's row before this held these quotas before it (`hold_quotas`).
        _lock(s, quotas)
        for id in sorted(changed):
            session.resources.update(id, ResourcePatch(capacity=new[id]))
        for id, hours in new.items():
            record = kept.get(id)
            if record is None:
                s.add(PersonCapacityRow(person_id=id, hours=hours))
            elif record.hours != hours:
                record.hours = hours
        if person_ids is None:  # what was kept for people who are gone
            s.execute(delete(PersonCapacityRow).where(PersonCapacityRow.person_id.not_in(select(Resource.id))))
        s.flush()
        # From today in the plan's zone: a capacity has no history, so the days already counted keep the hours a day
        # they were counted at, and only today and later follow the new working day.
        workspace = s.get(Workspace, plan)
        today = local_date(now, zone(workspace.time_zone)) if workspace is not None else now.date()
        for quota in quotas:
            session.quotas.recompute(quota, QuotaRecomputeIn.model_validate({"from": today}))
        return changed


def follow_plan_day(session: SchedulerSession, *, week_changed: bool = False) -> bool:
    """Bring the plan's hours a day to the first location's working day today, in the plan's zone (spec §7.1), as the
    session's user (the plugin): when it isn't the plan's any more (the location's week changed, or a week of it dated
    later began), the plan's row, the Person and Role types' default capacity and every open role's capacity become it
    (`give_plan_day`: a role works the first location's week and has no hours of its own), and the plan's quotas that
    count an allocation on an open role, a project's budget among them, are counted again from today (the days already
    counted keep their hours, as `follow_working_day` keeps a person's); with `week_changed` (the first location's
    week was edited, or another location became the first), they are counted again whether the day changed or not.
    People follow their own working day first (`follow_working_day`): the Person type's default decides who does.
    Without Planning or People it does nothing. Whether the plan's day changed."""
    plan = session.products.workspace_ids().get(PLANNING)
    if plan is None:
        return False
    with session.write() as s:
        row = lock_directory(s)
        workspace = s.get(Workspace, plan)
        if row is None or workspace is None:
            return False
        today = local_date(session.now(), zone(workspace.time_zone))
        hours = working_day(s, row.first_location_id, today)
        # planners' writes lock the plan's row, then quotas, then resources (booking writes): so does this one
        changed = plan_row(s, plan, lock=True).hours_per_day != hours
        if not changed and not week_changed:
            return False
        quotas = _quotas(s, plan, set(_open_roles(s)))
        _lock(s, quotas)
        if changed:
            give_plan_day(session, s, plan, hours)
        for quota in quotas:
            session.quotas.recompute(quota, QuotaRecomputeIn.model_validate({"from": today}))
        return changed


def give_plan_day(session: SchedulerSession, s: OSSession, plan: uuid.UUID, hours: Decimal) -> None:
    """The plan's hours a day become `hours`: its row's, the Person and Role types' default capacity, and each open
    role's capacity (a role has no hours of its own; former staff stay as they were). A person's own capacity isn't
    touched: whoever follows the type's default was given their own working day already (`follow_working_day`).
    Inside a write that holds the quotas counting the open roles' allocations, if it counts them again."""
    plan_row(s, plan).hours_per_day = hours
    person_type = s.scalars(select(DirectoryRow.person_type_id)).first()
    role_type = _role_type(s)
    for kind in (person_type, role_type):
        found = s.get(ResourceType, kind) if kind is not None else None
        if found is not None and found.default_capacity != hours:
            session.resource_types.update(found.id, ResourceTypePatch(default_capacity=hours))
    for role, capacity in _open_roles(s).items():
        if capacity != hours:
            session.resources.update(role, ResourcePatch(capacity=hours))


def _role_type(s: OSSession) -> uuid.UUID | None:
    return s.scalars(select(ResourceType.id).where(ResourceType.external_id == ROLE_TYPE_ID)).first()


def _open_roles(s: OSSession) -> dict[uuid.UUID, Decimal]:
    """Each open role, former staff left out (an admin's retyping), with its capacity, in id order."""
    kind = _role_type(s)
    if kind is None:
        return {}
    found = s.execute(
        select(Resource.id, Resource.capacity)
        .where(Resource.resource_type_id == kind, Resource.id.not_in(select(FormerRow.resource_id)))
        .order_by(Resource.id)
    )
    return {id: capacity for id, capacity in found}


def recount_budgets(session: SchedulerSession, resource_ids: Collection[uuid.UUID] | None = None) -> None:
    """Count the plan's quotas that count an allocation on `resource_ids` (None: on anyone), a project's budget among
    them, again from their first day, with today's calendars and capacities, as the session's user (the plugin, or a
    tenant admin in setup). For counts made while a calendar they depend on was missing, which counted round the
    clock, so no day of theirs is kept: the samples' allocations, counted while the template was applied, before
    setup gave the Person and Role types the first location's week; and an open role's, once the daily check gives
    the Role type its week again. Without Planning it does nothing."""
    plan = session.products.workspace_ids().get(PLANNING)
    if plan is None:
        return
    with session.write() as s:
        quotas = _quotas(s, plan, None if resource_ids is None else set(resource_ids))
        _lock(s, quotas)
        for quota in quotas:
            session.quotas.recompute(quota, QuotaRecomputeIn())


def _people(s: OSSession, kind: uuid.UUID, ids: Collection[uuid.UUID] | None) -> dict[uuid.UUID, Resource]:
    """The Person type's resources among `ids` (None: all), former staff left out, who stay as they were."""
    if ids is not None and not ids:
        return {}
    query = (
        select(Resource)
        .where(Resource.resource_type_id == kind, Resource.id.not_in(select(FormerRow.resource_id)))
        .options(selectinload(Resource.resource_type))
        .order_by(Resource.id)
    )
    if ids is not None:
        query = query.where(Resource.id.in_(sorted(set(ids))))
    return {person.id: person for person in s.scalars(query)}


def hold_quotas(
    session: SchedulerSession, person_ids: Collection[uuid.UUID] | None = None, *, open_roles: bool = False
) -> None:
    """Lock now, in id order, every quota `follow_working_day` would lock for `person_ids` (None: everyone) later in
    this write, and with `open_roles` the plan's row and the quotas `follow_plan_day` would: a write that changes a
    person's or an open role's row (People's edit, the import, a location's week) and then follows calls it before
    that row, so it takes the plan's row before the quotas, and the quotas before the resources, as planners' and
    booking writes do. Without Planning it does nothing."""
    plan = session.products.workspace_ids().get(PLANNING)
    if plan is None:
        return
    with session.write() as s:
        if open_roles:
            plan_row(s, plan, lock=True)
        held = None if person_ids is None else {*person_ids, *(_open_roles(s) if open_roles else ())}
        _lock(s, _quotas(s, plan, held))


def _quotas(s: OSSession, plan: uuid.UUID, people: set[uuid.UUID] | None) -> list[uuid.UUID]:
    """The plan's quotas, prototypes left out, that count a booking type with an active allocation on `people` (None:
    on anyone), in id order."""
    if people is not None and not people:
        return []
    query = select(Booking.booking_type_id).where(Booking.workspace_id == plan, Booking.status.in_(_ACTIVE))
    if people is not None:
        held = select(BookingResource.booking_id).where(BookingResource.resource_id.in_(sorted(people)))
        query = query.where(Booking.id.in_(held))
    return [quota.id for quota in quotas_of(s, plan, set(s.scalars(query.distinct())))]


def _lock(s: OSSession, quotas: list[uuid.UUID]) -> None:
    """Hold the quotas (PostgreSQL: `FOR UPDATE`, in id order; SQLite's write lock holds them already) before the
    capacities change, in the core's lock order (quotas before resources), so a booking write on these people that
    holds a quota can't wait for a resource this write holds."""
    if quotas:
        s.execute(select(Quota.id).where(Quota.id.in_(quotas)).order_by(Quota.id).with_for_update()).all()
