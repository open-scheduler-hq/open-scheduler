"""Blocked period operations (M2 spec §4.4). Writes need `workspace.admin` on its workspace, reads `workspace.view`.

Also how bookings read them: `covering_periods` gives the periods that overlap a range, each with the resources its
nodes cover. Ids of booking types and nodes deleted since are ignored: they stop no type and cover no resource.
"""

import uuid
from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import select

from ..engine.fields import Issue
from ..engine.rules import BlockedPeriodSpec, OnViolation
from ..schemas import BlockedPeriodIn, BlockedPeriodOut, BlockedPeriodPatch, Page
from ..storage.models import BlockedPeriod, BookingType, Workspace, WorkspaceNode
from ..storage.tenant import OSSession
from . import events
from .context import (
    Context,
    check_filters,
    check_window,
    ensure_external_id_free,
    get_or_404,
    lookup,
    paginate,
    raise_issues,
)
from .convert import blocked_period_out, workspace_out

__all__ = ["BlockedPeriods", "covering_periods"]

_COLUMNS = {"start": "start_at", "end": "end_at", "metadata": "meta"}


class BlockedPeriods:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def get(self, id: uuid.UUID) -> BlockedPeriodOut:
        with self._ctx.read() as s:
            period = get_or_404(s, BlockedPeriod, id)
            workspace = get_or_404(s, Workspace, period.workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            return blocked_period_out(period)

    def create(self, data: BlockedPeriodIn) -> BlockedPeriodOut:
        with self._ctx.write() as s:
            issues: list[Issue] = []
            workspace = lookup(s, Workspace, data.workspace_id, ("workspace_id",), issues)
            raise_issues(issues)
            assert workspace is not None
            self._ctx.authorize("workspace.admin", workspace_out(workspace))
            raise_issues(
                [
                    *_range_issues(data.start, data.end),
                    *_reference_issues(s, workspace.id, data.booking_type_ids, data.node_ids),
                ]
            )
            ensure_external_id_free(s, BlockedPeriod, data.external_id)
            period = BlockedPeriod(
                workspace_id=workspace.id,
                name=data.name,
                start_at=data.start,
                end_at=data.end,
                booking_type_ids=[str(id) for id in data.booking_type_ids],
                node_ids=[str(id) for id in data.node_ids],
                on_violation=data.on_violation,
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(period)
            s.flush()
            out = blocked_period_out(period)
            events.created(s, "blocked_period", out, workspace_id=workspace.id)
            return out

    def update(self, id: uuid.UUID, patch: BlockedPeriodPatch) -> BlockedPeriodOut:
        with self._ctx.write() as s:
            period = get_or_404(s, BlockedPeriod, id)
            workspace = get_or_404(s, Workspace, period.workspace_id)
            self._ctx.authorize("workspace.admin", workspace_out(workspace))
            before = blocked_period_out(period)
            changes = patch.changes()
            issues: list[Issue] = []
            if "start" in changes or "end" in changes:
                issues.extend(_range_issues(changes.get("start", period.start_at), changes.get("end", period.end_at)))
            issues.extend(_reference_issues(s, workspace.id, patch.booking_type_ids or [], patch.node_ids or []))
            raise_issues(issues)
            if "external_id" in changes:
                ensure_external_id_free(s, BlockedPeriod, changes["external_id"], period.id)
            for name, value in changes.items():
                if name in ("booking_type_ids", "node_ids"):
                    value = [str(item) for item in value]
                setattr(period, _COLUMNS.get(name, name), value)
            s.flush()
            out = blocked_period_out(period)
            events.updated(s, "blocked_period", before, out, workspace_id=period.workspace_id)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            period = get_or_404(s, BlockedPeriod, id)
            workspace = get_or_404(s, Workspace, period.workspace_id)
            self._ctx.authorize("workspace.admin", workspace_out(workspace))
            events.deleted(s, "blocked_period", blocked_period_out(period), workspace_id=period.workspace_id)
            s.delete(period)

    # `list` comes last: as a class attribute it would shadow the builtin in the signatures above.
    def list(
        self,
        workspace_id: uuid.UUID,
        *,
        start: datetime | None = None,
        end: datetime | None = None,
        limit: int = 100,
        cursor: str | None = None,
        external_id: str | None = None,
    ) -> Page[BlockedPeriodOut]:
        """A workspace's blocked periods; with a window (both ends, or neither), those that overlap it."""
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            base = select(BlockedPeriod).where(BlockedPeriod.workspace_id == workspace_id)
            if start is not None or end is not None:
                start, end = check_window(start, end)
                base = base.where(BlockedPeriod.start_at < end, BlockedPeriod.end_at > start)
            if external_id is not None:
                base = base.where(BlockedPeriod.external_id == external_id)
            return paginate(s, base, BlockedPeriod, limit=limit, cursor=cursor, convert=blocked_period_out)


def covering_periods(s: OSSession, workspace_id: uuid.UUID, start: datetime, end: datetime) -> list[BlockedPeriodSpec]:
    """The workspace's blocked periods that overlap `[start, end)`, with the resources their nodes cover."""
    periods = list(
        s.scalars(
            select(BlockedPeriod)
            .where(
                BlockedPeriod.workspace_id == workspace_id, BlockedPeriod.start_at < end, BlockedPeriod.end_at > start
            )
            .order_by(BlockedPeriod.start_at, BlockedPeriod.id)
        )
    )
    covered = _covered_resources(s, workspace_id) if any(p.node_ids for p in periods) else {}
    return [
        BlockedPeriodSpec(
            id=str(period.id),
            name=period.name,
            start=period.start_at,
            end=period.end_at,
            booking_type_ids=frozenset(period.booking_type_ids),
            resource_ids=(
                frozenset(resource for node in period.node_ids for resource in covered.get(node, ()))
                if period.node_ids
                else None
            ),
            on_violation=OnViolation(period.on_violation),
        )
        for period in periods
    ]


def _covered_resources(s: OSSession, workspace_id: uuid.UUID) -> dict[str, set[str]]:
    """Per node of the workspace's tree (as an id string), the resources of it and of every node below it."""
    rows = s.execute(
        select(WorkspaceNode.id, WorkspaceNode.parent_id, WorkspaceNode.resource_id).where(
            WorkspaceNode.workspace_id == workspace_id
        )
    ).all()
    parents = {id: parent for id, parent, _ in rows}
    covered: dict[str, set[str]] = {str(id): set() for id, _, _ in rows}
    for id, _, resource_id in rows:
        if resource_id is None:
            continue
        current: uuid.UUID | None = id
        seen: set[uuid.UUID] = set()
        while current is not None and current not in seen:  # up to the root: every ancestor covers this resource
            seen.add(current)
            covered[str(current)].add(str(resource_id))
            current = parents.get(current)
    return covered


def _range_issues(start: datetime, end: datetime) -> list[Issue]:
    if end <= start:
        return [Issue("value.invalid", ("end",), {"reason": "not_after_start"})]
    return []


def _reference_issues(
    s: OSSession, workspace_id: uuid.UUID, booking_type_ids: Sequence[uuid.UUID], node_ids: Sequence[uuid.UUID]
) -> list[Issue]:
    """Each type and node must belong to the workspace."""
    issues: list[Issue] = []
    for field, model, ids in (
        ("booking_type_ids", BookingType, booking_type_ids),
        ("node_ids", WorkspaceNode, node_ids),
    ):
        if not ids:
            continue
        found = set(s.scalars(select(model.id).where(model.workspace_id == workspace_id, model.id.in_(set(ids)))))
        issues.extend(
            Issue("reference.not_found", (field, position), {"id": str(id)})
            for position, id in enumerate(ids)
            if id not in found
        )
    return issues
