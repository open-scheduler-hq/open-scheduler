"""Workspace operations (spec §2.2). Deleting a workspace also deletes its tree, booking types, blocked periods and
bookings, with their history, and its quotas with their grants, allowances and usage (M2 spec §9)."""

import uuid
from typing import TYPE_CHECKING

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from ..errors import Forbidden, InUse, NotFound, ProductActive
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
from .context import (
    PRODUCT_PREFIX,
    Context,
    check_filters,
    ensure_external_id_free,
    get_or_404,
    paginate,
    refuse_reserved_external_id,
)
from .convert import workspace_out
from .timeline import workspace_actions

if TYPE_CHECKING:
    from . import SchedulerSession

__all__ = ["Workspaces", "delete_product_workspace", "make_workspace"]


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

    def remind(self, id: uuid.UUID, about: str) -> None:
        """Emit `workspace.reminded`, for a plugin only, as `bookings.remind` does for a booking (M10 spec §3.12): for a
        notice that isn't about a booking. `about` (1–255 characters) tells the plugin's notice kind what it is about
        (`NoticeContext.about`) and never leaves the server: the event shows only the workspace, which is unchanged.
        403 `plugin.only` for anyone else; 404 for a workspace not in the tenant."""
        if not 1 <= len(about) <= 255:
            raise ValueError("about must have 1 to 255 characters")
        with self._ctx.write() as s:
            if s.info.get(events.AS_PLUGIN_KEY) is None and not self._ctx.user.id.startswith("plugin:"):
                raise Forbidden("only a plugin may remind about a workspace", code="plugin.only")
            out = workspace_out(get_or_404(s, Workspace, id))
            events.acted(s, "workspace", "reminded", out, out, workspace_id=id, facts={"about": about})

    def create(self, data: WorkspaceIn) -> WorkspaceOut:
        refuse_reserved_external_id(data.external_id)
        return self._create(data, None)

    def _create(self, data: WorkspaceIn, product: str | None) -> WorkspaceOut:
        """A new workspace; `product`, the product it is made for, by activation only (M10 spec §2.2)."""
        with self._ctx.write() as s:
            self._ctx.authorize("tenant.admin", None)
            if product is not None:  # first: a workspace of the product also holds its external id
                taken = select(Workspace.id).where(Workspace.product == product)
                if s.scalar(taken.limit(1)) is not None:
                    raise ProductActive(f"there's already a workspace of the product {product!r}")
            ensure_external_id_free(s, Workspace, data.external_id)
            workspace = Workspace(
                name=data.name,
                time_zone=data.time_zone,
                description=data.description,
                views=data.views.model_dump(mode="json", exclude_none=True),
                meta=data.metadata,
                external_id=data.external_id,
                product=product,
            )
            s.add(workspace)
            try:
                s.flush()
            except IntegrityError as error:  # another activation made it first: the product's key, or its external id's
                text = str(error.orig).lower()  # names the key, not its values (`hide_server_detail`)
                reserved = data.external_id is not None and data.external_id.startswith(PRODUCT_PREFIX)
                if product is None or not ("product" in text or (reserved and "external_id" in text)):
                    raise
                raise ProductActive(f"there's already a workspace of the product {product!r}") from error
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
                if workspace.product is not None and changes["external_id"] != workspace.external_id:
                    raise InUse("a product's workspace keeps its external id", code="workspace.product")
                refuse_reserved_external_id(changes["external_id"] if workspace.product is None else None)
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
        self._delete(id, product=False)

    def _delete(self, id: uuid.UUID, *, product: bool) -> None:
        """Delete the workspace and all it holds; `product`: it may be a product's (removing the product)."""
        with self._ctx.write() as s:
            workspace = get_or_404(s, Workspace, id)
            before = workspace_out(workspace)
            self._ctx.authorize("workspace.admin", before)
            if workspace.product is not None and not product:
                raise InUse("a product's workspace goes with its product's data", code="workspace.product")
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


def make_workspace(session: "SchedulerSession", data: WorkspaceIn, *, product: str) -> WorkspaceOut:
    """The workspace of `product`, for activation (M10 spec §2.3): `data.external_id` may be `product:<id>`, and the
    workspace records its product. 409 `product.active` when the tenant has one."""
    return session.workspaces._create(data, product)  # pyright: ignore[reportPrivateUsage]


def delete_product_workspace(session: "SchedulerSession", workspace_id: uuid.UUID) -> None:
    """Delete a product's workspace and all it holds, for removing the product (M10 spec §2.2)."""
    session.workspaces._delete(workspace_id, product=True)  # pyright: ignore[reportPrivateUsage]
