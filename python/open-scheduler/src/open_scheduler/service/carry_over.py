"""Carry-over (M8 spec §4.2): what's left of the buckets that end with a period becomes one
grant in the next, for each subject of a quota with `carry_over`.

The hourly `quotas.carry_over` schedule queues, in each tenant with such a quota, one job that queues one
`quotas.carry_over_quota` job per quota. That job carries the period before the current one (in the workspace's zone)
and keeps right every older carry-over that's still valid; `POST /v1/quotas/{id}/carry-over` carries one period on
demand. Both take the quota's lock and work through its subjects in batches, one transaction each, so a run of
thousands of resources holds the lock briefly and a retry picks up where it left off.
"""

import uuid
from collections import Counter
from collections.abc import Collection, Sequence
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Final
from zoneinfo import ZoneInfo

from sqlalchemy import Engine, Table, or_, select

from ..engine import ACTIVE_STATUSES
from ..engine.carry import carried, carry_valid_until
from ..engine.localtime import local_date, zone
from ..engine.quotas import Period, QuotaPeriod, period_of
from ..hooks import TenantLocale
from ..i18n import text
from ..plugins.declarations import Schedule
from ..schemas import CarryOverOut
from ..storage.models import Booking, Quota, QuotaGrant, QuotaUsage, Resource, Workspace, WorkspaceNode
from ..storage.tenant import OSSession
from . import events, jobs
from .context import Context
from .convert import quota_grant_out
from .private_days import GrantDays, grant_days, private_days
from .quota_usage import allowance_specs, employments, grant_specs, quota_spec
from .schedules import CORE_SCHEDULES, queue_keyed

__all__ = [
    "BATCH",
    "CARRY_OVER",
    "CARRY_OVER_QUOTA",
    "carry_period",
    "note_locale",
    "previous_period",
    "tenants_with_carry_over",
]

BATCH = 500
"""Subjects per transaction."""

CARRY_OVER: Final = "quotas.carry_over"
CARRY_OVER_QUOTA: Final = "quotas.carry_over_quota"
_RETRIES: Final = (timedelta(minutes=1), timedelta(minutes=10), timedelta(hours=1))
_IN_LIST = 500  # ids per IN list


def note_locale(hooks: object | None, tenant_id: str, default: str) -> str:
    """The language of a tenant's carry-over notes: the hooks' `TenantLocale` answer, else `default` (the engine's
    `OPEN_SCHEDULER_LOCALE`)."""
    if isinstance(hooks, TenantLocale):
        found = hooks.tenant_locale(tenant_id)
        if found:
            return found
    return default


def previous_period(quota: Quota, today: date) -> Period | None:
    """The period before the one `today` falls in; None for `period: "none"`."""
    kind = QuotaPeriod(quota.period)
    current = period_of(today, kind, quota.year_start_month)
    if current is None:
        return None
    return period_of(current[0] - timedelta(days=1), kind, quota.year_start_month)


def note(quota: Quota, period: Period, locale: str) -> str:
    """ "Carried over from 2027" for a calendar year; "Carried over from 2027-04-01 – 2028-03-31" otherwise."""
    if quota.period == "year" and period[0].month == 1:
        label = str(period[0].year)
    else:
        label = f"{period[0].isoformat()} – {period[1].isoformat()}"
    return text("quota.carried_over_note", locale, period=label)


def tenants_with_carry_over(engine: Engine) -> list[str]:
    """The tenants with a quota that carries over: the schedule's tenants (no job for the others)."""
    table: Table = Quota.__table__  # pyright: ignore[reportAssignmentType]
    with engine.connect() as connection:
        rows = connection.execute(
            select(table.c.tenant_id, table.c.carry_over).where(table.c.period != QuotaPeriod.NONE.value)
        )
        return sorted({tenant for tenant, carry in rows if carry is not None})


def _quota(s: OSSession, quota_id: uuid.UUID) -> Quota | None:
    quota = s.scalar(select(Quota).where(Quota.id == quota_id))
    if quota is None or quota.carry_over is None or quota.period == QuotaPeriod.NONE.value:
        return None
    return quota


def _today(s: OSSession, ctx: Context, quota: Quota) -> date:
    workspace = s.scalar(select(Workspace).where(Workspace.id == quota.workspace_id))
    assert workspace is not None  # a quota's workspace outlives it
    return local_date(ctx.now(), zone(workspace.time_zone))


def _zone_of(s: OSSession, quota: Quota) -> ZoneInfo:
    workspace = s.scalar(select(Workspace).where(Workspace.id == quota.workspace_id))
    assert workspace is not None
    return zone(workspace.time_zone)


def _subjects(s: OSSession, quota: Quota, period: Period, *, force: bool) -> list[str]:
    """Decision 11: the quota's subjects as balances list them, plus every subject with a carry-over grant out of
    `period`, plus, for `per: "user"`, the users of the workspace's resources: balances list a user once they have
    booked, and who booked nothing has the most left. Unless `force`, a subject without such a grant is left out when
    the period ended before the quota was set up, or before their resource was: the system never saw that period.
    Never among them: whose resource had its last day before the next period, as they can't use what is left, and a
    group taken out of its quota, whose usage is gone, so everything would look left over (M8 spec §14.9). A grant
    they have already stays as it is."""
    from .quotas import every_subject  # quotas.py imports this module's functions lazily

    with_grant = set(
        s.scalars(
            select(QuotaGrant.subject).where(QuotaGrant.quota_id == quota.id, QuotaGrant.carried_from == period[0])
        )
    )
    if quota.per == "group":
        with_grant.intersection_update(quota.group_ids)
    gone = _gone(s, quota, period[1])
    with_grant -= gone
    found = (every_subject(s, quota) | with_grant) - gone
    where = _zone_of(s, quota)
    if quota.per == "user":
        found |= _users(s, quota, None if force else period[1], where) - gone
    if force:
        return sorted(found)
    if local_date(quota.created_at, where) > period[1]:
        return sorted(with_grant)
    if quota.per == "resource":
        ids = [uuid.UUID(subject) for subject in found - with_grant if _is_uuid(subject)]
        later: set[str] = set()
        for start in range(0, len(ids), _IN_LIST):
            rows = s.execute(
                select(Resource.id, Resource.created_at).where(Resource.id.in_(ids[start : start + _IN_LIST]))
            )
            later.update(str(id) for id, created in rows if local_date(created, where) > period[1])
        found -= later
    return sorted(found)


def _gone(s: OSSession, quota: Quota, last: date) -> set[str]:
    """The subjects whose resource's last day (`active_until`) is `last` or before."""
    if quota.per not in ("resource", "user"):
        return set()
    subject = Resource.id if quota.per == "resource" else Resource.user_id
    return {str(id) for id in s.scalars(select(subject).where(Resource.active_until <= last)) if id is not None}


def _users(s: OSSession, quota: Quota, until: date | None, where: ZoneInfo) -> set[str]:
    """The users whose resources are in the quota's workspace; with `until`, of resources made by that day only."""
    rows = s.execute(
        select(Resource.user_id, Resource.created_at)
        .join(WorkspaceNode, WorkspaceNode.resource_id == Resource.id)
        .where(WorkspaceNode.workspace_id == quota.workspace_id, Resource.user_id.is_not(None))
    )
    return {user for user, created in rows if user and (until is None or local_date(created, where) <= until)}


def _is_uuid(text: str) -> bool:
    try:
        uuid.UUID(text)
    except ValueError:
        return False
    return True


def _usage(s: OSSession, quota_id: uuid.UUID, subjects: Collection[str], last: date) -> dict[str, dict[date, Decimal]]:
    """Each subject's stored usage up to `last`, of active bookings (confirmed and requested, as the check counts)."""
    found: dict[str, dict[date, Decimal]] = {subject: {} for subject in subjects}
    active = [status.value for status in ACTIVE_STATUSES]
    rows = s.execute(
        select(QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount)
        .join(Booking, Booking.id == QuotaUsage.booking_id)
        .where(
            QuotaUsage.quota_id == quota_id,
            QuotaUsage.subject.in_(list(subjects)),
            QuotaUsage.date <= last,
            Booking.status.in_(active),
        )
    )
    for subject, when, amount in rows:
        found[subject][when] = found[subject].get(when, Decimal(0)) + amount
    return found


def _carry_batch(
    ctx: Context, s: OSSession, quota: Quota, period: Period, subjects: Sequence[str], *, rerun: bool, locale: str
) -> Counter[str]:
    from .quotas import subject_facts  # quotas.py imports this module's functions lazily

    counts = Counter[str]()
    spec = quota_spec(quota)
    usage = _usage(s, quota.id, subjects, period[1])
    grants = grant_specs(s, quota.id, subjects)
    allowances = allowance_specs(s, quota.id, subjects)
    employed = employments(s, spec, subjects)
    existing = {
        grant.subject: grant
        for grant in s.scalars(
            select(QuotaGrant).where(
                QuotaGrant.quota_id == quota.id,
                QuotaGrant.carried_from == period[0],
                QuotaGrant.subject.in_(list(subjects)),
            )
        )
    }
    today = _today(s, ctx, quota)
    expires_after = (quota.carry_over or {}).get("expires_after")
    valid_from = period[1] + timedelta(days=1)
    valid_until = carry_valid_until(period, expires_after)
    written = note(quota, period, locale)
    days, window = private_days(s, quota), GrantDays(period[0], valid_from, valid_until)
    for subject in subjects:
        amount = carried(spec, allowances[subject], grants[subject], usage[subject], period, employed.get(subject))
        grant = existing.get(subject)
        if grant is None:
            if amount == 0:
                counts["unchanged"] += 1
                continue
            grant = QuotaGrant(
                quota_id=quota.id,
                subject=subject,
                amount=amount,
                valid_from=valid_from,
                valid_until=valid_until,
                note=written,
                carried_from=period[0],
            )
            s.add(grant)
            s.flush()
            facts = subject_facts(s, quota, subject, private=days.grant(window))
            events.created(s, "quota_grant", quota_grant_out(grant), workspace_id=quota.workspace_id, facts=facts)
            counts["created"] += 1
        elif not rerun and grant.valid_until is not None and grant.valid_until < today:
            counts["unchanged"] += 1  # expired: left as it is (decision 10)
        elif (grant.amount, grant.valid_until, grant.note) == (amount, valid_until, written):
            counts["unchanged"] += 1
        else:
            before = quota_grant_out(grant)
            grant.amount, grant.valid_until, grant.note = amount, valid_until, written
            s.flush()
            private = days.grant(window) or days.grant(grant_days(before))
            facts = subject_facts(s, quota, subject, private=private)
            events.updated(
                s, "quota_grant", before, quota_grant_out(grant), workspace_id=quota.workspace_id, facts=facts
            )
            counts["updated"] += 1
    return counts


def carry_period(
    ctx: Context, quota_id: uuid.UUID, period: Period, *, rerun: bool, force: bool, locale: str
) -> CarryOverOut:
    """Carry `period` of the quota over (decisions 8–11): for each subject, create, update or leave its grant. `rerun`
    updates grants that have expired too (the route); `force` drops decision 11's skips. Each batch of `BATCH` subjects
    is a transaction of its own under the quota's lock; a quota that's gone or no longer carries over ends the run."""
    with ctx.read() as s:
        quota = _quota(s, quota_id)
        subjects = [] if quota is None else _subjects(s, quota, period, force=force)
    counts = Counter[str]()
    for start in range(0, len(subjects), BATCH):
        with ctx.write() as s:
            ctx.db.lock_quotas(s, [quota_id])
            quota = _quota(s, quota_id)
            if quota is None:
                break
            s.refresh(quota)
            counts += _carry_batch(ctx, s, quota, period, subjects[start : start + BATCH], rerun=rerun, locale=locale)
    return CarryOverOut(created=counts["created"], updated=counts["updated"], unchanged=counts["unchanged"])


def _scheduled_periods(s: OSSession, ctx: Context, quota: Quota) -> list[Period]:
    """Decision 10: every older period whose carry-over grant is still valid today (or has no end), oldest first,
    then the period before the current one."""
    today = _today(s, ctx, quota)
    previous = previous_period(quota, today)
    if previous is None:
        return []
    kind = QuotaPeriod(quota.period)
    older = s.scalars(
        select(QuotaGrant.carried_from)
        .where(
            QuotaGrant.quota_id == quota.id,
            QuotaGrant.carried_from.is_not(None),
            QuotaGrant.carried_from < previous[0],
            or_(QuotaGrant.valid_until.is_(None), QuotaGrant.valid_until >= today),
        )
        .distinct()
    )
    found = {period for day in older if day is not None and (period := period_of(day, kind, quota.year_start_month))}
    return [*sorted(found), previous]


def _run_tenant(running: jobs.Running) -> None:
    """The schedule's job in one tenant: one `quotas.carry_over_quota` job per quota that carries over, keyed by this
    job and the quota, so a retry queues none twice."""
    ctx = running.ctx
    with ctx.read() as s:
        settled = select(Quota.id, Quota.carry_over).where(Quota.period != QuotaPeriod.NONE.value)
        rows = s.execute(settled.where(Quota.prototype.is_(False)))  # a prototype quota counts nothing (M10 §3.6)
        ids = sorted(id for id, carry in rows if carry is not None)
    payloads: list[tuple[str, str, dict[str, Any], str | None, str]] = [
        (ctx.tenant_id, CARRY_OVER_QUOTA, {"quota_id": str(id)}, None, f"{CARRY_OVER_QUOTA}:{running.job.id}:{id}")
        for id in ids
    ]
    queue_keyed(ctx.db, payloads, ctx.now())


def _run_quota(running: jobs.Running) -> None:
    ctx = running.ctx
    quota_id = uuid.UUID(running.job.payload["quota_id"])
    locale = note_locale(running.scheduler.hooks, ctx.tenant_id, running.scheduler.locale)
    with ctx.read() as s:
        quota = _quota(s, quota_id)
        periods = [] if quota is None else _scheduled_periods(s, ctx, quota)
    for period in periods:
        carry_period(ctx, quota_id, period, rerun=False, force=False, locale=locale)


jobs.KINDS[CARRY_OVER] = jobs.Kind(_run_tenant, retries=_RETRIES, jitter=0.1)
jobs.KINDS[CARRY_OVER_QUOTA] = jobs.Kind(_run_quota, retries=_RETRIES, jitter=0.1)
CORE_SCHEDULES[CARRY_OVER] = Schedule(CARRY_OVER, CARRY_OVER, "PT1H", tenants=tenants_with_carry_over)
