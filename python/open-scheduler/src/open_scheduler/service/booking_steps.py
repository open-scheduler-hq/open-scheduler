"""The steps of a booking write, inside a transaction that the caller runs: the plan of a booking, its business
rules, the check (spec §3.3, M2 spec §8.1) and the insert. `Bookings` writes one booking with them; `Series` writes
every occurrence of a series in one transaction.
"""

import uuid
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from decimal import Decimal
from functools import partial
from typing import Any, Final, cast

from sqlalchemy import func, select

from ..engine import ACTIVE_STATUSES, Allocation, Blocks, BookingSpec, BookingStatus, OnConflict
from ..engine.approval import stage_at
from ..engine.calendars import Calendar as ResolvedCalendar
from ..engine.counted_days import Span
from ..engine.fields import CustomFieldType, FieldDef, Issue, validate_values, visible_values
from ..engine.localtime import local_date, zone
from ..engine.quotas import QuotaCheck, QuotaSpec
from ..engine.rules import BlockedPeriodSpec, ConcurrentRule, Granularity, OnViolation
from ..engine.usage import WorkingTimeUse, working_time_used
from ..errors import Conflict, Forbidden, NotFound, RuleRejected, Stale
from ..hooks import is_guest
from ..plugins import BookingCheck, Finding
from ..plugins.read import WorkspaceRead
from ..schemas import (
    AllocationIn,
    AllocationOut,
    BookingDraft,
    BookingWrite,
    UsageOut,
    WarningOut,
    WorkingTimeUseOut,
    to_json_value,
)
from ..storage.models import Booking, BookingResource, BookingType, Quota, Resource, Workspace, WorkspaceNode
from ..storage.tenant import OSSession
from . import events
from .blocked_periods import covering_periods
from .booking_status import record_status, type_stages
from .booking_types import type_rules
from .calendars import resolved_calendars, resource_calendar_id
from .context import Context, calendar_range_issues, get_or_404, raise_issues
from .convert import booking_out, quota_out
from .person_groups import PersonGroups
from .quota_usage import (
    QuotaLedger,
    Usage,
    add_usage,
    quota_checks,
    quota_spec,
    resource_calendars,
    subject_balances,
    usage_of,
    usage_out,
)
from .rule_read import SessionRead
from .visibility import SplitIds, Visibility

__all__ = [
    "MAX_LENGTH",
    "MAX_LENGTH_TEXT",
    "MAX_LENGTH_YEARS",
    "Allocations",
    "Plan",
    "SeriesReads",
    "answer",
    "apply",
    "authorize_confirm",
    "business_issues",
    "check",
    "coverage",
    "first_stage",
    "insert",
    "load_resources",
    "lookup_resources",
    "quota_specs",
    "resolve",
    "series_coverage",
    "together_issues",
    "written_stage",
]

MAX_LENGTH_YEARS: Final = 10
MAX_LENGTH: Final = timedelta(days=3653 + 7)
"""How long a booking, or a series' occurrences together, may last at most: ten years, with a week to spare for a
zone's changes of its clocks. The checks, quotas and a dry run's working time walk a booking day by day, once for each
of its resources, and a write holds its locks while they do: so its length once for each resource may come to this
at most too (`coverage`)."""
MAX_LENGTH_TEXT: Final = f"P{MAX_LENGTH_YEARS}Y"
_AT_LEAST: Final = timedelta(days=1)
_CAPACITY_CODES = ("booking.conflict", "booking.over_capacity")
_CAPACITY_KEYS = ("resource_id", "start", "end", "load", "capacity")
_CAPACITY_PARAMS = (*_CAPACITY_KEYS, "amount")  # `amount`: more than the resource has at all (`beyond_capacity`)

Allocations = list[tuple[uuid.UUID, Decimal | None]]


@dataclass
class Plan:
    """The booking as it would be saved."""

    booking_type: BookingType
    defs: list[FieldDef]
    start: datetime
    end: datetime
    allocations: Allocations
    fields: dict[str, Any]
    check_fields: bool
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    status: BookingStatus
    created_by: str | None
    booked_for: str | None  # M3 spec §2.2
    types: Mapping[str, CustomFieldType]  # the active plugins' field types (M4 spec §7)
    override_rules: bool = False  # overridable findings don't reject (M3 spec §3.7)
    tentative: bool = False  # M8 spec §7.1
    # Private fields the writer may not see, which keep their stored values (M3 spec §4.3): one left empty though
    # required isn't held against them, since they can neither see nor send it.
    unseen: frozenset[str] = frozenset()

    def draft(self) -> BookingDraft:
        return BookingDraft(
            workspace_id=self.booking_type.workspace_id,
            booking_type_id=self.booking_type.id,
            start=self.start,
            end=self.end,
            resources=[AllocationOut(resource_id=r, amount=a) for r, a in self.allocations],
            fields=visible_values(self.defs, self.fields),
            description=self.description,
            metadata=self.metadata,
            external_id=self.external_id,
            created_by=self.created_by,
            booked_for=self.booked_for,
            status=self.status.value,
            approval_stage=first_stage(self.booking_type) if self.status is BookingStatus.REQUESTED else None,
            tentative=self.tentative,
        )


def first_stage(booking_type: BookingType) -> str:
    """The key of the type's first approval stage, where every request starts (M8 spec §3.1)."""
    return type_stages(booking_type)[0].key


def guard_guest(ctx: Context, s: OSSession, booked_for: str | None, *, stored: str | None = None) -> None:
    """403 `plugin.only` when anyone but a plugin makes a booking a guest's (`hooks.guest_user_id`): only the plugin
    knows who its guests are. A booking that is a guest's already (`stored`) may be changed by whoever may change it."""
    if is_guest(booked_for) and booked_for != stored and not ctx.writes_as_plugin(s):
        raise Forbidden("only a plugin may book for a guest", code="plugin.only")


def authorize_confirm(ctx: Context, draft: BookingDraft, booking_type: BookingType) -> None:
    """Confirming a booking of a type that needs approval at once asks `booking.approve` at every stage, each with
    the draft at that stage (M8 spec §3.1): it skips them all. Never as a substitute: confirming at once acts for no
    one, so a substitute's booking waits for approval like anyone's (M8 part B)."""
    for stage in type_stages(booking_type):
        ctx.authorize("booking.approve", draft.model_copy(update={"approval_stage": stage.key}), substitute=False)


def written_stage(booking: Booking | None, plan: Plan, *, restart: bool) -> str | None:
    """The approval stage a write leaves the booking at: none unless it's requested; the
    first stage for a new request, one that was something else, and one whose times, resources, amounts, type or
    user change (`restart`); otherwise the stage it waits at, or the first when that key is gone."""
    if plan.status is not BookingStatus.REQUESTED:
        return None
    stages = type_stages(plan.booking_type)
    if booking is None or restart or booking.status != BookingStatus.REQUESTED.value:
        return stages[0].key
    return stage_at(stages, booking.approval_stage)[1].key


def resolve(items: Sequence[AllocationIn], booking_type: BookingType) -> Allocations:
    """Omitted amount → the type's default; explicit null → full capacity (spec §2.2)."""
    return [(a.resource_id, a.amount if a.amount_given else booking_type.default_amount) for a in items]


def _spec(
    id: uuid.UUID,
    workspace_id: uuid.UUID,
    booking_type: BookingType,
    start: datetime,
    end: datetime,
    allocations: Allocations,
    created_by: str | None,
    booked_for: str | None,
    status: BookingStatus,
) -> BookingSpec:
    return BookingSpec(
        id=str(id),
        workspace_id=str(workspace_id),
        blocks=Blocks(booking_type.blocks),
        on_conflict=OnConflict(booking_type.on_conflict),
        start=start,
        end=end,
        allocations=tuple(Allocation(str(r), a) for r, a in allocations),
        booking_type_id=str(booking_type.id),
        created_by=created_by,
        booked_for=booked_for,
        status=status,
    )


def quota_specs(quotas: Sequence[Quota]) -> list[QuotaSpec]:
    return [quota_spec(quota) for quota in quotas]


def _with_name(params: Mapping[str, object], resources: Mapping[uuid.UUID, Resource]) -> dict[str, Any]:
    """A finding's params as JSON, plus `resource_name` when `resource_id` is one of the booking's resources."""
    result = dict(params)
    try:
        resource = resources.get(uuid.UUID(str(result["resource_id"])))
    except (KeyError, ValueError):
        resource = None
    if resource is not None:
        result["resource_name"] = resource.name
    return to_json_value(result)


# --- resources --------------------------------------------------------------------------------------------------------


def lookup_resources(s: OSSession, items: Sequence[AllocationIn], issues: list[Issue]) -> dict[uuid.UUID, Resource]:
    ids = {a.resource_id for a in items}
    found = {r.id: r for r in s.scalars(select(Resource).where(Resource.id.in_(ids)))} if ids else {}
    for index, item in enumerate(items):
        if item.resource_id not in found:
            issues.append(
                Issue("reference.not_found", ("resources", index, "resource_id"), {"id": str(item.resource_id)})
            )
    return found


def load_resources(s: OSSession, ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, Resource]:
    return {r.id: r for r in s.scalars(select(Resource).where(Resource.id.in_(ids)))} if ids else {}


# --- rules and the check ----------------------------------------------------------------------------------------------


def business_issues(
    s: OSSession,
    workspace_id: uuid.UUID,
    plan: Plan,
    resources: dict[uuid.UUID, Resource],
    kept: set[tuple[uuid.UUID, Decimal | None]] | None = None,
    *,
    held: Collection[uuid.UUID] = (),
) -> list[Issue]:
    """The rules besides the capacity check, among them `booking.too_long` past ten years (`MAX_LENGTH`) and
    `booking.too_large` when its length once for each resource comes to more (`coverage`), which nothing overrides.
    `kept`: on an update, the stored (resource, amount) pairs; `held`: the resources the stored booking, of the same
    type, already has, which the type's resource types don't refuse again (M10 spec §3.6)."""
    issues: list[Issue] = []
    if plan.end <= plan.start:
        issues.append(Issue("booking.end_before_start", ("end",)))
    elif plan.end - plan.start > MAX_LENGTH:  # before anything walks its days; a type's maximum applies below it
        issues.append(Issue("booking.too_long", ("end",), {"max": MAX_LENGTH_TEXT}))
    elif _coverage(plan.start, plan.end, plan.allocations) > MAX_LENGTH:
        issues.append(Issue("booking.too_large", ("resources",), {"max": MAX_LENGTH_TEXT}))
    if not plan.allocations:
        issues.append(Issue("booking.no_resources", ("resources",)))
    ids = [r for r, _ in plan.allocations]
    placed = set(
        s.scalars(
            select(WorkspaceNode.resource_id).where(
                WorkspaceNode.workspace_id == workspace_id, WorkspaceNode.resource_id.in_(ids)
            )
        )
    )
    seen: set[uuid.UUID] = set()
    for index, resource_id in enumerate(ids):
        if resource_id in seen:
            issues.append(Issue("booking.duplicate_resource", ("resources", index, "resource_id")))
        elif resource_id not in placed:
            issues.append(Issue("booking.resource_not_in_workspace", ("resources", index, "resource_id")))
        seen.add(resource_id)
    allowed = {uuid.UUID(id) for id in plan.booking_type.resource_type_ids or ()}
    if allowed:  # M10 spec §3.6
        for index, resource_id in enumerate(ids):
            resource = resources.get(resource_id)
            if resource is not None and resource_id not in held and resource.resource_type_id not in allowed:
                params = {"resource_id": str(resource_id), "resource_type_id": str(resource.resource_type_id)}
                issues.append(Issue("booking.resource_type", ("resources", index, "resource_id"), params))
    if plan.check_fields:
        unseen = {("fields", key) for key in plan.unseen}
        found = validate_values(plan.defs, plan.fields, plan.types, read=s)
        issues.extend(i for i in found if i.code != "field.required" or i.path not in unseen)
    if plan.booking_type.on_conflict == OnConflict.REJECT:
        for index, (resource_id, amount) in enumerate(plan.allocations):
            capacity = resources[resource_id].capacity
            if amount is not None and amount > capacity and (resource_id, amount) not in (kept or set()):
                params = {"resource_id": resource_id, "amount": amount, "capacity": capacity}
                issues.append(
                    Issue("booking.amount_exceeds_capacity", ("resources", index, "amount"), to_json_value(params))
                )
    return issues


def coverage(start: datetime, end: datetime, resources: int) -> timedelta:
    """What a booking's checks walk, as a length: its length once for each of its resources, each counted at least a
    day, since each resource's days are walked and its quota usage written a day at a time. A booking, and a series'
    occurrences together, may come to `MAX_LENGTH` at most (`booking.too_large`, `series.too_large`)."""
    return max(end - start, _AT_LEAST) * resources


def _coverage(start: datetime, end: datetime, allocations: Allocations) -> timedelta:
    return coverage(start, end, len({resource_id for resource_id, _ in allocations}))


def series_coverage(s: OSSession, series_id: uuid.UUID, but: Collection[uuid.UUID] = ()) -> tuple[timedelta, timedelta]:
    """The series' requested and confirmed occurrences but `but`, as stored: how long they last together, and how
    long they cover their resources together (`coverage`)."""
    active = [status.value for status in ACTIVE_STATUSES]
    rows = s.execute(
        select(Booking.start_at, Booking.end_at, func.count(BookingResource.resource_id.distinct()))
        .join(BookingResource, BookingResource.booking_id == Booking.id)
        .where(Booking.series_id == series_id, Booking.status.in_(active), Booking.id.not_in(list(but)))
        .group_by(Booking.id, Booking.start_at, Booking.end_at)
    )
    length, covered = timedelta(0), timedelta(0)
    for start, end, resources in rows:
        length += end - start
        covered += coverage(start, end, resources)
    return length, covered


def together_issues(
    length: timedelta, covered: timedelta, length_path: tuple[str, ...], covered_path: tuple[str, ...]
) -> list[Issue]:
    """A series' occurrences together: `series.too_long_together` when they last longer than a booking may, else
    `series.too_large` when they cover their resources longer (`coverage`); before anything walks their days."""
    limit = {"max_years": MAX_LENGTH_YEARS}
    if length > MAX_LENGTH:
        return [Issue("series.too_long_together", length_path, limit)]
    if covered > MAX_LENGTH:
        return [Issue("series.too_large", covered_path, limit)]
    return []


def type_issues(plan: Plan, stored: tuple[uuid.UUID, bool] | None) -> list[Issue]:
    """What the type allows (M8 spec §7.1, §7.3). `stored`: on an update, the booking's
    or template's type and `tentative` as saved; None for a new one. Only what differs from it is checked, so an
    archived type keeps its bookings editable and a type switched off keeps its tentative ones."""
    issues: list[Issue] = []
    type_ = plan.booking_type
    if type_.prototype:  # the pattern for its kind's types (M10 spec §3.6)
        issues.append(Issue("booking_type.prototype", ("booking_type_id",)))
    if type_.archived and (stored is None or stored[0] != type_.id):
        issues.append(Issue("booking_type.archived", ("booking_type_id",)))
    if plan.tentative and not type_.tentative and (stored is None or stored != (type_.id, plan.tentative)):
        issues.append(Issue("booking.tentative_off", ("tentative",)))
    return issues


def needs_rule_lock(s: OSSession, type_ids: Iterable[uuid.UUID]) -> bool:
    """Whether a booking of one of these types must hold its workspace's lock (M8 spec §2.4): one of them has a
    rejecting `concurrent` rule, whose count two writes on different resources could otherwise both pass. The types
    are read again, so a rule added since they were first read counts."""
    ids = sorted(set(type_ids))
    if not ids:
        return False
    statement = select(BookingType).where(BookingType.id.in_(ids)).execution_options(populate_existing=True)
    return any(
        isinstance(rule, ConcurrentRule) and rule.on_violation is OnViolation.REJECT
        for booking_type in s.scalars(statement)
        for rule in type_rules(booking_type).rules
    )


def lock_for_rules(ctx: Context, s: OSSession, workspace_id: uuid.UUID, type_ids: Iterable[uuid.UUID]) -> bool:
    """Lock the workspace when a booking of these types needs it (`needs_rule_lock`), before any series, booking,
    quota or resource lock (the lock order); say whether it did. 404 when the workspace was deleted meanwhile."""
    if not needs_rule_lock(s, type_ids):
        return False
    if workspace_id not in ctx.db.lock_workspaces(s, [workspace_id]):
        raise NotFound(f"Workspace {workspace_id} not found")
    return True


def require_rule_lock(s: OSSession, taken: bool, type_ids: Iterable[uuid.UUID]) -> None:
    """After the write's rows are locked and read again: `Stale` when its types need the workspace's lock now and it
    wasn't taken, because a type got such a rule meanwhile. The client tries again (M8 spec §2.4)."""
    if not taken and needs_rule_lock(s, type_ids):
        raise Stale("a booking type got a rule that needs the workspace's lock meanwhile; try again")


def check(
    ctx: Context,
    s: OSSession,
    booking_id: uuid.UUID,
    workspace_id: uuid.UUID,
    plan: Plan,
    resources: dict[uuid.UUID, Resource],
    quotas: Sequence[Quota],
    stored: Booking | None = None,
    read: WorkspaceRead | None = None,
    shared: "SeriesReads | None" = None,
) -> tuple[list[WarningOut], Usage]:
    """Run every `validate_booking` plugin (M2 spec §8.1): rejecting rule findings raise `ValidationFailed` (422),
    else a rejecting conflict raises `Conflict` (409); otherwise return every finding as a warning, and the usage
    the booking would have of `quotas` (the locked quotas of its old and new type, M2 spec §6.4). With the plan's
    `override_rules`, overridable findings don't reject: their warnings are marked `overridden` (M3 spec §3.7); inside
    `as_plugin()`, neither do conflicts (M10 spec §3.3).

    `stored`: on an update, the booking as stored, still unchanged. `read`: the write's view of the workspace for
    rules (M8 spec §2.3), shared by a series' occurrences; one is made when not given. `shared`: what a series'
    occurrences read once for the write, made for `quotas`, instead of reading it for each.
    """
    candidate = _spec(
        booking_id,
        workspace_id,
        plan.booking_type,
        plan.start,
        plan.end,
        plan.allocations,
        plan.created_by,
        plan.booked_for,
        plan.status,
    )
    before = (
        None
        if stored is None
        else _spec(
            stored.id,
            stored.workspace_id,
            stored.booking_type,
            stored.start_at,
            stored.end_at,
            [(a.resource_id, a.amount) for a in stored.allocations],
            stored.created_by,
            stored.booked_for,
            BookingStatus(stored.status),
        )
    )
    ids = [r for r, _ in plan.allocations]
    using = select(BookingResource.booking_id).where(BookingResource.resource_id.in_(ids))
    active = [status.value for status in ACTIVE_STATUSES]
    rows = s.execute(
        select(Booking, BookingType)
        .join(BookingType, BookingType.id == Booking.booking_type_id)
        .where(
            Booking.id.in_(using),
            Booking.status.in_(active),
            Booking.start_at < plan.end,
            Booking.end_at > plan.start,
        )
    ).all()
    existing = [
        BookingSpec(
            id=str(b.id),
            workspace_id=str(b.workspace_id),
            blocks=Blocks(t.blocks),
            on_conflict=OnConflict(t.on_conflict),
            start=b.start_at,
            end=b.end_at,
            allocations=tuple(Allocation(str(a.resource_id), a.amount) for a in b.allocations),
            booking_type_id=str(b.booking_type_id),
            created_by=b.created_by,
            booked_for=b.booked_for,
            status=BookingStatus(b.status),
        )
        for b, t in rows
    ]
    capacities = {str(r): resources[r].capacity for r in ids}
    rules = type_rules(plan.booking_type)
    if rules.granularity is not Granularity.ANY or rules.rules or quotas:  # they read local times and calendars
        raise_issues(calendar_range_issues(plan.start, plan.end, ("start", "end")))
    workspace = s.get(Workspace, workspace_id)
    assert workspace is not None  # a booking's workspace is a foreign key
    uses = {r: resource_calendar_id(resources[r]) for r in ids}
    used = {c for c in uses.values() if c is not None}
    resolved = shared.calendars(used) if shared is not None else resolved_calendars(s, used)
    calendars = {str(r): None if c is None else resolved.get(c) for r, c in uses.items()}
    specs = quota_specs(quotas)
    tz, people = zone(workspace.time_zone), PersonGroups(ctx, s)
    usage = usage_of(specs, candidate, calendars, tz, capacities, people) if specs else {}
    if not specs:
        quota_inputs: list[QuotaCheck] = []
    elif shared is not None:
        quota_inputs = shared.ledger.checks(booking_id, usage, stored=stored is not None)
    else:
        quota_inputs = quota_checks(s, specs, booking_id, usage)
    if shared is not None:
        blocked = shared.blocked(plan.start, plan.end)
    else:
        blocked = covering_periods(s, workspace_id, plan.start, plan.end)
    booking_check = BookingCheck(
        candidate=candidate,
        stored=before,
        existing=existing,
        capacities=capacities,
        now=ctx.now(),
        booking_type=rules,
        calendars=calendars,
        time_zone=workspace.time_zone,
        user=ctx.user,
        blocked_periods=blocked,
        quotas=quota_inputs,
        read=read if read is not None else SessionRead(ctx, s, workspace_id),
        tables=s,  # the plugins' own tables, filtered to the tenant (M10 spec §3.8)
    )
    visibility = Visibility(ctx, s)
    findings = _quota_shown(ctx, visibility, people, quotas, ctx.plugins.validate_booking(booking_check))
    over = plan.override_rules and s.info.get(events.AS_PLUGIN_KEY) is not None  # M10 spec §3.3
    rejecting = [
        f
        for f in findings
        if f.reject and not (plan.override_rules and f.overridable) and not (over and f.kind == "conflict")
    ]
    broken = [f for f in rejecting if f.kind == "rule"]
    if broken:
        splits = _split(visibility, workspace_id, broken, "booking_ids")
        raise RuleRejected(
            [
                Issue(f.code, f.path, _with_name(_listed(f.params, split), resources), overridable=f.overridable)
                for f, split in zip(broken, splits, strict=True)
            ]
        )
    if rejecting:
        raise _conflict(rejecting[0], findings, visibility, workspace_id, resources)
    splits = _split(visibility, workspace_id, findings, "booking_ids")
    warnings = [
        WarningOut(code=f.code, params=_warning_params(f, split, resources), overridden=f.reject)
        for f, split in zip(findings, splits, strict=True)
    ]  # each finding that still rejects here was overridden
    return warnings, usage


class SeriesReads:
    """What the checks of a series' occurrences read once for the whole write (M2 spec §7.3), instead of once for
    each: the quota usage (`QuotaLedger`, kept as the write saves occurrences), the resolved calendars of each set of
    resources, and the workspace's blocked periods over the span of `plans`. The write changes neither calendars nor
    blocked periods. `bookings`: the stored occurrences the write checks as updates."""

    def __init__(
        self,
        s: OSSession,
        workspace_id: uuid.UUID,
        quotas: Sequence[Quota],
        plans: Sequence[Plan],
        bookings: Iterable[uuid.UUID] = (),
    ) -> None:
        self.ledger = QuotaLedger(s, quota_specs(quotas), bookings)
        self._s, self._workspace_id = s, workspace_id
        self._span = (min(p.start for p in plans), max(p.end for p in plans)) if plans else None
        self._periods: list[BlockedPeriodSpec] | None = None
        self._calendars: dict[frozenset[uuid.UUID], dict[uuid.UUID, ResolvedCalendar]] = {}

    def calendars(self, ids: Collection[uuid.UUID]) -> dict[uuid.UUID, ResolvedCalendar]:
        """`resolved_calendars(s, ids)`."""
        key = frozenset(ids)
        if key not in self._calendars:
            self._calendars[key] = resolved_calendars(self._s, key)
        return self._calendars[key]

    def blocked(self, start: datetime, end: datetime) -> list[BlockedPeriodSpec]:
        """`covering_periods(s, workspace_id, start, end)`: those over the span that overlap `[start, end)`, in their
        order."""
        if self._span is None or start < self._span[0] or end > self._span[1]:
            return covering_periods(self._s, self._workspace_id, start, end)
        if self._periods is None:
            self._periods = covering_periods(self._s, self._workspace_id, *self._span)
        return [period for period in self._periods if period.start < end and period.end > start]


# What a finding about a quota subject whose numbers the user may not see keeps (M3 spec §4.5).
_QUOTA_KEPT = ("quota_id", "name", "period_start", "period_end")


def _quota_shown(
    ctx: Context, visibility: Visibility, people: PersonGroups, quotas: Sequence[Quota], findings: Sequence[Finding]
) -> list[Finding]:
    """Findings about a quota subject whose numbers the user may not see keep only the quota and the period (M3 spec
    §4.5). A finding is about a subject when its params name the `quota_id` of one of `quotas` and a `subject`.

    One about a group names it (M8 spec §14.9): `group_id` and `group_name`. A group whose numbers the user may not see
    is named to its own members only: naming it to anyone else would tell which group the person booked for is in. So
    of the groups not named, a quota says at most once that it's exceeded, and not at all beside a group it names: how
    often it says so would tell of groups too."""
    known = {str(quota.id): quota for quota in quotas}

    def about(finding: Finding) -> tuple[tuple[str, Span], str] | None:
        quota_id, subject = str(finding.params.get("quota_id")), finding.params.get("subject")
        if quota_id not in known or not isinstance(subject, str):
            return None
        first, last = finding.params.get("period_start"), finding.params.get("period_end")
        period = (first, last) if isinstance(first, date) and isinstance(last, date) else (None, None)
        return (quota_id, period), subject

    subjects = [about(finding) for finding in findings]
    named: dict[tuple[str, Span], list[str]] = {}
    for found in subjects:
        if found is not None:
            named.setdefault(found[0], []).append(found[1])
    quotas_out = {id: quota_out(known[id]) for id, _ in named}
    days = {id: visibility.private_days(quota) for id, quota in quotas_out.items()}
    allowed = {
        (id, period): visibility.quota_subjects(
            quotas_out[id],
            about_it,
            partial(days[id].period, period),
            own_balances=False,  # M8 spec §4.5's last point
        )
        for (id, period), about_it in named.items()
    }
    told = {
        (numbers, group)
        for numbers, groups in named.items()
        if known[numbers[0]].per == "group"
        for group in groups
        if group in allowed[numbers] or group in ctx.user.groups
    }
    names = people.name({group for _, group in told})
    shown: list[Finding] = []
    unnamed: dict[tuple[str, str], int] = {}  # by quota and code: where the one finding about its other groups stands
    for finding, found in zip(findings, subjects, strict=True):
        if found is None:
            shown.append(finding)
            continue
        numbers, subject = found
        id, _ = numbers
        params = dict(finding.params)
        if subject not in allowed[numbers]:
            params = {key: params[key] for key in _QUOTA_KEPT if key in params}
        if found in told:
            params |= {"group_id": subject, "group_name": names[subject]}
        elif known[id].per == "group":
            if any(quota_id == id for (quota_id, _), _ in told):
                continue
            key = (id, finding.code)
            if key in unnamed:  # the first period of any of them
                at = unnamed[key]
                shown[at] = min(shown[at], replace(finding, params=params), key=_first_day)
                continue
            unnamed[key] = len(shown)
        shown.append(replace(finding, params=params))
    return shown


def _first_day(finding: Finding) -> date:
    day = finding.params.get("period_start")
    return day if isinstance(day, date) else date.min


def shown_usage(
    ctx: Context, s: OSSession, visibility: Visibility, quotas: Sequence[Quota], usage: Usage
) -> list[UsageOut]:
    """A dry run's `usage` of `quotas`, without the subjects whose numbers the user may not see (M3 spec §4.5). Each
    entry says what the subject has left in its period after the write (M5 spec §3.5): its balance as the balances
    would answer, on today in the workspace's zone, or on the period's nearest day when today isn't in it. Run after
    the write's usage is written, in its transaction."""
    by_id = {str(quota.id): quota for quota in quotas}
    zones = {quota.workspace_id: zone(get_or_404(s, Workspace, quota.workspace_id).time_zone) for quota in quotas}

    def remaining(quota_id: str, subject: str, period: tuple[date, date] | None) -> Decimal:
        quota = by_id[quota_id]
        day = local_date(ctx.now(), zones[quota.workspace_id])
        if period is not None:
            day = min(max(day, period[0]), period[1])
        return subject_balances(s, quota, day, [subject], now=ctx.now())[0].remaining

    items = visibility.usage([quota_out(quota) for quota in quotas], usage_out(quota_specs(quotas), usage, remaining))
    groups = {item.subject for item in items if by_id[str(item.quota_id)].per == "group"}
    names = PersonGroups(ctx, s).name(groups)
    return [
        item.model_copy(update={"subject_name": names[item.subject]})
        if by_id[str(item.quota_id)].per == "group"
        else item
        for item in items
    ]


def _split(
    visibility: Visibility, workspace_id: uuid.UUID, findings: Sequence[Finding], key: str
) -> list[SplitIds | None]:
    """Each finding's booking ids under `key` as the user may see them (M3 spec §4.4), all in the same few queries;
    None for a finding without them."""
    groups = [_ids(f.params.get(key)) for f in findings]
    splits = visibility.split_each([group or [] for group in groups], workspace_id)
    return [None if group is None else split for group, split in zip(groups, splits, strict=True)]


def _ids(value: object) -> list[uuid.UUID] | None:
    """The bookings a finding names. A plugin's finding may list anything: an entry that isn't an id names none."""
    if not isinstance(value, list | tuple | set | frozenset):
        return None
    ids: list[uuid.UUID] = []
    for item in cast(Iterable[object], value):
        try:
            ids.append(uuid.UUID(str(item)))
        except ValueError:
            continue
    return ids


def _listed(params: Mapping[str, object], split: SplitIds | None) -> dict[str, object]:
    """`params` with `booking_ids` listing the bookings the user may view, from any workspace, and counting the
    others: in `private` when they're in the caller's workspace, in `other_workspaces` when not (M3 spec §4.4)."""
    if split is None:
        return dict(params)
    seen = {"booking_ids": sorted(str(id) for id in split.listed), "private": split.private}
    return {**params, **seen, "other_workspaces": split.other_workspaces}


def _warning_params(
    finding: Finding, split: SplitIds | None, resources: Mapping[uuid.UUID, Resource]
) -> dict[str, Any]:
    if finding.code in _CAPACITY_CODES:
        return _with_name({k: finding.params[k] for k in _CAPACITY_PARAMS if k in finding.params}, resources)
    return _with_name(_listed(finding.params, split), resources)


def _conflict(
    first: Finding,
    findings: Sequence[Finding],
    visibility: Visibility,
    workspace_id: uuid.UUID,
    resources: dict[uuid.UUID, Resource],
) -> Conflict:
    conflicts: list[dict[str, Any]] = []
    capacity = [f for f in findings if f.code in _CAPACITY_CODES]
    for finding, split in zip(capacity, _split(visibility, workspace_id, capacity, "involved_ids"), strict=True):
        item = {k: finding.params[k] for k in _CAPACITY_KEYS}
        item["reject"] = finding.reject
        conflicts.append(to_json_value(_listed(item, split or SplitIds([], 0, 0))))
    params: dict[str, Any] = {k: first.params[k] for k in _CAPACITY_PARAMS if k in first.params}
    resource_id = params.get("resource_id")
    name = None
    if isinstance(resource_id, str):
        resource = resources.get(uuid.UUID(resource_id))
        name = resource.name if resource is not None else None
        params = {"resource_id": resource_id, "resource_name": name, **params}
    if first.code in _CAPACITY_CODES and isinstance(params.get("start"), datetime):
        start, end = to_json_value(params["start"]), to_json_value(params["end"])
        detail = f"{name or resource_id} is over capacity from {start} to {end}."
    else:
        detail = f"the booking was rejected ({first.code})"
    return Conflict(detail, code=first.code, params=to_json_value(params), conflicts=conflicts)


# --- writing ----------------------------------------------------------------------------------------------------------


def insert(
    s: OSSession,
    booking_id: uuid.UUID,
    plan: Plan,
    usage: Usage,
    *,
    series_id: uuid.UUID | None = None,
    recurrence_id: datetime | None = None,
) -> Booking:
    """Add the planned booking, its first history entry and its quota usage; flushed, so the checks that follow in
    the transaction count it. `series_id`/`recurrence_id`: an occurrence's (M2 spec §7.1)."""
    booking = Booking(
        id=booking_id,
        workspace_id=plan.booking_type.workspace_id,
        booking_type_id=plan.booking_type.id,
        start_at=plan.start,
        end_at=plan.end,
        fields=visible_values(plan.defs, plan.fields),
        description=plan.description,
        meta=plan.metadata,
        external_id=plan.external_id,
        created_by=plan.created_by,
        booked_for=plan.booked_for,
        status=plan.status.value,
        approval_stage=written_stage(None, plan, restart=True),
        tentative=plan.tentative,
        version=1,
        series_id=series_id,
        recurrence_id=recurrence_id,
        allocations=[BookingResource(resource_id=r, amount=a) for r, a in plan.allocations],
    )
    s.add(booking)
    s.flush()
    record_status(s, booking.id, plan.status, plan.created_by)
    add_usage(s, booking.id, usage)
    s.flush()
    return booking


def apply(s: OSSession, booking: Booking, plan: Plan, user_id: str) -> None:
    """Write the plan; bump `version` only if something changed (spec §5.5). A new status gets a history entry. A
    request whose times, resources, amounts, type or user change starts again at the first approval stage."""
    fields = visible_values(plan.defs, plan.fields) if plan.check_fields else booking.fields
    old_allocations = [(a.resource_id, a.amount) for a in booking.allocations]
    allocations_changed = old_allocations != plan.allocations
    moved = (plan.start, plan.end, plan.booking_type.id, plan.booked_for) != (
        booking.start_at,
        booking.end_at,
        booking.booking_type_id,
        booking.booked_for,
    )
    new = {
        "booking_type_id": plan.booking_type.id,
        "start_at": plan.start,
        "end_at": plan.end,
        "fields": fields,
        "description": plan.description,
        "meta": plan.metadata,
        "external_id": plan.external_id,
        "booked_for": plan.booked_for,
        "status": plan.status.value,
        "approval_stage": written_stage(booking, plan, restart=moved or allocations_changed),
        "tentative": plan.tentative,  # not a move: it keeps the stage
    }
    changed = [name for name, value in new.items() if getattr(booking, name) != value]
    if not changed and not allocations_changed:
        return
    for name in changed:
        setattr(booking, name, new[name])
    if allocations_changed:
        booking.allocations.clear()
        s.flush()
        booking.allocations.extend(BookingResource(resource_id=r, amount=a) for r, a in plan.allocations)
    if "status" in changed:
        record_status(s, booking.id, plan.status, user_id)
    booking.version += 1
    s.flush()


def overridden(warnings: Sequence[WarningOut]) -> list[str]:
    """The codes of the findings `override_rules` let through: an event's `overridden` (M3 spec §3.7, §5.1)."""
    return [w.code for w in warnings if w.overridden]


def answer(
    booking: Booking,
    defs: Sequence[FieldDef],
    warnings: list[WarningOut],
    usage: list[UsageOut] | None,
    now: datetime | None = None,
    working_time: list[WorkingTimeUseOut] | None = None,
) -> BookingWrite:
    """`usage` and `working_time` only on dry runs (M2 spec §8.5, M10 spec §3.9). `now`: the write's clock, so that
    `overdue` is as a read says."""
    return BookingWrite(
        **booking_out(booking, defs, now=now).model_dump(), warnings=warnings, usage=usage, working_time=working_time
    )


def working_time(s: OSSession, workspace_id: uuid.UUID, plan: Plan) -> list[WorkingTimeUseOut]:
    """A dry run's `working_time` (M10 spec §3.9): each of the booking's resources once, in its order, on its calendar
    in the workspace's zone, as a `days` and a `working_hours` quota would count it."""
    ids = list(dict.fromkeys(resource_id for resource_id, _ in plan.allocations))
    calendars = resource_calendars(s, set(ids))
    tz = zone(get_or_404(s, Workspace, workspace_id).time_zone)
    found: list[WorkingTimeUseOut] = []
    walked: dict[int, WorkingTimeUse] = {}  # by calendar: resources that share one work alike
    for resource_id in ids:
        calendar = calendars.get(str(resource_id))
        if (used := walked.get(id(calendar))) is None:
            used = walked[id(calendar)] = working_time_used(plan.start, plan.end, calendar, tz)
        found.append(WorkingTimeUseOut(resource_id=resource_id, days=used.days, hours=used.hours))
    return found
