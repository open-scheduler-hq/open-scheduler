"""Storage rows → output models. Custom field values are filtered to the keys still defined (spec §2.3)."""

from collections.abc import Sequence

from ..engine.fields import FieldDef, visible_values
from ..schemas import (
    AllocationOut,
    BookingOut,
    BookingTypeOut,
    NodeOut,
    ResourceOut,
    ResourceTypeOut,
    WorkspaceOut,
)
from ..storage.models import Booking, BookingType, Resource, ResourceType, Workspace, WorkspaceNode
from .context import field_defs

__all__ = ["booking_out", "booking_type_out", "node_out", "resource_out", "resource_type_out", "workspace_out"]


def workspace_out(w: Workspace) -> WorkspaceOut:
    return WorkspaceOut(
        id=w.id,
        name=w.name,
        description=w.description,
        metadata=w.meta,
        external_id=w.external_id,
        created_at=w.created_at,
        updated_at=w.updated_at,
    )


def resource_type_out(t: ResourceType) -> ResourceTypeOut:
    return ResourceTypeOut(
        id=t.id,
        name=t.name,
        capacity_unit=t.capacity_unit,
        default_capacity=t.default_capacity,
        field_defs=field_defs(t.field_defs),
        description=t.description,
        metadata=t.meta,
        external_id=t.external_id,
        created_at=t.created_at,
        updated_at=t.updated_at,
    )


def resource_out(r: Resource, defs: Sequence[FieldDef] | None = None) -> ResourceOut:
    defs = field_defs(r.resource_type.field_defs) if defs is None else defs
    return ResourceOut(
        id=r.id,
        resource_type_id=r.resource_type_id,
        name=r.name,
        capacity=r.capacity,
        fields=visible_values(defs, r.fields),
        description=r.description,
        metadata=r.meta,
        external_id=r.external_id,
        created_at=r.created_at,
        updated_at=r.updated_at,
    )


def node_out(n: WorkspaceNode) -> NodeOut:
    return NodeOut(
        id=n.id,
        workspace_id=n.workspace_id,
        parent_id=n.parent_id,
        resource_id=n.resource_id,
        label=n.label,
        position=n.position,
    )


def booking_type_out(t: BookingType) -> BookingTypeOut:
    return BookingTypeOut(
        id=t.id,
        workspace_id=t.workspace_id,
        name=t.name,
        color=t.color,
        field_defs=field_defs(t.field_defs),
        blocks=t.blocks,  # pyright: ignore[reportArgumentType]
        default_amount=t.default_amount,
        on_conflict=t.on_conflict,  # pyright: ignore[reportArgumentType]
        description=t.description,
        metadata=t.meta,
        external_id=t.external_id,
        created_at=t.created_at,
        updated_at=t.updated_at,
    )


def booking_out(b: Booking, defs: Sequence[FieldDef] | None = None) -> BookingOut:
    defs = field_defs(b.booking_type.field_defs) if defs is None else defs
    return BookingOut(
        id=b.id,
        workspace_id=b.workspace_id,
        booking_type_id=b.booking_type_id,
        start=b.start_at,
        end=b.end_at,
        resources=[AllocationOut(resource_id=a.resource_id, amount=a.amount) for a in b.allocations],
        fields=visible_values(defs, b.fields),
        description=b.description,
        metadata=b.meta,
        external_id=b.external_id,
        created_by=b.created_by,
        version=b.version,
        created_at=b.created_at,
        updated_at=b.updated_at,
    )
