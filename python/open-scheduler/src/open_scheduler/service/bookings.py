"""Booking operations: the order of checks (spec §4.7), the write lock (§3.5) and the capacity check (§3.3).

A write runs in one transaction: look up → authorize → body references → lock the booking and read it again → lock
its resources (as just read) and the new ones → If-Match → business rules → capacity check (built-in plugin plus
installed ones) → write. The ORM booking is not touched before the check, so autoflush can't leak the new values into
the query that loads the existing bookings.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import select

from ..engine import Allocation, Blocks, BookingSpec, OnConflict
from ..engine.fields import FieldDef, Issue, validate_values, visible_values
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
    WarningOut,
    to_json_value,
)
from ..storage.models import Booking, BookingResource, BookingType, Resource, Workspace, WorkspaceNode
from ..storage.tenant import OSSession
from .context import (
    Context,
    check_filters,
    check_window,
    ensure_external_id_free,
    field_defs,
    get_or_404,
    lookup,
    paginate,
    raise_issues,
)
from .convert import booking_out, workspace_out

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
        )


def _resolve(items: Sequence[AllocationIn], booking_type: BookingType) -> Allocations:
    """Omitted amount → the type's default; explicit null → full capacity (spec §2.2)."""
    return [(a.resource_id, a.amount if a.amount_given else booking_type.default_amount) for a in items]


def _spec(id: uuid.UUID, workspace_id: uuid.UUID, booking_type: BookingType, plan: _Plan) -> BookingSpec:
    return BookingSpec(
        id=str(id),
        workspace_id=str(workspace_id),
        blocks=Blocks(booking_type.blocks),
        on_conflict=OnConflict(booking_type.on_conflict),
        start=plan.start,
        end=plan.end,
        allocations=tuple(Allocation(str(r), a) for r, a in plan.allocations),
    )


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

    def create(self, data: BookingIn) -> BookingWrite:
        with self._ctx.write() as s:
            issues: list[Issue] = []
            booking_type = lookup(s, BookingType, data.booking_type_id, ("booking_type_id",), issues)
            resources = self._lookup_resources(s, data.resources, issues)
            raise_issues(issues)
            assert booking_type is not None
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
            )
            self._ctx.authorize("booking.create", plan.draft())
            self._ctx.db.lock_resources(s, list(resources))
            raise_issues(self._business_issues(s, booking_type.workspace_id, plan, resources))
            ensure_external_id_free(s, Booking, plan.external_id)
            booking_id = uuid7()
            warnings = self._check_capacity(s, booking_id, booking_type.workspace_id, plan, resources)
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
                created_by=self._ctx.user.id,
                version=1,
                allocations=[BookingResource(resource_id=r, amount=a) for r, a in plan.allocations],
            )
            s.add(booking)
            s.flush()
            return BookingWrite(**booking_out(booking, plan.defs).model_dump(), warnings=warnings)

    def update(self, id: uuid.UUID, patch: BookingPatch, *, expected_version: int | None = None) -> BookingWrite:
        with self._ctx.write() as s:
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

            booking = self._lock_and_reread(s, booking, extra_resources=list(resources))
            if expected_version is not None and booking.version != expected_version:
                raise Stale(f"booking {id} is at version {booking.version}, not {expected_version}")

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
            plan = _Plan(
                booking_type=booking_type,
                defs=defs,
                start=changes.get("start", booking.start_at),
                end=changes.get("end", booking.end_at),
                allocations=allocations,
                fields=fields,
                check_fields=check_fields,
                description=changes.get("description", booking.description),
                metadata=changes.get("metadata", booking.meta),
                external_id=changes.get("external_id", booking.external_id),
            )
            draft = plan.draft().model_copy(update={"workspace_id": booking.workspace_id})
            self._ctx.authorize("booking.update", draft)
            # Amounts the update keeps aren't compared with the capacity again: lowering a capacity doesn't reject
            # existing bookings (spec §3.6), so it mustn't block editing them either.
            issues = self._business_issues(s, booking.workspace_id, plan, resources, kept=set(stored))
            if booking_type.workspace_id != booking.workspace_id:
                issues.insert(0, Issue("booking.type_other_workspace", ("booking_type_id",)))
            raise_issues(issues)
            if plan.external_id != booking.external_id:
                ensure_external_id_free(s, Booking, plan.external_id, booking.id)
            # The check runs when the update changes times, resources, amounts or type (spec §3.3).
            checked = (plan.start, plan.end, plan.allocations) != (booking.start_at, booking.end_at, stored)
            warnings = (
                self._check_capacity(s, booking.id, booking.workspace_id, plan, resources)
                if checked or type_changed
                else []
            )
            self._apply(s, booking, plan)
            return BookingWrite(**booking_out(booking, defs).model_dump(), warnings=warnings)

    def delete(self, id: uuid.UUID, *, expected_version: int | None = None) -> None:
        with self._ctx.write() as s:
            booking = get_or_404(s, Booking, id)
            self._ctx.authorize("booking.delete", booking_out(booking))
            booking = self._lock_and_reread(s, booking)
            if expected_version is not None and booking.version != expected_version:
                raise Stale(f"booking {id} is at version {booking.version}, not {expected_version}")
            s.delete(booking)

    # --- steps --------------------------------------------------------------------------------------------------

    def _lock_and_reread(self, s: OSSession, booking: Booking, extra_resources: Sequence[uuid.UUID] = ()) -> Booking:
        """Lock the booking's row and read it again, then lock its resources and the new ones (spec §3.5).

        The row comes first: while it's locked, no one else can change the booking, so the resources locked next are
        the ones the check reads, even if another request moved the booking since it was first read.
        """
        id = booking.id
        self._ctx.db.lock_booking(s, id)
        s.expire(booking)
        fresh = s.get(Booking, id, populate_existing=True)
        if fresh is None:
            raise NotFound(f"Booking {id} not found")
        self._ctx.db.lock_resources(s, [a.resource_id for a in fresh.allocations] + list(extra_resources))
        return fresh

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

    def _check_capacity(
        self,
        s: OSSession,
        booking_id: uuid.UUID,
        workspace_id: uuid.UUID,
        plan: _Plan,
        resources: dict[uuid.UUID, Resource],
    ) -> list[WarningOut]:
        """Run every `validate_booking` plugin. Raise `Conflict` if one rejects; otherwise return the warnings."""
        candidate = _spec(booking_id, workspace_id, plan.booking_type, plan)
        ids = [r for r, _ in plan.allocations]
        using = select(BookingResource.booking_id).where(BookingResource.resource_id.in_(ids))
        rows = s.execute(
            select(Booking, BookingType)
            .join(BookingType, BookingType.id == Booking.booking_type_id)
            .where(Booking.id.in_(using), Booking.start_at < plan.end, Booking.end_at > plan.start)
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
            )
            for b, t in rows
        ]
        owners = {str(b.id): b.workspace_id for b, _ in rows}
        capacities = {str(r): resources[r].capacity for r in ids}
        check = BookingCheck(
            candidate=candidate,
            stored=None,
            existing=existing,
            capacities=capacities,
            now=datetime.now(UTC),
            user=self._ctx.user,
        )
        findings = self._ctx.plugins.validate_booking(check)
        rejecting = [f for f in findings if f.reject]
        if rejecting:
            raise self._conflict(rejecting[0], findings, owners, workspace_id, resources)
        return [WarningOut(code=f.code, params=self._warning_params(f)) for f in findings]

    @staticmethod
    def _warning_params(finding: Finding) -> dict[str, Any]:
        if finding.code in _CAPACITY_CODES:
            return to_json_value({k: finding.params[k] for k in _CAPACITY_KEYS if k in finding.params})
        return to_json_value(dict(finding.params))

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
    def _apply(s: OSSession, booking: Booking, plan: _Plan) -> None:
        """Write the plan; bump `version` only if something changed (spec §5.5)."""
        fields = visible_values(plan.defs, plan.fields) if plan.check_fields else booking.fields
        new = {
            "booking_type_id": plan.booking_type.id,
            "start_at": plan.start,
            "end_at": plan.end,
            "fields": fields,
            "description": plan.description,
            "meta": plan.metadata,
            "external_id": plan.external_id,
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
        limit: int = 100,
        cursor: str | None = None,
    ) -> Page[BookingOut]:
        """A workspace's bookings overlapping `[start, end)`, or those with `external_id`."""
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            base = select(Booking).where(Booking.workspace_id == workspace_id)
            if external_id is not None:
                base = base.where(Booking.external_id == external_id)
            if external_id is None and start is None and end is None:
                raise ValidationFailed([Issue("value.invalid", ("from",), {"reason": "window_or_external_id"})])
            if external_id is None or start is not None or end is not None:
                start, end = check_window(start, end)
                base = base.where(Booking.start_at < end, Booking.end_at > start)
            types = s.scalars(select(BookingType).where(BookingType.workspace_id == workspace_id))
            defs = {t.id: field_defs(t.field_defs) for t in types}
            return paginate(
                s, base, Booking, limit=limit, cursor=cursor, convert=lambda b: booking_out(b, defs[b.booking_type_id])
            )
