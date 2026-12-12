"""Workspace operations (spec §2.2). Deleting a workspace also deletes its tree, booking types, blocked periods and
bookings, with their history, and its quotas with their grants, allowances and usage (M2 spec §9)."""

import uuid

from sqlalchemy import delete, select

from ..errors import NotFound
from ..schemas import WorkspaceIn, WorkspaceOut, WorkspacePage, WorkspacePatch
from ..storage.models import (
    ApprovalSubstitute,
    BlockedPeriod,
    Booking,
    BookingResource,
    BookingSeries,
    BookingSeriesResource,
    BookingType,
    Quota,
    QuotaAllowance,
    QuotaGrant,
    QuotaUsage,
    RoleAssignment,
    Workspace,
    WorkspaceNode,
)
from . import events
from .booking_status import drop_history
from .context import Context, check_filters, ensure_external_id_free, get_or_404, paginate
from .convert import workspace_out
from .timeline import workspace_actions

__all__ = ["Workspaces"]


class Workspaces:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def list(
        self,
        *,
        limit: int = 100,
        cursor: str | None = None,
        external_id: str | None = None,
        resource_id: uuid.UUID | None = None,
        include_actions: bool = False,
    ) -> WorkspacePage:
        """The workspaces the user may view (`workspace.view`); with `resource_id`, only those whose tree has the
        resource (none for another tenant's); with `include_actions`, what the hook allows the user in each, as
        hints for a UI (M5 spec §3.2)."""
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            base = select(Workspace)
            if external_id is not None:
                base = base.where(Workspace.external_id == external_id)
            if resource_id is not None:
                trees = select(WorkspaceNode.workspace_id).where(WorkspaceNode.resource_id == resource_id)
                base = base.where(Workspace.id.in_(trees))
            page = paginate(
                s,
                base,
                Workspace,
                limit=limit,
                cursor=cursor,
                convert=workspace_out,
                keep=lambda w: self._ctx.allowed("workspace.view", w),
            )
            actions = {w.id: workspace_actions(self._ctx, w) for w in page.items} if include_actions else None
            return WorkspacePage(items=page.items, next_cursor=page.next_cursor, actions=actions)

    def get(self, id: uuid.UUID) -> WorkspaceOut:
        with self._ctx.read() as s:
            out = workspace_out(get_or_404(s, Workspace, id))
            self._ctx.authorize("workspace.view", out)
            return out

    def create(self, data: WorkspaceIn) -> WorkspaceOut:
        with self._ctx.write() as s:
            self._ctx.authorize("tenant.admin", None)
            ensure_external_id_free(s, Workspace, data.external_id)
            workspace = Workspace(
                name=data.name,
                time_zone=data.time_zone,
                description=data.description,
                views=data.views.model_dump(mode="json", exclude_none=True),
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(workspace)
            s.flush()
            out = workspace_out(workspace)
            events.created(s, "workspace", out, workspace_id=workspace.id)
            return out

    def update(self, id: uuid.UUID, patch: WorkspacePatch) -> WorkspaceOut:
        with self._ctx.write() as s:
            workspace = get_or_404(s, Workspace, id)
            before = workspace_out(workspace)
            self._ctx.authorize("workspace.admin", before)
            changes = patch.changes()
            if "external_id" in changes:
                ensure_external_id_free(s, Workspace, changes["external_id"], workspace.id)
            if "views" in changes:  # stored without the keys left out
                changes["views"] = patch.views.model_dump(mode="json", exclude_none=True) if patch.views else {}
            for name, value in changes.items():
                setattr(workspace, "meta" if name == "metadata" else name, value)
            s.flush()
            out = workspace_out(workspace)
            events.updated(s, "workspace", before, out, workspace_id=workspace.id)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            workspace = get_or_404(s, Workspace, id)
            before = workspace_out(workspace)
            self._ctx.authorize("workspace.admin", before)
            # Its lock first, as a booking write with a rule takes it before its rows (the lock order): either waits
            # for the other, and no deadlock on PostgreSQL.
            if id not in self._ctx.db.lock_workspaces(s, [id]):
                raise NotFound(f"Workspace {id} not found")
            # Everything it holds goes with it: only its own event (M3 spec §5.2).
            events.deleted(s, "workspace", before, workspace_id=workspace.id)
            bookings = select(Booking.id).where(Booking.workspace_id == id)
            no_sync = {"synchronize_session": False}
            drop_history(s, bookings)
            quotas = select(Quota.id).where(Quota.workspace_id == id)
            for model in (QuotaUsage, QuotaGrant, QuotaAllowance):
                s.execute(delete(model).where(model.quota_id.in_(quotas)).execution_options(**no_sync))
            s.execute(delete(Quota).where(Quota.workspace_id == id).execution_options(**no_sync))
            s.execute(
                delete(BookingResource).where(BookingResource.booking_id.in_(bookings)).execution_options(**no_sync)
            )
            s.execute(delete(Booking).where(Booking.workspace_id == id).execution_options(**no_sync))
            series = select(BookingSeries.id).where(BookingSeries.workspace_id == id)
            s.execute(
                delete(BookingSeriesResource)
                .where(BookingSeriesResource.series_id.in_(series))
                .execution_options(**no_sync)
            )
            s.execute(delete(BookingSeries).where(BookingSeries.workspace_id == id).execution_options(**no_sync))
            s.execute(delete(BookingType).where(BookingType.workspace_id == id).execution_options(**no_sync))
            s.execute(delete(WorkspaceNode).where(WorkspaceNode.workspace_id == id).execution_options(**no_sync))
            s.execute(delete(BlockedPeriod).where(BlockedPeriod.workspace_id == id).execution_options(**no_sync))
            # Its role assignments go too (M3 spec §3.2); none is tenant-wide, so no tenant admin is lost.
            s.execute(delete(RoleAssignment).where(RoleAssignment.workspace_id == id).execution_options(**no_sync))
            rows = delete(ApprovalSubstitute).where(ApprovalSubstitute.workspace_id == id)
            s.execute(rows.execution_options(**no_sync))
            s.delete(workspace)
