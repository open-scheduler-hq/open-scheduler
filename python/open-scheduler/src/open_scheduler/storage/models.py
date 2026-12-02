"""The M1 tables (spec §2.2). Every table has a unique (tenant_id, id); every foreign key includes tenant_id."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import CheckConstraint, ForeignKeyConstraint, Index, Integer, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base, MainEntity, Record
from .types import DecimalType, JSONType, UTCDateTime

__all__ = [
    "Booking",
    "BookingResource",
    "BookingType",
    "Resource",
    "ResourceType",
    "Workspace",
    "WorkspaceNode",
]


def _tenant_fk(column: str, target: str) -> ForeignKeyConstraint:
    return ForeignKeyConstraint(["tenant_id", column], [f"{target}.tenant_id", f"{target}.id"])


def _keys(*, main: bool) -> tuple[UniqueConstraint, ...]:
    keys = (UniqueConstraint("tenant_id", "id"),)
    return (*keys, UniqueConstraint("tenant_id", "external_id")) if main else keys


class Workspace(MainEntity, Base):
    __tablename__ = "os_workspace"
    __table_args__ = _keys(main=True)

    name: Mapped[str] = mapped_column(String(200))


class ResourceType(MainEntity, Base):
    __tablename__ = "os_resource_type"
    __table_args__ = _keys(main=True)

    name: Mapped[str] = mapped_column(String(200))
    capacity_unit: Mapped[str] = mapped_column(String(20))
    default_capacity: Mapped[Decimal] = mapped_column(DecimalType)
    field_defs: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)


class Resource(MainEntity, Base):
    __tablename__ = "os_resource"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("resource_type_id", "os_resource_type"),
        Index("ix_os_resource_type", "tenant_id", "resource_type_id"),
    )

    resource_type_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(200))
    capacity: Mapped[Decimal] = mapped_column(DecimalType)
    fields: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)

    resource_type: Mapped[ResourceType] = relationship(
        primaryjoin="ResourceType.id == foreign(Resource.resource_type_id)", lazy="joined", viewonly=True
    )


class WorkspaceNode(Record, Base):
    """One node of a workspace's own tree: a resource or a group label (exactly one of the two)."""

    __tablename__ = "os_workspace_node"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("workspace_id", "os_workspace"),
        _tenant_fk("parent_id", "os_workspace_node"),
        _tenant_fk("resource_id", "os_resource"),
        UniqueConstraint("tenant_id", "workspace_id", "resource_id"),
        CheckConstraint("(resource_id IS NULL) <> (label IS NULL)", name="resource_or_label"),
        Index("ix_os_workspace_node_parent", "tenant_id", "workspace_id", "parent_id", "position"),
        Index("ix_os_workspace_node_resource", "tenant_id", "resource_id"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    resource_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    position: Mapped[int] = mapped_column(Integer)


class BookingType(MainEntity, Base):
    __tablename__ = "os_booking_type"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("workspace_id", "os_workspace"),
        CheckConstraint("blocks IN ('everywhere', 'shared', 'workspace')", name="blocks"),
        CheckConstraint("on_conflict IN ('reject', 'warn')", name="on_conflict"),
        Index("ix_os_booking_type_workspace", "tenant_id", "workspace_id"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(200))
    color: Mapped[str] = mapped_column(String(7))
    field_defs: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)
    blocks: Mapped[str] = mapped_column(String(16))
    default_amount: Mapped[Decimal | None] = mapped_column(DecimalType, nullable=True)
    on_conflict: Mapped[str] = mapped_column(String(16))


class Booking(MainEntity, Base):
    __tablename__ = "os_booking"
    __table_args__ = (
        *_keys(main=True),
        _tenant_fk("workspace_id", "os_workspace"),
        _tenant_fk("booking_type_id", "os_booking_type"),
        CheckConstraint("end_at > start_at", name="time_range"),
        Index("ix_os_booking_workspace_start", "tenant_id", "workspace_id", "start_at"),
        Index("ix_os_booking_end", "tenant_id", "end_at"),
        Index("ix_os_booking_type", "tenant_id", "booking_type_id"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    booking_type_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    start_at: Mapped[datetime] = mapped_column(UTCDateTime)
    end_at: Mapped[datetime] = mapped_column(UTCDateTime)
    fields: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)
    created_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    version: Mapped[int] = mapped_column(Integer, default=1)

    allocations: Mapped[list["BookingResource"]] = relationship(
        primaryjoin="Booking.id == foreign(BookingResource.booking_id)",
        back_populates="booking",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="BookingResource.id",
    )
    booking_type: Mapped[BookingType] = relationship(
        primaryjoin="BookingType.id == foreign(Booking.booking_type_id)", lazy="select", viewonly=True
    )


class BookingResource(Record, Base):
    """One resource of a booking. `amount` None means the resource's full capacity."""

    __tablename__ = "os_booking_resource"
    __table_args__ = (
        *_keys(main=False),
        _tenant_fk("booking_id", "os_booking"),
        _tenant_fk("resource_id", "os_resource"),
        UniqueConstraint("tenant_id", "booking_id", "resource_id"),
        Index("ix_os_booking_resource_resource", "tenant_id", "resource_id"),
    )

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    resource_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    amount: Mapped[Decimal | None] = mapped_column(DecimalType, nullable=True)

    booking: Mapped[Booking] = relationship(
        primaryjoin="Booking.id == foreign(BookingResource.booking_id)", back_populates="allocations"
    )
