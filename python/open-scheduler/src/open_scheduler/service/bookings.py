"""Booking operations: the order of checks (spec §4.7, M2 spec §8.1), the write lock (§3.5), the check (§3.3) and
the statuses (M2 spec §5).

A write runs in one transaction: look up → authorize → body references → lock the booking and read it again → lock
its resources (as just read) and the new ones → If-Match → business rules → the `validate_booking` plugins (built-in
capacity, booking-type rules, blocked periods and quotas, plus installed ones) → write. The ORM booking is not touched
before the check, so autoflush can't leak the new values into the queries the check makes.
"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import select

from ..engine import ACTIVE_STATUSES, Allocation, Blocks, BookingSpec, BookingStatus, OnConflict
from ..engine.fields import FieldDef, Issue, validate_values, visible_values
from ..engine.localtime import zone
from ..engine.quotas import QuotaSpec
from ..engine.rules import Granularity
from ..engine.statuses import Approval, StatusAction, approve_needed, initial_status, transition, updated_status
from ..errors import Conflict, NotFound, Stale, ValidationFailed
from ..ids import uuid7
from ..plugins import BookingCheck, Finding
from ..schemas import (
    AllocationIn,
    AllocationOut,
    BookingDraft,
    BookingIn,
    BookingOut,
    BookingPatch,
    BookingWrite,
    Page,
    StatusChangeOut,
    UsageOut,
    WarningOut,
    to_json_value,
)
from ..storage.models import (
    Booking,
    BookingResource,
    BookingStatusChange,
    BookingType,
    Quota,
    Resource,
    Workspace,
    WorkspaceNode,
)
from ..storage.tenant import OSSession
from .blocked_periods import covering_periods
from .booking_status import PERMISSIONS, TARGETS, drop_history, ensure_active, invalid_transition, record_status
from .booking_types import type_rules
from .calendars import resolved_calendars, resource_calendar_id
from .context import (
    Context,
    calendar_range_issues,
    check_filters,
    check_window,
    ensure_external_id_free,
    field_defs,
    get_or_404,
    lookup,
    paginate,
    raise_issues,
)
from .convert import booking_out, status_change_out, workspace_out
from .quota_usage import (
    Usage,
    drop_usage,
    lock_booking_quotas,
    quota_checks,
    quota_spec,
    stored_usage,
    usage_of,
    usage_out,
    write_usage,
)

__all__ = ["Bookings"]

_CAPACITY_CODES = ("booking.conflict", "booking.over_capacity")
_CAPACITY_KEYS = ("resource_id", "start", "end", "load", "capacity")

Allocations = list[tuple[uuid.UUID, Decimal | None]]


@dataclass
class _Plan:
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
            status=self.status.value,
        )


def _resolve(items: Sequence[AllocationIn], booking_type: BookingType) -> Allocations:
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
        status=status,
    )


def _specs(quotas: Sequence[Quota]) -> list[QuotaSpec]:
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


class Bookings:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    # --- reading ------------------------------------------------------------------------------------------------

    def get(self, id: uuid.UUID) -> BookingOut:
        with self._ctx.read() as s:
            booking = get_or_404(s, Booking, id)
            workspace = get_or_404(s, Workspace, booking.workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            return booking_out(booking)

    # --- writing ------------------------------------------------------------------------------------------------

    def create(self, data: BookingIn, *, dry_run: bool = False) -> BookingWrite:
        """`dry_run`: run every check and save nothing; the answer adds `usage` (M2 spec §8.5)."""
        with self._ctx.write(dry_run=dry_run) as s:
            issues: list[Issue] = []
            booking_type = lookup(s, BookingType, data.booking_type_id, ("booking_type_id",), issues)
            resources = self._lookup_resources(s, data.resources, issues)
            raise_issues(issues)
            assert booking_type is not None
            default = initial_status(Approval(booking_type.approval))
            plan = _Plan(
                booking_type=booking_type,
                defs=field_defs(booking_type.field_defs),
                start=data.start,
                end=data.end,
                allocations=_resolve(data.resources, booking_type),
                fields=data.fields,
                check_fields=True,
                description=data.description,
                metadata=data.metadata,
                external_id=data.external_id,
                status=BookingStatus(data.status) if data.status is not None else default,
                created_by=self._ctx.user.id,
            )
            draft = plan.draft()
            self._ctx.authorize("booking.create", draft)
            if approve_needed(default, plan.status):
                self._ctx.authorize("booking.approve", draft)
            quotas = lock_booking_quotas(self._ctx.db, s, booking_type.workspace_id, [booking_type.id])
            self._ctx.db.lock_resources(s, list(resources))
            raise_issues(self._business_issues(s, booking_type.workspace_id, plan, resources))
            ensure_external_id_free(s, Booking, plan.external_id)
            booking_id = uuid7()
            warnings, usage = self._check(s, booking_id, booking_type.workspace_id, plan, resources, quotas)
            booking = Booking(
                id=booking_id,
                workspace_id=booking_type.workspace_id,
                booking_type_id=booking_type.id,
                start_at=plan.start,
                end_at=plan.end,
                fields=visible_values(plan.defs, plan.fields),
                description=plan.description,
                meta=plan.metadata,
                external_id=plan.external_id,
                created_by=plan.created_by,
                status=plan.status.value,
                version=1,
                allocations=[BookingResource(resource_id=r, amount=a) for r, a in plan.allocations],
            )
            s.add(booking)
            s.flush()
            record_status(s, booking.id, plan.status, plan.created_by)
            write_usage(s, booking.id, usage)
            return self._answer(booking, plan.defs, warnings, usage_out(_specs(quotas), usage) if dry_run else None)

    def update(
        self, id: uuid.UUID, patch: BookingPatch, *, expected_version: int | None = None, dry_run: bool = False
    ) -> BookingWrite:
        """`dry_run`: run every check and save nothing; the answer adds `usage` (M2 spec §8.5)."""
        with self._ctx.write(dry_run=dry_run) as s:
            booking = get_or_404(s, Booking, id)
            self._ctx.authorize("booking.update", booking_out(booking))
            changes = patch.changes()
            issues: list[Issue] = []
            new_type: BookingType | None = None
            if "booking_type_id" in changes:
                new_type = lookup(s, BookingType, changes["booking_type_id"], ("booking_type_id",), issues)
            resources: dict[uuid.UUID, Resource] = {}
            if patch.resources is not None:
                resources = self._lookup_resources(s, patch.resources, issues)
            raise_issues(issues)

            booking, quotas = self._lock_and_reread(
                s, booking, extra_resources=list(resources), extra_types=[new_type.id] if new_type else []
            )
            if expected_version is not None and booking.version != expected_version:
                raise Stale(f"booking {id} is at version {booking.version}, not {expected_version}")
            ensure_active(booking)

            booking_type = new_type or booking.booking_type
            type_changed = booking_type.id != booking.booking_type_id
            defs = field_defs(booking_type.field_defs)
            stored = [(a.resource_id, a.amount) for a in booking.allocations]
            if patch.resources is not None:
                allocations = _resolve(patch.resources, booking_type)
            else:
                allocations = [(a.resource_id, a.amount) for a in booking.allocations]
                resources = self._load_resources(s, [r for r, _ in allocations])
            if "fields" in changes:
                fields, check_fields = changes["fields"], True
            elif type_changed:
                fields, check_fields = visible_values(defs, booking.fields), True
            else:
                fields, check_fields = booking.fields, False
            start, end = changes.get("start", booking.start_at), changes.get("end", booking.end_at)
            # Times, resources or amounts: what the check reads (spec §3.3, M2 spec §4.3).
            moved = (start, end, allocations) != (booking.start_at, booking.end_at, stored)
            default = updated_status(
                BookingStatus(booking.status),
                Approval(booking_type.approval),
                changed=moved or type_changed,
                type_changed=type_changed,
            )
            plan = _Plan(
                booking_type=booking_type,
                defs=defs,
                start=start,
                end=end,
                allocations=allocations,
                fields=fields,
                check_fields=check_fields,
                description=changes.get("description", booking.description),
                metadata=changes.get("metadata", booking.meta),
                external_id=changes.get("external_id", booking.external_id),
                status=BookingStatus(patch.status) if patch.status is not None else default,
                created_by=booking.created_by,
            )
            draft = plan.draft().model_copy(update={"workspace_id": booking.workspace_id})
            self._ctx.authorize("booking.update", draft)
            if approve_needed(default, plan.status):
                self._ctx.authorize("booking.approve", draft)
            # Amounts the update keeps aren't compared with the capacity again: lowering a capacity doesn't reject
            # existing bookings (spec §3.6), so it mustn't block editing them either.
            issues = self._business_issues(s, booking.workspace_id, plan, resources, kept=set(stored))
            if booking_type.workspace_id != booking.workspace_id:
                issues.insert(0, Issue("booking.type_other_workspace", ("booking_type_id",)))
            raise_issues(issues)
            if plan.external_id != booking.external_id:
                ensure_external_id_free(s, Booking, plan.external_id, booking.id)
            # The check runs when the update changes times, resources, amounts or type (spec §3.3, M2 spec §4.3), and
            # then the usage is written again (M2 spec §6.2).
            warnings: list[WarningOut] = []
            usage: Usage | None = None
            if moved or type_changed:
                warnings, usage = self._check(s, booking.id, booking.workspace_id, plan, resources, quotas, booking)
            self._apply(s, booking, plan, self._ctx.user.id)
            if usage is not None:
                write_usage(s, booking.id, usage)
            if not dry_run:
                return self._answer(booking, defs, warnings, None)
            return self._answer(
                booking,
                defs,
                warnings,
                usage_out(_specs(quotas), stored_usage(s, booking.id) if usage is None else usage),
            )

    def delete(self, id: uuid.UUID, *, expected_version: int | None = None) -> None:
        """Deleting takes the booking's history and quota usage with it (M2 spec §5.3)."""
        with self._ctx.write() as s:
            booking = get_or_404(s, Booking, id)
            self._ctx.authorize("booking.delete", booking_out(booking))
            booking, _ = self._lock_and_reread(s, booking)
            if expected_version is not None and booking.version != expected_version:
                raise Stale(f"booking {id} is at version {booking.version}, not {expected_version}")
            drop_usage(s, booking.id)
            drop_history(s, [booking.id])
            s.delete(booking)

    # --- statuses (M2 spec §5.2, §5.3) --------------------------------------------------------------------------

    def approve(self, id: uuid.UUID, comment: str | None = None, *, expected_version: int | None = None) -> BookingOut:
        """`requested` → `confirmed` (`booking.approve`). Runs no check: the request already counted."""
        return self._act(id, StatusAction.APPROVE, comment, expected_version)

    def decline(self, id: uuid.UUID, comment: str | None = None, *, expected_version: int | None = None) -> BookingOut:
        """`requested` → `declined` (`booking.approve`): the booking stops counting."""
        return self._act(id, StatusAction.DECLINE, comment, expected_version)

    def cancel(self, id: uuid.UUID, comment: str | None = None, *, expected_version: int | None = None) -> BookingOut:
        """`requested` or `confirmed` → `cancelled` (`booking.cancel`): the booking stops counting."""
        return self._act(id, StatusAction.CANCEL, comment, expected_version)

    def _act(
        self, id: uuid.UUID, action: StatusAction, comment: str | None, expected_version: int | None
    ) -> BookingOut:
        with self._ctx.write() as s:
            booking = get_or_404(s, Booking, id)
            self._ctx.authorize(PERMISSIONS[action], booking_out(booking))
            # Approving keeps what the booking uses; declining and cancelling drop it, under its quotas' locks.
            closing = TARGETS[action] not in ACTIVE_STATUSES
            booking, _ = self._lock_and_reread(s, booking, lock_quotas=closing, lock_resources=False)
            if expected_version is not None and booking.version != expected_version:
                raise Stale(f"booking {id} is at version {booking.version}, not {expected_version}")
            target = transition(action, BookingStatus(booking.status))
            if target is None:
                raise invalid_transition(booking, action)
            booking.status = target.value
            booking.version += 1
            record_status(s, booking.id, target, self._ctx.user.id, comment)
            if target not in ACTIVE_STATUSES:
                drop_usage(s, booking.id)
            s.flush()
            return booking_out(booking)

    def history(self, id: uuid.UUID, *, limit: int = 100, cursor: str | None = None) -> Page[StatusChangeOut]:
        """Every status the booking has had, oldest first (`workspace.view`). Comments show only to the booking's
        creator and to users allowed `booking.approve` on it (M2 spec §5.3)."""
        with self._ctx.read() as s:
            booking = get_or_404(s, Booking, id)
            workspace = get_or_404(s, Workspace, booking.workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            mine = booking.created_by is not None and booking.created_by == self._ctx.user.id
            show = mine or self._ctx.allowed("booking.approve", booking_out(booking))
            base = select(BookingStatusChange).where(BookingStatusChange.booking_id == id)
            return paginate(
                s,
                base,
                BookingStatusChange,
                limit=limit,
                cursor=cursor,
                convert=lambda change: status_change_out(change, show_comment=show),
            )

    # --- steps --------------------------------------------------------------------------------------------------

    def _lock_and_reread(
        self,
        s: OSSession,
        booking: Booking,
        extra_resources: Sequence[uuid.UUID] = (),
        *,
        extra_types: Sequence[uuid.UUID] = (),
        lock_quotas: bool = True,
        lock_resources: bool = True,
    ) -> tuple[Booking, list[Quota]]:
        """Lock the booking's row and read it again, then the quotas of its type and of `extra_types` (and those it
        has usage in), then its resources and `extra_resources` (spec §3.5, M2 spec §8.3). Returns the booking and the
        locked quotas.

        The row comes first: while it's locked, no one else can change the booking, so the quotas and resources
        locked next are the ones the check reads, even if another request moved the booking since it was first read.
        A status action runs no check, so it locks no resources.
        """
        id = booking.id
        self._ctx.db.lock_booking(s, id)
        s.expire(booking)
        fresh = s.get(Booking, id, populate_existing=True)
        if fresh is None:
            raise NotFound(f"Booking {id} not found")
        quotas = (
            lock_booking_quotas(self._ctx.db, s, fresh.workspace_id, [fresh.booking_type_id, *extra_types], fresh.id)
            if lock_quotas
            else []
        )
        if lock_resources:
            self._ctx.db.lock_resources(s, [a.resource_id for a in fresh.allocations] + list(extra_resources))
        return fresh, quotas

    @staticmethod
    def _answer(
        booking: Booking, defs: Sequence[FieldDef], warnings: list[WarningOut], usage: list[UsageOut] | None
    ) -> BookingWrite:
        """`usage` only on dry runs (M2 spec §8.5)."""
        return BookingWrite(**booking_out(booking, defs).model_dump(), warnings=warnings, usage=usage)

    @staticmethod
    def _lookup_resources(
        s: OSSession, items: Sequence[AllocationIn], issues: list[Issue]
    ) -> dict[uuid.UUID, Resource]:
        ids = {a.resource_id for a in items}
        found = {r.id: r for r in s.scalars(select(Resource).where(Resource.id.in_(ids)))} if ids else {}
        for index, item in enumerate(items):
            if item.resource_id not in found:
                issues.append(
                    Issue("reference.not_found", ("resources", index, "resource_id"), {"id": str(item.resource_id)})
                )
        return found

    @staticmethod
    def _load_resources(s: OSSession, ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, Resource]:
        return {r.id: r for r in s.scalars(select(Resource).where(Resource.id.in_(ids)))} if ids else {}

    @staticmethod
    def _business_issues(
        s: OSSession,
        workspace_id: uuid.UUID,
        plan: _Plan,
        resources: dict[uuid.UUID, Resource],
        kept: set[tuple[uuid.UUID, Decimal | None]] | None = None,
    ) -> list[Issue]:
        """The rules besides the capacity check. `kept`: on an update, the stored (resource, amount) pairs."""
        issues: list[Issue] = []
        if plan.end <= plan.start:
            issues.append(Issue("booking.end_before_start", ("end",)))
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
        if plan.check_fields:
            issues.extend(validate_values(plan.defs, plan.fields))
        if plan.booking_type.on_conflict == OnConflict.REJECT:
            for index, (resource_id, amount) in enumerate(plan.allocations):
                capacity = resources[resource_id].capacity
                if amount is not None and amount > capacity and (resource_id, amount) not in (kept or set()):
                    params = {"resource_id": resource_id, "amount": amount, "capacity": capacity}
                    issues.append(
                        Issue("booking.amount_exceeds_capacity", ("resources", index, "amount"), to_json_value(params))
                    )
        return issues

    def _check(
        self,
        s: OSSession,
        booking_id: uuid.UUID,
        workspace_id: uuid.UUID,
        plan: _Plan,
        resources: dict[uuid.UUID, Resource],
        quotas: Sequence[Quota],
        stored: Booking | None = None,
    ) -> tuple[list[WarningOut], Usage]:
        """Run every `validate_booking` plugin (M2 spec §8.1): rejecting rule findings raise `ValidationFailed` (422),
        else a rejecting conflict raises `Conflict` (409); otherwise return every finding as a warning, and the usage
        the booking would have of `quotas` (the locked quotas of its old and new type, M2 spec §6.4).

        `stored`: on an update, the booking as stored, still unchanged.
        """
        candidate = _spec(
            booking_id,
            workspace_id,
            plan.booking_type,
            plan.start,
            plan.end,
            plan.allocations,
            plan.created_by,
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
                status=BookingStatus(b.status),
            )
            for b, t in rows
        ]
        owners = {str(b.id): b.workspace_id for b, _ in rows}
        capacities = {str(r): resources[r].capacity for r in ids}
        rules = type_rules(plan.booking_type)
        if rules.granularity is not Granularity.ANY or rules.rules or quotas:  # they read local times and calendars
            raise_issues(calendar_range_issues(plan.start, plan.end, ("start", "end")))
        workspace = s.get(Workspace, workspace_id)
        assert workspace is not None  # a booking's workspace is a foreign key
        uses = {r: resource_calendar_id(resources[r]) for r in ids}
        resolved = resolved_calendars(s, {c for c in uses.values() if c is not None})
        calendars = {str(r): None if c is None else resolved.get(c) for r, c in uses.items()}
        specs = _specs(quotas)
        usage = usage_of(specs, candidate, calendars, zone(workspace.time_zone)) if specs else {}
        check = BookingCheck(
            candidate=candidate,
            stored=before,
            existing=existing,
            capacities=capacities,
            now=self._ctx.now(),
            booking_type=rules,
            calendars=calendars,
            time_zone=workspace.time_zone,
            user=self._ctx.user,
            blocked_periods=covering_periods(s, workspace_id, plan.start, plan.end),
            quotas=quota_checks(s, specs, booking_id, usage) if specs else (),
        )
        findings = self._ctx.plugins.validate_booking(check)
        broken = [f for f in findings if f.reject and f.kind == "rule"]
        if broken:
            raise ValidationFailed([Issue(f.code, f.path, _with_name(f.params, resources)) for f in broken])
        rejecting = [f for f in findings if f.reject]
        if rejecting:
            raise self._conflict(rejecting[0], findings, owners, workspace_id, resources)
        return [WarningOut(code=f.code, params=self._warning_params(f, resources)) for f in findings], usage

    @staticmethod
    def _warning_params(finding: Finding, resources: Mapping[uuid.UUID, Resource]) -> dict[str, Any]:
        if finding.code in _CAPACITY_CODES:
            return to_json_value({k: finding.params[k] for k in _CAPACITY_KEYS if k in finding.params})
        return _with_name(finding.params, resources)

    @staticmethod
    def _conflict(
        first: Finding,
        findings: Sequence[Finding],
        owners: dict[str, uuid.UUID],
        workspace_id: uuid.UUID,
        resources: dict[uuid.UUID, Resource],
    ) -> Conflict:
        conflicts: list[dict[str, Any]] = []
        for finding in findings:
            if finding.code not in _CAPACITY_CODES:
                continue
            involved = [str(i) for i in finding.params.get("involved_ids", ())]  # type: ignore[union-attr]
            item = {k: finding.params[k] for k in _CAPACITY_KEYS}
            item["reject"] = finding.reject
            item["booking_ids"] = sorted(i for i in involved if owners.get(i) == workspace_id)
            item["other_workspaces"] = sum(1 for i in involved if owners.get(i) != workspace_id)
            conflicts.append(to_json_value(item))
        params: dict[str, Any] = {k: first.params[k] for k in _CAPACITY_KEYS if k in first.params}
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

    @staticmethod
    def _apply(s: OSSession, booking: Booking, plan: _Plan, user_id: str) -> None:
        """Write the plan; bump `version` only if something changed (spec §5.5). A new status gets a history entry."""
        fields = visible_values(plan.defs, plan.fields) if plan.check_fields else booking.fields
        new = {
            "booking_type_id": plan.booking_type.id,
            "start_at": plan.start,
            "end_at": plan.end,
            "fields": fields,
            "description": plan.description,
            "meta": plan.metadata,
            "external_id": plan.external_id,
            "status": plan.status.value,
        }
        changed = [name for name, value in new.items() if getattr(booking, name) != value]
        old_allocations = [(a.resource_id, a.amount) for a in booking.allocations]
        allocations_changed = old_allocations != plan.allocations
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

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(
        self,
        workspace_id: uuid.UUID,
        *,
        start: datetime | None = None,
        end: datetime | None = None,
        external_id: str | None = None,
        statuses: Sequence[str] | None = None,
        limit: int = 100,
        cursor: str | None = None,
    ) -> Page[BookingOut]:
        """A workspace's bookings overlapping `[start, end)`, with `external_id`, or with one of `statuses` (M2 spec
        §5.4): at least one of the three; together they all apply. Every status comes back unless `statuses` says."""
        check_filters(external_id=external_id)
        known = {status.value for status in BookingStatus}
        if statuses is not None and any(status not in known for status in statuses):
            raise ValidationFailed([Issue("value.invalid", ("status",), {"allowed": sorted(known)})])
        with self._ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            base = select(Booking).where(Booking.workspace_id == workspace_id)
            if external_id is not None:
                base = base.where(Booking.external_id == external_id)
            if statuses:
                base = base.where(Booking.status.in_(list(statuses)))
            windowless = external_id is not None or bool(statuses)
            if not windowless and start is None and end is None:
                raise ValidationFailed([Issue("value.invalid", ("from",), {"reason": "window_or_external_id"})])
            if not windowless or start is not None or end is not None:
                start, end = check_window(start, end)
                base = base.where(Booking.start_at < end, Booking.end_at > start)
            types = s.scalars(select(BookingType).where(BookingType.workspace_id == workspace_id))
            defs = {t.id: field_defs(t.field_defs) for t in types}
            return paginate(
                s, base, Booking, limit=limit, cursor=cursor, convert=lambda b: booking_out(b, defs[b.booking_type_id])
            )
